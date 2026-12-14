'use strict';

const prisma = require('../db');
const { verifyToken } = require('../services/tokens');
const { HttpError, asyncHandler } = require('./errors');

function bearerToken(req) {
    const header = req.headers.authorization;
    if (typeof header !== 'string') return null;
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
    return match ? match[1] : null;
}

/**
 * Resolves the signed-in user from the Authorization header, or null.
 * The user is re-read from the database on every request, so a deleted account,
 * a changed role or a changed password takes effect immediately instead of
 * waiting for the token to expire.
 */
async function resolveUser(req) {
    const token = bearerToken(req);
    if (!token) return null;

    const payload = verifyToken(token);
    if (!payload) return null;

    const user = await prisma.user.findUnique({
        where: { id: payload.userId },
        select: { id: true, username: true, email: true, role: true, tokenVersion: true },
    });
    if (!user) return null;
    if ((payload.tv || 0) !== user.tokenVersion) return null;
    return user;
}

/** Rejects the request with 401 unless it carries a valid token. Sets req.user. */
const requireAuth = asyncHandler(async (req, res, next) => {
    const user = await resolveUser(req);
    if (!user) {
        throw new HttpError(401, bearerToken(req)
            ? 'Your session is no longer valid. Please sign in again.'
            : 'Please sign in to continue');
    }
    req.user = user;
    next();
});

/** Sets req.user when a valid token is present; anonymous requests continue. */
const optionalAuth = asyncHandler(async (req, res, next) => {
    req.user = await resolveUser(req);
    next();
});

const isAdmin = (user) => Boolean(user) && user.role === 'ADMIN';

/** Use after requireAuth on routes shaped /something/:userId. */
function requireSelfOrAdmin(req, res, next) {
    if (req.user.id === req.params.userId || isAdmin(req.user)) return next();
    next(new HttpError(403, 'You can only change your own account'));
}

module.exports = { requireAuth, optionalAuth, requireSelfOrAdmin, isAdmin };
