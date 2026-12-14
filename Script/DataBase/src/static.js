'use strict';

/**
 * Static file serving.
 *
 * Only three kinds of files are public:
 *   1. the frontend in WebPage/
 *   2. uploaded games in uploads/games/
 *   3. images in uploads/ (covers, avatars, demo thumbnails)
 * The repository root is NOT served: source code, docker-compose.yml and
 * anything else outside these folders stay private.
 */

const path = require('path');
const express = require('express');

const config = require('./config');
const { IMAGE_EXTENSIONS } = require('./services/files');
const storage = require('./services/storage');

const { paths } = config;

/**
 * With STORAGE_DRIVER=s3 the files live in a bucket. Requests for them are
 * answered with a redirect to the bucket's public URL, so the bytes never pass
 * through this server. Old links (/uploads/games/<id>/...) keep working.
 */
function redirectToBucket(prefix, { imagesOnly = false } = {}) {
    return (req, res, next) => {
        let decoded;
        try {
            decoded = decodeURIComponent(req.path);
        } catch {
            return next();
        }
        if (decoded === '/' || decoded.includes('\0') || decoded.split('/').includes('..')) return next();
        if (imagesOnly && !IMAGE_EXTENSIONS.has(path.extname(decoded).toLowerCase())) return next();
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.redirect(302, `${config.storage.publicUrl}/${prefix}${req.path}`);
    };
}

// ── 1. Uploaded games ────────────────────────────────────────────────────────

const GAME_SANDBOX_POLICY =
    'sandbox allow-scripts allow-pointer-lock allow-forms allow-modals allow-popups allow-downloads allow-orientation-lock allow-presentation';

function gameFileHeaders(res, filePath) {
    const name = filePath.toLowerCase();

    // Games are embedded in an <iframe> by the frontend, which may be on another origin.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    if (config.games.crossOriginIsolation) {
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    }

    if (config.games.sandbox) {
        // A sandboxed page has no origin of its own, so its requests for the game's
        // own files count as cross-origin and need this header.
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (/\.html?$/.test(name)) res.setHeader('Content-Security-Policy', GAME_SANDBOX_POLICY);
    }

    // Unity WebGL builds: pre-compressed files must be labelled so the browser
    // decompresses them.
    const compressed = /\.(gz|br)$/.exec(name);
    const base = compressed ? name.slice(0, -compressed[0].length) : name;
    if (compressed) res.setHeader('Content-Encoding', compressed[1] === 'gz' ? 'gzip' : 'br');

    if (base.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm');
    else if (base.endsWith('.js')) res.setHeader('Content-Type', 'application/javascript');
    else if (base.endsWith('.data')) res.setHeader('Content-Type', 'application/octet-stream');
    else if (base.endsWith('.json')) res.setHeader('Content-Type', 'application/json');
}

const gameFiles = storage.isRemote
    ? redirectToBucket('games')
    : express.static(paths.games, {
        dotfiles: 'ignore',
        setHeaders: gameFileHeaders,
    });

// ── 2. Uploaded images ───────────────────────────────────────────────────────

function userContentHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // If someone opens an uploaded file directly (an SVG can carry scripts),
    // the browser must treat it as inert.
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
}

function hasImageExtension(name) {
    return IMAGE_EXTENSIONS.has(path.extname(name).toLowerCase());
}

/** Serves a folder, but only files with an image extension. */
function imageFolder(dir) {
    const serve = express.static(dir, { index: false, dotfiles: 'ignore', setHeaders: userContentHeaders });
    return (req, res, next) => {
        let decoded;
        try {
            decoded = decodeURIComponent(req.path);
        } catch {
            return next();
        }
        if (!hasImageExtension(decoded)) return next();
        serve(req, res, next);
    };
}

/**
 * Images uploaded before covers/ and avatars/ existed sit directly in uploads/.
 * Only a plain image file name is accepted here, so nothing else in that folder
 * (temp files, downloads) can be reached through this route.
 */
function legacyUpload(req, res, next) {
    const name = req.params.file;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || !hasImageExtension(name)) return next();
    userContentHeaders(res);
    res.sendFile(name, { root: paths.uploads, dotfiles: 'deny' }, (err) => {
        if (!err || res.headersSent) return;
        // In s3 mode the old loose files were moved to the bucket under legacy/.
        if (storage.isRemote) return res.redirect(302, `${config.storage.publicUrl}/legacy/${encodeURIComponent(name)}`);
        next();
    });
}

function mountUserContent(app) {
    if (storage.isRemote) {
        app.use('/uploads/covers', redirectToBucket('covers', { imagesOnly: true }));
        app.use('/uploads/avatars', redirectToBucket('avatars', { imagesOnly: true }));
    } else {
        app.use('/uploads/covers', imageFolder(paths.covers));
        app.use('/uploads/avatars', imageFolder(paths.avatars));
    }
    // The bundled demo thumbnails ship with the project, so they are always served from here.
    app.use('/uploads/images', imageFolder(paths.images));
    app.get('/uploads/:file', legacyUpload);
}

// ── 3. Frontend ──────────────────────────────────────────────────────────────

function mountFrontend(app) {
    const web = express.static(paths.web, { index: false, dotfiles: 'ignore' });
    app.use(web);
    // Older links point at /WebPage/<page>.html.
    app.use('/WebPage', web);
    app.get('/', (req, res, next) => {
        res.sendFile('HomePage.html', { root: paths.web }, (err) => {
            if (err && !res.headersSent) next();
        });
    });
}

module.exports = { gameFiles, mountUserContent, mountFrontend };
