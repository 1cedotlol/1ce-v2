-- T163: personal API keys. An account creates them in Settings > API keys to use
-- its own 1CE data from scripts and other apps. Only the SHA-256 of a key is
-- stored; the key itself is shown once, when it is created. scope 'read' allows
-- reading only; 'read_write' also allows changes. Deleting a row revokes the key
-- at once. Idempotent: safe to run again.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS account_api_keys (
 id BIGSERIAL PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 name TEXT NOT NULL CHECK(char_length(name) BETWEEN 1 AND 60),
 scope TEXT NOT NULL CHECK(scope IN ('read','read_write')),
 token_hash TEXT NOT NULL UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 token_hint TEXT NOT NULL CHECK(token_hint ~ '^[a-f0-9]{4}$'),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 last_used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS account_api_keys_user_idx ON account_api_keys(user_id,created_at DESC);

COMMIT;
