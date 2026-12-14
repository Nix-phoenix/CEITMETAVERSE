'use strict';

const path = require('path');
const fsp = require('fs/promises');
const crypto = require('crypto');
const express = require('express');

const config = require('../config');
const prisma = require('../db');
const v = require('../utils/validate');
const { HttpError, asyncHandler } = require('../middleware/errors');
const { requireAuth, isAdmin } = require('../middleware/auth');
const { uploadLimiter } = require('../middleware/rateLimit');
const { gameUpload, singleImage, cleanupTempFiles } = require('../middleware/upload');
const { extractGameArchive } = require('../services/gameArchive');
const files = require('../services/files');
const storage = require('../services/storage');
const { SEED_GAME_IDS } = require('../../seed');

const router = express.Router();
const { paths, uploads } = config;

const CREATOR_SELECT = { id: true, username: true, fullName: true, profilePicture: true };

router.param('gameId', (req, res, next, value) => {
    try {
        v.id(value, 'Game ID');
        next();
    } catch (err) {
        next(err);
    }
});

/** Text fields shared by "create" and "update". Only provided fields are returned. */
function readGameFields(body, { requireTitle }) {
    const data = {};

    const title = v.str(body.title, 'Title', { required: requireTitle, min: 1, max: 200, noAngle: true });
    if (title !== undefined) data.title = title;

    const shortDesc = v.str(body.shortDesc, 'Short description', { max: 500, multiline: true });
    if (shortDesc !== undefined) data.shortDesc = shortDesc;

    const fullDesc = v.str(body.fullDesc, 'Description', { max: 10000, multiline: true });
    if (fullDesc !== undefined) data.fullDesc = fullDesc;

    // The upload form sends this field as "gametype".
    const gameType = v.str(body.gameType !== undefined ? body.gameType : body.gametype, 'Game type', { max: 50, noAngle: true });
    if (gameType !== undefined) data.gameType = gameType;

    const tags = v.tags(body.tags);
    if (tags !== undefined) data.tags = tags;

    return data;
}

/** Checks an uploaded cover and moves it into uploads/covers. Returns its absolute path. */
async function storeCover(file) {
    if (file.size > uploads.maxImageBytes) throw new HttpError(413, 'Cover image is too large');
    const extension = await files.sniffImage(file.path);
    if (!extension) throw new HttpError(400, 'Cover image must be a JPG, PNG, GIF or WebP image');
    const destination = path.join(paths.covers, `${files.randomName()}.${extension}`);
    await files.moveFile(file.path, destination);
    try {
        await storage.publishFile(destination); // no-op unless STORAGE_DRIVER=s3
    } catch (err) {
        await storage.discard(destination);
        throw err;
    }
    return destination;
}

/** Folder or file on disk that belongs to a game record, if the server owns it. */
function gameFileOnDisk(game) {
    if (!game.gameFile) return null;
    const absolute = files.resolveInside(paths.uploads, game.gameFile.replace(/\\/g, '/'));
    if (!absolute) return null;
    const owned = [paths.games, paths.downloads].some((dir) => files.isInside(dir, absolute) && absolute !== dir);
    return owned ? absolute : null;
}

const isDownloadGame = (game) => typeof game.gameFile === 'string' && game.gameFile.startsWith('downloads/');

// Case-insensitive filters become SQL ILIKE, where % and _ are wildcards.
// Escaping them makes the search match the text the visitor actually typed.
const escapeLike = (text) => text.replace(/[\\%_]/g, '\\$&');

// ── GET /games ───────────────────────────────────────────────────────────────
// Returns a plain array, newest first. Optional: ?search= &type= &creatorId= &limit= &offset=
router.get('/games', asyncHandler(async (req, res) => {
    const search = v.str(req.query.search, 'Search', { max: 100 });
    const type = v.str(req.query.type, 'Type', { max: 50 });
    const creatorId = req.query.creatorId !== undefined ? v.id(req.query.creatorId, 'Creator ID') : undefined;
    const limit = v.int(req.query.limit, 'limit', { min: 1, max: 100 });
    const offset = v.int(req.query.offset, 'offset', { min: 0, max: 1000000, fallback: 0 });

    const where = {};
    if (search) {
        const term = escapeLike(search);
        where.OR = [
            { title: { contains: term, mode: 'insensitive' } },
            { shortDesc: { contains: term, mode: 'insensitive' } },
        ];
    }
    if (type) where.gameType = { equals: escapeLike(type), mode: 'insensitive' };
    if (creatorId) where.creatorId = creatorId;

    const [games, total] = await Promise.all([
        prisma.game.findMany({ where, orderBy: { createdAt: 'desc' }, skip: offset, take: limit }),
        prisma.game.count({ where }),
    ]);

    res.setHeader('X-Total-Count', String(total));
    res.json(games);
}));

// ── GET /games/:gameId ───────────────────────────────────────────────────────
router.get('/games/:gameId', asyncHandler(async (req, res) => {
    const game = await prisma.game.findUnique({
        where: { id: req.params.gameId },
        include: { creator: { select: CREATOR_SELECT } },
    });
    if (!game) throw new HttpError(404, 'Game not found');
    res.json(game);
}));

// ── POST /addGame  (also POST /games) ────────────────────────────────────────
// multipart/form-data: title, shortDesc, fullDesc, gameType, tags, coverImage, gameFile
router.post(
    ['/addGame', '/games'],
    requireAuth,
    uploadLimiter,
    cleanupTempFiles,
    gameUpload,
    asyncHandler(async (req, res) => {
        const cover = req.files && req.files.coverImage ? req.files.coverImage[0] : null;
        const upload = req.files && req.files.gameFile ? req.files.gameFile[0] : null;

        const fields = readGameFields(v.object(req.body), { requireTitle: true });
        if (!upload) throw new HttpError(400, 'Game file is required');
        if (!cover) throw new HttpError(400, 'Cover image is required');

        const kind = await files.sniffGameFile(upload.path);
        const extension = path.extname(upload.originalname || '').toLowerCase();
        const id = crypto.randomUUID();
        const created = []; // { target, tree } entries, removed again if anything below fails

        try {
            let gameFile;
            if (kind === 'zip' && extension === '.zip') {
                // Each game gets its own folder named after its ID, so an upload can
                // never overwrite another game, whatever its title is.
                const destination = path.join(paths.games, id);
                created.push({ target: destination, tree: true });
                await extractGameArchive(upload.path, destination);
                await storage.publishTree(destination); // no-op unless STORAGE_DRIVER=s3
                gameFile = `games/${id}`;
            } else if (kind === 'exe' && extension === '.exe' && uploads.allowExe) {
                const destination = path.join(paths.downloads, id, 'game.exe');
                created.push({ target: path.dirname(destination), tree: true });
                await files.moveFile(upload.path, destination);
                await storage.publishFile(destination);
                gameFile = `downloads/${id}/game.exe`;
            } else {
                throw new HttpError(400, extension === '.exe'
                    ? 'Game file is not a valid Windows program'
                    : 'Game file is not a valid ZIP archive');
            }

            const coverPath = await storeCover(cover);
            created.push({ target: coverPath, tree: false });

            const game = await prisma.game.create({
                data: {
                    id,
                    title: fields.title,
                    shortDesc: fields.shortDesc || '',
                    fullDesc: fields.fullDesc || '',
                    gameType: fields.gameType || (gameFile.startsWith('downloads/') ? 'exe' : 'Other'),
                    tags: fields.tags && fields.tags.length ? fields.tags : undefined,
                    coverImage: files.toStoredPath(coverPath),
                    gameFile,
                    // Always the signed-in user. A creatorId sent by the client is ignored.
                    creatorId: req.user.id,
                },
            });

            res.status(201).json({ message: 'Game uploaded successfully', game });
        } catch (err) {
            await Promise.all(created.map(({ target, tree }) => storage.discard(target, { tree })));
            throw err;
        }
    }),
);

/** Loads the game and checks that the signed-in user may change it. */
async function loadOwnedGame(req) {
    const game = await prisma.game.findUnique({ where: { id: req.params.gameId } });
    if (!game) throw new HttpError(404, 'Game not found');
    if (game.creatorId !== req.user.id && !isAdmin(req.user)) {
        throw new HttpError(403, 'Only the creator of this game can change it');
    }
    return game;
}

// ── PUT /games/:gameId ───────────────────────────────────────────────────────
// JSON, or multipart/form-data when replacing the cover image.
router.put(
    '/games/:gameId',
    requireAuth,
    uploadLimiter,
    cleanupTempFiles,
    singleImage('coverImage'),
    asyncHandler(async (req, res) => {
        const game = await loadOwnedGame(req);
        const data = readGameFields(v.object(req.body), { requireTitle: false });

        let newCover = null;
        if (req.file) {
            newCover = await storeCover(req.file);
            data.coverImage = files.toStoredPath(newCover);
        }
        if (Object.keys(data).length === 0) throw new HttpError(400, 'Nothing to update');

        let updated;
        try {
            updated = await prisma.game.update({ where: { id: game.id }, data });
        } catch (err) {
            await storage.discard(newCover);
            throw err;
        }
        if (newCover) await storage.discard(files.ownedUploadPath(game.coverImage, [paths.covers]));

        res.json({ message: 'Game updated', game: updated });
    }),
);

// ── DELETE /games/:gameId ────────────────────────────────────────────────────
router.delete('/games/:gameId', requireAuth, asyncHandler(async (req, res) => {
    const game = await loadOwnedGame(req);
    await prisma.game.delete({ where: { id: game.id } });

    // The bundled demo games share files that ship with the project; keep those.
    if (!SEED_GAME_IDS.includes(game.id)) {
        const onDisk = gameFileOnDisk(game);
        await storage.discard(onDisk && isDownloadGame(game) ? path.dirname(onDisk) : onDisk, { tree: true });
        await storage.discard(files.ownedUploadPath(game.coverImage, [paths.covers]));
    }

    res.json({ message: 'Game deleted' });
}));

// ── GET /play/:gameId ────────────────────────────────────────────────────────
// Shown inside the game <iframe>. Redirects to the game's real static URL so the
// build's relative paths (Build/*.wasm, TemplateData/...) resolve.
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

function framePage(res, status, bodyHtml) {
    res.removeHeader('X-Frame-Options'); // the frontend embeds this from another origin
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.status(status).type('html').send(
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
        + '<style>body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;'
        + 'gap:16px;background:#1c1c1e;color:#f5f5f7;font:15px system-ui,sans-serif;text-align:center;padding:16px;box-sizing:border-box}'
        + 'a{background:#0071e3;color:#fff;text-decoration:none;padding:10px 22px;border-radius:999px;font-weight:600}'
        + 'small{color:#86868b}</style></head><body>'
        + bodyHtml + '</body></html>',
    );
}

/** Key of the game's index.html in the bucket: at the top, or one folder down. */
async function findRemoteEntry(gameKey) {
    if (!gameKey) return null;
    if (await storage.exists(`${gameKey}/index.html`)) return `${gameKey}/index.html`;
    for (const folder of await storage.listFolders(`${gameKey}/`)) {
        if (await storage.exists(`${gameKey}/${folder}/index.html`)) return `${gameKey}/${folder}/index.html`;
    }
    return null;
}

router.get('/play/:gameId', asyncHandler(async (req, res) => {
    const game = await prisma.game.findUnique({ where: { id: req.params.gameId } });
    if (!game) return framePage(res, 404, '<p>Game not found.</p>');

    if (isDownloadGame(game)) {
        return framePage(res, 200,
            `<p><strong>${escapeHtml(game.title)}</strong> is a Windows game.</p>`
            + `<a href="/download/${encodeURIComponent(game.id)}">Download for Windows</a>`
            + '<small>Only run programs from people you trust.</small>');
    }

    const baseDir = gameFileOnDisk(game);
    if (!baseDir || !files.isInside(paths.games, baseDir)) {
        return framePage(res, 404, '<p>Game files not found.</p>');
    }

    if (storage.isRemote) {
        const entryKey = await findRemoteEntry(storage.keyOf(baseDir));
        if (!entryKey) return framePage(res, 404, '<p>Game files not found. index.html is missing.</p>');
        res.removeHeader('X-Frame-Options');
        return res.redirect(302, storage.publicUrl(entryKey));
    }

    // index.html at the top, or one folder down (older uploads kept the ZIP's root folder).
    const relative = path.relative(paths.uploads, baseDir).split(path.sep);
    let entry = null;
    if (await files.exists(path.join(baseDir, 'index.html'))) {
        entry = [...relative, 'index.html'];
    } else {
        const children = await fsp.readdir(baseDir, { withFileTypes: true }).catch(() => []);
        for (const child of children) {
            if (child.isDirectory() && (await files.exists(path.join(baseDir, child.name, 'index.html')))) {
                entry = [...relative, child.name, 'index.html'];
                break;
            }
        }
    }
    if (!entry) return framePage(res, 404, '<p>Game files not found. index.html is missing.</p>');

    res.removeHeader('X-Frame-Options');
    res.redirect(302, `/uploads/${entry.map(encodeURIComponent).join('/')}`);
}));

// ── GET /download/:gameId ────────────────────────────────────────────────────
// Windows games are always sent as a download, never opened in the browser.
router.get('/download/:gameId', asyncHandler(async (req, res) => {
    const game = await prisma.game.findUnique({ where: { id: req.params.gameId } });
    if (!game || !isDownloadGame(game)) throw new HttpError(404, 'This game has no download');

    const file = gameFileOnDisk(game);
    if (!file || !files.isInside(paths.downloads, file)) throw new HttpError(404, 'Download not found');

    const safeTitle = game.title.replace(/[^A-Za-z0-9 _.-]/g, '').trim().slice(0, 80) || 'game';

    if (storage.isRemote) {
        const key = storage.keyOf(file);
        if (!key || !(await storage.exists(key))) throw new HttpError(404, 'Download not found');
        const { stream, size } = await storage.openStream(key);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${safeTitle}.exe"`);
        if (size !== undefined) res.setHeader('Content-Length', String(size));
        return stream.pipe(res);
    }

    if (!(await files.exists(file))) throw new HttpError(404, 'Download not found');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.download(file, `${safeTitle}.exe`);
}));

module.exports = router;
