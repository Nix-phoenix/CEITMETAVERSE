'use strict';

/**
 * Where uploaded files finally live.
 *
 *   STORAGE_DRIVER=local (default)  files stay in uploads/ on this machine and the
 *                                   server serves them itself. Nothing here does anything.
 *   STORAGE_DRIVER=s3               files are copied to an S3-compatible bucket
 *                                   (Cloudflare R2, AWS S3, MinIO ...) and the local copy
 *                                   is deleted. The server then sends visitors to the
 *                                   bucket's public URL instead of serving the file.
 *
 * Routes always write to the local uploads/ folder first, exactly as before. In
 * s3 mode they then call publishFile / publishTree, and discard when removing.
 * Because of that, the local folder only ever holds temporary files in s3 mode, so
 * the server can run on a host with no persistent disk.
 *
 * Object keys are paths relative to uploads/, e.g. "games/<id>/index.html",
 * "covers/<name>.jpg". These are the same strings the database already stores
 * (minus the leading "uploads/" for covers), so no database change is needed.
 */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const config = require('../config');
const { removeQuietly } = require('./files');

const { paths, storage: settings } = config;

const isRemote = settings.driver === 's3';

const CACHE_CONTROL = 'public, max-age=31536000, immutable'; // names contain a random ID, so they never change
const UPLOAD_CONCURRENCY = 8;

// ── S3 client (loaded only in s3 mode) ───────────────────────────────────────

let sdk = null;
let client = null;

function s3() {
    if (client) return client;
    sdk = require('@aws-sdk/client-s3');
    client = new sdk.S3Client({
        region: settings.region,
        endpoint: settings.endpoint,
        forcePathStyle: settings.forcePathStyle,
        credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
        // R2 and most S3 look-alikes reject the extra checksum headers newer SDKs add by default.
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
    });
    return client;
}

// ── Keys and headers ─────────────────────────────────────────────────────────

/** "…/uploads/games/abc/index.html" → "games/abc/index.html". Null if outside uploads/. */
function keyOf(absolutePath) {
    if (!absolutePath) return null;
    const relative = path.relative(paths.uploads, absolutePath);
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return null;
    return relative.split(path.sep).join('/');
}

function objectHeaders(key) {
    const mime = require('mime-types');
    const name = key.toLowerCase();
    // Unity WebGL builds ship pre-compressed files (Build/x.wasm.br). The bucket must
    // say so, or the browser receives compressed bytes it does not know how to read.
    const compressed = /\.(gz|br)$/.exec(name);
    const base = compressed ? name.slice(0, -compressed[0].length) : name;

    const headers = {
        ContentType: mime.contentType(path.posix.basename(base)) || 'application/octet-stream',
        CacheControl: CACHE_CONTROL,
    };
    if (compressed) headers.ContentEncoding = compressed[1] === 'gz' ? 'gzip' : 'br';
    return headers;
}

/** Public URL of an object, with every path segment encoded. */
function publicUrl(key) {
    return `${settings.publicUrl}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

// ── Writing ──────────────────────────────────────────────────────────────────

async function putFile(key, absolutePath) {
    const { Upload } = require('@aws-sdk/lib-storage');
    const upload = new Upload({
        client: s3(),
        params: { Bucket: settings.bucket, Key: key, Body: fs.createReadStream(absolutePath), ...objectHeaders(key) },
        queueSize: 4,
        partSize: 16 * 1024 * 1024,
    });
    await upload.done();
}

async function listLocalFiles(dir) {
    const found = [];
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) found.push(...(await listLocalFiles(full)));
        else if (entry.isFile()) found.push(full);
    }
    return found;
}

async function runPool(items, worker) {
    let next = 0;
    let failure = null;
    const runners = Array.from({ length: Math.min(UPLOAD_CONCURRENCY, items.length) }, async () => {
        while (!failure && next < items.length) {
            const item = items[next];
            next += 1;
            try {
                await worker(item);
            } catch (err) {
                failure = failure || err;
            }
        }
    });
    await Promise.all(runners);
    if (failure) throw failure;
}

/** Uploads one local file (it must be inside uploads/), then deletes the local copy. */
async function publishFile(absolutePath) {
    if (!isRemote) return;
    const key = keyOf(absolutePath);
    if (!key) throw new Error(`Refusing to publish a file outside uploads/: ${absolutePath}`);
    await putFile(key, absolutePath);
    await removeQuietly(absolutePath);
}

/** Uploads a whole local folder (it must be inside uploads/), then deletes the local copy. */
async function publishTree(absoluteDir) {
    if (!isRemote) return;
    const prefix = keyOf(absoluteDir);
    if (!prefix) throw new Error(`Refusing to publish a folder outside uploads/: ${absoluteDir}`);
    const localFiles = await listLocalFiles(absoluteDir);
    await runPool(localFiles, (file) => putFile(keyOf(file), file));
    await removeQuietly(absoluteDir);
}

// ── Reading ──────────────────────────────────────────────────────────────────

/** Size in bytes of an object, or null when it does not exist. */
async function size(key) {
    try {
        const head = await s3().send(new sdk.HeadObjectCommand({ Bucket: settings.bucket, Key: key }));
        return head.ContentLength;
    } catch (err) {
        if (err.name === 'NotFound' || err.name === 'NoSuchKey' || (err.$metadata && err.$metadata.httpStatusCode === 404)) return null;
        throw err;
    }
}

async function exists(key) {
    return (await size(key)) !== null;
}

/** Names of the folders directly under prefix ("games/abc/" → ["Build", "TemplateData"]). */
async function listFolders(prefix) {
    const folders = [];
    let token;
    do {
        const page = await s3().send(new sdk.ListObjectsV2Command({
            Bucket: settings.bucket, Prefix: prefix, Delimiter: '/', ContinuationToken: token,
        }));
        for (const common of page.CommonPrefixes || []) folders.push(common.Prefix.slice(prefix.length).replace(/\/$/, ''));
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return folders;
}

async function openStream(key) {
    const result = await s3().send(new sdk.GetObjectCommand({ Bucket: settings.bucket, Key: key }));
    return { stream: result.Body, size: result.ContentLength };
}

// ── Deleting ─────────────────────────────────────────────────────────────────

async function deleteTree(prefix) {
    let token;
    do {
        const page = await s3().send(new sdk.ListObjectsV2Command({
            Bucket: settings.bucket, Prefix: prefix, ContinuationToken: token,
        }));
        const keys = (page.Contents || []).map((item) => item.Key);
        if (keys.length > 0) {
            try {
                await s3().send(new sdk.DeleteObjectsCommand({
                    Bucket: settings.bucket,
                    Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
                }));
            } catch {
                // Some S3 look-alikes do not support batch delete.
                await runPool(keys, (Key) => s3().send(new sdk.DeleteObjectCommand({ Bucket: settings.bucket, Key })));
            }
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
}

/**
 * Removes an upload: the local copy and, in s3 mode, the bucket copy. Never throws,
 * a leftover file must not turn a successful request into an error.
 * tree=true removes a whole folder (a game), otherwise a single file.
 */
async function discard(absolutePath, { tree = false } = {}) {
    if (!absolutePath) return;
    await removeQuietly(absolutePath);
    if (!isRemote) return;
    const key = keyOf(absolutePath);
    if (!key) return;
    try {
        if (tree) await deleteTree(`${key}/`);
        else await s3().send(new sdk.DeleteObjectCommand({ Bucket: settings.bucket, Key: key }));
    } catch (err) {
        console.warn(`[storage] could not remove ${key}: ${err.message}`);
    }
}

module.exports = {
    isRemote,
    keyOf,
    publicUrl,
    objectHeaders,
    putFile,
    size,
    publishFile,
    publishTree,
    exists,
    listFolders,
    openStream,
    deleteTree,
    discard,
};
