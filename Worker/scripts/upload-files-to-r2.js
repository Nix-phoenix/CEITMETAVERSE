// Copies the files in uploads/ (games, covers, avatars, demo images) into R2.
//
//   npm run upload-files                 to Cloudflare
//   npm run upload-files -- --local      to the local R2 used by "npm run dev"
//   npm run upload-files -- --dry-run    only list what would be copied
//
// Nothing is deleted. Re-running copies everything again (it is safe, only slower).
import fs from 'node:fs';
import path from 'node:path';
import { wrangler, fail, step, REPO_DIR } from './lib.js';

const args = process.argv.slice(2);
const local = args.includes('--local');
const dryRun = args.includes('--dry-run');
const BUCKET = 'ceit-files';
const UPLOADS = path.join(REPO_DIR, 'uploads');
const IMAGE = /\.(jpe?g|png|gif|webp|svg)$/i;
const MAX_BYTES = 300 * 1024 * 1024; // wrangler's limit for one object

function walk(dir) {
    if (!fs.existsSync(dir)) return [];
    const found = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) found.push(...walk(full));
        else if (entry.isFile()) found.push(full);
    }
    return found;
}

const toKey = (file) => path.relative(UPLOADS, file).split(path.sep).join('/');

function collect() {
    const jobs = [];
    for (const folder of ['games', 'covers', 'avatars', 'images', 'downloads']) {
        for (const file of walk(path.join(UPLOADS, folder))) {
            if (/(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(file)) continue;
            jobs.push({ file, key: toKey(file) });
        }
    }
    // Very old uploads sat directly in uploads/.
    if (fs.existsSync(UPLOADS)) {
        for (const entry of fs.readdirSync(UPLOADS, { withFileTypes: true })) {
            if (entry.isFile() && IMAGE.test(entry.name)) jobs.push({ file: path.join(UPLOADS, entry.name), key: `legacy/${entry.name}` });
        }
    }
    return jobs;
}

async function main() {
    const jobs = collect();
    const bytes = jobs.reduce((sum, job) => sum + fs.statSync(job.file).size, 0);
    step(`${jobs.length} file(s), ${(bytes / 1048576).toFixed(1)} MB → R2 bucket "${BUCKET}" (${local ? 'local' : 'Cloudflare'})`);
    if (dryRun) {
        for (const job of jobs) console.log(`   ${job.key}`);
        return;
    }

    let next = 0;
    let done = 0;
    const failed = [];
    async function worker() {
        while (next < jobs.length) {
            const job = jobs[next++];
            if (fs.statSync(job.file).size > MAX_BYTES) {
                failed.push(`${job.key} (larger than 300 MB, upload it from the Cloudflare dashboard)`);
                continue;
            }
            const result = await wrangler(['r2', 'object', 'put', `${BUCKET}/${job.key}`, '--file', job.file, local ? '--local' : '--remote', '--force']);
            done += 1;
            if (result.code !== 0) failed.push(`${job.key}: ${(result.stderr || result.stdout).trim().split('\n').slice(-3).join(' ')}`);
            console.log(`   [${done}/${jobs.length}] ${result.code === 0 ? 'ok  ' : 'FAIL'} ${job.key}`);
        }
    }
    await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker));

    if (failed.length) {
        console.log('\nThese files were not copied:\n  ' + failed.join('\n  '));
        fail(`${failed.length} file(s) failed. Run the command again to retry.`);
    }
    console.log(`\n✅ ${jobs.length} file(s) copied. The originals in uploads/ were not changed.`);
}

main().catch((err) => fail(err.stack || err.message));
