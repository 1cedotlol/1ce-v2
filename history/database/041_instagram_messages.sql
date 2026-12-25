-- T191: reading Instagram DMs is a separate, optional permission.
-- messages_requested: this sign-in asked for it. messages_granted: Meta gave it.
-- No message, conversation or participant is ever stored.
-- Additive and idempotent; existing connections stay without the permission.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE v2_instagram_oauth ADD COLUMN IF NOT EXISTS messages_requested BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE v2_instagram_connections ADD COLUMN IF NOT EXISTS messages_granted BOOLEAN NOT NULL DEFAULT false;

COMMIT;
