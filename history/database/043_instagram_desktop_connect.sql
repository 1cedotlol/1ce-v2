-- T196: connecting Instagram from 1CE Desktop. desktop_return is where the browser goes at the end:
-- the Desktop on the same computer, with its one-time state. NULL for a sign-in started on the website.
-- Rows live 10 minutes. No code, token or message is stored here. Additive and idempotent.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE v2_instagram_oauth ADD COLUMN IF NOT EXISTS desktop_return TEXT
 CHECK (desktop_return ~ '^http://127\.0\.0\.1:[1-9][0-9]{3,4}/instagram\?state=[A-Za-z0-9_-]{43}$');

COMMIT;
