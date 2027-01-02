# 1CE v2 — Architecture and operations guide

This is the single current technical guide. It describes how the system works **today**, not how it got here. The full chronological record (roadmap phases, per-PR notes, T0xx visual decisions, TypeScript migration plan, release evidence up to 2026-11) is archived unchanged in [`history/docs/architecture-2026-11.md`](../history/docs/architecture-2026-11.md) and in Git/PR history. Do not append dated per-PR logs here; update the relevant section instead.

## 1. Boundaries

- **v1 is read-only.** Never change the v1 repository `tofdidthat/1ce`, its site, database, bucket, tokens, OAuth clients, domains or sessions. Never import v1 sessions or OAuth tokens.
- **v2 deploys:** web on Vercel (`apps/web`), admin site on Vercel (`apps/admin`), API on Railway (`apps/api`, Railpack with `ffmpeg`), a v2-only PostgreSQL and private Cloudflare R2. Merging to `main` can trigger production builds. A copy of both sites for Cloudflare Workers is ready but not in use: `docs/cloudflare-workers.md`.
- **Product rules:** Home is the former Library, World the former Discover; the app UI is English. The player, queue and waveform must survive navigation and data refresh. Packs, saves, publications and shares **reference** original media; they never copy audio, covers or stems.
- **Storage plan default:** 10 GiB per account in the plan model. This is not a pricing or billing decision.

## 2. Repository map

| Area | Paths |
| --- | --- |
| Web routes and session entry | `apps/web/src/main.tsx` (`/`, `/login`, `/register`, `/app/*`, `/u/:id`, `/shared/:token`, `/send/:token`); `/d/:token/:beatId` redirects to one MP3 of a share link (`apps/web/vercel.json`) |
| Workspace shell, Home, World | `workspace-v1.tsx`, `library-items-v2.tsx` (Home + persistent playback owner), `world-v2.tsx` |
| Player | `player-dock-v2.tsx` (UI), `player-waveform-v2.ts` (owner-keyed waveform preload) |
| Project data and actions | `library-home-api-v2.ts`, `project-read-v2.ts`, `project-context-menu-v2.tsx`, `project-cover-v2.tsx`, `data-refresh-v2.ts` |
| Upload and publishing UI | `library-upload-v1.tsx`, `multi-platform-upload-v2.tsx`, `video-editor-v2.tsx`, `cover-templates-v2/` (lazy-loaded) |
| Sharing, portals, desktop upload | `shared-pack-page-v2.tsx`, `upload-portal-page-v2.tsx`, `desktop-upload-consent.tsx` |
| Profiles, Settings, Trash, themes | `public-profile-v2.tsx`, `account-settings-v2.tsx`, `trash-settings-v2.tsx`, `theme-v2.ts` |
| API entry, auth, sessions, OAuth | `apps/api/src/server.ts` (raw Node `http`, `pg`) |
| Shared API helpers | `http.ts` (`sendJson`, `readBodyBytes`, `readJsonObject`), `storage.ts` (`r2Storage`, the one reused R2 client), `migrations.ts` |
| Private library | `library-files.ts` (facade), `library-read-metadata.ts`, `library-streaming.ts`, `upload-security.ts`, `upload-leases.ts`, `library-organization.ts` |
| Projects, media, sharing | `project-actions.ts`, `project-media.ts`, `audio-stream.ts`, `project-sharing.ts`, `upload-portal.ts` |
| E-mails from Pitch in 1CE Desktop | `gmail-connection.ts`, `pitch-emails.ts` (routes), `pitch-email-review.ts` (what would be sent), `pitch-email-worker.ts` (sending), `email-message.ts` (MIME) |
| Profiles and social | `public-profiles.ts`, `profile-identity.ts`, `profile-follows.ts`, `profile-links.ts` |
| Trash and R2 delete outbox | `trash.ts` |
| Publishing (YouTube, Instagram, TikTok) | `publishing-api.ts`, `publication-queue.ts`, `publication-worker.ts`, `publication-renderer.ts`, `*-connection.ts`, `*-worker.ts` |
| Waveforms | `audio-waveform.ts`, `waveform-worker.ts`, `waveform-decode.ts`, `waveform-peaks.ts` |
| Limits and access | `storage-plans.ts`, `api-rate-limits.ts`, `login-admission.ts`, `beta-invites.ts`, `invite-codes.ts`, `desktop-upload-auth.ts` |
| Admin site | `apps/admin/src/` |
| Shared contracts | `packages/shared/` |
| SQL migrations | `history/database/` |
| Tests | `apps/api/test/` (behavioral), `apps/web/test/` |

Every feature handler re-checks authorization on the server. File IDs and project IDs are not interchangeable; project identity is owner + kind + project ID. Keep existing HTTP routes until every consumer (web, admin, 1CE Desktop) has migrated.

## 3. Database and migrations

- **Core tables:** `account_users`, `account_sessions`, `library_files`, `library_beats`, `library_packs`, `library_pack_beats`, plus profile, follow, link, save, share, portal, publishing, invite and theme tables. `library_files` holds metadata (owner, object key, kind, size, hash, status), **never binary media**. Deduplication is scoped to account and file kind.
- **Versioned SQL** lives in `history/database/` (`001`–`034`). Two files share `004_` and two share `012_` (the second `012` is a guarded `psql` variant of the first, not a migration, and the runner skips it); `013` and `014` do not exist. Never rename, reorder, edit or delete an applied file; fix forward with a new one.
- **How schema is applied:** one runner, `apps/api/src/migrations.ts`, runs at API start before the server listens. Under a PostgreSQL advisory lock it applies every numbered file not yet listed in `schema_migrations`, in filename order, each in its own transaction (the file's own `BEGIN;`/`COMMIT;` lines are dropped). A failed file rolls back and the API does not start. Feature modules never create tables.
- **Adding a schema change:** add the next `NNN_name.sql` file, written to run inside a transaction (no `CONCURRENTLY`, no psql commands) and, where cheap, safe to run twice. Nothing else to wire up; `scripts/migrations-pg-smoke.mjs` runs every file on a fresh database in CI.
- **Baseline:** databases from before the runner had no `schema_migrations`. On their first start, files up to `032` whose tables and added columns already exist are recorded with `baseline = true` instead of being re-run (some of them are not safe to repeat); later files run normally.
- Verify the current production schema read-only before any new migration. Never run a migration on v1.

## 4. R2 storage contract

- Each user's media lives under `users/<numeric-owner-id>/`. Signed staging uploads are verified (signature, size, hash, ETag) before promotion to immutable READY media.
- No client-supplied object key may authorize deletion. `staging/` expires after 24 h by bucket lifecycle; nothing expires under `users/` or `verified/`.
- Upload safety: ownership checks, media signature checks, size limits, hash dedup, completion leases, advisory locks and rate limits; fail closed on any mismatch.
- **WAV is owner only:** any route that sends a track to someone else goes through `publicMp3` (`public-audio.ts`), which keeps one MP3 copy per WAV in `library_public_mp3s`. If the copy cannot be made the answer is 503, never the WAV.
- **Share-link downloads** are addresses of the API that the browser opens (`GET /api/public/shared/:token/download/:beatId`, or `/download` for the pack as a ZIP of MP3s sent by `zip-stream.ts` without a temporary file). The page never builds the file, because phones lose it. `?check=1` applies every rule and counts nothing; the page asks it first to show the reason of a refusal. A person who opens the address itself and is refused goes to `/shared/:token`. Someone else's track in the app or on a public profile goes the same way, one MP3 at a time (`GET /api/public/download/:ownerId/:kind/:projectId/:beatId`).
- **Preview picture of a share link** (`share-card.ts`): `GET /api/public/shared/:token/card.jpg` draws the cover as 1200×630 and keeps it under the owner's covers, one per cover and kind in `library_share_cards`, so a new cover gets a new picture. The link is checked before anything is read: turned off, or with a password, it gets the plain 1CE picture, as does any failure. `sharp` runs in a separate process, one picture at a time, and its memory goes away with it. The picture leaves with its cover through Trash and is in the media backup; it does not count towards the account's storage.
- `apps/api/scripts/s2-orphan-audit.mjs` only **lists** orphan candidates; it is not a sweeper.

## 5. E-mails from Pitch

- 1CE Desktop sends chosen beats from the user's **own Gmail** (`gmail.send` only: 1CE cannot read mail). The refresh token is sealed and never leaves the API. Closed until `GMAIL_REDIRECT_URI` is set, and then only for the accounts in `GMAIL_SEND_USERS`.
- **Same account in the browser:** a Gmail or Google Drive link from 1CE Desktop only works in a browser signed in to the 1CE account that asked for it, so nobody can be tricked into connecting their Google account to somebody else's 1CE. The API checks before the link is spent (a refused link still opens for the right account) and again when Google returns; a refusal never changes an existing connection.
- **Nothing leaves without a review:** sending needs the `revision` of what the person saw; any change in the beats, addresses, account or mode asks for a new review.
- Loose MP3s, never a ZIP or a WAV. Above 20 MB encoded, the e-mail has one `/d/:token/:beatId` link per track, under the owner's own share settings.
- **No duplicates:** the Desktop makes one id per review, and each address is claimed in the database before its message leaves. If Gmail's answer is lost the address becomes `unknown`, and only the person can ask for it again.
- Limits: 10 addresses per e-mail, 50 addresses in 24 hours. E-mails are kept for 90 days.

## 6. Trash contract

- **Delete** soft-deletes a beat or pack, hides it everywhere and revokes publishing, saves, grants and share links. Restore window: 30 days. Restore does not republish or reinstate revoked grants.
- **Pack cascade:** deleting a pack also trashes beats that exist only inside it; standalone or shared beats are kept. Restoring the pack revives only the beats it cascaded.
- **Empty Trash** is owner-only and requires typing `EMPTY TRASH`. One transaction removes trashed projects and retires only unreferenced READY files with an owner-matching `verified/` key. `ON DELETE RESTRICT`, owner advisory locks and the `v2_r2_delete_jobs` outbox protect shared objects.
- R2 deletes run **after COMMIT** in bounded, leased batches with retry. A partial R2 failure is not success.
- Never delete a whole `users/` prefix, another owner's object, `staging/`, an attached file or an unverified key. An R2 delete cannot be undone by a Git revert, SQL rollback or older deploy.

## 7. Auth, configuration and health

- The database has a daily, restore-tested copy in a separate private R2 bucket. Schedule, retention and restore steps: `ops/db-backup/README.md`.
- The media under `users/` has a daily copy in a third private R2 bucket: read back after each upload, and kept for 30 days after a deletion. A new kind of media must live under `users/` to be in it. See `ops/media-backup/README.md`.
- Secrets live only in Railway/Vercel settings, never in Git or frontend code. Copy variable **names** from `apps/*/.env.example`.
- Web uses `VITE_API_URL`. The API uses a v2-only `DATABASE_URL`, private R2 credentials, `WEB_ORIGIN`, `ADMIN_ORIGIN` and Google OAuth settings. Untrusted browser origins are refused.
- `GET /health` → `200 {"ok":true,"service":"1ce-v2-api"}`; `GET /health/db` → `200 {"ok":true,"database":"connected"}`; `GET /auth/me` without a session → `401`.
- The publication worker starts inside the API process when `DATABASE_URL` is set (`server.ts`).

## 8. CI and merge rules

- GitHub Actions (`.github/workflows/api-tests.yml`) runs on every PR with no path filter and cancels superseded runs. Two jobs hold every check, and both must be required by the `1ce-main-protection` ruleset: `api-checks` (start like Railway, disposable PostgreSQL, API and backup tests, audit) and `web-checks` (tests and builds of site and admin on Node 22 and 26, Cloudflare Workers). `main` is not tested again after a merge: when PRs tested apart are merged together, run the workflow by hand on `main`. Merges are squash via PR; force-push and branch deletion on `main` are blocked.
- CI uses disposable PostgreSQL. The syntax-only R2 preflight is not a live R2 test; any live PostgreSQL/R2 test must be isolated and never touch production media.
- The earlier CircleCI pilot was removed; do not add a second CI system without approval.

## 9. Change, release and rollback

1. Read this guide, the affected modules, their tests and recent merged PRs. One coherent change per branch; no unrelated refactors or migration edits.
2. Validate locally with the commands in `README.md`, then confirm both checks on the final head SHA.
3. Treat **implemented**, **merged**, **migrated**, **deployed** and **verified in production** as different states. Green CI is not proof of a working deploy.
4. After a release, check API and DB health, sign-in, Home/World, upload refresh, context menus, saves/shares, player/queue/waveform, CORS and pending R2/DB job counts.
5. Roll back by returning API or web to a known-good deployment after checking database compatibility; additive migrations may stay. Rollbacks cannot recreate deleted R2 objects. If deletion safety is in doubt, stop destructive operations and keep evidence.

## 10. Other documents

- `docs/admin-api.md` — admin portal API: two-step sign-in, numbers, user search, audit log.
- `docs/user-dashboard-api.md` — a user's own dashboard: numbers, activity pages, one event.
- `docs/cloudflare-workers.md` — site and admin on Cloudflare Workers: build, cutover, way back.
- `docs/domain-cutover-1ce-lol.md` — domain move plan.
- `docs/instagram-integration.md`, `docs/tiktok-integration.md`, `docs/t061-meta-receipts.md` — provider-specific notes.
- `history/docs/architecture-2026-11.md` — archived full guide (read-only history).
