'use strict';

const crypto = require('crypto');
const express = require('express');
const { OAuth2Client } = require('google-auth-library');

const config = require('../config');
const prisma = require('../db');
const v = require('../utils/validate');
const { HttpError, asyncHandler } = require('../middleware/errors');
const { requireAuth } = require('../middleware/auth');
const { loginLimiter, loginIpLimiter, registerLimiter } = require('../middleware/rateLimit');
const { UNUSABLE_PASSWORD, hashPassword, verifyPassword, needsRehash } = require('../services/passwords');
const { authResponse, privateUser } = require('../utils/serialize');

const router = express.Router();
const googleClient = config.googleClientId ? new OAuth2Client(config.googleClientId) : null;

/** Case-insensitive check, so "Admin" cannot be registered next to "admin". */
async function usernameTaken(username) {
    const rows = await prisma.$queryRaw`SELECT 1 FROM "users" WHERE lower("username") = ${username.toLowerCase()} LIMIT 1`;
    return rows.length > 0;
}

// ── POST /register ───────────────────────────────────────────────────────────
router.post('/register', registerLimiter, asyncHandler(async (req, res) => {
    const body = v.object(req.body);
    const username = v.username(body.username);
    const email = v.email(body.email);
    const password = v.password(body.password);
    const fullName = v.str(body.fullName, 'Full name', { max: 100, noAngle: true }) || username;

    if (await prisma.user.findFirst({ where: { email }, select: { id: true } })) {
        throw new HttpError(409, 'Email is already registered');
    }
    if (await usernameTaken(username)) {
        throw new HttpError(409, 'Username is already taken');
    }

    const user = await prisma.user.create({
        data: {
            id: crypto.randomUUID(),
            username,
            email,
            password: await hashPassword(password),
            fullName,
        },
    });

    res.status(201).json(authResponse('User registered successfully', user));
}));

// ── POST /login ──────────────────────────────────────────────────────────────
// Accepts an email or a username in either the "email" or "username" field.
router.post('/login', loginIpLimiter, loginLimiter, asyncHandler(async (req, res) => {
    const body = v.object(req.body);
    const identifier = v.str(body.email !== undefined ? body.email : body.username, 'Email or username', { required: true, max: 100 });
    const password = v.str(body.password, 'Password', { required: true, max: 1000, trim: false });

    const user = await prisma.user.findFirst({
        where: {
            OR: [
                { email: { in: [...new Set([identifier, identifier.toLowerCase()])] } },
                { username: identifier },
            ],
        },
        orderBy: { createdAt: 'asc' },
    });

    // The same answer and the same amount of work whether the account exists or
    // not, so this endpoint cannot be used to discover who is registered.
    const passwordOk = await verifyPassword(password, user ? user.password : null);
    if (!user || !passwordOk) throw new HttpError(401, 'Invalid email/username or password');

    if (needsRehash(user.password)) {
        await prisma.user.update({ where: { id: user.id }, data: { password: await hashPassword(password) } });
    }

    res.json(authResponse('Login successful', user));
}));

// ── POST /auth/google ────────────────────────────────────────────────────────
async function freeUsername(displayName) {
    let base = String(displayName || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
    if (base.length < 3) base = 'user';
    if (!(await usernameTaken(base))) return base;
    for (let attempt = 0; attempt < 20; attempt += 1) {
        const candidate = `${base}${crypto.randomInt(1000, 1000000)}`;
        if (!(await usernameTaken(candidate))) return candidate;
    }
    return `user${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function safePictureUrl(url) {
    return typeof url === 'string' && /^https:\/\/[^\s<>"']+$/.test(url) && url.length <= 255 ? url : null;
}

router.post('/auth/google', loginIpLimiter, asyncHandler(async (req, res) => {
    if (!googleClient) throw new HttpError(503, 'Google sign-in is not configured on this server');

    const body = v.object(req.body);
    const credential = v.str(body.credential, 'Google credential', { required: true, max: 8192 });

    let profile;
    try {
        const ticket = await googleClient.verifyIdToken({ idToken: credential, audience: config.googleClientId });
        profile = ticket.getPayload();
    } catch {
        throw new HttpError(401, 'Google authentication failed');
    }
    if (!profile || !profile.sub || !profile.email || profile.email_verified !== true) {
        throw new HttpError(401, 'Your Google account email is not verified');
    }

    const googleId = String(profile.sub);
    const email = String(profile.email).toLowerCase();
    const picture = safePictureUrl(profile.picture);

    let user = await prisma.user.findUnique({ where: { googleId } });

    if (!user) {
        const existing = await prisma.user.findFirst({
            where: { email: { in: [...new Set([email, String(profile.email)])] } },
            orderBy: { createdAt: 'asc' },
        });

        if (existing && existing.googleId) {
            throw new HttpError(409, 'This email is already linked to a different Google account');
        }

        if (existing) {
            // Same verified email: attach Google sign-in to the existing account.
            user = await prisma.user.update({
                where: { id: existing.id },
                data: { googleId, profilePicture: existing.profilePicture || picture },
            });
        } else {
            const displayName = String(profile.name || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, 100);
            const username = await freeUsername(profile.name);
            user = await prisma.user.create({
                data: {
                    id: crypto.randomUUID(),
                    username,
                    email,
                    googleId,
                    password: UNUSABLE_PASSWORD,
                    fullName: displayName || username,
                    profilePicture: picture,
                },
            });
        }
    }

    res.json(authResponse('Google login successful', user));
}));

// ── GET /auth/me ─────────────────────────────────────────────────────────────
router.get('/auth/me', requireAuth, asyncHandler(async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user) throw new HttpError(401, 'Your session is no longer valid. Please sign in again.');
    res.json(privateUser(user));
}));

// ── POST /auth/logout-all ────────────────────────────────────────────────────
// Invalidates every token issued for this account, on every device.
router.post('/auth/logout-all', requireAuth, asyncHandler(async (req, res) => {
    await prisma.user.update({ where: { id: req.user.id }, data: { tokenVersion: { increment: 1 } } });
    res.json({ message: 'Signed out on all devices' });
}));

module.exports = router;
