// Rate limiting.
//
// Sign-in failures are counted in D1, so the count is shared by every Worker
// instance and survives restarts. General request ceilings use Cloudflare's
// Rate Limiting bindings (API_LIMITER, REGISTER_LIMITER, UPLOAD_LIMITER in
// wrangler.jsonc); if a binding is missing that limit is simply skipped.
import { HttpError } from './http.js';

const FAILURE_WINDOW_MS = 15 * 60 * 1000;

/** Throws 429 when the binding says the key has used up its allowance. */
export async function checkLimit(binding, key, config, message) {
    if (!config.rateLimitEnabled || !binding || typeof binding.limit !== 'function') return;
    const { success } = await binding.limit({ key });
    if (!success) throw new HttpError(429, message);
}

async function failureCount(env, key) {
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_failures WHERE key = ? AND created_at > ?')
        .bind(key, Date.now() - FAILURE_WINDOW_MS).first();
    return row ? row.n : 0;
}

/** Throws 429 if any of the keys has too many recent failures. */
export async function assertNotLockedOut(env, config, checks, message) {
    if (!config.rateLimitEnabled) return;
    for (const { key, limit } of checks) {
        if ((await failureCount(env, key)) >= limit) throw new HttpError(429, message);
    }
}

export async function recordFailure(env, config, keys) {
    if (!config.rateLimitEnabled) return;
    const now = Date.now();
    await env.DB.batch(keys.map((key) => env.DB.prepare('INSERT INTO login_failures (key, created_at) VALUES (?, ?)').bind(key, now)));
}

export async function pruneFailures(env) {
    await env.DB.prepare('DELETE FROM login_failures WHERE created_at < ?').bind(Date.now() - 24 * 3600 * 1000).run();
}
