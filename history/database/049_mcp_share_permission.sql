-- T228: "Share and download" is its own permission of a connected app: without
-- it the app cannot create share links or get MP3 files. Off for every
-- connection that already exists, until its owner turns it on in Settings >
-- Connected apps. Only a Read and organize connection can have it.
-- Additive and idempotent; the previous code keeps working with it.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE account_mcp_connections
 ADD COLUMN IF NOT EXISTS share BOOLEAN NOT NULL DEFAULT false CHECK(NOT share OR scope='read_write');
ALTER TABLE account_mcp_authorization_codes
 ADD COLUMN IF NOT EXISTS share BOOLEAN NOT NULL DEFAULT false CHECK(NOT share OR scope='read_write');
COMMIT;
