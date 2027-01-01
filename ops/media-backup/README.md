# Media backup

A daily copy of the audio, stems, covers and profile pictures, kept in a private R2
bucket of its own. Together with the [database backup](../db-backup/README.md) it is
what a full restore needs.

| | |
| --- | --- |
| Job | Railway service `media-backup`, built from this folder. It runs, then stops |
| Schedule | `0 7 * * *` UTC (04:00 in São Paulo), one hour after the database backup |
| Reads | `users/` in the library bucket, with a read-only key. Unfinished uploads (`staging/`) and rendered videos (`publishing/`) stay out |
| Bucket | `1ce-v2-media-backups` (no public access) |
| Copies | `files/<original name>`, with the same type and headers |
| Lists | `state/<UTC time>.json`: what the library had on that run, with sizes and SHA-256. Kept for 31 days |
| Deleted in 1CE | Stays in the copy for 30 days after the first run that misses it, then leaves |
| Lock | An R2 bucket lock rule refuses deletes and overwrites for 30 days after each upload, also for the job's own key |

## What a run does

1. Lists the library and compares it with the last list. If the library is empty, or
   more than a quarter of the files or of their bytes is gone or changed, the run stops
   there: nothing is copied, nothing leaves the copy.
2. Downloads each new file and checks its size and, against the library, its MD5. Then it
   uploads the file, **reads the copy back** and compares the SHA-256.
3. Reads old copies again, the ones not read for longest first: up to 50 files or 1 GiB a day.
4. Removes copies of files deleted more than 30 days ago, only if nothing failed so far.
5. Saves the new list.

A copy is never replaced. If a file changed under the same name, the new version is kept
as `files/<name>~<start of its SHA-256>` and the old one counts as deleted.

The last log line of a good run is `MEDIA_BACKUP_OK …` with the totals: `source_files` and
`source_bytes` (the library now), `copied`, `copied_bytes`, `rechecked`, `removed`,
`copy_files` and `copy_bytes` (everything in the copy) and `deleted_kept` (how many of those
are gone from 1CE). Anything else is a failed run: `MEDIA_BACKUP_FAILED step=… reason=…`
and a non-zero exit code. A file that fails gets its own `MEDIA_BACKUP_FILE_FAILED` line
(the first 20), the other files are still copied, and the next run tries it again.

### `reason=source-much-smaller`

Find out first why so much is gone. If it is right (a big account was deleted, for
example), set `MEDIA_BACKUP_ACCEPT_GONE` to today's UTC date (`YYYY-MM-DD`) and run the job
again. It only counts on that day, and the files still stay in the copy for 30 days. An
empty library is never accepted.

## Settings

These live in the Railway service, not in Git: root directory `/ops/media-backup`, watch
path `/ops/media-backup/**`, the schedule, and no restart. Railway marks a failed run as
crashed and sends its `Deployment Crashed` notification.

| Variable | Value |
| --- | --- |
| `BACKUP_R2_ACCOUNT_ID` | The Cloudflare account of both buckets |
| `SOURCE_R2_BUCKET` | The library bucket |
| `SOURCE_R2_ACCESS_KEY_ID`, `SOURCE_R2_SECRET_ACCESS_KEY` | R2 token with **Object Read only** on the library bucket only |
| `BACKUP_R2_BUCKET` | `1ce-v2-media-backups` |
| `BACKUP_R2_ACCESS_KEY_ID`, `BACKUP_R2_SECRET_ACCESS_KEY` | R2 token with Object Read & Write on the backup bucket only |

Do not add an R2 lifecycle rule that deletes objects in this bucket: an old file that is
still in 1CE has no other copy. Run it now with
`railway cron run --service media-backup --yes`; see past runs with
`railway cron list --service media-backup`.

## Restore test

`media-backup.test.mjs` runs the real job and the real restore against fake storage, in CI
and with `node --test ops/media-backup/media-backup.test.mjs`. It never uses a key or a
real file.

To prove that the real copy can be restored, run the restore without a target. It
downloads **every** file of the newest list, compares it and writes nothing. Do it after
the first run and then every few months:

1. In Railway, duplicate the `media-backup` service. In the copy, remove the schedule and
   the `SOURCE_*` variables, and set the start command to `node restore.mjs`.
2. Deploy it and wait for `MEDIA_RESTORE_CHECK_OK files=… bytes=…`. The numbers are
   `source_files` and `source_bytes` of the last backup run, without the files it reported
   as `deleted_meanwhile`.
3. Delete the temporary service.

## Restore

Restore into a new bucket, check it, then point the API at it. The restore never replaces
or deletes a file in any bucket, and it can be run again if it stops halfway.

1. Turn off the `media-backup` schedule, so that the copy stays as it is.
2. In Cloudflare, create a new private bucket and a token with Object Read & Write on it only.
3. Make the temporary service of the restore test, with three more variables:
   `RESTORE_R2_BUCKET`, `RESTORE_R2_ACCESS_KEY_ID` and `RESTORE_R2_SECRET_ACCESS_KEY`.
4. Choose the start command:
   - the library as the last run saw it: `node restore.mjs`
   - together with an older database copy: `node restore.mjs --with-deleted`, because that
     database still lists files deleted since then
   - the library as it was on another day: `node restore.mjs --state=state/<UTC time>.json`
   - one account: add `--prefix=users/<id>/`
5. Deploy and wait for `MEDIA_RESTORE_OK files=… bytes=…`. With any
   `MEDIA_RESTORE_FILE_FAILED` line the run ends with an error.
6. Give the new bucket the same CORS and `staging/` lifecycle rules as the old one. Give the
   API a token for it, change `R2_BUCKET_NAME` and the R2 keys of the API service, and check
   playing, downloading and uploading a track. Keep the old bucket until everything is verified.
7. Change `SOURCE_R2_*` of `media-backup` to the new bucket, turn its schedule on again and
   delete the temporary service and the token.

To bring back a few files that were deleted by mistake, use the library bucket as the
target with `--prefix` and `--with-deleted`. The database must still have, or get back, the
rows that point at them.

Files uploaded after the last run are not in the copy, so up to 24 hours can be lost.
