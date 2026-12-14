'use strict';

/**
 * Inserts the demo account and the three bundled demo games.
 * Safe to run repeatedly: existing rows are left as they are.
 *
 *   npm run seed
 */

const SEED_GAME_IDS = ['game-ceit', 'game-nuksuksa', 'game-sfada'];

const SEED_GAMES = [
    {
        id: 'game-ceit',
        title: 'CEIT Game',
        shortDesc: 'Interactive CEIT Metaverse experience',
        fullDesc: 'Explore the CEIT Metaverse in this immersive Unity WebGL game. Navigate through virtual environments and experience the future of education.',
        tags: ['unity', 'metaverse', 'education', '3d'],
        coverImage: 'uploads/images/ceit-thumb.svg',
        gameFile: 'games/ceit',
    },
    {
        id: 'game-nuksuksa',
        title: 'Nuksuksa Game',
        shortDesc: 'Nuksuksa interactive experience',
        fullDesc: 'An engaging Unity WebGL game featuring the Nuksuksa environment. Discover and interact with various elements in this virtual world.',
        tags: ['unity', 'adventure', '3d', 'interactive'],
        coverImage: 'uploads/images/nuksuksa-thumb.svg',
        gameFile: 'games/nuksuksa',
    },
    {
        id: 'game-sfada',
        title: 'SFADA Game',
        shortDesc: 'SFADA virtual world',
        fullDesc: 'Experience the SFADA virtual environment in this Unity WebGL game. Explore, interact, and discover the unique features of this digital space.',
        tags: ['unity', 'exploration', '3d', 'virtual'],
        coverImage: 'uploads/images/sfada-thumb.svg',
        gameFile: 'games/sfada',
    },
];

async function main() {
    require('./src/config'); // loads .env
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient();

    try {
        console.log('🔄 Starting seed...');

        // The demo account owns the demo games. "!" is not a password hash, so
        // nobody can sign in as this user.
        const user = await prisma.user.upsert({
            where: { email: 'tester@example.com' },
            update: {},
            create: {
                id: 'user-' + Date.now(),
                username: 'tester',
                email: 'tester@example.com',
                password: '!',
                fullName: 'Test User',
                profilePicture: null,
                bio: 'Seeded user account',
            },
        });

        for (const game of SEED_GAMES) {
            await prisma.game.upsert({
                where: { id: game.id },
                update: { coverImage: game.coverImage },
                create: { ...game, gameType: 'Unity', creatorId: user.id },
            });
        }

        console.log('✅ Seed completed:');
        console.log('  - user:', user.email);
        console.log('  - games:', SEED_GAME_IDS.join(' '));
    } finally {
        await prisma.$disconnect();
    }
}

if (require.main === module) {
    main().catch((err) => {
        console.error('❌ Seed error:', err);
        process.exit(1);
    });
}

module.exports = { SEED_GAME_IDS };
