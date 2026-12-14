-- Security hardening: admin role, Google account link, token revocation, timestamps.
-- Only adds columns; existing rows keep all their data.

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('USER', 'ADMIN');

-- AlterTable
ALTER TABLE "games" ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "google_id" VARCHAR(64),
ADD COLUMN     "role" "Role" NOT NULL DEFAULT 'USER',
ADD COLUMN     "token_version" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Existing rows: "last updated" starts as the creation time.
UPDATE "games" SET "updated_at" = "created_at";
UPDATE "users" SET "updated_at" = "created_at";

-- Accounts created through Google sign-in used to keep the Google account ID in
-- the password column as plain text. Move it to google_id and store "!" (no
-- password) instead. Real passwords are bcrypt hashes starting with "$2", so
-- they never match this pattern.
UPDATE "users"
SET "google_id" = "password", "password" = '!'
WHERE "password" ~ '^[0-9]{10,40}$';

-- Emails are compared in lower case from now on. Rows that would collide with
-- another account after lower-casing are left untouched.
UPDATE "users" AS u
SET "email" = lower(u."email")
WHERE u."email" <> lower(u."email")
  AND NOT EXISTS (
    SELECT 1 FROM "users" AS o
    WHERE o."id" <> u."id" AND lower(o."email") = lower(u."email")
  );

-- CreateIndex
CREATE UNIQUE INDEX "users_google_id_key" ON "users"("google_id");
