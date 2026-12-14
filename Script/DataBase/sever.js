'use strict';

/**
 * CEIT Metaverse API server — entry point.
 *
 *   npm run dev     (nodemon)
 *   npm start       (node sever.js)
 *
 * The application itself lives in ./src:
 *   src/config.js        environment variables and limits
 *   src/app.js           middleware order and route mounting
 *   src/routes/          auth, user (profile), game and system endpoints
 *   src/middleware/      authentication, rate limits, uploads, error handling
 *   src/services/        passwords, tokens, file handling, safe ZIP extraction
 */

let config;
try {
    config = require('./src/config');
} catch (err) {
    console.error(`\n❌ Configuration error: ${err.message}\n`);
    process.exit(1);
}

const prisma = require('./src/db');
const { createApp } = require('./src/app');
const { clearTempDir } = require('./src/services/files');

/**
 * Fails fast with a clear instruction when the database or the generated Prisma
 * client is older than the code, instead of answering every request with a 500.
 */
async function checkDatabase() {
    try {
        await prisma.$connect();
    } catch (err) {
        console.warn('⚠️  Could not connect to the database yet:', err.message);
        return;
    }

    try {
        await prisma.user.findFirst({ select: { id: true, role: true, googleId: true, tokenVersion: true, updatedAt: true } });
        await prisma.game.findFirst({ select: { id: true, updatedAt: true } });
        console.log('✅ Database connected (PostgreSQL via Prisma)');
    } catch (err) {
        if (err.name === 'PrismaClientValidationError') {
            console.error('\n❌ The generated Prisma client is out of date.\n   Run:  npx prisma generate\n');
            process.exit(1);
        }
        if (err.code === 'P2021' || err.code === 'P2022') {
            console.error('\n❌ The database schema is out of date.\n   Run:  npx prisma migrate deploy\n');
            process.exit(1);
        }
        console.warn('⚠️  Database check failed:', err.message);
    }
}

function runSeed() {
    if (!config.seedOnStart || !process.env.DATABASE_URL) return;
    const { spawn } = require('child_process');
    const seed = spawn(process.execPath, ['seed.js'], { cwd: __dirname, stdio: 'inherit' });
    seed.on('close', (code) => {
        if (code !== 0) console.warn('⚠️  Seed exited with code', code, '(server still running)');
    });
    seed.on('error', (err) => console.warn('⚠️  Seed error:', err.message));
}

async function main() {
    for (const warning of config.warnings) console.warn(`⚠️  ${warning}`);

    await checkDatabase();
    await clearTempDir();

    const app = createApp();
    const server = app.listen(config.port, '0.0.0.0', () => {
        console.log(`\n✅ Server running on port ${config.port} (${config.nodeEnv})`);
        console.log('✅ Health check at /test');
        if (config.docsEnabled) console.log('✅ Swagger UI at /docs');
        console.log('');
        runSeed();
    });

    // Large game uploads on slow connections need more than Node's 5 minute default.
    server.requestTimeout = 30 * 60 * 1000;
    server.headersTimeout = 60 * 1000;
    server.keepAliveTimeout = 65 * 1000;

    server.on('error', (err) => {
        console.error('❌ Server error:', err);
        process.exit(1);
    });

    let closing = false;
    const shutdown = (signal) => {
        if (closing) return;
        closing = true;
        console.log(`\n${signal} received, shutting down...`);
        server.close(async () => {
            await prisma.$disconnect().catch(() => {});
            process.exit(0);
        });
        // Do not wait forever for open connections (e.g. an upload in progress).
        setTimeout(() => process.exit(0), 10000).unref();
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
    console.error('❌ Failed to start server:', err);
    process.exit(1);
});
