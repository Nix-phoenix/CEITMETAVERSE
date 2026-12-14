# CEIT Metaverse Project Documentation

> **Deployment (December 2026):** the API now runs on Cloudflare Workers + D1 + R2, so no computer has to stay on.
> See [`Worker/README.md`](Worker/README.md). The Express server in `Script/DataBase` below still works for local development or as a fallback.

## 1. Overview

CEIT Metaverse is a full-stack web project that combines:

- a frontend UI built from static HTML, CSS, and JavaScript files in `WebPage/`
- a backend API server that handles authentication, user profiles, and game management
- a PostgreSQL database managed through Prisma
- static game hosting for uploaded Unity/WebGL and executable game packages in `uploads/games/`
- Cloudflare Pages deployment configuration via `wrangler.toml`

The project is built around a game portal and profile system where users can register, log in, upload games, browse available games, and play them in-browser.

---

## 2. Project Structure

```text
CEITMETAVERSE/
├── README.md
├── package.json
├── wrangler.toml
├── build.sh
├── docker-compose.yml
├── docker-compose.override.yml
├── Dockerfile
├── run-dev.bat
├── START-DEV.bat
├── start.sh
├── Script/
│   ├── Backend/
│   │   ├── src/
│   │   │   ├── Config/Prisma.ts
│   │   │   ├── middleware/upload.ts
│   │   │   ├── module/
│   │   │   │   ├── Auth/api/auth.Routes.ts
│   │   │   │   ├── Auth/api/AuthController.ts
│   │   │   │   ├── game/api/GameController.ts
│   │   │   │   ├── game/api/GameRoute.ts
│   │   │   │   ├── user/api/User.Routes.ts
│   │   │   │   └── user/api/UserController.ts
│   │   │   ├── server.ts
│   │   │   ├── types/
│   │   │   └── utils/fileUtils.ts
│   │   └── Utils/fileUtils.ts
│   └── DataBase/
│       ├── prisma/
│       │   ├── schema.prisma
│       │   └── migrations/
│       ├── src/                 (application code, see section 3.1)
│       ├── scripts/set-role.js
│       ├── package.json
│       ├── seed.js
│       ├── sever.js
│       ├── swagger.json
│       └── prisma.config.ts
├── uploads/
│   ├── games/
│   └── images/
├── WebPage/
│   ├── api-config.js
│   ├── env.js
│   ├── HomePage.html
│   ├── LogIn.html
│   ├── SignInPage.html
│   ├── Profile.html
│   ├── SettingProfilePage.html
│   ├── AddPage.html
│   ├── Catagory.html
│   ├── GamePage.html
│   ├── About.html
│   ├── ConnectionDiagnostic.html
│   └── Image/
├── .env.example
└── .env
```

---

## 3. Runtime Architecture

### 3.1 The API server: `Script/DataBase`

This is the server that Docker, `START-DEV.bat` and the npm scripts run:

```bash
cd Script/DataBase
npm install
npx prisma generate
npx prisma migrate deploy
npm run dev
```

`sever.js` is only the entry point. The application lives in `Script/DataBase/src`:

```text
Script/DataBase/
├── sever.js               entry point: checks the database, starts the server
├── seed.js                demo account + the three demo games
├── scripts/set-role.js    make a user an admin
├── swagger.json           API reference shown at /docs
├── prisma/                schema and migrations
└── src/
    ├── config.js          every environment variable, validated in one place
    ├── app.js             middleware order and route mounting
    ├── static.js          which folders are public, and with which headers
    ├── routes/            auth, user (profile), game, system endpoints
    ├── middleware/        auth, rate limits, uploads, security headers, errors
    ├── services/          passwords, tokens, file checks, safe ZIP extraction
    └── utils/             input validation, response shapes
```

It uses Express, Prisma + PostgreSQL, JWT, bcryptjs, multer, unzipper, helmet, express-rate-limit, and Swagger UI at `/docs`.

### 3.2 TypeScript backend: `Script/Backend` (not used)

An earlier TypeScript rewrite. Nothing starts it, and it has **not** received the security work described in section 13. Do not deploy it. It can be deleted once nothing in it is needed.

---

## 4. Database Model

The Prisma schema is located at `Script/DataBase/prisma/schema.prisma`.

### User model

```prisma
enum Role {
  USER
  ADMIN
}

model User {
  id             String   @id @db.Text @map("id")
  username       String   @unique @db.VarChar(50) @map("username")
  email          String   @unique @db.VarChar(100) @map("email")
  password       String   @db.VarChar(255) @map("password")
  fullName       String?  @db.VarChar(100) @map("full_name")
  profilePicture String?  @db.VarChar(255) @map("profile_picture")
  bio            String?  @db.Text @map("bio")
  createdAt      DateTime @default(now()) @db.Timestamp(3) @map("created_at")
  role           Role     @default(USER) @map("role")
  googleId       String?  @unique @db.VarChar(64) @map("google_id")
  tokenVersion   Int      @default(0) @map("token_version")
  updatedAt      DateTime @default(now()) @updatedAt @db.Timestamp(3) @map("updated_at")

  games Game[] @relation("UserGames")

  @@map("users")
}
```

### Game model

```prisma
model Game {
  id         String   @id @db.Text @map("id")
  title      String   @db.VarChar(200) @map("title")
  shortDesc  String?  @db.Text @map("short_desc")
  fullDesc   String?  @db.Text @map("full_desc")
  gameType   String?  @db.VarChar(50) @map("game_type")
  tags       Json?    @map("tags")
  coverImage String?  @db.VarChar(255) @map("cover_image")
  gameFile   String?  @db.VarChar(255) @map("game_file")
  creatorId  String?  @db.Text @map("creator_id")
  createdAt  DateTime @default(now()) @db.Timestamp(3) @map("created_at")
  updatedAt  DateTime @default(now()) @updatedAt @db.Timestamp(3) @map("updated_at")

  creator User? @relation("UserGames", fields: [creatorId], references: [id], onDelete: SetNull, onUpdate: Cascade)

  @@map("games")
  @@index([creatorId], name: "games_creator_id_idx")
}
```

### Meaning

- `User` stores identity, login, profile, and account metadata.
- `password` is a bcrypt hash, or `!` for accounts that have no password (Google sign-in, the demo account).
- `role` is `USER` or `ADMIN`. Admins can edit or delete any game or account (see section 10).
- `googleId` links the account to a Google account.
- `tokenVersion` is embedded in every login token. Raising it (password change, "sign out everywhere") invalidates all older tokens.
- `Game` stores game metadata, cover image path, uploaded game file path, and creator relationship.
- `tags` is stored as JSON and can hold an array of strings.

### Migrations

| Migration | What it does |
| --- | --- |
| `20260623095111_init` | creates `users` and `games` |
| `20261112000000_security_hardening` | adds `role`, `google_id`, `token_version`, `updated_at`; moves Google IDs out of the password column; lower-cases emails |

Apply them with `npx prisma migrate deploy` (Docker does this on every start).

---

## 5. Authentication and User APIs

The full, always-current reference is the Swagger UI at `/docs`.

### 5.1 How authentication works

- `POST /register`, `POST /login` and `POST /auth/google` return a `token` (JWT, 7 days).
- The client sends it on later requests as `Authorization: Bearer <token>`. `apiCall()` in `WebPage/api-config.js` does this automatically.
- The server checks the token on every protected route and re-reads the user from the database, so deleting an account, changing a role or changing a password takes effect at once.
- Errors always look like `{ "error": "message" }`. `401` means "sign in (again)", `403` means "signed in, but not allowed".

### 5.2 Endpoints

| Endpoint | Who may call it | Notes |
| --- | --- | --- |
| `POST /register` | anyone | username 3-30 characters (letters, numbers, `.` `-` `_`), password 8+ characters. `409` if the email or username exists |
| `POST /login` | anyone | email or username + password. The answer is identical for "wrong password" and "no such account" |
| `POST /auth/google` | anyone | verifies the Google ID token; the Google email must be verified |
| `GET /auth/me` | signed in | own profile, including email and role |
| `POST /auth/logout-all` | signed in | invalidates every token of the account |
| `GET /profile/:userId` | anyone | public fields only; email and role are added for the owner and admins |
| `PUT /profile/:userId` | owner, admin | `fullName`, `bio` |
| `PUT /profile/:userId/picture` | owner, admin | multipart field `picture`; JPG, PNG, GIF, WebP up to 5 MB |
| `PUT /profile/:userId/password` | owner only | needs `currentPassword`; returns a fresh `token` and signs out other devices |
| `DELETE /profile/:userId` | owner, admin | the owner must send `password`; the user's games stay online without a creator |

---

## 6. Game APIs

| Endpoint | Who may call it | Notes |
| --- | --- | --- |
| `GET /games` | anyone | plain array, newest first. Optional `?search=`, `?type=`, `?creatorId=`, `?limit=`, `?offset=`; total in the `X-Total-Count` header |
| `GET /games/:gameId` | anyone | one game, plus public info about its creator |
| `POST /addGame` (or `POST /games`) | signed in | upload, see below |
| `PUT /games/:gameId` | creator, admin | JSON, or multipart with `coverImage` to replace the cover |
| `DELETE /games/:gameId` | creator, admin | removes the record and the uploaded files |
| `GET /play/:gameId` | anyone | for the game `<iframe>`; redirects to the game's `index.html` |
| `GET /download/:gameId` | anyone | Windows games only, always sent as a download |

### Upload

`POST /addGame` is `multipart/form-data` with:

- `title` (required), `shortDesc`, `fullDesc`, `gameType` (or `gametype`), `tags` (comma-separated)
- `coverImage` (required): JPG, PNG, GIF or WebP, up to 5 MB
- `gameFile` (required): a `.zip` of a WebGL build with `index.html` at the top level (or inside one top-level folder), up to 500 MB

What the server does:

1. Requires a signed-in user. The creator is always that user; a `creatorId` sent by the client is ignored.
2. Checks the real content of both files (not just their names).
3. Extracts the ZIP into a private staging folder, rejecting unsafe paths (`../`, absolute paths), archives that are too large once extracted, and archives without `index.html`.
4. Moves the game to `uploads/games/<game id>/` and the cover to `uploads/covers/`. Because the folder is named after the game ID, two games may have the same title and an upload can never overwrite another game.
5. Saves the record. If any step fails, everything written so far is removed.

### Windows `.exe` games

Off by default. With `ALLOW_EXE_UPLOADS=true` an `.exe` is stored outside the public folders and only offered through `GET /download/:gameId`; `/play/:gameId` then shows a download button. Turn this on only if you trust everyone who can register: it lets them distribute programs from your site.

---

## 7. Frontend Overview

The frontend lives under `WebPage/` and is mostly static HTML + JS. These pages act as the UI layer:

- `HomePage.html` — landing page
- `LogIn.html` — login interface
- `SignInPage.html` — registration page
- `Profile.html` — user profile display
- `SettingProfilePage.html` — profile settings
- `AddPage.html` — upload a game
- `Catagory.html` — product/category listing page
- `GamePage.html` — per-game detail view
- `About.html` — about page
- `ConnectionDiagnostic.html` — health check/debug page

### Centralized API config

File:

- `WebPage/api-config.js`

This file defines:

- base URL resolution (`window.__API_BASE__`, meta tag, current origin, localhost fallback)
- endpoint names for auth, users, and games
- a helper wrapper function for `fetch` requests
- auth session helpers (`saveAuthSession`, `clearAuthSession`, etc.)

This makes the frontend easy to maintain because all API URL logic is centralized.

---

## 8. Static Files and Game Hosting

The server makes exactly these folders public, and nothing else in the repository:

| URL | Folder | Notes |
| --- | --- | --- |
| `/`, `/*.html`, `/WebPage/*` | `WebPage/` | the frontend |
| `/uploads/games/*` | `uploads/games/` | uploaded games, with the Content-Type / Content-Encoding headers Unity WebGL builds need |
| `/uploads/covers/*`, `/uploads/avatars/*`, `/uploads/images/*` | same | image files only |
| `/uploads/<file>` | `uploads/` | image files uploaded before `covers/` and `avatars/` existed |
| `/docs` | | Swagger UI |

Uploaded images are served with `X-Content-Type-Options: nosniff` and a `Content-Security-Policy: sandbox`, so a file that is opened directly cannot run script on the site.

```text
uploads/
├── games/
│   ├── ceit/                     demo games (in git)
│   ├── nuksuksa/
│   ├── sfada/
│   └── <game id>/                one folder per uploaded game
│       ├── index.html
│       ├── Build/
│       └── TemplateData/
├── images/                       demo thumbnails (in git)
├── covers/                       uploaded cover images
├── avatars/                      uploaded profile pictures
├── downloads/                    Windows games (never served directly)
└── .tmp/                         uploads in progress (never served)
```

Game files are not stored in the database; the database stores a path and the server serves the files.

---

## 9. Environment Variables

All variables are documented in `.env.example` at the repository root. Copy it to `.env` and fill it in.

- Docker Compose reads the root `.env`.
- Local development reads `Script/DataBase/.env` first, then the root `.env`.

| Variable | Required | Meaning |
| --- | --- | --- |
| `JWT_SECRET` | yes | signs login tokens. In production the server refuses to start if it is missing, shorter than 32 characters, or one of the old default values |
| `DATABASE_URL` | local dev | PostgreSQL connection string (Docker Compose sets it itself) |
| `ALLOWED_ORIGIN` | recommended | frontend URLs allowed to call the API from a browser, comma-separated, `*` allowed in host names. Empty = any `*.pages.dev` site |
| `GOOGLE_CLIENT_ID` | for Google sign-in | empty turns Google sign-in off |
| `POSTGRES_PASSWORD` | no | password of the Docker database (default `algorithms`) |
| `TRUST_PROXY` | no | which proxies may report the visitor's IP. Default suits cloudflared and Docker |
| `MAX_GAME_SIZE_MB`, `MAX_IMAGE_SIZE_MB` | no | upload limits (500 and 5) |
| `ALLOW_EXE_UPLOADS` | no | allow Windows `.exe` games (default `false`) |
| `GAME_SANDBOX` | no | run uploaded games in an isolated browser sandbox (default `false`, see section 13) |
| `SEED_ON_START`, `ENABLE_DOCS` | no | demo data on start, Swagger UI (both default `true`) |
| `EXPOSE_ERROR_DETAILS` | no | adds internal error text to 500 responses, for debugging (default `false`) |

Create a secret with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

### Changing the database password

`POSTGRES_PASSWORD` is only used when the database volume is first created. To change the password of an existing database, change it inside PostgreSQL first, then in `.env`:

```bash
docker compose exec db psql -U postgres -c "ALTER USER postgres PASSWORD 'new-password';"
# then set POSTGRES_PASSWORD=new-password in .env and run: docker compose up -d
```

---

## 10. Startup and Development Instructions

### Local development (Windows)

Double-click `START-DEV.bat`. It installs packages, updates the Prisma client and the database schema, starts the server and opens `http://localhost:5000/HomePage.html`.

By hand:

```bash
cd Script/DataBase
npm install
npx prisma generate          # after every schema change
npx prisma migrate deploy    # creates / updates the tables
npm run dev
```

### Docker

```bash
docker compose up -d --build
```

The container applies pending migrations before it starts. The database is reachable from the host on `127.0.0.1:5432` only.

### Make a user an admin

There is no API for this on purpose; it needs access to the server.

```bash
cd Script/DataBase
npm run set-role -- someone@example.com admin     # or: user

# Docker
docker compose exec app node scripts/set-role.js someone@example.com admin
```

### Test Google sign-in on localhost

Google only shows the sign-in button on addresses that are registered for the OAuth client. To test on your own machine before deploying:

1. Open Google Cloud Console → **Google Auth Platform → Clients** (older consoles: **APIs & Services → Credentials**) and open the Web client whose ID is in `GOOGLE_CLIENT_ID`.
2. Under **Authorized JavaScript origins** add both `http://localhost` and `http://localhost:5000`, then save. It can take a few minutes to take effect.
3. Start the server and open `http://localhost:5000/LogIn.html` (use `localhost`, not `127.0.0.1`).

This is done once; it does not need repeating on each deploy. The server already sends the `Referrer-Policy: no-referrer-when-downgrade` header Google requires for `http://localhost`.

`WebPage/env.js` decides which backend the pages call. Pages opened on `http://localhost:5000` use the local server, so no tunnel is needed for local testing. When the tunnel URL changes, only `DEPLOYED_API` in that file has to be updated before redeploying the frontend.

### Seed the database

The demo account and the three demo games are inserted automatically when the server starts (`SEED_ON_START=false` turns this off). To run it by hand:

```bash
cd Script/DataBase
npm run seed
```

### Prisma commands

```bash
cd Script/DataBase
npx prisma generate
npx prisma migrate deploy
npx prisma studio
npx prisma migrate dev --name describe_your_change   # when you edit schema.prisma
```

### Troubleshooting

- **"The database schema is out of date"** on start: run `npx prisma migrate deploy`.
- **"The generated Prisma client is out of date"**: stop the server, run `npx prisma generate`.
- **`migrate deploy` fails with P3005 (database is not empty)**: the tables were created without migration history. Tell Prisma the first migration is already there, then deploy again:
  `npx prisma migrate resolve --applied 20260623095111_init` followed by `npx prisma migrate deploy`.
- **`Cannot find module 'helmet'`**: run `npm install` in `Script/DataBase`.
- **Everyone is signed out after a restart**: `JWT_SECRET` is not set, so a temporary one is generated on each start (development only).

---

## 11. Deploying the backend on Debian with Cloudflare Tunnel

Run these commands in a Debian terminal (for example, Debian under WSL). Start the Docker Compose services from the project directory:

```bash
cd /mnt/d/CEITMETAVERSE
docker compose up -d --build
docker compose ps
```

Install `cloudflared`:

```bash
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb \
  -o /tmp/cloudflared.deb && sudo dpkg -i /tmp/cloudflared.deb
```

Start a Cloudflare quick tunnel to the backend on port `5000`. Keep this command running in its own terminal:

```bash
cloudflared tunnel --url http://localhost:5000 --loglevel info 2>&1 | tee /tmp/cloudflared.log
```

In another terminal, check that the tunnel URL responds:

```bash
curl -sS -o /dev/null -w 'HTTP %{http_code}\n' \
  'https://rendering-odds-consistent-bring.trycloudflare.com'
```

The `trycloudflare.com` quick-tunnel URL may change when the tunnel is restarted. If it changes, update the backend API URL in `WebPage/env.js` to match the new URL and redeploy the frontend.

---

## 12. Cloudflare Pages Configuration

The project includes a Cloudflare Pages config file:

- `wrangler.toml`

Content summary:

```toml
name = "ceitmetaverse"
pages_build_output_dir = "WebPage"
compatibility_date = "2026-07-19"
```

This suggests the frontend static pages are intended to be deployed as a Cloudflare Pages website, while the backend API likely runs separately from the static frontend or via another hosting setup.

---

## 13. Security Notes

### 13.1 What the server enforces

- **Authentication on every write.** Profile changes, uploads, edits and deletes need a valid token and are limited to the owner (or an admin).
- **Only public folders are served.** Source code, `docker-compose.yml`, `.env` and everything else outside `WebPage/` and the upload folders is unreachable.
- **Uploads are verified.** Files are identified by their content, stored under random names, size-limited, and ZIP archives are extracted safely (no path traversal, no ZIP bombs).
- **Input is validated.** Every field has a type and a length limit; `<` and `>` are refused in titles, tags and names.
- **Brute-force protection.** 10 failed sign-ins per account per 15 minutes; limits on registrations, uploads and overall request rate.
- **Sessions can be revoked.** Changing the password or calling `POST /auth/logout-all` invalidates existing tokens.
- **No internal details in errors** in production; they go to the server log instead.
- **Secrets are not in the code.** The previous built-in JWT secret and the `change_me_secret` default are rejected.
- **Security headers** via helmet; cross-origin requests never carry credentials.

### 13.2 Things to know

- **Uploaded games are web pages that run their own JavaScript.** When the frontend is opened from the same address as the API (for example `http://localhost:5000/HomePage.html`, or the tunnel URL directly), a malicious game could read the visitor's login token. On Cloudflare Pages the frontend is a different origin, which already prevents this. `GAME_SANDBOX=true` closes the gap everywhere by running games in an isolated origin; test your games with it first, because saving progress inside a sandboxed game may not work.
- **Registration does not verify email addresses.** Anyone can register with any address. Google sign-in attaches to an existing account with the same email.
- **Text from the API must be escaped in the frontend.** Use `escapeHtml()` from `api-config.js` (or `textContent`) whenever a page puts game or user data into HTML. `Catagory.html` shows how.
- **Rate limits are kept in memory**, which is right for a single server process. They reset on restart.
- **The Cloudflare quick tunnel URL changes on every restart.** A named tunnel or a fixed host gives a stable API address.

---

## 14. Summary of Key Code Modules

| Area | Files |
| --- | --- |
| Entry point | `Script/DataBase/sever.js` |
| Configuration | `Script/DataBase/src/config.js`, `.env.example` |
| Routes | `Script/DataBase/src/routes/auth.routes.js`, `user.routes.js`, `game.routes.js`, `system.routes.js` |
| Authentication | `src/middleware/auth.js`, `src/services/tokens.js`, `src/services/passwords.js` |
| Uploads | `src/middleware/upload.js`, `src/services/files.js`, `src/services/gameArchive.js` |
| Rate limits, headers, CORS | `src/middleware/rateLimit.js`, `src/middleware/security.js` |
| Static files | `src/static.js` |
| Validation and errors | `src/utils/validate.js`, `src/middleware/errors.js` |
| Database | `Script/DataBase/prisma/schema.prisma`, `prisma/migrations/` |
| API reference | `Script/DataBase/swagger.json` (shown at `/docs`) |
| Frontend client | `WebPage/api-config.js`, `WebPage/*.html` |

---

## 15. Recommended Next Improvements

1. Delete `Script/Backend` (the unused TypeScript server) so there is one backend to maintain.
2. Replace the Cloudflare quick tunnel with a named tunnel or fixed host, then set `ALLOWED_ORIGIN` to the real frontend URL.
3. Add email verification and a "forgot password" flow (needs an email service).
4. Turn on `GAME_SANDBOX` after testing it with your games.
5. Add automated tests to the repository for sign-in, permissions and uploads.
6. Add frontend buttons for the new endpoints: edit / delete own game, delete account, sign out everywhere.

---

## 16. Final Notes

This repository is a web game portal with user accounts, uploaded games, and static game hosting. The system works as a full-stack app where the browser UI calls a backend API, the backend writes to PostgreSQL via Prisma, and game files are stored on disk and served as static content.

If you want to continue, the best next steps are:

- set up `.env` values,
- run the database server,
- initialize Prisma migrations,
- and test the `/register`, `/login`, and `/games` endpoints.
