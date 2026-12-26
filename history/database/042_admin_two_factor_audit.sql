-- T193: two-step sign-in for admins and the log of admin actions.
-- secret_cipher is encrypted by the API; recovery codes and sessions are SHA-256 only.
-- The log keeps ids, never e-mails, and has no foreign keys so entries outlive accounts.
-- Additive and idempotent.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS v2_admin_two_factor (
 user_id INTEGER PRIMARY KEY REFERENCES account_users(id) ON DELETE CASCADE,
 secret_cipher TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 confirmed_at TIMESTAMPTZ,
 last_step BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS v2_admin_recovery_codes (
 user_id INTEGER NOT NULL REFERENCES v2_admin_two_factor(user_id) ON DELETE CASCADE,
 code_hash TEXT NOT NULL CHECK(code_hash ~ '^[a-f0-9]{64}$'),
 used_at TIMESTAMPTZ,
 PRIMARY KEY(user_id,code_hash)
);
-- Which web session passed the second step. Goes away with the session or the setup.
CREATE TABLE IF NOT EXISTS v2_admin_verified_sessions (
 token_hash TEXT PRIMARY KEY REFERENCES account_sessions(token_hash) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES v2_admin_two_factor(user_id) ON DELETE CASCADE,
 verified_until TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS v2_admin_audit (
 id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 at TIMESTAMPTZ NOT NULL DEFAULT now(),
 admin_id INTEGER NOT NULL,
 action TEXT NOT NULL CHECK(action ~ '^[a-z_]+\.[a-z_]+$'),
 target_type TEXT CHECK(target_type IN ('account','invite')),
 target_id BIGINT,
 details JSONB NOT NULL DEFAULT '{}'::jsonb,
 CHECK((target_type IS NULL)=(target_id IS NULL))
);
CREATE INDEX IF NOT EXISTS v2_admin_audit_action_idx ON v2_admin_audit(action,id DESC);

CREATE OR REPLACE FUNCTION v2_admin_audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $audit$
BEGIN
 RAISE EXCEPTION 'v2_admin_audit is append-only';
END
$audit$;
DROP TRIGGER IF EXISTS v2_admin_audit_append_only ON v2_admin_audit;
CREATE TRIGGER v2_admin_audit_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON v2_admin_audit
 FOR EACH STATEMENT EXECUTE FUNCTION v2_admin_audit_append_only();

-- Panel numbers by day.
CREATE INDEX IF NOT EXISTS v2_share_events_opens_idx ON v2_share_events(created_at) WHERE event='open';

COMMIT;
