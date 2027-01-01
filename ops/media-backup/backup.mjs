// Daily copy of the audio, stems, covers and profile pictures: every file under
// `users/` in the library bucket that the copy does not have yet goes to a private
// bucket of its own. The library bucket is only read. Exit code 0 means that every
// file listed there has a copy that was read back and is identical.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bucketFromEnv, each, keptHeaders, store } from './r2.mjs';

const DAY = 24 * 60 * 60 * 1000;
/** A file deleted in 1CE stays in the copy this long. */
const KEEP_DELETED_DAYS = 30;
/** Stop when more than this part of the files, or of their bytes, is gone since the last run. */
const MAX_GONE = 0.25;
/** Old copies read again on each run, the ones not read for longest first. */
const RECHECK = { files: 50, bytes: 1024 ** 3 };
const AT_ONCE = 4;

export class BackupFailed extends Error {
  constructor(step, reason) { super(reason); this.step = step; }
}
const sum = items => items.reduce((total, item) => total + item.size, 0);
const original = name => name.slice('files/'.length).replace(/~[0-9a-f]{12}$/, '');
const sameFile = (record, file) => file !== undefined && file.etag === record.etag && file.size === record.size;

/** The newest list of the copy, or null before the first run. */
export async function readState(copy, name) {
  const names = [...(await copy.list('state/')).keys()].filter(key => /^state\/\d{4}-\d\d-\d\dT\d{6}Z\.json$/.test(key)).sort();
  const key = name ?? names.at(-1);
  if (!key) return { names, key: null, state: null };
  const answer = await copy.send('GET', key);
  if (answer.status !== 200) throw Error('http-' + answer.status);
  const state = JSON.parse(answer.body.toString('utf8'));
  if (state.version !== 1 || !Array.isArray(state.files)) throw Error('state-invalid');
  return { names, key, state };
}

/**
 * One run. `source` and `copy` are R2 buckets, `acceptGone` lets a much smaller library
 * through once. Resolves with the totals or throws BackupFailed.
 */
export async function backup({ source, copy, now = new Date(), acceptGone = false, log = console.error }) {
  let step = 'start', failures = 0;
  const stamp = now.toISOString(), work = await mkdtemp(join(tmpdir(), 'media-backup-'));
  const failed = (reason, key) => { if (++failures <= 20) log(`MEDIA_BACKUP_FILE_FAILED step=${step} reason=${reason} file=${key}`); };
  try {
    step = 'list-source';
    const library = await source.list('users/');
    if (!library.size) throw Error('source-empty');

    step = 'list-copy';
    const held = await copy.list('files/');
    const { names: states, state } = await readState(copy);

    // Nothing is written before this check. Without a list, what the copy holds is compared.
    step = 'compare';
    const before = state ? state.files.filter(record => !record.goneAt) : [...held.values()].map(item => ({ ...item, key: original(item.key) }));
    const gone = before.filter(record => state ? !sameFile(record, library.get(record.key)) : !library.has(record.key));
    if (!acceptGone && (gone.length > before.length * MAX_GONE || sum(gone) > sum(before) * MAX_GONE)) {
      throw Error(`source-much-smaller gone=${gone.length} of=${before.length} gone_bytes=${sum(gone)} of_bytes=${sum(before)}`);
    }

    // `goneAt` is when a run first missed the file. It is cleared if the file comes back.
    const expired = record => record.goneAt && now - new Date(record.goneAt) >= KEEP_DELETED_DAYS * DAY;
    let records = [];
    for (const old of state?.files ?? []) {
      const { goneAt, ...record } = old, live = sameFile(record, library.get(record.key));
      if (!live) record.goneAt = goneAt ?? stamp;
      if (held.get(record.copy)?.size === record.size) records.push(record);
      // A live file that lost its copy is simply copied again below.
      else if (!live && !expired(record)) failed('copy-missing', record.copy);
    }

    step = 'copy';
    const have = new Set(records.filter(record => !record.goneAt).map(record => record.key));
    const missing = [...library.values()].filter(file => !have.has(file.key)), copied = [];
    let vanished = 0;
    await each(missing, AT_ONCE, async file => {
      const path = join(work, randomUUID());
      try {
        const got = await source.send('GET', file.key, { saveTo: path, headers: { 'if-match': `"${file.etag}"` } });
        // Deleted in 1CE after the listing: nothing to keep.
        if (got.status === 404) { vanished++; return; }
        if (got.status !== 200) throw Error('source-http-' + got.status);
        if (got.bytes !== file.size) throw Error('source-size-differs');
        // The ETag of a file sent in one piece is its MD5.
        if (/^[0-9a-f]{32}$/.test(file.etag) && got.md5 !== file.etag) throw Error('source-checksum-differs');
        // A copy is never replaced: another version of the file gets a name of its own.
        for (const name of ['files/' + file.key, `files/${file.key}~${got.sha256.slice(0, 12)}`]) {
          const headers = keptHeaders(got.headers);
          if (await store(copy, name, { path, ...got }, headers, { taken: held.has(name) }) !== 'ok') continue;
          copied.push({ ...file, sha256: got.sha256, copy: name, headers, copiedAt: stamp, checkedAt: stamp });
          return;
        }
        throw Error('copy-differs');
      } catch (error) { failed(error.message, file.key); }
      finally { await unlink(path).catch(() => {}); }
    });

    step = 'recheck';
    const due = [];
    for (const record of records.filter(item => item.sha256).sort((a, b) => a.checkedAt < b.checkedAt ? -1 : 1)) {
      if (due.length && (due.length >= RECHECK.files || sum(due) + record.size > RECHECK.bytes)) break;
      due.push(record);
    }
    const damaged = new Set();
    await each(due, AT_ONCE, async record => {
      try {
        const back = await copy.send('GET', record.copy, { measure: true });
        if (back.status !== 200) throw Error('http-' + back.status);
        if (back.sha256 === record.sha256) { record.checkedAt = stamp; return; }
        // Forgotten here, so the next run makes a new copy if 1CE still has the file.
        damaged.add(record);
        throw Error('copy-damaged');
      } catch (error) { failed(error.message, record.copy); }
    });
    // One record per copy: an old "deleted" one must never remove a copy that is in use again.
    const inUse = new Set(copied.map(record => record.copy));
    records = [...records.filter(record => !damaged.has(record) && !inUse.has(record.copy)), ...copied];

    // Left by a run that stopped halfway. It waits the same time as a deleted file.
    const known = new Set(records.map(record => record.copy));
    for (const item of held.values()) if (!known.has(item.key)) {
      records.push({ key: original(item.key), size: item.size, etag: null, sha256: null, copy: item.key, goneAt: stamp });
    }

    // After any failure nothing leaves the copy.
    step = 'remove-expired';
    const removed = new Set();
    if (!failures) await each(records.filter(expired), AT_ONCE, async record => {
      try {
        const { status } = await copy.send('DELETE', record.copy);
        if (![200, 204, 404].includes(status)) throw Error('http-' + status);
        removed.add(record);
      } catch (error) { failed(error.message, record.copy); }
    });
    records = records.filter(record => !removed.has(record));

    // The list is saved even after a failure, so the next run goes on from here.
    step = 'save-state';
    const key = `state/${stamp.replace(/:|\.\d{3}/g, '')}.json`;
    const body = JSON.stringify({ version: 1, at: stamp, files: records.sort((a, b) => a.copy < b.copy ? -1 : 1) });
    const saved = await copy.send('PUT', key, { body, headers: { 'content-type': 'application/json' } });
    if (saved.status !== 200) throw Error('http-' + saved.status);
    if ((await copy.send('GET', key)).body.toString('utf8') !== body) throw Error('state-differs');
    for (const old of failures ? [] : states) {
      const at = old.replace(/^state\/(.+T\d\d)(\d\d)(\d\dZ)\.json$/, '$1:$2:$3');
      if (now - new Date(at) < (KEEP_DELETED_DAYS + 1) * DAY) break;
      const { status } = await copy.send('DELETE', old);
      if (![200, 204, 404].includes(status)) throw Error('http-' + status);
    }

    const kept = records.filter(record => record.goneAt);
    const totals = { source_files: library.size, source_bytes: sum([...library.values()]), copied: copied.length, copied_bytes: sum(copied),
      rechecked: due.length, removed: removed.size, copy_files: records.length, copy_bytes: sum(records), deleted_kept: kept.length, state: key };
    step = 'files';
    if (failures) throw Error(`${failures}-files-failed copied=${copied.length} of=${missing.length}`);
    return { ...totals, ...(vanished && { deleted_meanwhile: vanished }) };
  } catch (error) { throw new BackupFailed(step, error.message); }
  finally { await rm(work, { recursive: true, force: true }); }
}

async function main(env) {
  const source = bucketFromEnv('SOURCE', env, { readOnly: true }), copy = bucketFromEnv('BACKUP', env);
  if (source.bucket === copy.bucket) throw new BackupFailed('start', 'same-bucket');
  const totals = await backup({ source, copy, acceptGone: env.MEDIA_BACKUP_ACCEPT_GONE === new Date().toISOString().slice(0, 10) });
  console.log('MEDIA_BACKUP_OK ' + Object.entries(totals).map(pair => pair.join('=')).join(' '));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env).catch(error => {
    console.error(`MEDIA_BACKUP_FAILED step=${error.step ?? 'start'} reason=${error.message}`);
    process.exitCode = 1;
  });
}
