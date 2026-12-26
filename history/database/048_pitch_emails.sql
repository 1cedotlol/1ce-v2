-- T205: 1CE Desktop > Pitch sends beats by e-mail from the user's own Gmail.
-- gmail_connections holds only a sealed refresh token for the gmail.send scope
-- (1CE can send as the user and cannot read their mail).
-- v2_pitch_emails is one reviewed e-mail; each address has its own row and its
-- own result, claimed before it is sent so that no address gets it twice.
-- Kept for 90 days (pitch-emails.ts).
-- Additive and idempotent.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS gmail_oauth_states (
 state_hash TEXT PRIMARY KEY CHECK(state_hash ~ '^[a-f0-9]{64}$'),
 flow_hash TEXT NOT NULL UNIQUE CHECK(flow_hash ~ '^[a-f0-9]{64}$'),
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 browser_hash TEXT NOT NULL DEFAULT '',
 verifier_cipher TEXT NOT NULL,
 -- true: Google opens on the account already connected to 1CE.
 use_suggested BOOLEAN NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','connected','cancelled','error')),
 error_code TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 expires_at TIMESTAMPTZ NOT NULL,
 completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS gmail_oauth_states_user_idx ON gmail_oauth_states(user_id);
CREATE INDEX IF NOT EXISTS gmail_oauth_states_expires_idx ON gmail_oauth_states(expires_at);

CREATE TABLE IF NOT EXISTS gmail_connections (
 user_id INTEGER PRIMARY KEY REFERENCES account_users(id) ON DELETE CASCADE,
 google_account_id TEXT NOT NULL,
 account_email TEXT NOT NULL,
 refresh_cipher TEXT NOT NULL,
 scope TEXT NOT NULL,
 generation UUID NOT NULL,
 connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS v2_pitch_emails (
 owner_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 -- Made by the Desktop, once per review: the same id never sends twice.
 id UUID NOT NULL,
 content_hash TEXT NOT NULL CHECK(content_hash ~ '^[a-f0-9]{64}$'),
 google_account_id TEXT NOT NULL,
 from_email TEXT NOT NULL,
 from_name TEXT NOT NULL,
 subject TEXT NOT NULL,
 message TEXT NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN ('attachments','links')),
 -- [{beatId,title,fileName,bytes,objectKey,audioFileId,kind,projectId}]
 tracks JSONB NOT NULL,
 beat_ids UUID[] NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,id)
);
CREATE INDEX IF NOT EXISTS v2_pitch_emails_created_idx ON v2_pitch_emails(created_at);

CREATE TABLE IF NOT EXISTS v2_pitch_email_recipients (
 owner_id INTEGER NOT NULL,
 email_id UUID NOT NULL,
 position SMALLINT NOT NULL,
 email TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','failed','unknown')),
 error_code TEXT,
 -- How many times the owner asked for this address, the first one included.
 attempts INTEGER NOT NULL DEFAULT 1,
 queued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 status_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 gmail_message_id TEXT,
 PRIMARY KEY(owner_id,email_id,email),
 FOREIGN KEY(owner_id,email_id) REFERENCES v2_pitch_emails(owner_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS v2_pitch_email_recipients_open_idx ON v2_pitch_email_recipients(queued_at) WHERE status IN ('queued','sending');
CREATE INDEX IF NOT EXISTS v2_pitch_email_recipients_owner_idx ON v2_pitch_email_recipients(owner_id,queued_at DESC);

COMMIT;
