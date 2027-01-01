-- T239: a 1CE Desktop renewal whose answer never arrived can be asked for again
-- for a short time (desktop-login.ts). The session keeps a random salt, which is
-- not a token and is useless without the token the Desktop holds, and the hash of
-- the access token whose first use ends the retry. Additive and idempotent: both
-- columns are empty for every existing session and the previous code ignores them.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE account_desktop_sessions
 ADD COLUMN IF NOT EXISTS retry_salt TEXT CHECK(retry_salt ~ '^[A-Za-z0-9_-]{43}$'),
 ADD COLUMN IF NOT EXISTS retry_access_hash TEXT CHECK(retry_access_hash ~ '^[a-f0-9]{64}$');
COMMIT;
