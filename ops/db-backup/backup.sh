#!/usr/bin/env bash
# Daily backup of the v2 database: dump, upload to a private R2 bucket, download
# the copy again and restore it in a throwaway PostgreSQL inside this container.
# Production is only read. Exit code 0 means that the uploaded copy was restored
# and every table has the same number of rows as production had at dump time.
set -Eeuo pipefail
umask 077

: "${DATABASE_URL:?}" "${BACKUP_R2_ACCOUNT_ID:?}" "${BACKUP_R2_BUCKET:?}"
: "${BACKUP_R2_ACCESS_KEY_ID:?}" "${BACKUP_R2_SECRET_ACCESS_KEY:?}"

step=start
work=$(mktemp -d)
pgdata="$work/pg"
cleanup() {
  [ -f "$pgdata/postmaster.pid" ] && pg_ctl -D "$pgdata" -m immediate stop >/dev/null 2>&1
  rm -rf "$work"
}
trap cleanup EXIT
trap 'echo "BACKUP_FAILED step=$step" >&2' ERR
fail() { echo "BACKUP_FAILED step=$step reason=$1" >&2; exit 1; }

# Every session on production refuses writes.
prod() { PGOPTIONS='-c default_transaction_read_only=on' PGCONNECT_TIMEOUT=15 "$@"; }

# r2 <key> <response file> [curl options]: prints the HTTP status. Credentials go
# through stdin, not the process list.
r2() {
  local key=$1 out=$2; shift 2
  printf 'user = "%s:%s"\n' "$BACKUP_R2_ACCESS_KEY_ID" "$BACKUP_R2_SECRET_ACCESS_KEY" |
    curl -K - -sS --aws-sigv4 'aws:amz:auto:s3' --connect-timeout 15 --max-time 600 \
      -o "$out" -w '%{http_code}' "$@" \
      "https://${BACKUP_R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${BACKUP_R2_BUCKET}/${key}"
}

counts_sql="select format('%I.%I', schemaname, tablename), (xpath('/row/c/text()',
  query_to_xml(format('select count(*) as c from %I.%I', schemaname, tablename), false, true, '')))[1]::text
  from pg_tables where schemaname not in ('pg_catalog', 'information_schema') order by 1"

step=connect
for attempt in $(seq 1 12); do
  prod psql -XAtqc 'select 1' "$DATABASE_URL" >/dev/null 2>&1 && break
  [ "$attempt" = 12 ] && fail database-unreachable
  sleep 5
done

# One snapshot for the row counts and the dump, so they always describe the same data.
step=snapshot
coproc SNAP { PGOPTIONS='-c default_transaction_read_only=on' psql -XAtq -v ON_ERROR_STOP=1 "$DATABASE_URL"; }
snap_in=${SNAP[1]} snap_out=${SNAP[0]}
echo 'begin isolation level repeatable read read only; select pg_export_snapshot();' >&"$snap_in"
read -r -t 30 snapshot <&"$snap_out" || fail no-snapshot
printf '%s;\n\\echo END\n' "$counts_sql" >&"$snap_in"
while read -r -t 60 line <&"$snap_out" && [ "$line" != END ]; do echo "$line"; done >"$work/source.txt"
[ "${line:-}" = END ] || fail counts-incomplete
grep -Eq '^public\.account_users\|[1-9]' "$work/source.txt" || fail no-accounts-in-source

step=dump
file="$work/db.dump"
prod pg_dump -Fc --no-owner --no-privileges --snapshot="$snapshot" -f "$file" "$DATABASE_URL"
echo '\q' >&"$snap_in"

step=upload
key="daily/$(date -u +%Y-%m-%dT%H%M%SZ).dump"
code=$(r2 "$key" /dev/null -T "$file" --retry 3)
[ "$code" = 200 ] || fail "http-$code"

step=download
code=$(r2 "$key" "$work/copy.dump" --retry 3)
[ "$code" = 200 ] || fail "http-$code"
cmp -s "$file" "$work/copy.dump" || fail copy-differs

step=restore-test
initdb -D "$pgdata" -U postgres -E UTF8 --locale=C --auth=trust >/dev/null
pg_ctl -D "$pgdata" -w -l "$work/pg.log" -o "-c listen_addresses='' -k $work" start >/dev/null
createdb -h "$work" -U postgres restore_test
pg_restore -h "$work" -U postgres -d restore_test --no-owner --no-privileges --exit-on-error "$work/copy.dump"
psql -h "$work" -U postgres -d restore_test -XAtqc "$counts_sql" >"$work/restored.txt"
diff "$work/source.txt" "$work/restored.txt" >/dev/null || fail row-counts-differ

# The first good copy of each ISO week is also the weekly one. If-None-Match keeps
# it: 412 means that this week already has a copy.
step=weekly
week="weekly/$(date -u +%G-W%V).dump"
code=$(r2 "$week" /dev/null -T "$file" -H 'If-None-Match: *' --retry 3)
case $code in 200) weekly=created ;; 412|409) weekly=exists ;; *) fail "http-$code" ;; esac

n() { sed -n "s/^public\.$1|//p" "$work/restored.txt"; }
echo "BACKUP_OK key=$key bytes=$(stat -c %s "$file") weekly=$weekly tables=$(wc -l <"$work/restored.txt")" \
  "accounts=$(n account_users) tracks=$(n library_beats) files=$(n library_files)" \
  "packs=$(n library_packs) pack_tracks=$(n library_pack_beats) folders=$(n library_folders)"
