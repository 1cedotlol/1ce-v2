# Database backup

A daily copy of the v2 PostgreSQL database, kept outside Railway in a private R2
bucket of its own. Audio files and covers are **not** in it: they have their own
job, the [media backup](../media-backup/README.md).

| | |
| --- | --- |
| Job | Railway service `db-backup`, built from this folder. It runs, then stops |
| Schedule | `0 6 * * *` UTC (03:00 in São Paulo) |
| Bucket | `1ce-v2-db-backups` (no public access) |
| Daily copies | `daily/<UTC time>.dump`, deleted by an R2 lifecycle rule after 7 days |
| Weekly copies | `weekly/<ISO year>-W<week>.dump`, the first good copy of each week, deleted after 28 days |
| Lock | R2 bucket lock rules refuse deletes and overwrites for 6 days (`daily/`) and 27 days (`weekly/`), also for the job's own key |

Each run dumps the database in a read-only session, uploads the file, downloads
it again, restores it in a throwaway PostgreSQL inside the job's container and
compares the row count of **every** table with production at dump time. The last
log line is `BACKUP_OK …` with the counts. Anything else is a failed run:
`BACKUP_FAILED step=…` and a non-zero exit code.

## Settings

These live in the Railway service, not in Git: root directory `/ops/db-backup`,
watch path `/ops/db-backup/**`, the schedule, and no restart. A failed run is not
retried until the next day, unless somebody runs it by hand. Railway marks it as
crashed and sends its `Deployment Crashed` notification.

Variables: `DATABASE_URL` (reference to the Postgres service),
`BACKUP_R2_ACCOUNT_ID`, `BACKUP_R2_BUCKET`, `BACKUP_R2_ACCESS_KEY_ID` and
`BACKUP_R2_SECRET_ACCESS_KEY` (an R2 token with Object Read & Write on this
bucket only).

Run it now with `railway cron run --service db-backup --yes`; see past runs with
`railway cron list --service db-backup`.

## Restore

Never restore over the production database. Restore into a new one, check it,
then point the API at it.

1. In Railway, add a new PostgreSQL service with the same major version (18).
2. In Cloudflare, open R2 > `1ce-v2-db-backups` and download the copy you want.
3. With PostgreSQL 18 client tools and the public URL of the **new** database:

   ```sh
   pg_restore --no-owner --no-privileges --exit-on-error -d "$NEW_DATABASE_URL" copy.dump
   ```

4. Compare the counts with the `BACKUP_OK` line of that run.
5. Change `DATABASE_URL` of the API service to the new database and check
   `/health` and a sign-in. Keep the old database until everything is verified.

Everything written after the copy was made is lost, so up to 24 hours. R2 files
uploaded after it stay in the library bucket without a database row. Files that the
copy still lists but were deleted since are in the media backup for 30 days.
