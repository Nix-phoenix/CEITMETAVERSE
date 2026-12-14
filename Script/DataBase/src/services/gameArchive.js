'use strict';

/**
 * Safe extraction of an uploaded WebGL game (.zip).
 *
 * A ZIP from an untrusted user can try to:
 *   - write outside its folder ("../../sever.js", absolute paths, drive letters)
 *   - fill the disk (a small file that expands to many gigabytes, or millions of entries)
 * Every entry is checked before it is written, and the bytes actually written
 * are counted, because the sizes declared inside a ZIP can be forged.
 *
 * Files are extracted into a private staging folder and only moved into
 * uploads/games once the whole archive has passed, so a rejected upload never
 * becomes reachable from the web.
 */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const unzipper = require('unzipper');

const config = require('../config');
const { HttpError } = require('../middleware/errors');
const { isInside, removeQuietly, exists, randomName, renameWithRetry } = require('./files');

// Finder / Explorer leftovers that are not part of the game.
const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;

/** Returns path segments for an entry, or null if the entry must be rejected. */
function safeSegments(entryPath) {
    if (typeof entryPath !== 'string' || entryPath.length === 0 || entryPath.length > 1024) return null;

    const normalized = entryPath.replace(/\\/g, '/');
    if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null;

    const segments = normalized.split('/').filter((part) => part !== '' && part !== '.');
    for (const part of segments) {
        if (part === '..') return null;
        // Control characters, and ":" which addresses NTFS alternate data streams.
        if (/[\u0000-\u001f:]/.test(part)) return null;
    }
    return segments;
}

function byteLimiter(state, maxBytes) {
    return new Transform({
        transform(chunk, _encoding, callback) {
            state.written += chunk.length;
            if (state.written > maxBytes) {
                callback(new HttpError(413, 'Game is too large after extraction'));
            } else {
                callback(null, chunk);
            }
        },
    });
}

/**
 * Extracts zipPath into destDir (which must not exist yet).
 * Throws HttpError(4xx) when the archive is invalid, unsafe or too large.
 */
async function extractGameArchive(zipPath, destDir) {
    const { maxZipEntries, maxExtractedBytes } = config.uploads;

    let directory;
    try {
        directory = await unzipper.Open.file(zipPath);
    } catch {
        throw new HttpError(400, 'Game file is not a valid ZIP archive');
    }

    const entries = directory.files.filter((entry) => !JUNK.test(String(entry.path).replace(/\\/g, '/')));
    if (entries.length === 0) throw new HttpError(400, 'ZIP archive is empty');
    if (entries.length > maxZipEntries) throw new HttpError(400, 'ZIP archive contains too many files');

    const declaredBytes = entries.reduce((sum, entry) => sum + (Number(entry.uncompressedSize) || 0), 0);
    if (declaredBytes > maxExtractedBytes) throw new HttpError(413, 'Game is too large after extraction');

    const staging = path.join(config.paths.tmp, `extract-${randomName()}`);
    await fsp.mkdir(staging, { recursive: true });
    const state = { written: 0 };

    try {
        for (const entry of entries) {
            const segments = safeSegments(entry.path);
            if (!segments) throw new HttpError(400, 'ZIP archive contains an unsafe file path');
            if (segments.length === 0) continue;

            const target = path.join(staging, ...segments);
            if (!isInside(staging, target)) throw new HttpError(400, 'ZIP archive contains an unsafe file path');

            const isDirectory = entry.type === 'Directory' || /[\\/]$/.test(entry.path);
            if (isDirectory) {
                await fsp.mkdir(target, { recursive: true });
                continue;
            }

            await fsp.mkdir(path.dirname(target), { recursive: true });
            try {
                // "wx" refuses to overwrite: two entries with the same name are an error.
                await pipeline(entry.stream(), byteLimiter(state, maxExtractedBytes), fs.createWriteStream(target, { flags: 'wx' }));
            } catch (err) {
                if (err instanceof HttpError) throw err;
                if (err.code === 'EEXIST') throw new HttpError(400, 'ZIP archive contains duplicate file names');
                if (err.code === 'ENOSPC') throw err;
                throw new HttpError(400, 'ZIP archive could not be read (it may be damaged or password protected)');
            }
        }

        // The game must start from index.html, either at the top of the ZIP or inside
        // a single top-level folder (what you get when you zip the build folder itself).
        let gameRoot = staging;
        if (!(await exists(path.join(staging, 'index.html')))) {
            const top = await fsp.readdir(staging, { withFileTypes: true });
            const onlyFolder = top.length === 1 && top[0].isDirectory() ? path.join(staging, top[0].name) : null;
            if (onlyFolder && (await exists(path.join(onlyFolder, 'index.html')))) {
                gameRoot = onlyFolder;
            } else {
                throw new HttpError(400, 'ZIP must contain index.html at its top level (a WebGL build)');
            }
        }

        await fsp.mkdir(path.dirname(destDir), { recursive: true });
        await renameWithRetry(gameRoot, destDir);
    } finally {
        await removeQuietly(staging);
    }
}

module.exports = { extractGameArchive, safeSegments };
