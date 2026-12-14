'use strict';

/**
 * Central configuration. Every environment variable the server reads is parsed
 * and validated here, so the rest of the code never touches process.env.
 */

const path = require('path');
const crypto = require('crypto');
const dotenv = require('dotenv');

const DB_DIR = path.resolve(__dirname, '..');        // Script/DataBase
const ROOT_DIR = path.resolve(DB_DIR, '..', '..');   // repository root

// Script/DataBase/.env is read first, then the repo-root .env. Variables that are
// already set in the real environment (Docker, shell) always win.
dotenv.config({ path: path.join(DB_DIR, '.env'), quiet: true });
dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });

class ConfigError extends Error {}

function env(name) {
    const value = process.env[name];
    if (value === undefined) return undefined;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
}

function envBool(name, fallback) {
    const value = env(name);
    if (value === undefined) return fallback;
    return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

function envInt(name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
    const value = env(name);
    if (value === undefined) return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
        throw new ConfigError(`${name} must be a whole number between ${min} and ${max} (got "${value}")`);
    }
    return parsed;
}

const nodeEnv = env('NODE_ENV') || 'development';
const isProduction = nodeEnv === 'production';
const MB = 1024 * 1024;

// ── JWT secret ───────────────────────────────────────────────────────────────
// Values that have appeared in this repository or in documentation. Anyone can
// read them, so tokens signed with them can be forged.
const PUBLIC_SECRETS = new Set([
    'change_me_secret',
    'your-secret-key',
    'a3f8d9c2e1b4f6a9c8d7e3f1a9b2c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0',
]);
const HOW_TO_MAKE_SECRET =
    'Create one with:  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"  and set JWT_SECRET in .env';

const warnings = [];

function resolveJwtSecret() {
    const secret = env('JWT_SECRET');
    let problem = null;
    if (!secret) problem = 'JWT_SECRET is not set';
    else if (PUBLIC_SECRETS.has(secret)) problem = 'JWT_SECRET is a publicly known default value';
    else if (secret.length < 32) problem = 'JWT_SECRET is shorter than 32 characters';

    if (!problem) return secret;
    // A weak secret that someone set on purpose is refused in every mode: the
    // development container is reachable from the internet through the tunnel.
    if (isProduction || (secret && !PUBLIC_SECRETS.has(secret))) {
        throw new ConfigError(`${problem}. ${HOW_TO_MAKE_SECRET}`);
    }
    warnings.push(`${problem}. Using a temporary random secret: everyone is signed out each time the server restarts. ${HOW_TO_MAKE_SECRET}`);
    return crypto.randomBytes(48).toString('hex');
}

// ── CORS allow-list ──────────────────────────────────────────────────────────
// ALLOWED_ORIGIN is a comma-separated list. "*" matches part of a host name,
// e.g. https://*.example.pages.dev
function originToRegExp(origin) {
    const escaped = origin
        .replace(/\/+$/, '')
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '[a-z0-9.-]+');
    return new RegExp(`^${escaped}$`, 'i');
}

function resolveAllowedOrigins() {
    const raw = env('ALLOWED_ORIGIN');
    if (raw) {
        return raw.split(',').map((item) => item.trim()).filter(Boolean).map(originToRegExp);
    }
    // Nothing configured: keep the Cloudflare Pages frontend working out of the box.
    warnings.push('ALLOWED_ORIGIN is not set. Browsers on any *.pages.dev site may call this API. Set ALLOWED_ORIGIN to your frontend URL to restrict it.');
    return [originToRegExp('https://*.pages.dev')];
}

function resolveTrustProxy() {
    const value = env('TRUST_PROXY');
    if (value === undefined) return 'loopback, linklocal, uniquelocal';
    if (['false', '0', 'off', 'no'].includes(value.toLowerCase())) return false;
    if (/^\d+$/.test(value)) return Number(value);
    if (['true', 'on', 'yes'].includes(value.toLowerCase())) {
        throw new ConfigError('TRUST_PROXY=true lets any client fake its IP address. Use a hop count (1) or a list such as "loopback, uniquelocal".');
    }
    return value;
}

// ── File storage ─────────────────────────────────────────────────────────────
// "local": uploads stay in uploads/ on this machine. "s3": uploads are copied to an
// S3-compatible bucket (Cloudflare R2 ...) and visitors are sent to its public URL.
function resolveStorage() {
    const driver = (env('STORAGE_DRIVER') || 'local').toLowerCase();
    if (!['local', 's3'].includes(driver)) {
        throw new ConfigError(`STORAGE_DRIVER must be "local" or "s3" (got "${driver}")`);
    }
    if (driver === 'local') return { driver };

    const settings = {
        driver,
        bucket: env('S3_BUCKET'),
        endpoint: env('S3_ENDPOINT'),
        region: env('S3_REGION') || 'auto',
        accessKeyId: env('S3_ACCESS_KEY_ID'),
        secretAccessKey: env('S3_SECRET_ACCESS_KEY'),
        publicUrl: (env('STORAGE_PUBLIC_URL') || '').replace(/\/+$/, ''),
        forcePathStyle: envBool('S3_FORCE_PATH_STYLE', true),
    };
    const required = {
        S3_BUCKET: settings.bucket,
        S3_ENDPOINT: settings.endpoint,
        S3_ACCESS_KEY_ID: settings.accessKeyId,
        S3_SECRET_ACCESS_KEY: settings.secretAccessKey,
        STORAGE_PUBLIC_URL: settings.publicUrl,
    };
    const missing = Object.keys(required).filter((name) => !required[name]);
    if (missing.length > 0) throw new ConfigError(`STORAGE_DRIVER=s3 needs ${missing.join(', ')} to be set`);
    if (!/^https?:\/\//i.test(settings.publicUrl)) throw new ConfigError('STORAGE_PUBLIC_URL must start with https:// (or http:// for local testing)');
    if (isProduction && !/^https:\/\//i.test(settings.publicUrl)) {
        warnings.push('STORAGE_PUBLIC_URL is not https. Browsers block http game files inside an https page.');
    }
    return settings;
}

const uploadsDir = path.join(ROOT_DIR, 'uploads');

const config = {
    nodeEnv,
    isProduction,
    port: envInt('PORT', 5000, { min: 1, max: 65535 }),

    jwtSecret: resolveJwtSecret(),
    jwtExpiresIn: env('JWT_EXPIRES_IN') || '7d',
    bcryptRounds: envInt('BCRYPT_ROUNDS', 10, { min: 10, max: 15 }),
    googleClientId: env('GOOGLE_CLIENT_ID') || null,

    allowedOrigins: resolveAllowedOrigins(),
    trustProxy: resolveTrustProxy(),

    docsEnabled: envBool('ENABLE_DOCS', true),
    // Adds the internal error message to 500 responses. Debugging only.
    exposeErrorDetails: envBool('EXPOSE_ERROR_DETAILS', false),
    seedOnStart: envBool('SEED_ON_START', true),

    rateLimit: {
        enabled: envBool('RATE_LIMIT_ENABLED', true),
        apiPerMinute: envInt('RATE_LIMIT_API_PER_MINUTE', 300, { min: 1 }),
        loginFailuresPerAccount: envInt('RATE_LIMIT_LOGIN_FAILURES', 10, { min: 1 }),
        loginFailuresPerIp: envInt('RATE_LIMIT_LOGIN_FAILURES_PER_IP', 100, { min: 1 }),
        registrationsPerHour: envInt('RATE_LIMIT_REGISTRATIONS_PER_HOUR', 30, { min: 1 }),
        uploadsPerHour: envInt('RATE_LIMIT_UPLOADS_PER_HOUR', 20, { min: 1 }),
    },

    storage: resolveStorage(),

    uploads: {
        maxImageBytes: envInt('MAX_IMAGE_SIZE_MB', 5, { min: 1, max: 50 }) * MB,
        maxGameBytes: envInt('MAX_GAME_SIZE_MB', 500, { min: 1, max: 4096 }) * MB,
        maxExtractedBytes: envInt('MAX_EXTRACTED_SIZE_MB', 2048, { min: 1, max: 16384 }) * MB,
        maxZipEntries: envInt('MAX_ZIP_ENTRIES', 20000, { min: 1, max: 200000 }),
        allowExe: envBool('ALLOW_EXE_UPLOADS', false),
    },

    games: {
        // Adds a CSP "sandbox" header to uploaded game pages so their scripts run in
        // an isolated origin and cannot read this site's login tokens.
        sandbox: envBool('GAME_SANDBOX', false),
        // COOP/COEP headers. Only needed by Unity builds that use threads.
        crossOriginIsolation: envBool('GAME_CROSS_ORIGIN_ISOLATION', false),
    },

    paths: {
        root: ROOT_DIR,
        database: DB_DIR,
        web: path.join(ROOT_DIR, 'WebPage'),
        uploads: uploadsDir,
        games: path.join(uploadsDir, 'games'),
        images: path.join(uploadsDir, 'images'),
        covers: path.join(uploadsDir, 'covers'),
        avatars: path.join(uploadsDir, 'avatars'),
        downloads: path.join(uploadsDir, 'downloads'),
        tmp: path.join(uploadsDir, '.tmp'),
    },

    warnings,
};

config.ConfigError = ConfigError;

module.exports = Object.freeze(config);
