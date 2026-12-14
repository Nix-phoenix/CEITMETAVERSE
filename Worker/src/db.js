// Row ↔ API object conversion. Field names match what the frontend already uses.
import { hasUsablePassword, signToken } from './auth.js';

export function userFromRow(row) {
    if (!row) return null;
    return {
        id: row.id,
        username: row.username,
        email: row.email,
        password: row.password,
        fullName: row.full_name,
        profilePicture: row.profile_picture,
        bio: row.bio,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        role: row.role,
        googleId: row.google_id,
        tokenVersion: row.token_version,
    };
}

export const publicUser = (user) => ({
    id: user.id,
    username: user.username,
    fullName: user.fullName,
    profilePicture: user.profilePicture,
    bio: user.bio,
    createdAt: user.createdAt,
});

export const privateUser = (user) => ({
    ...publicUser(user),
    email: user.email,
    role: user.role,
    hasPassword: hasUsablePassword(user.password),
});

export async function authResponse(message, user, config) {
    return {
        message,
        token: await signToken(user, config),
        userId: user.id,
        username: user.username,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        profilePicture: user.profilePicture,
    };
}

function parseTags(text) {
    if (text === null || text === undefined) return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

export function gameFromRow(row) {
    if (!row) return null;
    return {
        id: row.id,
        title: row.title,
        shortDesc: row.short_desc,
        fullDesc: row.full_desc,
        gameType: row.game_type,
        tags: parseTags(row.tags),
        coverImage: row.cover_image,
        gameFile: row.game_file,
        creatorId: row.creator_id,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        status: row.status,
    };
}

export const now = () => new Date().toISOString();
