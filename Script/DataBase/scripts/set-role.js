'use strict';

/**
 * Makes a user an admin (or a normal user again).
 *
 *   npm run set-role -- someone@example.com admin
 *   npm run set-role -- someone@example.com user
 *
 * With Docker:
 *   docker compose exec app node scripts/set-role.js someone@example.com admin
 *
 * Admins can edit or delete any game and any account. There is deliberately no
 * API endpoint for this: a role can only be granted by someone with access to
 * the server.
 */

require('../src/config'); // loads .env
const { PrismaClient } = require('@prisma/client');

async function main() {
    const [identifier, roleArg] = process.argv.slice(2);
    const role = String(roleArg || '').toUpperCase();

    if (!identifier || !['ADMIN', 'USER'].includes(role)) {
        console.error('Usage: node scripts/set-role.js <email-or-username> <admin|user>');
        process.exit(1);
    }

    const prisma = new PrismaClient();
    try {
        const user = await prisma.user.findFirst({
            where: { OR: [{ email: identifier.toLowerCase() }, { email: identifier }, { username: identifier }] },
        });
        if (!user) {
            console.error(`No user found with email or username "${identifier}"`);
            process.exit(1);
        }

        await prisma.user.update({ where: { id: user.id }, data: { role } });
        console.log(`✅ ${user.username} <${user.email}> is now ${role}`);
    } finally {
        await prisma.$disconnect();
    }
}

main().catch((err) => {
    console.error('❌', err.message);
    process.exit(1);
});
