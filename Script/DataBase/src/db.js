'use strict';

// Loading config first guarantees .env has been read before Prisma looks for
// DATABASE_URL.
require('./config');

const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

module.exports = prisma;
