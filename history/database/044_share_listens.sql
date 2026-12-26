-- T198: real listening time per track and visit on the owner's share links.
-- visit_id is a random id of one browser tab: no IP, user agent or fingerprint is stored.
-- On rows that have it, seconds = different seconds heard and listened = seconds
-- really played (seeking and pausing add nothing). Older rows keep both columns NULL.
-- recipient: the person a link was created for, visible to its owner only.
-- v2_project_access.token_hash: the link a signed-in visitor came through.
-- Additive and idempotent.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE v2_share_events ADD COLUMN IF NOT EXISTS visit_id UUID;
ALTER TABLE v2_share_events ADD COLUMN IF NOT EXISTS listened INTEGER;
ALTER TABLE v2_share_events ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS v2_share_events_visit_idx ON v2_share_events(owner_id,kind,project_id,created_at) WHERE visit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS v2_share_events_retention_idx ON v2_share_events(created_at) WHERE visit_id IS NOT NULL;

ALTER TABLE v2_project_share_links ADD COLUMN IF NOT EXISTS recipient TEXT CHECK (char_length(recipient) BETWEEN 1 AND 80);
ALTER TABLE v2_project_access ADD COLUMN IF NOT EXISTS token_hash TEXT;

COMMIT;
