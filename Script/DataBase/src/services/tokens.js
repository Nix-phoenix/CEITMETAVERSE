'use strict';

const jwt = require('jsonwebtoken');
const config = require('../config');

const ALGORITHM = 'HS256';

/**
 * "tv" is the user's tokenVersion. Raising it in the database (password change,
 * "sign out everywhere") makes every older token invalid.
 */
function signToken(user) {
    return jwt.sign(
        { userId: user.id, tv: user.tokenVersion || 0 },
        config.jwtSecret,
        { algorithm: ALGORITHM, expiresIn: config.jwtExpiresIn },
    );
}

/** Returns the payload, or null when the token is missing, forged or expired. */
function verifyToken(token) {
    try {
        const payload = jwt.verify(token, config.jwtSecret, { algorithms: [ALGORITHM] });
        if (!payload || typeof payload !== 'object' || typeof payload.userId !== 'string') return null;
        return payload;
    } catch {
        return null;
    }
}

module.exports = { signToken, verifyToken };
