// Login tokens (JWT HS256 via Web Crypto) and password hashing.
import bcrypt from 'bcryptjs';
import { HttpError } from './http.js';

const encoder = new TextEncoder();

// ── Base64url ────────────────────────────────────────────────────────────────

function toBase64(bytes) {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

function fromBase64(text) {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

const toBase64Url = (bytes) => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromBase64Url = (text) => fromBase64(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));

function timingSafeEqual(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
    return diff === 0;
}

// ── JWT ──────────────────────────────────────────────────────────────────────
// Same token format as the Express server (payload { userId, tv }), so tokens
// issued there stay valid when JWT_SECRET is the same.

const keyCache = new Map();

async function hmacKey(secret) {
    if (!keyCache.has(secret)) {
        keyCache.set(secret, crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));
    }
    return keyCache.get(secret);
}

export async function signToken(user, config) {
    const now = Math.floor(Date.now() / 1000);
    const header = toBase64Url(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
    const payload = toBase64Url(encoder.encode(JSON.stringify({
        userId: user.id, tv: user.tokenVersion || 0, iat: now, exp: now + config.jwtExpiresInSeconds,
    })));
    const signature = await crypto.subtle.sign('HMAC', await hmacKey(config.jwtSecret), encoder.encode(`${header}.${payload}`));
    return `${header}.${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

export async function verifyToken(token, config) {
    try {
        const parts = token.split('.');
        if (parts.length !== 3) return null;
        const header = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0])));
        if (header.alg !== 'HS256') return null;
        const ok = await crypto.subtle.verify('HMAC', await hmacKey(config.jwtSecret), fromBase64Url(parts[2]), encoder.encode(`${parts[0]}.${parts[1]}`));
        if (!ok) return null;
        const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1])));
        if (!payload || typeof payload.userId !== 'string') return null;
        if (typeof payload.exp === 'number' && payload.exp < Date.now() / 1000) return null;
        return payload;
    } catch {
        return null;
    }
}

// ── Passwords ────────────────────────────────────────────────────────────────
// New hashes: "pbkdf2$sha256$<iterations>$<salt b64>$<hash b64>" (Web Crypto, fast
// native code). Hashes copied from the old server are bcrypt; they are still
// accepted and replaced with PBKDF2 the next time the user signs in.

export const UNUSABLE_PASSWORD = '!';
const BCRYPT_HASH = /^\$2[aby]\$(\d{2})\$[./A-Za-z0-9]{53}$/;
const PBKDF2_HASH = /^pbkdf2\$sha256\$(\d{4,7})\$([A-Za-z0-9+/=]{16,})\$([A-Za-z0-9+/=]{40,})$/;

export const hasUsablePassword = (hash) => typeof hash === 'string' && (PBKDF2_HASH.test(hash) || BCRYPT_HASH.test(hash));

async function pbkdf2(plain, salt, iterations) {
    const key = await crypto.subtle.importKey('raw', encoder.encode(plain), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
    return new Uint8Array(bits);
}

export async function hashPassword(plain, config) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await pbkdf2(plain, salt, config.pbkdf2Iterations);
    return `pbkdf2$sha256$${config.pbkdf2Iterations}$${toBase64(salt)}$${toBase64(hash)}`;
}

const DUMMY_SALT = new Uint8Array(16);

export async function verifyPassword(plain, hash, config) {
    const pbkdf = PBKDF2_HASH.exec(hash || '');
    if (pbkdf) {
        const iterations = Number(pbkdf[1]);
        if (iterations > 100000) return false; // the Workers runtime refuses more
        const actual = await pbkdf2(String(plain), fromBase64(pbkdf[2]), iterations);
        return timingSafeEqual(actual, fromBase64(pbkdf[3]));
    }
    if (BCRYPT_HASH.test(hash || '')) return bcrypt.compare(String(plain), hash);
    // No such account (or no password): do comparable work so the response time
    // does not reveal whether the account exists.
    await pbkdf2(String(plain), DUMMY_SALT, config.pbkdf2Iterations);
    return false;
}

export function needsRehash(hash, config) {
    if (BCRYPT_HASH.test(hash || '')) return true;
    const pbkdf = PBKDF2_HASH.exec(hash || '');
    return Boolean(pbkdf) && Number(pbkdf[1]) !== config.pbkdf2Iterations;
}

// ── Request authentication ──────────────────────────────────────────────────

function bearerToken(request) {
    const header = request.headers.get('Authorization');
    if (!header) return null;
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
    return match ? match[1] : null;
}

/** The signed-in user, re-read from the database on every request, or null. */
export async function resolveUser(request, env, config) {
    const token = bearerToken(request);
    if (!token) return null;
    const payload = await verifyToken(token, config);
    if (!payload) return null;
    const user = await env.DB.prepare('SELECT id, username, email, role, token_version FROM users WHERE id = ?')
        .bind(payload.userId).first();
    if (!user) return null;
    if ((payload.tv || 0) !== user.token_version) return null;
    return { id: user.id, username: user.username, email: user.email, role: user.role, tokenVersion: user.token_version };
}

export async function requireUser(request, env, config) {
    const user = await resolveUser(request, env, config);
    if (!user) {
        throw new HttpError(401, bearerToken(request)
            ? 'Your session is no longer valid. Please sign in again.'
            : 'Please sign in to continue');
    }
    return user;
}

export const isAdmin = (user) => Boolean(user) && user.role === 'ADMIN';
