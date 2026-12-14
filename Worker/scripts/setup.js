// One-command deploy to Cloudflare:  npm run setup
//
// 1. checks you are signed in to Cloudflare (npx wrangler login)
// 2. creates the D1 database "ceit-db" and the R2 bucket "ceit-files" if missing
// 3. creates the tables (migrations/)
// 4. deploys the Worker with a JWT_SECRET
// 5. writes the Worker's address into WebPage/env.js
//
// Safe to run again: existing database, bucket and secret are reused.
// Options:  --pages https://your-site.pages.dev   only that site may call the API
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { wrangler, fail, step, WORKER_DIR, REPO_DIR } from './lib.js';

const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i === -1 ? null : args[i + 1]; };
const CONFIG = path.join(WORKER_DIR, 'wrangler.jsonc');
const SECRET_FILE = path.join(WORKER_DIR, '.jwt-secret');

function readConfig() {
    return fs.readFileSync(CONFIG, 'utf8');
}

function writeConfig(text) {
    fs.writeFileSync(CONFIG, text, 'utf8');
}

async function checkLogin() {
    step('Checking your Cloudflare sign-in');
    const result = await wrangler(['whoami', '--json']);
    if (result.code !== 0) fail('Not signed in. Run:  npx wrangler login   (a browser window opens), then run  npm run setup  again.');
    try {
        const who = JSON.parse(result.stdout);
        console.log(`   signed in as ${who.email || 'your account'}`);
    } catch { /* older output format */ }
}

async function ensureDatabase() {
    step('D1 database "ceit-db"');
    let list = await wrangler(['d1', 'list', '--json']);
    let found = list.code === 0 ? JSON.parse(list.stdout).find((db) => db.name === 'ceit-db') : null;
    if (!found) {
        const created = await wrangler(['d1', 'create', 'ceit-db', '--location', 'apac'], { echo: true });
        if (created.code !== 0) fail('Could not create the D1 database (see above).');
        list = await wrangler(['d1', 'list', '--json']);
        found = JSON.parse(list.stdout).find((db) => db.name === 'ceit-db');
    } else {
        console.log('   already exists');
    }
    if (!found || !found.uuid) fail('Could not find the id of the D1 database.');
    const text = readConfig();
    const updated = text.replace(/("database_id"\s*:\s*")[^"]*(")/, `$1${found.uuid}$2`);
    if (updated !== text) writeConfig(updated);
    console.log(`   id ${found.uuid}`);
}

async function ensureBucket() {
    step('R2 bucket "ceit-files"');
    const result = await wrangler(['r2', 'bucket', 'create', 'ceit-files']);
    const output = `${result.stdout}\n${result.stderr}`;
    if (result.code === 0) return console.log('   created');
    if (/already exists|already own/i.test(output)) return console.log('   already exists');
    if (/enable R2|R2 is not enabled|10042|purchase/i.test(output)) {
        fail('R2 is not turned on for this account yet. Open https://dash.cloudflare.com → R2 Object Storage → "Purchase R2 Plan" / "Enable R2" (the free allowance needs a card on file), then run  npm run setup  again.');
    }
    fail(`Could not create the R2 bucket:\n${output.trim().slice(-800)}`);
}

async function migrate() {
    step('Creating tables');
    const result = await wrangler(['d1', 'migrations', 'apply', 'ceit-db', '--remote', '--force'], { echo: true });
    if (result.code !== 0) fail('Could not create the tables (see above).');
}

function jwtSecret() {
    if (fs.existsSync(SECRET_FILE)) return fs.readFileSync(SECRET_FILE, 'utf8').trim();
    // Reuse the old server's secret if there is a good one, so people stay signed in.
    let secret = null;
    for (const file of [path.join(REPO_DIR, '.env'), path.join(REPO_DIR, 'Script', 'DataBase', '.env')]) {
        if (!fs.existsSync(file)) continue;
        const match = /^\s*JWT_SECRET\s*=\s*"?([^"\r\n]+)"?\s*$/m.exec(fs.readFileSync(file, 'utf8'));
        if (match && match[1].trim().length >= 32) { secret = match[1].trim(); break; }
    }
    secret = secret || crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(SECRET_FILE, secret, { encoding: 'utf8', mode: 0o600 });
    return secret;
}

/** Copies GOOGLE_CLIENT_ID and ALLOWED_ORIGIN from the old server's .env when wrangler.jsonc has none. */
function importOldSettings() {
    const file = path.join(REPO_DIR, '.env');
    if (!fs.existsSync(file)) return;
    const env = fs.readFileSync(file, 'utf8');
    let text = readConfig();
    for (const name of ['GOOGLE_CLIENT_ID', 'ALLOWED_ORIGIN']) {
        const line = env.split(/\r?\n/).find((l) => l.trim().startsWith(`${name}=`));
        const value = line ? line.trim().slice(name.length + 1).replace(/^"|"$/g, '').trim() : '';
        if (!value) continue;
        const current = (new RegExp(`"${name}"\\s*:\\s*"([^"]*)"`).exec(text) || [])[1];
        if (name === 'GOOGLE_CLIENT_ID' && current) continue;
        if (name === 'ALLOWED_ORIGIN' && current && current !== 'https://*.pages.dev') continue;
        text = text.replace(new RegExp(`("${name}"\\s*:\\s*")[^"]*(")`), (_, a, b) => `${a}${value}${b}`);
        console.log(`   ${name} copied from .env`);
    }
    writeConfig(text);
}

function setAllowedOrigin() {
    importOldSettings();
    const pages = option('--pages');
    if (!pages) return;
    if (!/^https:\/\/[a-z0-9.*-]+$/i.test(pages.replace(/\/+$/, ''))) fail('--pages must look like https://your-site.pages.dev');
    const text = readConfig();
    writeConfig(text.replace(/("ALLOWED_ORIGIN"\s*:\s*")[^"]*(")/, `$1${pages.replace(/\/+$/, '')}$2`));
    console.log(`   only ${pages} may call the API`);
}

async function deploy() {
    step('Deploying the Worker');
    setAllowedOrigin();
    const secretsPath = path.join(WORKER_DIR, '.secrets.tmp.json');
    fs.writeFileSync(secretsPath, JSON.stringify({ JWT_SECRET: jwtSecret() }), { mode: 0o600 });
    let result;
    try {
        result = await wrangler(['deploy', '--secrets-file', secretsPath], { echo: true, input: undefined });
    } finally {
        fs.rmSync(secretsPath, { force: true });
    }
    if (result.code !== 0) fail('Deploy failed (see above).');
    const url = (/https:\/\/[a-z0-9.-]+\.workers\.dev/i.exec(result.stdout) || [])[0];
    return url;
}

function updateFrontend(url) {
    step('Pointing the website at the new API');
    const envJs = path.join(REPO_DIR, 'WebPage', 'env.js');
    if (!url) {
        console.log('   Could not read the Worker address from the output. Put it in WebPage/env.js (DEPLOYED_API) yourself.');
        return;
    }
    const text = fs.readFileSync(envJs, 'utf8');
    const updated = text.replace(/(var DEPLOYED_API = ')[^']*(';)/, `$1${url}$2`);
    fs.writeFileSync(envJs, updated, 'utf8');
    console.log(`   WebPage/env.js → ${url}`);
}

async function main() {
    await checkLogin();
    await ensureDatabase();
    await ensureBucket();
    await migrate();
    const url = await deploy();
    updateFrontend(url);

    console.log(`\n✅ API is live${url ? ` at ${url}` : ''}`);
    if (url) console.log(`   Check: ${url}/health  should show {"status":"ok"}`);
    console.log('\nNext:');
    console.log('  • Copy old data (optional):  npm run import-data   and   npm run upload-files');
    console.log('  • Deploy the website again so it uses the new WebPage/env.js (git push, or: npx wrangler pages deploy ../WebPage)');
}

main().catch((err) => fail(err.stack || err.message));
