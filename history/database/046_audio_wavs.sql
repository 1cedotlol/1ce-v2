-- T203: the WAV master of a beat, kept next to the MP3 that plays.
-- The pair hangs on the audio file, not on the beat: a trim or a new version
-- never shows the WAV of the older audio. Owner only, never on shared links.
-- RESTRICT: Trash and Trim remove the pair before they retire either file.
-- Additive and idempotent.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS library_audio_wavs (
 audio_file_id BIGINT PRIMARY KEY REFERENCES library_files(id) ON DELETE RESTRICT,
 wav_file_id BIGINT NOT NULL REFERENCES library_files(id) ON DELETE RESTRICT,
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK (audio_file_id<>wav_file_id)
);
CREATE INDEX IF NOT EXISTS library_audio_wavs_wav_idx ON library_audio_wavs(wav_file_id);

COMMIT;
