// Puts the copied files back under their original names in another bucket, or only
// proves that they could be (without RESTORE_R2_BUCKET). Nothing is ever replaced or
// deleted, in any bucket. Every file is compared with the SHA-256 taken from 1CE.
//
//   --prefix=users/12/        only these files
//   --state=state/<time>.json the library as that run saw it, instead of the newest
//   --with-deleted            also the files deleted in 1CE in the last 30 days
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { bucketFromEnv, each, store } from './r2.mjs';
import { readState } from './backup.mjs';

/** `target` null only checks. Resolves with {files, bytes, failures, state}. */
export async function restore({ copy, target = null, prefix = 'users/', stateKey, withDeleted = false, log = console.error }) {
  const { state, key } = await readState(copy, stateKey);
  if (!state) throw Error('no-state');
  const chosen = new Map();
  // A current file wins over a deleted version of the same name.
  for (const record of [...state.files].sort((a, b) => (a.goneAt ? 0 : 1) - (b.goneAt ? 0 : 1) || ((a.goneAt ?? '') < (b.goneAt ?? '') ? -1 : 1))) {
    if (record.key.startsWith(prefix) && (withDeleted || !record.goneAt)) chosen.set(record.key, record);
  }
  if (!chosen.size) throw Error('no-files');
  const work = await mkdtemp(join(tmpdir(), 'media-restore-'));
  let files = 0, bytes = 0, failures = 0;
  try {
    await each(chosen.values(), 4, async record => {
      const path = join(work, randomUUID());
      try {
        const got = await copy.send('GET', record.copy, target ? { saveTo: path } : { measure: true });
        if (got.status !== 200) throw Error('http-' + got.status);
        // A file left by an interrupted run has no SHA-256, only a size.
        if (got.bytes !== record.size || (record.sha256 && got.sha256 !== record.sha256)) throw Error('copy-damaged');
        if (target && await store(target, record.key, { path, ...got }, record.headers ?? {}) !== 'ok') throw Error('another-file-has-this-name');
        files++; bytes += got.bytes;
      } catch (error) { failures++; log(`MEDIA_RESTORE_FILE_FAILED reason=${error.message} file=${record.key}`); }
      finally { await unlink(path).catch(() => {}); }
    });
  } finally { await rm(work, { recursive: true, force: true }); }
  return { files, bytes, failures, state: key };
}

async function main(env) {
  const { values } = parseArgs({ options: { prefix: { type: 'string' }, state: { type: 'string' }, 'with-deleted': { type: 'boolean' } } });
  const copy = bucketFromEnv('BACKUP', env, { readOnly: true }), target = env.RESTORE_R2_BUCKET ? bucketFromEnv('RESTORE', env) : null;
  if (target?.bucket === copy.bucket) throw Error('same-bucket');
  const { failures, ...totals } = await restore({ copy, target, prefix: values.prefix, stateKey: values.state, withDeleted: values['with-deleted'] });
  const line = Object.entries(totals).map(pair => pair.join('=')).join(' ');
  if (failures) throw Error(`${failures}-files-failed ${line}`);
  console.log(`${target ? 'MEDIA_RESTORE_OK' : 'MEDIA_RESTORE_CHECK_OK'} ${line}`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env).catch(error => { console.error('MEDIA_RESTORE_FAILED reason=' + error.message); process.exitCode = 1; });
}
