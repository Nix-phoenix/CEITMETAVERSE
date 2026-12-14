'use strict';

const bcrypt = require('bcryptjs');
const config = require('../config');

// Stored for accounts that have no password (Google sign-in, seeded demo user).
// It is not a bcrypt hash, so no password can ever match it.
const UNUSABLE_PASSWORD = '!';

const BCRYPT_HASH = /^\$2[aby]\$(\d{2})\$[./A-Za-z0-9]{53}$/;

// Compared against when the account does not exist, so a failed login takes the
// same time whether or not the email is registered.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', config.bcryptRounds);

function hasUsablePassword(hash) {
    return typeof hash === 'string' && BCRYPT_HASH.test(hash);
}

function hashPassword(plain) {
    return bcrypt.hash(plain, config.bcryptRounds);
}

async function verifyPassword(plain, hash) {
    if (!hasUsablePassword(hash)) {
        await bcrypt.compare(String(plain), DUMMY_HASH);
        return false;
    }
    return bcrypt.compare(String(plain), hash);
}

/** True when the hash was made with fewer rounds than currently configured. */
function needsRehash(hash) {
    const match = BCRYPT_HASH.exec(hash || '');
    return Boolean(match) && Number(match[1]) < config.bcryptRounds;
}

module.exports = { UNUSABLE_PASSWORD, hasUsablePassword, hashPassword, verifyPassword, needsRehash };
