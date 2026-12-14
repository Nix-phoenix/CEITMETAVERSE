// CEIT Metaverse API on Cloudflare Workers (D1 database + R2 files).
// Replaces Script/DataBase/sever.js. The frontend (WebPage/) stays on Cloudflare Pages.
import { HttpError, json } from './http.js';
import { getConfig } from './config.js';
import { serveUpload } from './files.js';
import { checkLimit, pruneFailures } from './ratelimit.js';
import { clientIp } from './http.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import gameRoutes, { removeAbandonedUploads } from './routes/games.js';

const VERSION = '4.0.0-workers';

async function databaseIsUp(env) {
    try {
        await env.DB.prepare('SELECT 1').first();
        return true;
    } catch (err) {
        console.error('[health] database check failed:', err.message);
        return false;
    }
}

const systemRoutes = [
    ['GET', '/health', async ({ env }) => {
        const up = await databaseIsUp(env);
        return json({ status: up ? 'ok' : 'degraded' }, up ? 200 : 503);
    }],
    ['GET', '/test', async ({ env }) => {
        const up = await databaseIsUp(env);
        return json({ message: 'Server is running', database: up ? 'Connected' : 'Disconnected', version: VERSION }, up ? 200 : 503);
    }],
    ['GET', '/', async () => json({ message: 'CEIT Metaverse API', version: VERSION })],
];

// ── Router ───────────────────────────────────────────────────────────────────

function compile([method, pattern, handler]) {
    const parts = pattern.split('/').filter(Boolean);
    return { method, parts, handler };
}

const ROUTES = [...systemRoutes, ...authRoutes, ...userRoutes, ...gameRoutes].map(compile);

function match(route, segments) {
    const params = {};
    for (let i = 0; i < route.parts.length; i += 1) {
        const part = route.parts[i];
        if (part.startsWith('*')) {
            if (i >= segments.length) return null;
            params[part.slice(1)] = segments.slice(i).join('/'); // still URL-encoded
            return params;
        }
        if (i >= segments.length) return null;
        if (part.startsWith(':')) {
            try {
                params[part.slice(1)] = decodeURIComponent(segments[i]);
            } catch {
                return null;
            }
        } else if (part !== segments[i]) {
            return null;
        }
    }
    return route.parts.length === segments.length ? params : null;
}

function findRoute(method, pathname) {
    const segments = pathname.split('/').filter(Boolean);
    let pathMatched = false;
    for (const route of ROUTES) {
        const params = match(route, segments);
        if (!params) continue;
        pathMatched = true;
        if (route.method === method || (method === 'HEAD' && route.method === 'GET')) return { route, params };
    }
    return pathMatched ? { methodNotAllowed: true } : null;
}

// ── CORS and headers ─────────────────────────────────────────────────────────

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function allowedOrigin(origin, config) {
    if (!origin || origin === 'null') return null;
    let url;
    try {
        url = new URL(origin);
    } catch {
        return null;
    }
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    if (LOCAL_HOSTS.has(url.hostname)) return url.origin;
    return config.allowedOrigins.some((pattern) => pattern.test(url.origin)) ? url.origin : null;
}

function withHeaders(response, request, config, { api }) {
    // Every response here was built by this Worker, so its headers can be changed
    // in place. Re-wrapping it could drop encodeBody: "manual" (pre-compressed games).
    let res = response;
    try {
        res.headers.set('X-Served-By', 'ceit-api');
        res.headers.delete('X-Served-By');
    } catch {
        res = new Response(response.body, response);
    }
    const origin = allowedOrigin(request.headers.get('Origin'), config);
    if (origin) {
        res.headers.set('Access-Control-Allow-Origin', origin);
        res.headers.set('Access-Control-Expose-Headers', 'X-Total-Count, Retry-After');
        res.headers.append('Vary', 'Origin');
    }
    if (api) {
        res.headers.set('X-Content-Type-Options', 'nosniff');
        res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
        if (!res.headers.has('Cache-Control')) res.headers.set('Cache-Control', 'no-store');
        // API answers and error pages may not be framed by other sites; /play is
        // meant to be shown inside the frontend's <iframe>.
        if (!new URL(request.url).pathname.startsWith('/play/')) res.headers.set('X-Frame-Options', 'SAMEORIGIN');
    }
    return res;
}

function preflight(request, config) {
    const origin = allowedOrigin(request.headers.get('Origin'), config);
    const headers = { Vary: 'Origin' };
    if (origin) {
        Object.assign(headers, {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization',
            'Access-Control-Max-Age': '600',
        });
    }
    return new Response(null, { status: 204, headers });
}

function errorResponse(err, config) {
    let status = 500;
    let message = 'Internal server error';
    if (err instanceof HttpError) {
        status = err.status;
        message = err.message;
    } else if (/UNIQUE constraint failed/i.test(String(err && err.message))) {
        status = 409;
        message = 'Username or email already exists';
    }
    const body = { error: message };
    if (status >= 500) {
        console.error('[error]', err && err.stack ? err.stack : err);
        if (config && config.exposeErrorDetails && err && err.message) body.details = err.message;
    }
    const headers = status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {};
    return json(body, status, headers);
}

// ── Entry points ─────────────────────────────────────────────────────────────

export default {
    async fetch(request, env, ctx) {
        let config = null;
        const url = new URL(request.url);
        const { pathname } = url;
        try {
            config = getConfig(env);
            if (request.method === 'OPTIONS') return preflight(request, config);

            // Uploaded files: games, covers, avatars. They get their own headers.
            if (pathname.startsWith('/uploads/')) {
                const served = await serveUpload(request, env, config, pathname);
                return withHeaders(served || json({ error: 'Not found' }, 404), request, config, { api: !served });
            }

            const found = findRoute(request.method, pathname);
            if (!found) return withHeaders(json({ error: 'Not found' }, 404), request, config, { api: true });
            if (found.methodNotAllowed) return withHeaders(json({ error: 'Method not allowed' }, 405), request, config, { api: true });

            if (pathname !== '/health') {
                await checkLimit(env.API_LIMITER, clientIp(request), config, 'Too many requests. Please slow down.');
            }
            const response = await found.route.handler({ request, env, ctx, config, url, params: found.params });
            return withHeaders(response, request, config, { api: true });
        } catch (err) {
            return withHeaders(errorResponse(err, config), request, config || { allowedOrigins: [] }, { api: true });
        }
    },

    // Runs on the schedule in wrangler.jsonc ("triggers.crons").
    async scheduled(event, env, ctx) {
        ctx.waitUntil((async () => {
            const removed = await removeAbandonedUploads(env);
            await pruneFailures(env);
            if (removed) console.log(`[cleanup] removed ${removed} unfinished upload(s)`);
        })());
    },
};
