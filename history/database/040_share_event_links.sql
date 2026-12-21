-- T170: remember which share link an open or a play came through, so the owner
-- (the 1CE Desktop Pitch tab) can see whether one person's link was opened.
-- Only the link's SHA-256 hash is stored, as in v2_project_share_links.
-- Additive and idempotent; older events keep a NULL link.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE v2_share_events ADD COLUMN IF NOT EXISTS token_hash TEXT;
CREATE INDEX IF NOT EXISTS v2_share_events_link_idx ON v2_share_events(owner_id,token_hash) WHERE token_hash IS NOT NULL;

COMMIT;
