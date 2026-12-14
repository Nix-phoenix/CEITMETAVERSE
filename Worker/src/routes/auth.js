import { createRemoteJWKSet, jwtVerify } from 'jose';
import { HttpError, json, readJson, clientIp } from '../http.js';
import * as v from '../validate.js';
import { UNUSABLE_PASSWORD, hashPassword, verifyPassword, needsRehash, requireUser } from '../auth.js';
import { userFromRow, authResponse, privateUser, now } from '../db.js';
import { checkLimit, assertNotLockedOut, recordFailure } from '../ratelimit.js';

const LOCKED = 'Too many failed sign-in attempts. Please try again in 15 minutes.';

/** Case-insensitive check, so "Admin" cannot be registered next to "admin". */
export async function usernameTaken(env, username) {
    const row = await env.DB.prepare('SELECT 1 AS x FROM users WHERE lower(username) = ? LIMIT 1').bind(username.toLowerCase()).first();
    return Boolean(row);
}

async function register({ request, env, config }) {
    await checkLimit(env.REGISTER_LIMITER, clientIp(request), config, 'Too many accounts created from this network. Please try again later.');
    const body = v.object(await readJson(request));
    const username = v.username(body.username);
    const email = v.email(body.email);
    const password = v.password(body.password);
    const fullName = v.str(body.fullName, 'Full name', { max: 100, noAngle: true }) || username;

    if (await env.DB.prepare('SELECT 1 AS x FROM users WHERE email = ?').bind(email).first()) {
        throw new HttpError(409, 'Email is already registered');
    }
    if (await usernameTaken(env, username)) throw new HttpError(409, 'Username is already taken');

    const id = crypto.randomUUID();
    const stamp = now();
    await env.DB.prepare(
        'INSERT INTO users (id, username, email, password, full_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, username, email, await hashPassword(password, config), fullName, stamp, stamp).run();

    const user = userFromRow(await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first());
    return json(await authResponse('User registered successfully', user, config), 201);
}

async function login({ request, env, config }) {
    const body = v.object(await readJson(request));
    const identifier = v.str(body.email !== undefined ? body.email : body.username, 'Email or username', { required: true, max: 100 });
    const password = v.str(body.password, 'Password', { required: true, max: 1000, trim: false });

    const ip = clientIp(request);
    const accountKey = `login:${ip}|${identifier.toLowerCase()}`;
    const ipKey = `login-ip:${ip}`;
    await assertNotLockedOut(env, config, [
        { key: ipKey, limit: config.loginFailuresPerIp },
        { key: accountKey, limit: config.loginFailuresPerAccount },
    ], LOCKED);

    const row = await env.DB.prepare(
        'SELECT * FROM users WHERE email = ? OR email = ? OR username = ? ORDER BY created_at ASC LIMIT 1',
    ).bind(identifier, identifier.toLowerCase(), identifier).first();
    const user = userFromRow(row);

    // Same answer and comparable work whether or not the account exists.
    const passwordOk = await verifyPassword(password, user ? user.password : null, config);
    if (!user || !passwordOk) {
        await recordFailure(env, config, [ipKey, accountKey]);
        throw new HttpError(401, 'Invalid email/username or password');
    }

    if (needsRehash(user.password, config)) {
        user.password = await hashPassword(password, config);
        await env.DB.prepare('UPDATE users SET password = ? WHERE id = ?').bind(user.password, user.id).run();
    }
    return json(await authResponse('Login successful', user, config));
}

// ── Google sign-in ───────────────────────────────────────────────────────────

const GOOGLE_KEYS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

function randomInt(min, max) {
    const [value] = crypto.getRandomValues(new Uint32Array(1));
    return min + (value % (max - min));
}

async function freeUsername(env, displayName) {
    let base = String(displayName || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
    if (base.length < 3) base = 'user';
    if (!(await usernameTaken(env, base))) return base;
    for (let attempt = 0; attempt < 20; attempt += 1) {
        const candidate = `${base}${randomInt(1000, 1000000)}`;
        if (!(await usernameTaken(env, candidate))) return candidate;
    }
    return `user${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

const safePictureUrl = (url) => (typeof url === 'string' && /^https:\/\/[^\s<>"']+$/.test(url) && url.length <= 255 ? url : null);

async function google({ request, env, config }) {
    if (!config.googleClientId) throw new HttpError(503, 'Google sign-in is not configured on this server');
    const ipKey = `login-ip:${clientIp(request)}`;
    await assertNotLockedOut(env, config, [{ key: ipKey, limit: config.loginFailuresPerIp }], LOCKED);

    const body = v.object(await readJson(request));
    const credential = v.str(body.credential, 'Google credential', { required: true, max: 8192 });

    let profile;
    try {
        ({ payload: profile } = await jwtVerify(credential, GOOGLE_KEYS, {
            issuer: ['https://accounts.google.com', 'accounts.google.com'],
            audience: config.googleClientId,
        }));
    } catch {
        await recordFailure(env, config, [ipKey]);
        throw new HttpError(401, 'Google authentication failed');
    }
    if (!profile || !profile.sub || !profile.email || profile.email_verified !== true) {
        throw new HttpError(401, 'Your Google account email is not verified');
    }

    const googleId = String(profile.sub);
    const email = String(profile.email).toLowerCase();
    const picture = safePictureUrl(profile.picture);

    let row = await env.DB.prepare('SELECT * FROM users WHERE google_id = ?').bind(googleId).first();
    if (!row) {
        const existing = await env.DB.prepare('SELECT * FROM users WHERE email = ? OR email = ? ORDER BY created_at ASC LIMIT 1')
            .bind(email, String(profile.email)).first();
        if (existing && existing.google_id) throw new HttpError(409, 'This email is already linked to a different Google account');

        if (existing) {
            await env.DB.prepare('UPDATE users SET google_id = ?, profile_picture = COALESCE(profile_picture, ?), updated_at = ? WHERE id = ?')
                .bind(googleId, picture, now(), existing.id).run();
            row = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(existing.id).first();
        } else {
            const displayName = String(profile.name || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, 100);
            const username = await freeUsername(env, profile.name);
            const id = crypto.randomUUID();
            const stamp = now();
            await env.DB.prepare(
                'INSERT INTO users (id, username, email, google_id, password, full_name, profile_picture, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            ).bind(id, username, email, googleId, UNUSABLE_PASSWORD, displayName || username, picture, stamp, stamp).run();
            row = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
        }
    }
    return json(await authResponse('Google login successful', userFromRow(row), config));
}

async function me({ request, env, config }) {
    const current = await requireUser(request, env, config);
    const user = userFromRow(await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(current.id).first());
    if (!user) throw new HttpError(401, 'Your session is no longer valid. Please sign in again.');
    return json(privateUser(user));
}

async function logoutAll({ request, env, config }) {
    const user = await requireUser(request, env, config);
    await env.DB.prepare('UPDATE users SET token_version = token_version + 1, updated_at = ? WHERE id = ?').bind(now(), user.id).run();
    return json({ message: 'Signed out on all devices' });
}

export default [
    ['POST', '/register', register],
    ['POST', '/login', login],
    ['POST', '/auth/google', google],
    ['GET', '/auth/me', me],
    ['POST', '/auth/logout-all', logoutAll],
];
