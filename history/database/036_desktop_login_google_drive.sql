-- T165: 1CE Desktop sign-in (PKCE code, then a long session with short access
-- tokens and rotating refresh tokens) and Google Drive files the user picks with
-- the drive.file scope. Tokens are stored only as SHA-256 hashes; the Google
-- refresh token and the PKCE verifier are sealed by the API. Additive only.
-- Idempotent: safe to run again.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS account_desktop_login_codes (
 code_hash TEXT PRIMARY KEY CHECK(code_hash ~ '^[a-f0-9]{64}$'),
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 challenge TEXT NOT NULL CHECK(challenge ~ '^[A-Za-z0-9_-]{43}$'),
 code_expires_at TIMESTAMPTZ NOT NULL,
 consumed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS account_desktop_login_codes_user_idx ON account_desktop_login_codes(user_id);

CREATE TABLE IF NOT EXISTS account_desktop_sessions (
 id UUID PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 device_name TEXT NOT NULL CHECK(char_length(device_name) BETWEEN 1 AND 80),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS account_desktop_sessions_user_idx ON account_desktop_sessions(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS account_desktop_access_tokens (
 token_hash TEXT PRIMARY KEY CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 session_id UUID NOT NULL REFERENCES account_desktop_sessions(id) ON DELETE CASCADE,
 expires_at TIMESTAMPTZ NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_desktop_access_tokens_session_idx ON account_desktop_access_tokens(session_id,expires_at);

CREATE TABLE IF NOT EXISTS account_desktop_refresh_tokens (
 token_hash TEXT PRIMARY KEY CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 session_id UUID NOT NULL REFERENCES account_desktop_sessions(id) ON DELETE CASCADE,
 expires_at TIMESTAMPTZ NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 consumed_at TIMESTAMPTZ,
 replaced_by_hash TEXT CHECK(replaced_by_hash ~ '^[a-f0-9]{64}$')
);
CREATE INDEX IF NOT EXISTS account_desktop_refresh_tokens_session_idx ON account_desktop_refresh_tokens(session_id);

CREATE TABLE IF NOT EXISTS google_drive_oauth_states (
 state_hash TEXT PRIMARY KEY CHECK(state_hash ~ '^[a-f0-9]{64}$'),
 flow_hash TEXT NOT NULL UNIQUE CHECK(flow_hash ~ '^[a-f0-9]{64}$'),
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 browser_hash TEXT NOT NULL DEFAULT '',
 verifier_cipher TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','connected','cancelled','error')),
 error_code TEXT,
 result_file_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 expires_at TIMESTAMPTZ NOT NULL,
 completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS google_drive_oauth_states_user_idx ON google_drive_oauth_states(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS google_drive_oauth_states_expires_idx ON google_drive_oauth_states(expires_at);

CREATE TABLE IF NOT EXISTS google_drive_connections (
 user_id INTEGER PRIMARY KEY REFERENCES account_users(id) ON DELETE CASCADE,
 google_account_id TEXT NOT NULL,
 account_email TEXT NOT NULL DEFAULT '',
 account_name TEXT NOT NULL DEFAULT '',
 refresh_cipher TEXT NOT NULL,
 scope TEXT NOT NULL,
 generation UUID NOT NULL,
 connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- google_account_id ties a picked file to the Google account that granted it:
-- after an expired grant the same account gets its files back on reconnect,
-- another account never sees them.
CREATE TABLE IF NOT EXISTS google_drive_files (
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 -- PostgreSQL regexes repeat at most 255 times: the length is checked apart.
 drive_file_id TEXT NOT NULL CHECK(drive_file_id ~ '^[A-Za-z0-9_-]+$' AND char_length(drive_file_id)<=256),
 google_account_id TEXT NOT NULL,
 name TEXT NOT NULL,
 mime_type TEXT NOT NULL,
 byte_size BIGINT NOT NULL CHECK(byte_size > 0),
 modified_at TIMESTAMPTZ,
 md5_checksum TEXT,
 added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,drive_file_id)
);
COMMIT;
