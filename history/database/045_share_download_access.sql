-- T200: who can download from a project's share links.
-- download_access: free (as before T200, and every existing link), contact
-- (name and e-mail first) or account (signed in to 1CE). Listening stays free.
-- v2_share_contacts: what a visitor typed, never verified and visible to the
-- link's owner only. The visitor's key is stored as a hash; no IP is stored.
-- Rows end after 12 months, on request, with the project or with the account.
-- Additive and idempotent.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE v2_project_share_settings ADD COLUMN IF NOT EXISTS download_access TEXT NOT NULL DEFAULT 'free'
 CHECK (download_access IN ('free','contact','account'));

CREATE TABLE IF NOT EXISTS v2_share_contacts (
 id BIGSERIAL PRIMARY KEY,
 owner_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK (kind IN ('beat','pack')),
 project_id UUID NOT NULL,
 token_hash TEXT,
 name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
 email TEXT NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
 key_hash TEXT NOT NULL UNIQUE,
 key_expires_at TIMESTAMPTZ NOT NULL,
 downloads INTEGER NOT NULL DEFAULT 0,
 last_download_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS v2_share_contacts_project_idx ON v2_share_contacts(owner_id,kind,project_id,created_at DESC);
CREATE INDEX IF NOT EXISTS v2_share_contacts_retention_idx ON v2_share_contacts(created_at);

ALTER TABLE v2_share_events ADD COLUMN IF NOT EXISTS contact_id BIGINT REFERENCES v2_share_contacts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS v2_share_events_contact_idx ON v2_share_events(contact_id) WHERE contact_id IS NOT NULL;

COMMIT;
