// Uploaded files in R2 (binding FILES) and how they are served.
//
// R2 keys mirror the old uploads/ folder:
//   games/<gameId>/...          WebGL games            URL /uploads/games/...
//   covers/<name>.<ext>         cover images           URL /uploads/covers/...
//   avatars/<name>.<ext>        profile pictures       URL /uploads/avatars/...
//   images/<name>               bundled demo images    URL /uploads/images/...
//   downloads/<gameId>/game.exe Windows games          only via /download/<id>
//   legacy/<name>               very old loose uploads URL /uploads/<name>
// The database keeps storing "uploads/covers/x.jpg", "games/<id>" etc. exactly
// as before, so data copied from the old server works unchanged.
import { HttpError } from './http.js';

export const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg']);

const TYPES = {
    html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'application/javascript', mjs: 'application/javascript',
    css: 'text/css; charset=utf-8', json: 'application/json', wasm: 'application/wasm', data: 'application/octet-stream',
    symbols: 'application/octet-stream', unityweb: 'application/octet-stream', mem: 'application/octet-stream',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
    ico: 'image/x-icon', bmp: 'image/bmp', avif: 'image/avif',
    mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm',
    txt: 'text/plain; charset=utf-8', xml: 'application/xml', ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
    glb: 'model/gltf-binary', gltf: 'model/gltf+json', bin: 'application/octet-stream', exe: 'application/octet-stream',
};

const extensionOf = (name) => {
    const match = /\.([a-z0-9]+)$/i.exec(name);
    return match ? match[1].toLowerCase() : '';
};

export const extnameOf = (name) => {
    const ext = extensionOf(name);
    return ext ? `.${ext}` : '';
};

/** Content-Type and Content-Encoding for a key, from its name. */
function typeFor(key) {
    const name = key.toLowerCase();
    // Unity WebGL builds ship pre-compressed files (Build/x.wasm.br, x.data.gz).
    const compressed = /\.(gz|br)$/.exec(name);
    const base = compressed ? name.slice(0, -compressed[0].length) : name;
    return {
        type: TYPES[extensionOf(base)] || 'application/octet-stream',
        encoding: compressed ? (compressed[1] === 'gz' ? 'gzip' : 'br') : null,
    };
}

const GAME_SANDBOX_POLICY =
    'sandbox allow-scripts allow-pointer-lock allow-forms allow-modals allow-popups allow-downloads allow-orientation-lock allow-presentation';

/** Turns "/a%20b/c.js" into ["a b", "c.js"], or null if any part is unsafe. */
export function safeSegments(rawPath) {
    let decoded;
    try {
        decoded = decodeURIComponent(rawPath);
    } catch {
        return null;
    }
    if (decoded.length === 0 || decoded.length > 1024 || decoded.includes('\\')) return null;
    const segments = decoded.split('/').filter((part) => part !== '');
    if (segments.length === 0) return null;
    for (const part of segments) {
        if (part === '.' || part === '..') return null;
        if (/[\u0000-\u001f\u007f:]/.test(part)) return null;
    }
    return segments;
}

/**
 * Serves one R2 object, with the headers its kind needs.
 * kind: 'game' (files of a WebGL game) or 'image' (covers, avatars).
 */
export async function serveObject(request, env, config, key, kind) {
    const method = request.method;
    if (method !== 'GET' && method !== 'HEAD') return new Response('Method not allowed', { status: 405 });

    const object = method === 'HEAD'
        ? await env.FILES.head(key)
        : await env.FILES.get(key, { onlyIf: request.headers, range: request.headers });
    if (!object) return null;

    const headers = new Headers();
    const { type, encoding } = typeFor(key);
    headers.set('Content-Type', type);
    headers.set('ETag', object.httpEtag);
    headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    headers.set('Accept-Ranges', 'bytes');

    if (kind === 'game') {
        headers.set('Cache-Control', 'public, max-age=3600');
        if (encoding) headers.set('Content-Encoding', encoding);
        if (config.games.crossOriginIsolation) {
            headers.set('Cross-Origin-Opener-Policy', 'same-origin');
            headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
        }
        if (config.games.sandbox) {
            headers.set('Access-Control-Allow-Origin', '*');
            if (/\.html?$/i.test(key)) headers.set('Content-Security-Policy', GAME_SANDBOX_POLICY);
        }
    } else {
        // Uploaded images: random names that never change. An SVG opened directly
        // must not be able to run scripts.
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    }

    // "manual" keeps pre-compressed bytes as they are and lets the browser decompress.
    const init = { headers, encodeBody: encoding ? 'manual' : 'automatic' };

    if (method === 'HEAD') {
        headers.set('Content-Length', String(object.size));
        return new Response(null, { ...init, status: 200 });
    }
    if (!('body' in object) || !object.body) {
        // A conditional request (If-None-Match ...) that matched: nothing changed.
        return new Response(null, { ...init, status: 304 });
    }
    if (object.range && request.headers.has('Range')) {
        const offset = object.range.offset ?? 0;
        const length = object.range.length ?? object.size - offset;
        headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
        headers.set('Content-Length', String(length));
        return new Response(object.body, { ...init, status: 206 });
    }
    headers.set('Content-Length', String(object.size));
    return new Response(object.body, { ...init, status: 200 });
}

/** Maps a public /uploads/... path to an R2 key and serves it. Returns null when not ours. */
export async function serveUpload(request, env, config, pathname) {
    const rest = pathname.slice('/uploads/'.length);
    const slash = rest.indexOf('/');
    const folder = slash === -1 ? null : rest.slice(0, slash);
    const segments = safeSegments(slash === -1 ? rest : rest.slice(slash + 1));
    if (!segments) return null;
    const name = segments.join('/');

    if (folder === 'games') return serveObject(request, env, config, `games/${name}`, 'game');
    if (['covers', 'avatars', 'images'].includes(folder)) {
        if (!IMAGE_EXTENSIONS.has(extnameOf(name))) return null;
        return serveObject(request, env, config, `${folder}/${name}`, 'image');
    }
    if (folder === null && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && IMAGE_EXTENSIONS.has(extnameOf(name))) {
        return serveObject(request, env, config, `legacy/${name}`, 'image');
    }
    return null;
}

/** Deletes every object whose key starts with prefix. Never throws. */
export async function deletePrefix(env, prefix) {
    try {
        let cursor;
        do {
            const page = await env.FILES.list({ prefix, cursor, limit: 1000 });
            const keys = page.objects.map((object) => object.key);
            if (keys.length) await env.FILES.delete(keys);
            cursor = page.truncated ? page.cursor : undefined;
        } while (cursor);
    } catch (err) {
        console.warn(`[files] could not remove ${prefix}: ${err.message}`);
    }
}

export async function deleteKey(env, key) {
    if (!key) return;
    try {
        await env.FILES.delete(key);
    } catch (err) {
        console.warn(`[files] could not remove ${key}: ${err.message}`);
    }
}

/** R2 key of an upload stored as "uploads/<folder>/<name>", if it is in one of the folders. */
export function ownedKey(storedPath, folders) {
    if (typeof storedPath !== 'string') return null;
    const match = /^uploads\/([a-z]+)\/([A-Za-z0-9._-]+)$/.exec(storedPath.replace(/\\/g, '/'));
    if (!match || !folders.includes(match[1])) return null;
    return `${match[1]}/${match[2]}`;
}

/** Identifies an image from its first bytes. Returns the extension or null. */
export async function sniffImage(file) {
    const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
    if (head.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => head[i] === b)) return 'png';
    const ascii = String.fromCharCode(...head);
    if (ascii.startsWith('GIF87a') || ascii.startsWith('GIF89a')) return 'gif';
    if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'webp';
    return null;
}

const IMAGE_TYPES = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };

/** Checks an uploaded image and stores it under folder/. Returns { key, storedPath }. */
export async function storeImage(env, config, file, folder, label) {
    if (!file || typeof file.arrayBuffer !== 'function') throw new HttpError(400, `${label} is required`);
    if (file.size > config.uploads.maxImageBytes) throw new HttpError(413, `${label} is too large`);
    if (!/\.(jpe?g|png|gif|webp)$/i.test(file.name || '')) throw new HttpError(400, 'Images must be JPG, PNG, GIF or WebP files');
    const extension = await sniffImage(file);
    if (!extension) throw new HttpError(400, `${label} must be a JPG, PNG, GIF or WebP image`);
    const name = `${crypto.randomUUID().replace(/-/g, '')}.${extension}`;
    const key = `${folder}/${name}`;
    await env.FILES.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: IMAGE_TYPES[extension] } });
    return { key, storedPath: `uploads/${folder}/${name}` };
}
