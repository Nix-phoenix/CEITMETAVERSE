'use strict';

const path = require('path');
const express = require('express');

const config = require('../config');
const prisma = require('../db');
const v = require('../utils/validate');
const { HttpError, asyncHandler } = require('../middleware/errors');
const { requireAuth, optionalAuth, requireSelfOrAdmin, isAdmin } = require('../middleware/auth');
const { passwordLimiter, uploadLimiter } = require('../middleware/rateLimit');
const { singleImage, cleanupTempFiles } = require('../middleware/upload');
const { hasUsablePassword, hashPassword, verifyPassword } = require('../services/passwords');
const { signToken } = require('../services/tokens');
const { sniffImage, moveFile, randomName, toStoredPath, ownedUploadPath } = require('../services/files');
const storage = require('../services/storage');
const { PUBLIC_USER_SELECT, publicUser, privateUser } = require('../utils/serialize');

const router = express.Router();

router.param('userId', (req, res, next, value) => {
    try {
        v.id(value, 'User ID');
        next();
    } catch (err) {
        next(err);
    }
});

// ── GET /profile/:userId ─────────────────────────────────────────────────────
// Public. The owner (and admins) additionally see email and role.
router.get('/profile/:userId', optionalAuth, asyncHandler(async (req, res) => {
    const { userId } = req.params;
    const ownOrAdmin = req.user && (req.user.id === userId || isAdmin(req.user));

    if (ownOrAdmin) {
        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user) throw new HttpError(404, 'User not found');
        return res.json(privateUser(user));
    }

    const user = await prisma.user.findUnique({ where: { id: userId }, select: PUBLIC_USER_SELECT });
    if (!user) throw new HttpError(404, 'User not found');
    res.json(publicUser(user));
}));

// ── PUT /profile/:userId ─────────────────────────────────────────────────────
router.put('/profile/:userId', requireAuth, requireSelfOrAdmin, asyncHandler(async (req, res) => {
    const body = v.object(req.body);
    const data = {};

    const fullName = v.str(body.fullName, 'Full name', { min: 1, max: 100, noAngle: true });
    if (fullName !== undefined) data.fullName = fullName;

    const bio = v.str(body.bio, 'Bio', { max: 1000, multiline: true });
    if (bio !== undefined) data.bio = bio;

    if (Object.keys(data).length === 0) throw new HttpError(400, 'Nothing to update');

    const user = await prisma.user.update({ where: { id: req.params.userId }, data });
    res.json({ message: 'Profile updated', user: privateUser(user) });
}));

// ── PUT /profile/:userId/picture ─────────────────────────────────────────────
router.put(
    '/profile/:userId/picture',
    requireAuth,
    requireSelfOrAdmin,
    uploadLimiter,
    cleanupTempFiles,
    singleImage('picture'),
    asyncHandler(async (req, res) => {
        if (!req.file) throw new HttpError(400, 'No picture file provided');

        const extension = await sniffImage(req.file.path);
        if (!extension) throw new HttpError(400, 'Picture must be a JPG, PNG, GIF or WebP image');

        const current = await prisma.user.findUnique({
            where: { id: req.params.userId },
            select: { profilePicture: true },
        });
        if (!current) throw new HttpError(404, 'User not found');

        const destination = path.join(config.paths.avatars, `${randomName()}.${extension}`);
        await moveFile(req.file.path, destination);
        const picturePath = toStoredPath(destination);

        try {
            await storage.publishFile(destination); // no-op unless STORAGE_DRIVER=s3
            await prisma.user.update({ where: { id: req.params.userId }, data: { profilePicture: picturePath } });
        } catch (err) {
            await storage.discard(destination);
            throw err;
        }

        // The previous picture is no longer referenced.
        await storage.discard(ownedUploadPath(current.profilePicture, [config.paths.avatars]));

        res.json({ message: 'Profile picture updated', picturePath });
    }),
);

// ── PUT /profile/:userId/password ────────────────────────────────────────────
// Only the account owner, and only with the current password.
router.put('/profile/:userId/password', requireAuth, passwordLimiter, asyncHandler(async (req, res) => {
    if (req.user.id !== req.params.userId) throw new HttpError(403, 'You can only change your own password');

    const body = v.object(req.body);
    const currentPassword = v.str(body.currentPassword, 'Current password', { required: true, max: 1000, trim: false });
    const newPassword = v.password(body.newPassword, 'New password');

    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user) throw new HttpError(404, 'User not found');
    if (!hasUsablePassword(user.password)) {
        throw new HttpError(400, 'This account signs in with Google and has no password to change');
    }
    if (!(await verifyPassword(currentPassword, user.password))) {
        throw new HttpError(401, 'Current password is incorrect');
    }
    if (currentPassword === newPassword) {
        throw new HttpError(400, 'New password must be different from the current password');
    }

    // Raising tokenVersion signs out every other device. This device gets a fresh token.
    const updated = await prisma.user.update({
        where: { id: user.id },
        data: { password: await hashPassword(newPassword), tokenVersion: { increment: 1 } },
    });

    res.json({ message: 'Password updated successfully', token: signToken(updated) });
}));

// ── DELETE /profile/:userId ──────────────────────────────────────────────────
// Owners must confirm with their password (accounts without one, i.e. Google
// sign-in, are exempt). The user's games stay online without a creator.
router.delete('/profile/:userId', requireAuth, requireSelfOrAdmin, passwordLimiter, asyncHandler(async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.params.userId } });
    if (!user) throw new HttpError(404, 'User not found');

    const deletingOwnAccount = req.user.id === user.id;
    if (deletingOwnAccount && hasUsablePassword(user.password)) {
        const body = v.object(req.body);
        const password = v.str(body.password, 'Password', { required: true, max: 1000, trim: false });
        if (!(await verifyPassword(password, user.password))) throw new HttpError(401, 'Password is incorrect');
    }

    await prisma.user.delete({ where: { id: user.id } });
    await storage.discard(ownedUploadPath(user.profilePicture, [config.paths.avatars]));

    res.json({ message: 'Account deleted successfully' });
}));

module.exports = router;
