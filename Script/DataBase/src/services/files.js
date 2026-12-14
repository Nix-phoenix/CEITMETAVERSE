'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

const { paths } = config;

/** Extensions the server is willing to show in the browser as images. */
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg']);

function ensureUploadDirs() {
    for (const dir of [paths.uploads, paths.games, paths.covers, paths.avatars, paths.downloads, paths.tmp]) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

/** Uploads that were interrupted (crash, restart) leave files behind in the temp folder. */
async function clearTempDir() {
    try {
        const entries = await fsp.readdir(paths.tmp);
        await Promise.all(entries.map((name) => fsp.rm(path.join(paths.tmp, name), { recursive: true, force: true })));
    } catch { /* nothing to clean */ }
}

const randomName = () => crypto.randomBytes(16).toString('hex');

/** True when target is base itself or somewhere beneath it. */
function isInside(base, target) {
    const relative = path.relative(path.resolve(base), path.resolve(target));
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** Resolves a relative path under base. Returns null if it would escape base. */
function resolveInside(base, relative) {
    if (typeof relative !== 'string' || relative.includes('\0')) return null;
    const target = path.resolve(base, relative);
    return isInside(base, target) && target !== path.resolve(base) ? target : null;
}

async function readHead(filePath, length) {
    const handle = await fsp.open(filePath, 'r');
    try {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, 0);
        return buffer.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
}

/**
 * Identifies an image from its first bytes rather than from its name, so a file
 * called "photo.png" that is really HTML is rejected. Returns the extension to
 * store it under, or null.
 */
async function sniffImage(filePath) {
    const head = await readHead(filePath, 12);
    if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
    if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (head.length >= 6 && ['GIF87a', 'GIF89a'].includes(head.subarray(0, 6).toString('latin1'))) return 'gif';
    if (head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
    return null;
}

/** 'zip', 'exe' or null, from the first bytes of the file. */
async function sniffGameFile(filePath) {
    const head = await readHead(filePath, 4);
    if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) return 'zip';
    if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) return 'exe';
    return null;
}

/**
 * fs.rename, retried a few times. On Windows a virus scanner or indexer can hold
 * freshly written files open for a moment, which makes rename fail with EPERM.
 */
async function renameWithRetry(source, destination) {
    for (let attempt = 0; ; attempt += 1) {
        try {
            return await fsp.rename(source, destination);
        } catch (err) {
            const temporary = ['EPERM', 'EBUSY', 'EACCES'].includes(err.code);
            if (!temporary || attempt >= 5) throw err;
            await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
        }
    }
}

async function moveFile(source, destination) {
    await fsp.mkdir(path.dirname(destination), { recursive: true });
    try {
        await renameWithRetry(source, destination);
    } catch (err) {
        if (err.code !== 'EXDEV') throw err;
        await fsp.copyFile(source, destination);
        await fsp.rm(source, { force: true });
    }
}

async function removeQuietly(target) {
    if (!target) return;
    try {
        await fsp.rm(target, { recursive: true, force: true });
    } catch (err) {
        console.warn(`[files] could not remove ${target}: ${err.message}`);
    }
}

async function exists(target) {
    try {
        await fsp.access(target);
        return true;
    } catch {
        return false;
    }
}

/** "uploads/covers/abc.jpg" → path relative to the repo root, as stored in the database. */
function toStoredPath(absolutePath) {
    return path.relative(paths.root, absolutePath).split(path.sep).join('/');
}

/**
 * Absolute path of a stored upload, but only if it lives in one of the folders
 * the server writes to. Anything else (URLs, seeded demo assets) returns null.
 */
function ownedUploadPath(storedPath, allowedDirs) {
    if (typeof storedPath !== 'string' || /^[a-z][a-z0-9+.-]*:/i.test(storedPath)) return null;
    const absolute = resolveInside(paths.root, storedPath.replace(/\\/g, '/'));
    if (!absolute) return null;
    return allowedDirs.some((dir) => isInside(dir, absolute) && absolute !== path.resolve(dir)) ? absolute : null;
}

module.exports = {
    IMAGE_EXTENSIONS,
    ensureUploadDirs,
    clearTempDir,
    randomName,
    isInside,
    resolveInside,
    sniffImage,
    sniffGameFile,
    moveFile,
    renameWithRetry,
    removeQuietly,
    exists,
    toStoredPath,
    ownedUploadPath,
};
