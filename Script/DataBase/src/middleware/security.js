'use strict';

const helmet = require('helmet');
const cors = require('cors');
const config = require('../config');

/**
 * Standard security headers.
 *
 * Content-Security-Policy is left off here on purpose: the pages in WebPage/ use
 * inline scripts and several CDNs, so a strict policy would break them. Uploaded
 * user content gets its own restrictive policy in static.js instead.
 */
const securityHeaders = helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    // The Google sign-in button opens a popup that must talk back to the page.
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    // Cover images and avatars are shown by the frontend on another origin.
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    // Our own pages may not be framed by other sites (clickjacking).
    xFrameOptions: { action: 'sameorigin' },
});

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Google sign-in only works on http://localhost when the page is served with
 * "Referrer-Policy: no-referrer-when-downgrade" (Google Identity Services setup
 * guide). It is applied only to requests addressed to localhost, so the public
 * site keeps the stricter policy set by helmet above.
 */
function localhostReferrerPolicy(req, res, next) {
    if (LOCAL_HOSTS.has(req.hostname)) {
        res.setHeader('Referrer-Policy', 'no-referrer-when-downgrade');
    }
    next();
}

function isOriginAllowed(origin) {
    if (origin === 'null') return !config.isProduction; // pages opened from file://
    let url;
    try {
        url = new URL(origin);
    } catch {
        return false;
    }
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    if (LOCAL_HOSTS.has(url.hostname)) return true;
    return config.allowedOrigins.some((pattern) => pattern.test(url.origin));
}

/**
 * Cross-origin access. Sign-in uses an Authorization header rather than cookies,
 * so credentials are never shared across origins.
 */
const corsPolicy = cors({
    origin(origin, callback) {
        // No Origin header: same-origin navigation, curl, server-to-server.
        callback(null, origin ? isOriginAllowed(origin) : false);
    },
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: ['X-Total-Count', 'RateLimit', 'RateLimit-Policy', 'Retry-After'],
    credentials: false,
    maxAge: 600,
});

/** API answers depend on who is asking and must not be stored by shared caches. */
function noStore(req, res, next) {
    res.setHeader('Cache-Control', 'no-store');
    next();
}

/** One line per API request. Bodies, tokens and passwords are never logged. */
function requestLogger(req, res, next) {
    if (req.path === '/health') return next(); // polled constantly by monitors
    const started = process.hrtime.bigint();
    res.on('finish', () => {
        const ms = Number(process.hrtime.bigint() - started) / 1e6;
        console.log(`${new Date().toISOString()} ${req.ip} ${req.method} ${req.path} ${res.statusCode} ${ms.toFixed(0)}ms`);
    });
    next();
}

module.exports = { securityHeaders, localhostReferrerPolicy, corsPolicy, noStore, requestLogger, isOriginAllowed };
