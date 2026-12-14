-- CEIT Metaverse on Cloudflare D1 (SQLite).
-- Same tables and columns as the PostgreSQL version, so data can be copied across.
-- Dates are ISO-8601 text ("2026-12-14T03:00:00.000Z"), tags are JSON text.

CREATE TABLE users (
    id              TEXT PRIMARY KEY,
    username        TEXT NOT NULL UNIQUE,
    email           TEXT NOT NULL UNIQUE,
    -- PBKDF2 or bcrypt hash, or "!" for accounts without a password (Google sign-in).
    password        TEXT NOT NULL,
    full_name       TEXT,
    profile_picture TEXT,
    bio             TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    role            TEXT NOT NULL DEFAULT 'USER' CHECK (role IN ('USER', 'ADMIN')),
    google_id       TEXT UNIQUE,
    token_version   INTEGER NOT NULL DEFAULT 0,
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Usernames are compared case-insensitively by the API (see usernameTaken).
CREATE INDEX users_username_lower_idx ON users (lower(username));

CREATE TABLE games (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    short_desc  TEXT,
    full_desc   TEXT,
    game_type   TEXT,
    tags        TEXT,
    cover_image TEXT,
    game_file   TEXT,
    creator_id  TEXT REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    -- "uploading" while the browser is still sending the game's files; only
    -- "ready" games are listed. Unfinished uploads are removed after a day.
    status      TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('uploading', 'ready')),
    upload_bytes INTEGER NOT NULL DEFAULT 0,
    upload_files INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX games_creator_id_idx ON games (creator_id);
CREATE INDEX games_status_created_idx ON games (status, created_at);

-- Failed sign-in attempts, for rate limiting that survives across Worker instances.
CREATE TABLE login_failures (
    key        TEXT NOT NULL,
    created_at INTEGER NOT NULL  -- unix milliseconds
);

CREATE INDEX login_failures_key_idx ON login_failures (key, created_at);
