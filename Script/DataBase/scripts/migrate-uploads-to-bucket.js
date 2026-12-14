'use strict';

/**
 * Copies the files already in uploads/ to the bucket (STORAGE_DRIVER=s3).
 * Run it once when you switch from local storage to a bucket.
 *
 *   npm run migrate-uploads -- --dry-run     only list what would be copied
 *   npm run migrate-uploads                  copy it
 *
 * Safe to run again: a file that is already in the bucket with the same size is
 * skipped, so an interrupted run can simply be restarted. Nothing is deleted
 * from uploads/; remove the local copies yourself once the site works.
 *
 * What goes where (the keys match what the server reads and writes):
 *   uploads/games/…       → games/…
 *   uploads/covers/…      → covers/…
 *   uploads/avatars/…     → avatars/…
 *   uploads/downloads/…   → downloads/…
 *   uploads/<image file>  → legacy/<image file>   (old uploads from before covers/ existed)
 * uploads/images/ holds the demo thumbnails that ship with the project; the server
 * keeps serving those itself, so they are not copied.
 */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const config = require('../src/config');
const storage = require('../src/services/storage');
const { IMAGE_EXTENSIONS } = require('../src/services/files');

const dryRun = process.argv.includes('--dry-run');
const CONCURRENCY = 6;

async function walk(dir) {
    const found = [];
    let entries;
    try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
        return found; // folder does not exist
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) found.push(...(await walk(full)));
        else if (entry.isFile()) found.push(full);
    }
    return found;
}

async function collect() {
    const jobs = [];
    for (const dir of [config.paths.games, config.paths.covers, config.paths.avatars, config.paths.downloads]) {
        for (const file of await walk(dir)) jobs.push({ file, key: storage.keyOf(file) });
    }
    const loose = await fsp.readdir(config.paths.uploads, { withFileTypes: true });
    for (const entry of loose) {
        if (entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
            jobs.push({ file: path.join(config.paths.uploads, entry.name), key: `legacy/${entry.name}` });
        }
    }
    return jobs;
}

async function main() {
    if (!storage.isRemote) {
        console.error('STORAGE_DRIVER is not "s3". Set STORAGE_DRIVER=s3 and the S3_* / STORAGE_PUBLIC_URL variables first (see .env.example).');
        process.exit(1);
    }

    const jobs = await collect();
    console.log(`${jobs.length} file(s) found in uploads/. ${dryRun ? 'DRY RUN, nothing will be copied.' : 'Copying...'}`);

    const stats = { copied: 0, skipped: 0, failed: 0, bytes: 0 };
    let next = 0;

    async function worker() {
        while (next < jobs.length) {
            const job = jobs[next];
            next += 1;
            try {
                const localSize = (await fsp.stat(job.file)).size;
                const remoteSize = await storage.size(job.key);
                if (remoteSize === localSize) {
                    stats.skipped += 1;
                } else if (dryRun) {
                    stats.copied += 1;
                    stats.bytes += localSize;
                } else {
                    await storage.putFile(job.key, job.file);
                    stats.copied += 1;
                    stats.bytes += localSize;
                }
            } catch (err) {
                stats.failed += 1;
                console.error(`FAILED ${job.key}: ${err.message}`);
            }
            const done = stats.copied + stats.skipped + stats.failed;
            if (done % 100 === 0 || done === jobs.length) console.log(`  ${done}/${jobs.length}`);
        }
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));

    const mb = (stats.bytes / (1024 * 1024)).toFixed(1);
    console.log(`\n${dryRun ? 'Would copy' : 'Copied'}: ${stats.copied} (${mb} MB)   Already in bucket: ${stats.skipped}   Failed: ${stats.failed}`);
    process.exit(stats.failed > 0 ? 1 : 0);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
