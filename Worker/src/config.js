// Settings, read from the Worker's variables (wrangler.jsonc "vars" and secrets).
import { HttpError } from './http.js';

const MB = 1024 * 1024;

function bool(value, fallback) {
    if (value === undefined || value === null || String(value).trim() === '') return fallback;
    return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function int(value, fallback, min, max) {
    if (value === undefined || value === null || String(value).trim() === '') return fallback;
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max) return fallback;
    return number;
}

function originToRegExp(origin) {
    const escaped = origin
        .replace(/\/+$/, '')
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '[a-z0-9.-]+');
    return new RegExp(`^${escaped}$`, 'i');
}

const PUBLIC_SECRETS = new Set([
    'change_me_secret',
    'your-secret-key',
    'a3f8d9c2e1b4f6a9c8d7e3f1a9b2c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0',
]);

let cached = null;
let cachedFor = null;

export function getConfig(env) {
    if (cached && cachedFor === env) return cached;

    const secret = env.JWT_SECRET;
    if (!secret || secret.length < 32 || PUBLIC_SECRETS.has(secret)) {
        // Refuse to issue tokens anyone could forge.
        throw new HttpError(500, 'Server is not configured: JWT_SECRET must be set (32+ characters). See Worker/README.md');
    }

    const origins = String(env.ALLOWED_ORIGIN || '').split(',').map((item) => item.trim()).filter(Boolean);

    cached = {
        jwtSecret: secret,
        jwtExpiresInSeconds: int(env.JWT_EXPIRES_DAYS, 7, 1, 365) * 24 * 3600,
        // PBKDF2-SHA256 work factor for new password hashes. The Workers Free plan
        // allows 10 ms of CPU per request; raise this on the Paid plan.
        pbkdf2Iterations: int(env.PBKDF2_ITERATIONS, 60000, 10000, 100000),
        googleClientId: env.GOOGLE_CLIENT_ID || null,
        allowedOrigins: (origins.length ? origins : ['https://*.pages.dev']).map(originToRegExp),
        exposeErrorDetails: bool(env.EXPOSE_ERROR_DETAILS, false),
        rateLimitEnabled: bool(env.RATE_LIMIT_ENABLED, true),
        loginFailuresPerAccount: int(env.RATE_LIMIT_LOGIN_FAILURES, 10, 1, 10000),
        loginFailuresPerIp: int(env.RATE_LIMIT_LOGIN_FAILURES_PER_IP, 100, 1, 100000),
        uploads: {
            maxImageBytes: int(env.MAX_IMAGE_SIZE_MB, 5, 1, 50) * MB,
            // One file of a game. Cloudflare refuses request bodies over 100 MB on
            // the Free and Pro plans, so this cannot usefully be higher there.
            maxFileBytes: int(env.MAX_GAME_FILE_MB, 95, 1, 500) * MB,
            maxGameBytes: int(env.MAX_GAME_SIZE_MB, 2048, 1, 16384) * MB,
            maxGameFiles: int(env.MAX_ZIP_ENTRIES, 20000, 1, 200000),
            allowExe: bool(env.ALLOW_EXE_UPLOADS, false),
        },
        games: {
            sandbox: bool(env.GAME_SANDBOX, false),
            crossOriginIsolation: bool(env.GAME_CROSS_ORIGIN_ISOLATION, false),
        },
    };
    cachedFor = env;
    return cached;
}
