'use strict';

/**
 * Shapes of the objects the API returns. The password hash, token version and
 * Google ID never leave the server; email and role are only shown to the account
 * owner and to admins.
 */

const { signToken } = require('../services/tokens');
const { hasUsablePassword } = require('../services/passwords');

/** Prisma "select" for data anyone may see about a user. */
const PUBLIC_USER_SELECT = {
    id: true,
    username: true,
    fullName: true,
    profilePicture: true,
    bio: true,
    createdAt: true,
};

function publicUser(user) {
    return {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        profilePicture: user.profilePicture,
        bio: user.bio,
        createdAt: user.createdAt,
    };
}

function privateUser(user) {
    return {
        ...publicUser(user),
        email: user.email,
        role: user.role,
        hasPassword: hasUsablePassword(user.password),
    };
}

/** Response of register / login / Google sign-in. Field names match the frontend. */
function authResponse(message, user) {
    return {
        message,
        token: signToken(user),
        userId: user.id,
        username: user.username,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        profilePicture: user.profilePicture,
    };
}

module.exports = { PUBLIC_USER_SELECT, publicUser, privateUser, authResponse };
