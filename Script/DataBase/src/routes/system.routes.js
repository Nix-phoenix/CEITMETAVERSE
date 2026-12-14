'use strict';

const express = require('express');
const prisma = require('../db');
const { asyncHandler } = require('../middleware/errors');

const router = express.Router();

async function databaseIsUp() {
    try {
        await prisma.$queryRaw`SELECT 1`;
        return true;
    } catch (err) {
        console.error('[health] database check failed:', err.message);
        return false;
    }
}

// Used by WebPage/ConnectionDiagnostic.html. Error details stay in the server log.
router.get('/test', asyncHandler(async (req, res) => {
    const up = await databaseIsUp();
    res.status(up ? 200 : 503).json({
        message: 'Server is running',
        database: up ? 'Connected' : 'Disconnected',
        version: require('../../package.json').version,
    });
}));

// For Docker / uptime monitors.
router.get('/health', asyncHandler(async (req, res) => {
    const up = await databaseIsUp();
    res.status(up ? 200 : 503).json({ status: up ? 'ok' : 'degraded' });
}));

module.exports = router;
