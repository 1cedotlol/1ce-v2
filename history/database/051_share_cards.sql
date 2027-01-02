-- T241: the finished picture (1200x630 JPEG) of a shared link with an uploaded
-- cover, kept in R2 and made once per cover. A new cover is a new file, so it
-- gets a new picture. The row goes with the cover; Trash queues the object.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS library_share_cards (
 cover_file_id BIGINT NOT NULL REFERENCES library_files(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK (kind IN ('beat','pack')),
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 object_key TEXT NOT NULL UNIQUE,
 byte_size BIGINT NOT NULL CHECK (byte_size>0),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY (cover_file_id,kind)
);

COMMIT;
