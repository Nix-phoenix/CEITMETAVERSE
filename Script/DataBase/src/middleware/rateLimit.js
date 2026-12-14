'use strict';

const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const config = require('../config');

const MINUTE = 60 * 1000;
const limits = config.rateLimit;

const byIp = (req) => ipKeyGenerator(req.ip);
const byUser = (req) => (req.user ? `user:${req.user.id}` : byIp(req));

function limiter({ windowMs, limit, message, keyGenerator = byIp, failuresOnly = false }) {
    return rateLimit({
        windowMs,
        limit,
        keyGenerator,
        skipSuccessfulRequests: failuresOnly,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        skip: () => !limits.enabled,
        handler: (req, res) => res.status(429).json({ error: message }),
    });
}

/** Overall ceiling for API calls from one address. */
const apiLimiter = limiter({
    windowMs: MINUTE,
    limit: limits.apiPerMinute,
    message: 'Too many requests. Please slow down.',
});

/**
 * Password guessing against one account: failed attempts are counted per
 * (address, account) so a classroom sharing one public IP is not locked out by a
 * single person's typos.
 */
const loginLimiter = limiter({
    windowMs: 15 * MINUTE,
    limit: limits.loginFailuresPerAccount,
    failuresOnly: true,
    message: 'Too many failed sign-in attempts. Please try again in 15 minutes.',
    keyGenerator: (req) => {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const account = body.email || body.username;
        const key = typeof account === 'string' ? account.trim().toLowerCase().slice(0, 100) : '';
        return `${byIp(req)}|${key}`;
    },
});

/** One address trying many different accounts. */
const loginIpLimiter = limiter({
    windowMs: 15 * MINUTE,
    limit: limits.loginFailuresPerIp,
    failuresOnly: true,
    message: 'Too many failed sign-in attempts. Please try again in 15 minutes.',
});

const registerLimiter = limiter({
    windowMs: 60 * MINUTE,
    limit: limits.registrationsPerHour,
    message: 'Too many accounts created from this network. Please try again later.',
});

/** Guessing the current password with a stolen session. */
const passwordLimiter = limiter({
    windowMs: 15 * MINUTE,
    limit: limits.loginFailuresPerAccount,
    failuresOnly: true,
    keyGenerator: byUser,
    message: 'Too many attempts. Please try again in 15 minutes.',
});

const uploadLimiter = limiter({
    windowMs: 60 * MINUTE,
    limit: limits.uploadsPerHour,
    keyGenerator: byUser,
    message: 'Upload limit reached. Please try again later.',
});

module.exports = { apiLimiter, loginLimiter, loginIpLimiter, registerLimiter, passwordLimiter, uploadLimiter };
