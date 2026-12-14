// Games.
//
// Uploading works in three steps, because a Worker cannot receive a request
// bigger than 100 MB or unpack a large ZIP within its CPU limit:
//   1. POST /games/upload             title, description, cover image, kind → game (status "uploading")
//   2. PUT  /games/:id/files/<path>   one request per file; the browser unpacks the ZIP itself
//   3. POST /games/:id/upload/finish  checks index.html exists → status "ready"
// Only "ready" games are listed or playable. Unfinished uploads are deleted after
// a day by the scheduled job (see index.js).
import { HttpError, json, readJson, readForm, isMultipart, framePage, escapeHtml } from '../http.js';
import * as v from '../validate.js';
import { requireUser, isAdmin } from '../auth.js';
import { gameFromRow, now } from '../db.js';
import { checkLimit } from '../ratelimit.js';
import { storeImage, deleteKey, deletePrefix, ownedKey, safeSegments } from '../files.js';

// Demo games that ship with the project. Their files are shared; never delete them.
export const SEED_GAME_IDS = ['game-ceit', 'game-nuksuksa', 'game-sfada'];

const CREATOR_COLUMNS = 'u.id AS c_id, u.username AS c_username, u.full_name AS c_full_name, u.profile_picture AS c_profile_picture';
const UPLOAD_LIMIT = 'Upload limit reached. Please try again later.';
// Finder / Explorer leftovers that are not part of a game.
const JUNK = /(^|\/)(__MACOSX(\/|$)|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;

function readGameFields(body, { requireTitle }) {
    const data = {};
    const title = v.str(body.title, 'Title', { required: requireTitle, min: 1, max: 200, noAngle: true });
    if (title !== undefined) data.title = title;
    const shortDesc = v.str(body.shortDesc, 'Short description', { max: 500, multiline: true });
    if (shortDesc !== undefined) data.short_desc = shortDesc;
    const fullDesc = v.str(body.fullDesc, 'Description', { max: 10000, multiline: true });
    if (fullDesc !== undefined) data.full_desc = fullDesc;
    // The upload form sends this field as "gametype".
    const gameType = v.str(body.gameType !== undefined ? body.gameType : body.gametype, 'Game type', { max: 50, noAngle: true });
    if (gameType !== undefined) data.game_type = gameType;
    const tags = v.tags(body.tags);
    if (tags !== undefined) data.tags = JSON.stringify(tags);
    return data;
}

const isDownloadGame = (game) => typeof game.gameFile === 'string' && game.gameFile.startsWith('downloads/');

/** R2 prefix (for WebGL games) or key (for .exe games) that belongs to the game. */
function gameStorage(game) {
    if (typeof game.gameFile !== 'string') return null;
    const webgl = /^games\/([A-Za-z0-9_-]+)$/.exec(game.gameFile);
    if (webgl) return { prefix: `games/${webgl[1]}/` };
    const exe = /^downloads\/([A-Za-z0-9_-]+)\/game\.exe$/.exec(game.gameFile);
    if (exe) return { key: game.gameFile, prefix: `downloads/${exe[1]}/` };
    return null;
}

async function loadGame(env, gameId) {
    return gameFromRow(await env.DB.prepare('SELECT * FROM games WHERE id = ?').bind(gameId).first());
}

/** Loads the game and checks that the signed-in user may change it. */
async function loadOwnedGame(env, user, gameId) {
    const game = await loadGame(env, gameId);
    if (!game) throw new HttpError(404, 'Game not found');
    if (game.creatorId !== user.id && !isAdmin(user)) throw new HttpError(403, 'Only the creator of this game can change it');
    return game;
}

/** Removes a game's files and cover from R2. */
export async function deleteGameFiles(env, game) {
    if (SEED_GAME_IDS.includes(game.id)) return;
    const storage = gameStorage(game);
    if (storage) await deletePrefix(env, storage.prefix);
    await deleteKey(env, ownedKey(game.coverImage, ['covers']));
}

const escapeLike = (text) => text.replace(/[\\%_]/g, '\\$&');

// ── GET /games ───────────────────────────────────────────────────────────────
async function listGames({ env, url }) {
    const q = Object.fromEntries(url.searchParams);
    const search = v.str(q.search, 'Search', { max: 100 });
    const type = v.str(q.type, 'Type', { max: 50 });
    const creatorId = q.creatorId !== undefined ? v.id(q.creatorId, 'Creator ID') : undefined;
    const limit = v.int(q.limit, 'limit', { min: 1, max: 100 });
    const offset = v.int(q.offset, 'offset', { min: 0, max: 1000000, fallback: 0 });

    const where = ["status = 'ready'"];
    const values = [];
    if (search) {
        const term = `%${escapeLike(search)}%`;
        where.push("(title LIKE ? ESCAPE '\\' OR short_desc LIKE ? ESCAPE '\\')");
        values.push(term, term);
    }
    if (type) { where.push('lower(game_type) = lower(?)'); values.push(type); }
    if (creatorId) { where.push('creator_id = ?'); values.push(creatorId); }
    const clause = where.join(' AND ');

    const [rows, total] = await env.DB.batch([
        env.DB.prepare(`SELECT * FROM games WHERE ${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`).bind(...values, limit ?? -1, offset),
        env.DB.prepare(`SELECT COUNT(*) AS n FROM games WHERE ${clause}`).bind(...values),
    ]);
    return json(rows.results.map(gameFromRow), 200, { 'X-Total-Count': String(total.results[0].n) });
}

// ── GET /games/:gameId ───────────────────────────────────────────────────────
async function getGame({ env, params }) {
    const gameId = v.id(params.gameId, 'Game ID');
    const row = await env.DB.prepare(`SELECT g.*, ${CREATOR_COLUMNS} FROM games g LEFT JOIN users u ON u.id = g.creator_id WHERE g.id = ? AND g.status = 'ready'`)
        .bind(gameId).first();
    if (!row) throw new HttpError(404, 'Game not found');
    const game = gameFromRow(row);
    game.creator = row.c_id
        ? { id: row.c_id, username: row.c_username, fullName: row.c_full_name, profilePicture: row.c_profile_picture }
        : null;
    return json(game);
}

// ── POST /addGame (old single-request upload) ────────────────────────────────
function oldUpload() {
    throw new HttpError(410, 'This upload method is no longer supported. Reload the upload page and try again.');
}

// ── 1. POST /games/upload ────────────────────────────────────────────────────
// multipart/form-data: title, shortDesc, fullDesc, gametype, tags, kind ("webgl" | "exe"), coverImage
async function startUpload({ request, env, config }) {
    const user = await requireUser(request, env, config);
    await checkLimit(env.UPLOAD_LIMITER, `user:${user.id}`, config, UPLOAD_LIMIT);

    const { fields, files } = await readForm(request, config.uploads.maxImageBytes + 256 * 1024);
    const data = readGameFields(fields, { requireTitle: true });
    const kind = (fields.kind || 'webgl').toLowerCase();
    if (!['webgl', 'exe'].includes(kind)) throw new HttpError(400, 'kind must be "webgl" or "exe"');
    if (kind === 'exe' && !config.uploads.allowExe) {
        throw new HttpError(400, 'Windows .exe uploads are turned off on this server. Upload a WebGL build as a .zip file.');
    }
    if (!files.coverImage) throw new HttpError(400, 'Cover image is required');

    const id = crypto.randomUUID();
    const cover = await storeImage(env, config, files.coverImage, 'covers', 'Cover image');
    const stamp = now();
    try {
        await env.DB.prepare(
            `INSERT INTO games (id, title, short_desc, full_desc, game_type, tags, cover_image, game_file, creator_id, created_at, updated_at, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading')`,
        ).bind(
            id, data.title, data.short_desc || '', data.full_desc || '', data.game_type || (kind === 'exe' ? 'exe' : 'Other'),
            data.tags && data.tags !== '[]' ? data.tags : null, cover.storedPath,
            kind === 'exe' ? `downloads/${id}/game.exe` : `games/${id}`, user.id, stamp, stamp,
        ).run();
    } catch (err) {
        await deleteKey(env, cover.key);
        throw err;
    }

    return json({
        message: 'Upload started. Send the game files next.',
        game: await loadGame(env, id),
        limits: {
            maxFileBytes: config.uploads.maxFileBytes,
            maxGameBytes: config.uploads.maxGameBytes,
            maxFiles: config.uploads.maxGameFiles,
        },
    }, 201);
}

// ── 2. PUT /games/:gameId/files/<path> ───────────────────────────────────────
// The raw bytes of one file. Content-Length is required.
async function putFile({ request, env, config, params }) {
    const gameId = v.id(params.gameId, 'Game ID');
    const user = await requireUser(request, env, config);
    const game = await loadOwnedGame(env, user, gameId);
    if (game.status !== 'uploading') throw new HttpError(409, 'This game has already been published');

    const segments = safeSegments(params.path || '');
    if (!segments) throw new HttpError(400, 'File path is not valid');
    const relative = segments.join('/');
    if (JUNK.test(relative)) throw new HttpError(400, 'This file is not part of the game');

    let key;
    if (isDownloadGame(game)) {
        if (relative !== 'game.exe') throw new HttpError(400, 'A Windows game is a single file named game.exe');
        key = game.gameFile;
    } else {
        key = `games/${game.id}/${relative}`;
    }

    const length = Number(request.headers.get('Content-Length'));
    if (!Number.isInteger(length) || length < 0 || !request.headers.has('Content-Length')) {
        throw new HttpError(411, 'Content-Length is required');
    }
    if (length > config.uploads.maxFileBytes) {
        throw new HttpError(413, `"${relative}" is too large (${Math.ceil(length / 1048576)} MB). Each file can be at most ${Math.floor(config.uploads.maxFileBytes / 1048576)} MB.`);
    }

    // Reserve the space first, so many parallel requests cannot exceed the limits.
    const reserved = await env.DB.prepare(
        `UPDATE games SET upload_bytes = upload_bytes + ?1, upload_files = upload_files + 1
         WHERE id = ?2 AND status = 'uploading' AND upload_bytes + ?1 <= ?3 AND upload_files < ?4`,
    ).bind(length, game.id, config.uploads.maxGameBytes, config.uploads.maxGameFiles).run();
    if (!reserved.meta.changes) throw new HttpError(413, 'Game is too large (total size or number of files)');

    if (isDownloadGame(game)) {
        // Must be a Windows program ("MZ"); it is only ever offered as a download.
        const [head, rest] = request.body.tee();
        const reader = head.getReader();
        const { value } = await reader.read();
        reader.cancel().catch(() => {});
        if (!value || value[0] !== 0x4d || value[1] !== 0x5a) throw new HttpError(400, 'Game file is not a valid Windows program');
        await putStream(env, key, rest, length);
    } else {
        await putStream(env, key, request.body || new Uint8Array(0), length);
    }
    return json({ message: 'File stored', path: relative, bytes: length });
}

async function putStream(env, key, body, length) {
    if (length === 0) return env.FILES.put(key, new Uint8Array(0));
    // R2 needs to know the size of a stream in advance.
    const { readable, writable } = new FixedLengthStream(length);
    const pumping = body.pipeTo(writable);
    try {
        await Promise.all([env.FILES.put(key, readable), pumping]);
    } catch {
        throw new HttpError(400, 'The file was not received completely. Please try again.');
    }
}

// ── 3. POST /games/:gameId/upload/finish ─────────────────────────────────────
async function findEntry(env, prefix) {
    if (await env.FILES.head(`${prefix}index.html`)) return `${prefix}index.html`;
    // Older uploads kept the ZIP's root folder: index.html one folder down.
    const page = await env.FILES.list({ prefix, delimiter: '/', limit: 50 });
    for (const folder of page.delimitedPrefixes || []) {
        if (await env.FILES.head(`${folder}index.html`)) return `${folder}index.html`;
    }
    return null;
}

async function finishUpload({ request, env, config, params }) {
    const gameId = v.id(params.gameId, 'Game ID');
    const user = await requireUser(request, env, config);
    const game = await loadOwnedGame(env, user, gameId);
    if (game.status === 'ready') return json({ message: 'Game uploaded successfully', game });

    if (isDownloadGame(game)) {
        if (!(await env.FILES.head(game.gameFile))) throw new HttpError(400, 'The game file has not been uploaded yet');
    } else if (!(await findEntry(env, `games/${game.id}/`))) {
        throw new HttpError(400, 'ZIP must contain index.html at its top level (a WebGL build)');
    }

    await env.DB.prepare("UPDATE games SET status = 'ready', created_at = ?, updated_at = ? WHERE id = ?").bind(now(), now(), game.id).run();
    return json({ message: 'Game uploaded successfully', game: await loadGame(env, game.id) }, 201);
}

// ── PUT /games/:gameId ───────────────────────────────────────────────────────
// JSON, or multipart/form-data when replacing the cover image.
async function updateGame({ request, env, config, params }) {
    const gameId = v.id(params.gameId, 'Game ID');
    const user = await requireUser(request, env, config);
    await checkLimit(env.UPLOAD_LIMITER, `user:${user.id}`, config, UPLOAD_LIMIT);

    let body;
    let coverFile = null;
    if (isMultipart(request)) {
        const form = await readForm(request, config.uploads.maxImageBytes + 256 * 1024);
        body = form.fields;
        coverFile = form.files.coverImage || null;
    } else {
        body = v.object(await readJson(request));
    }

    const game = await loadOwnedGame(env, user, gameId);
    const data = readGameFields(body, { requireTitle: false });

    let newCover = null;
    if (coverFile) {
        newCover = await storeImage(env, config, coverFile, 'covers', 'Cover image');
        data.cover_image = newCover.storedPath;
    }
    const columns = Object.keys(data);
    if (columns.length === 0) throw new HttpError(400, 'Nothing to update');

    try {
        await env.DB.prepare(`UPDATE games SET ${columns.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
            .bind(...columns.map((c) => data[c]), now(), game.id).run();
    } catch (err) {
        if (newCover) await deleteKey(env, newCover.key);
        throw err;
    }
    if (newCover) await deleteKey(env, ownedKey(game.coverImage, ['covers']));
    return json({ message: 'Game updated', game: await loadGame(env, game.id) });
}

// ── DELETE /games/:gameId ────────────────────────────────────────────────────
async function deleteGame({ request, env, config, params }) {
    const gameId = v.id(params.gameId, 'Game ID');
    const user = await requireUser(request, env, config);
    const game = await loadOwnedGame(env, user, gameId);
    await env.DB.prepare('DELETE FROM games WHERE id = ?').bind(game.id).run();
    await deleteGameFiles(env, game);
    return json({ message: 'Game deleted' });
}

// ── GET /play/:gameId ────────────────────────────────────────────────────────
// Shown inside the game <iframe>. Redirects to the game's index.html so the
// build's relative paths (Build/*.wasm, TemplateData/...) resolve.
async function play({ env, params }) {
    let gameId;
    try {
        gameId = v.id(params.gameId, 'Game ID');
    } catch {
        return framePage(404, '<p>Game not found.</p>');
    }
    const game = await loadGame(env, gameId);
    if (!game || game.status !== 'ready') return framePage(404, '<p>Game not found.</p>');

    if (isDownloadGame(game)) {
        return framePage(200,
            `<p><strong>${escapeHtml(game.title)}</strong> is a Windows game.</p>`
            + `<a href="/download/${encodeURIComponent(game.id)}">Download for Windows</a>`
            + '<small>Only run programs from people you trust.</small>');
    }
    const storage = gameStorage(game);
    const entry = storage && (await findEntry(env, storage.prefix));
    if (!entry) return framePage(404, '<p>Game files not found. index.html is missing.</p>');

    const path = entry.split('/').map(encodeURIComponent).join('/');
    return new Response(null, { status: 302, headers: { Location: `/uploads/${path}`, 'Cache-Control': 'no-store' } });
}

// ── GET /download/:gameId ────────────────────────────────────────────────────
async function download({ env, params }) {
    const gameId = v.id(params.gameId, 'Game ID');
    const game = await loadGame(env, gameId);
    if (!game || game.status !== 'ready' || !isDownloadGame(game)) throw new HttpError(404, 'This game has no download');
    const object = await env.FILES.get(game.gameFile);
    if (!object) throw new HttpError(404, 'Download not found');

    const safeTitle = game.title.replace(/[^A-Za-z0-9 _.-]/g, '').trim().slice(0, 80) || 'game';
    return new Response(object.body, {
        headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename="${safeTitle}.exe"`,
            'Content-Length': String(object.size),
            'X-Content-Type-Options': 'nosniff',
        },
    });
}

// ── Scheduled clean-up ───────────────────────────────────────────────────────
export async function removeAbandonedUploads(env) {
    const cutoff = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { results } = await env.DB.prepare("SELECT * FROM games WHERE status = 'uploading' AND created_at < ? LIMIT 50").bind(cutoff).all();
    for (const row of results) {
        const game = gameFromRow(row);
        await env.DB.prepare("DELETE FROM games WHERE id = ? AND status = 'uploading'").bind(game.id).run();
        await deleteGameFiles(env, game);
    }
    return results.length;
}

export default [
    ['GET', '/games', listGames],
    ['GET', '/games/:gameId', getGame],
    ['POST', '/addGame', oldUpload],
    ['POST', '/games', oldUpload],
    ['POST', '/games/upload', startUpload],
    ['PUT', '/games/:gameId/files/*path', putFile],
    ['POST', '/games/:gameId/upload/finish', finishUpload],
    ['PUT', '/games/:gameId', updateGame],
    ['DELETE', '/games/:gameId', deleteGame],
    ['GET', '/play/:gameId', play],
    ['GET', '/download/:gameId', download],
];
