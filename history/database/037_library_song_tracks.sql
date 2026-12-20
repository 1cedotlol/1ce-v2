-- T167 songs with vocals, phase 1. A song is a library_beats row with
-- track_type 'song'; it may point at the beat it was made on (same owner,
-- checked by the API) and may name a featured artist. Every existing row stays
-- a beat. When the beat is purged from Trash the song keeps living without it.
-- Additive only. Idempotent: safe to run again. Constraints are added by name,
-- so a second run never adds a copy.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE library_beats ADD COLUMN IF NOT EXISTS track_type TEXT NOT NULL DEFAULT 'beat';
ALTER TABLE library_beats ADD COLUMN IF NOT EXISTS base_beat_id UUID;
ALTER TABLE library_beats ADD COLUMN IF NOT EXISTS artist_name TEXT;

DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='library_beats_track_type_check' AND conrelid='library_beats'::regclass) THEN
  ALTER TABLE library_beats ADD CONSTRAINT library_beats_track_type_check CHECK (track_type IN ('beat','song'));
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='library_beats_base_beat_fkey' AND conrelid='library_beats'::regclass) THEN
  ALTER TABLE library_beats ADD CONSTRAINT library_beats_base_beat_fkey
   FOREIGN KEY (base_beat_id) REFERENCES library_beats(id) ON DELETE SET NULL;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='library_beats_artist_name_check' AND conrelid='library_beats'::regclass) THEN
  ALTER TABLE library_beats ADD CONSTRAINT library_beats_artist_name_check
   CHECK (artist_name IS NULL OR char_length(artist_name) BETWEEN 1 AND 80);
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='library_beats_song_fields_check' AND conrelid='library_beats'::regclass) THEN
  ALTER TABLE library_beats ADD CONSTRAINT library_beats_song_fields_check
   CHECK (track_type='song' OR (base_beat_id IS NULL AND artist_name IS NULL));
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='library_beats_base_not_self_check' AND conrelid='library_beats'::regclass) THEN
  ALTER TABLE library_beats ADD CONSTRAINT library_beats_base_not_self_check
   CHECK (base_beat_id IS NULL OR base_beat_id<>id);
 END IF;
END $$;

CREATE INDEX IF NOT EXISTS library_beats_base_beat_idx ON library_beats(base_beat_id) WHERE base_beat_id IS NOT NULL;
COMMIT;
