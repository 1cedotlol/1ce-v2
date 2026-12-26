-- T206: the MP3 copy that people other than the owner receive when the stored
-- audio is a WAV. It is not a library file: it never counts in the storage
-- quota and never shows in the library. The original is never changed.
-- CASCADE: Trash and Trim queue the copy in R2 before the row goes.
-- Additive and idempotent.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS library_public_mp3s (
 audio_file_id BIGINT PRIMARY KEY REFERENCES library_files(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 object_key TEXT NOT NULL UNIQUE,
 byte_size BIGINT NOT NULL CHECK (byte_size>0),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
