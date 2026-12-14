import { HttpError, json, readJson, readForm } from '../http.js';
import * as v from '../validate.js';
import { resolveUser, requireUser, isAdmin, hasUsablePassword, hashPassword, verifyPassword } from '../auth.js';
import { userFromRow, publicUser, privateUser, now, authResponse } from '../db.js';
import { checkLimit, assertNotLockedOut, recordFailure } from '../ratelimit.js';
import { storeImage, deleteKey, ownedKey } from '../files.js';

const TOO_MANY = 'Too many attempts. Please try again in 15 minutes.';

function requireSelfOrAdmin(user, userId) {
    if (user.id !== userId && !isAdmin(user)) throw new HttpError(403, 'You can only change your own account');
}

async function loadUser(env, userId) {
    const user = userFromRow(await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first());
    if (!user) throw new HttpError(404, 'User not found');
    return user;
}

async function getProfile({ request, env, config, params }) {
    const userId = v.id(params.userId, 'User ID');
    const viewer = await resolveUser(request, env, config);
    const user = await loadUser(env, userId);
    const ownOrAdmin = viewer && (viewer.id === userId || isAdmin(viewer));
    return json(ownOrAdmin ? privateUser(user) : publicUser(user));
}

async function updateProfile({ request, env, config, params }) {
    const userId = v.id(params.userId, 'User ID');
    const viewer = await requireUser(request, env, config);
    requireSelfOrAdmin(viewer, userId);

    const body = v.object(await readJson(request));
    const sets = [];
    const values = [];
    const fullName = v.str(body.fullName, 'Full name', { min: 1, max: 100, noAngle: true });
    if (fullName !== undefined) { sets.push('full_name = ?'); values.push(fullName); }
    const bio = v.str(body.bio, 'Bio', { max: 1000, multiline: true });
    if (bio !== undefined) { sets.push('bio = ?'); values.push(bio); }
    if (sets.length === 0) throw new HttpError(400, 'Nothing to update');

    await loadUser(env, userId);
    await env.DB.prepare(`UPDATE users SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...values, now(), userId).run();
    return json({ message: 'Profile updated', user: privateUser(await loadUser(env, userId)) });
}

async function updatePicture({ request, env, config, params }) {
    const userId = v.id(params.userId, 'User ID');
    const viewer = await requireUser(request, env, config);
    requireSelfOrAdmin(viewer, userId);
    await checkLimit(env.UPLOAD_LIMITER, `user:${viewer.id}`, config, 'Upload limit reached. Please try again later.');

    const { files } = await readForm(request, config.uploads.maxImageBytes + 64 * 1024);
    if (!files.picture) throw new HttpError(400, 'No picture file provided');
    const current = await loadUser(env, userId);

    const stored = await storeImage(env, config, files.picture, 'avatars', 'Picture');
    try {
        await env.DB.prepare('UPDATE users SET profile_picture = ?, updated_at = ? WHERE id = ?').bind(stored.storedPath, now(), userId).run();
    } catch (err) {
        await deleteKey(env, stored.key);
        throw err;
    }
    await deleteKey(env, ownedKey(current.profilePicture, ['avatars']));
    return json({ message: 'Profile picture updated', picturePath: stored.storedPath });
}

async function changePassword({ request, env, config, params }) {
    const userId = v.id(params.userId, 'User ID');
    const viewer = await requireUser(request, env, config);
    if (viewer.id !== userId) throw new HttpError(403, 'You can only change your own password');
    const failKey = `password:${viewer.id}`;
    await assertNotLockedOut(env, config, [{ key: failKey, limit: config.loginFailuresPerAccount }], TOO_MANY);

    const body = v.object(await readJson(request));
    const currentPassword = v.str(body.currentPassword, 'Current password', { required: true, max: 1000, trim: false });
    const newPassword = v.password(body.newPassword, 'New password');

    const user = await loadUser(env, viewer.id);
    if (!hasUsablePassword(user.password)) throw new HttpError(400, 'This account signs in with Google and has no password to change');
    if (!(await verifyPassword(currentPassword, user.password, config))) {
        await recordFailure(env, config, [failKey]);
        throw new HttpError(401, 'Current password is incorrect');
    }
    if (currentPassword === newPassword) throw new HttpError(400, 'New password must be different from the current password');

    // Raising token_version signs out every other device; this one gets a fresh token.
    await env.DB.prepare('UPDATE users SET password = ?, token_version = token_version + 1, updated_at = ? WHERE id = ?')
        .bind(await hashPassword(newPassword, config), now(), user.id).run();
    const updated = await loadUser(env, user.id);
    const { token } = await authResponse('', updated, config);
    return json({ message: 'Password updated successfully', token });
}

async function deleteAccount({ request, env, config, params }) {
    const userId = v.id(params.userId, 'User ID');
    const viewer = await requireUser(request, env, config);
    requireSelfOrAdmin(viewer, userId);
    const user = await loadUser(env, userId);

    if (viewer.id === user.id && hasUsablePassword(user.password)) {
        const failKey = `password:${viewer.id}`;
        await assertNotLockedOut(env, config, [{ key: failKey, limit: config.loginFailuresPerAccount }], TOO_MANY);
        const body = v.object(await readJson(request));
        const password = v.str(body.password, 'Password', { required: true, max: 1000, trim: false });
        if (!(await verifyPassword(password, user.password, config))) {
            await recordFailure(env, config, [failKey]);
            throw new HttpError(401, 'Password is incorrect');
        }
    }

    // The user's games stay online without a creator.
    await env.DB.batch([
        env.DB.prepare('UPDATE games SET creator_id = NULL WHERE creator_id = ?').bind(user.id),
        env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
    ]);
    await deleteKey(env, ownedKey(user.profilePicture, ['avatars']));
    return json({ message: 'Account deleted successfully' });
}

export default [
    ['GET', '/profile/:userId', getProfile],
    ['PUT', '/profile/:userId', updateProfile],
    ['PUT', '/profile/:userId/picture', updatePicture],
    ['PUT', '/profile/:userId/password', changePassword],
    ['DELETE', '/profile/:userId', deleteAccount],
];
