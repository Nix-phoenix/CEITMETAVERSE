// Helpers shared by the setup / migration scripts.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_DIR = path.resolve(WORKER_DIR, '..');

/**
 * Runs a command. Returns { code, stdout, stderr }. With echo, output is also
 * shown live (so interactive prompts from wrangler stay visible).
 */
export function run(command, args, { cwd = WORKER_DIR, input, echo = false, env = {} } = {}) {
    return new Promise((resolve) => {
        const child = spawn(command, args, {
            cwd,
            env: { ...process.env, WRANGLER_SEND_METRICS: 'false', ...env },
            stdio: [input === undefined ? (echo ? 'inherit' : 'ignore') : 'pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => { stdout += chunk; if (echo) process.stdout.write(chunk); });
        child.stderr.on('data', (chunk) => { stderr += chunk; if (echo) process.stderr.write(chunk); });
        if (input !== undefined) {
            child.stdin.end(input);
        }
        child.on('error', (err) => resolve({ code: -1, stdout, stderr: stderr + String(err.message) }));
        child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
}

/** Runs the project's own copy of wrangler (no global install needed). */
export function wrangler(args, options) {
    const bin = path.join(WORKER_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
    if (!fs.existsSync(bin)) fail('wrangler is not installed. Run "npm install" in the Worker folder first.');
    return run(process.execPath, [bin, ...args], options);
}

export function fail(message) {
    console.error(`\n❌ ${message}\n`);
    process.exit(1);
}

export const step = (text) => console.log(`\n▶ ${text}`);
