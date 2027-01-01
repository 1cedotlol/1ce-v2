// The real job and the real restore against S3 servers in memory. No network, no keys.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { backup, BackupFailed } from './backup.mjs';
import { restore } from './restore.mjs';
import { R2, signature } from './r2.mjs';

const md5 = data => createHash('md5').update(data).digest('hex');
const servers = [];
after(() => servers.forEach(server => server.close()));

/**
 * One bucket with its own key, two objects per listing page. `fault(request, name)` may answer
 * instead of it: a status, or 'cut' to drop the connection halfway through the file.
 */
async function bucket(name, { writable = true } = {}) {
  const objects = new Map(), calls = [], fake = { objects, calls, fault: () => undefined };
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks), url = new URL(request.url, 'http://x'), method = request.method;
    const key = decodeURIComponent(url.pathname).slice(name.length + 2), say = (status, text = '', headers = {}) => response.writeHead(status, headers).end(text);
    calls.push(method + ' ' + (key || 'list'));
    const { host, authorization } = request.headers, signed = authorization.match(/SignedHeaders=([^,]+)/)[1].split(';');
    const expected = signature({ method, path: url.pathname, query: Object.fromEntries(url.searchParams), hash: createHash('sha256').update(body).digest('hex'),
      headers: Object.fromEntries(signed.map(header => [header, request.headers[header]])), accessKeyId: 'id-' + name, secretAccessKey: 'secret-' + name });
    if (!host || authorization !== expected || !url.pathname.startsWith('/' + name)) return say(403);
    const fault = fake.fault(method, key);
    if (typeof fault === 'number') return say(fault);
    if (method !== 'GET' && !writable) return say(403);
    if (!key) {
      const prefix = url.searchParams.get('prefix'), from = Number(url.searchParams.get('continuation-token') ?? 0);
      const all = [...objects.keys()].filter(item => item.startsWith(prefix)).sort(), page = all.slice(from, from + 2), more = from + 2 < all.length;
      return say(200, `<?xml version="1.0"?><ListBucketResult><KeyCount>${page.length}</KeyCount><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${from + 2}</NextContinuationToken>` : ''}${
        page.map(item => `<Contents><Key>${item.replace(/&/g, '&amp;')}</Key><Size>${objects.get(item).data.length}</Size><ETag>&quot;${objects.get(item).etag}&quot;</ETag></Contents>`).join('')}</ListBucketResult>`);
    }
    const found = objects.get(key);
    if (method === 'PUT') {
      if (found && request.headers['if-none-match'] === '*') return say(412);
      const sum = request.headers['content-md5'];
      if (sum && Buffer.from(sum, 'base64').toString('hex') !== md5(body)) return say(400);
      fake.put(key, body, Object.fromEntries(Object.entries(request.headers).filter(([header]) => /^(content-type|cache-control|x-amz-meta-.*)$/.test(header))));
      return say(200);
    }
    if (method === 'DELETE') { objects.delete(key); return say(204); }
    if (!found) return say(404);
    if (request.headers['if-match'] && request.headers['if-match'] !== `"${found.etag}"`) return say(412);
    response.writeHead(200, { ...found.headers, etag: `"${found.etag}"`, 'content-length': found.data.length });
    if (fault !== 'cut') return response.end(found.data);
    response.write(found.data.subarray(0, found.data.length >> 1), () => response.destroy());
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  servers.push(server);
  fake.put = (key, data, headers = { 'content-type': 'audio/wav' }, etag = md5(data)) => objects.set(key, { data: Buffer.from(data), headers, etag });
  fake.client = new R2({ endpoint: 'http://127.0.0.1:' + server.address().port, bucket: name, accessKeyId: 'id-' + name, secretAccessKey: 'secret-' + name, retryMs: 1 });
  return fake;
}

const file = n => `users/${n % 3 + 1}/assets/audio/verified/${String(n).padStart(4, '0')}.wav`;
const day = n => new Date(Date.parse('2027-01-01T07:00:00.000Z') + n * 24 * 60 * 60 * 1000);
/** A library with `count` files, its empty copy and a way to run the job on a given day. */
async function setUp(count = 12) {
  const library = await bucket('library', { writable: false }), copy = await bucket('copy'), logs = [];
  for (let n = 0; n < count; n++) library.put(file(n), randomBytes(2000 + n));
  library.put('staging/users/1/assets/audio/half.wav', 'not finished');
  const run = (at, options) => backup({ source: library.client, copy: copy.client, now: day(at), log: line => logs.push(line), ...options });
  const held = () => [...copy.objects.keys()].filter(key => key.startsWith('files/')).sort();
  const state = () => JSON.parse(copy.objects.get([...copy.objects.keys()].filter(key => key.startsWith('state/')).sort().at(-1)).data);
  return { library, copy, run, held, state, logs };
}
const stops = (promise, step, reason) => assert.rejects(promise, error => error instanceof BackupFailed && error.step === step && reason.test(error.message) || assert.fail(error.step + ' ' + error.message));
const same = (a, b) => assert.ok(a.data.equals(b.data) && a.headers['content-type'] === b.headers['content-type']);

test('signs like the example in the AWS documentation', () => {
  const hash = createHash('sha256').update('').digest('hex');
  assert.match(signature({ method: 'GET', path: '/test.txt', hash, region: 'us-east-1', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    headers: { host: 'examplebucket.s3.amazonaws.com', range: 'bytes=0-9', 'x-amz-content-sha256': hash, 'x-amz-date': '20130524T000000Z' } }),
  /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test('copies everything once, then only what is new, and never writes to the library', async () => {
  const { library, copy, run, held } = await setUp();
  const first = await run(0);
  assert.deepEqual([first.source_files, first.copied, first.copy_files, first.removed, first.deleted_kept], [12, 12, 12, 0, 0]);
  assert.equal(first.copied_bytes, first.source_bytes);
  assert.deepEqual(held(), [...library.objects.keys()].filter(key => key.startsWith('users/')).map(key => 'files/' + key).sort(), 'unfinished uploads stay out');
  for (const key of held()) same(copy.objects.get(key), library.objects.get(key.slice(6)));

  library.put(file(50), randomBytes(5000), { 'content-type': 'image/png', 'cache-control': 'private', 'x-amz-meta-note': 'a  b' });
  library.calls.length = copy.calls.length = 0;
  const second = await run(1);
  assert.deepEqual([second.copied, second.rechecked, second.copy_files], [1, 12, 13]);
  assert.deepEqual(library.calls.filter(call => !call.endsWith('list')), ['GET ' + file(50)]);
  assert.deepEqual(copy.calls.filter(call => !call.startsWith('GET')), ['PUT files/' + file(50), 'PUT ' + second.state]);
  assert.equal(copy.objects.get('files/' + file(50)).headers['cache-control'], 'private');
  assert.ok(library.calls.every(call => call.startsWith('GET ')));
  await assert.rejects(new R2({ ...library.client, endpoint: library.client.endpoint.href, readOnly: true }).send('DELETE', file(1)), /read-only-bucket/);
});

test('a deleted file stays for 30 days and then leaves the copy', async () => {
  const { library, run, held, state } = await setUp();
  await run(0);
  const back = library.objects.get(file(4));
  for (const n of [3, 4]) library.objects.delete(file(n));
  assert.equal((await run(1)).deleted_kept, 2);
  library.put(file(4), back.data);
  assert.equal((await run(20)).deleted_kept, 1, 'a file that came back counts as present again');
  library.objects.delete(file(4));
  assert.equal((await run(30)).removed, 0);
  const due = await run(31);
  assert.deepEqual([due.removed, due.deleted_kept, due.copy_files], [1, 1, 11]);
  assert.ok(!held().includes('files/' + file(3)) && held().includes('files/' + file(4)));
  assert.equal(state().files.length, 11);
});

test('stops before any write when the library is empty or much smaller', async () => {
  const { library, copy, run } = await setUp();
  await run(0);
  const all = new Map(library.objects), kept = [...copy.objects.keys()];
  const refused = async (step, reason, options) => {
    copy.calls.length = 0;
    await stops(run(40, options), step, reason);
    assert.ok(copy.calls.every(call => call.startsWith('GET ')));
    assert.deepEqual([...copy.objects.keys()], kept);
  };
  library.objects.clear();
  await refused('list-source', /^source-empty$/);
  await refused('list-source', /^source-empty$/, { acceptGone: true });
  for (const [key, value] of all) library.objects.set(key, value);
  for (let n = 0; n < 4; n++) library.objects.delete(file(n));
  await refused('compare', /^source-much-smaller gone=4 of=12 /);
  // The same number of files, but most of them replaced.
  for (const [key, value] of all) library.objects.set(key, value);
  for (let n = 0; n < 4; n++) library.put(file(n), 'overwritten');
  await refused('compare', /^source-much-smaller gone=4 of=12 /);
  // The list of the copy is lost too: what the copy holds is what counts.
  for (let n = 0; n < 4; n++) library.objects.delete(file(n));
  const states = kept.filter(key => key.startsWith('state/')).map(key => [key, copy.objects.get(key)]);
  for (const [key] of states) { copy.objects.delete(key); kept.splice(kept.indexOf(key), 1); }
  await refused('compare', /^source-much-smaller gone=4 of=12 /);
  for (const [key, value] of states) copy.objects.set(key, value);
  assert.deepEqual((({ deleted_kept, removed }) => [deleted_kept, removed])(await run(40, { acceptGone: true })), [4, 0], 'accepted by a person, and still kept for 30 days');
});

test('a few deletions are normal', async () => {
  const { library, run } = await setUp();
  await run(0);
  for (let n = 0; n < 3; n++) library.objects.delete(file(n));
  assert.equal((await run(1)).deleted_kept, 3);
});

test('one bad file fails the run, the others are copied and nothing leaves the copy', async () => {
  const { library, run, held, logs } = await setUp();
  await run(0);
  library.objects.delete(file(3));
  await run(1);
  library.put(file(60), randomBytes(3000)); library.put(file(61), randomBytes(3000));
  const faults = [['wrong checksum', /source-checksum-differs/, () => library.put(file(61), 'x', undefined, '0'.repeat(32))],
    ['cut short every time', /network-/, () => { library.put(file(61), randomBytes(3000)); library.fault = (_, key) => key === file(61) ? 'cut' : undefined; }],
    ['refused', /source-http-403/, () => { library.fault = (_, key) => key === file(61) ? 403 : undefined; }]];
  for (const [what, reason, start] of faults) {
    start();
    logs.length = 0;
    await stops(run(40), 'files', /^1-files-failed /);
    assert.equal(logs.length, 1, what);
    assert.match(logs[0], reason);
    assert.ok(held().includes('files/' + file(3)) && held().includes('files/' + file(60)) && !held().includes('files/' + file(61)), what);
  }
  library.fault = () => undefined;
  const after = await run(41);
  assert.deepEqual([after.copied, after.removed], [1, 1]);
});

test('a busy moment is tried again and a file deleted meanwhile is not an error', async () => {
  const { library, copy, run } = await setUp();
  const seen = new Set(), once = (method, key) => { if (seen.has(method + key)) return undefined; seen.add(method + key); return method === 'PUT' ? 503 : 'cut'; };
  library.fault = (method, key) => key === file(5) ? 404 : key ? once(method, key) : undefined;
  copy.fault = (method, key) => method === 'PUT' ? once(method, key) : undefined;
  const totals = await run(0);
  assert.deepEqual([totals.copied, totals.deleted_meanwhile], [11, 1]);
});

test('a replaced file gets a second copy and the first one is not touched', async () => {
  const { library, copy, run, held } = await setUp();
  await run(0);
  const old = copy.objects.get('files/' + file(2)).data;
  library.put(file(2), 'another version');
  const totals = await run(1);
  assert.deepEqual([totals.copied, totals.deleted_kept, totals.copy_files], [1, 1, 13]);
  assert.ok(copy.objects.get('files/' + file(2)).data.equals(old));
  assert.equal((await run(31)).removed, 1);
  assert.deepEqual(held().filter(key => key.includes(file(2))).map(key => key.replace(/~[0-9a-f]{12}$/, '~')), ['files/' + file(2) + '~']);
  assert.equal((await run(32)).copied, 0);
});

test('finds a damaged or lost copy and makes a new one', async () => {
  const { library, copy, run, logs } = await setUp();
  await run(0);
  copy.put('files/' + file(6), Buffer.alloc(library.objects.get(file(6)).data.length));
  await stops(run(1), 'files', /^1-files-failed /);
  assert.match(logs[0], /copy-damaged/);
  copy.objects.delete('files/' + file(7));
  const fixed = await run(2);
  assert.deepEqual([fixed.copied, fixed.deleted_kept], [2, 1]);
  const target = await bucket('restored');
  assert.equal((await restore({ copy: copy.client, target: target.client })).failures, 0);
  for (const n of [6, 7]) same(target.objects.get(file(n)), library.objects.get(file(n)));
});

test('a run that stopped before saving its list is picked up, and later removes nothing in use', async () => {
  const { library, copy, run, held } = await setUp();
  copy.fault = (method, key) => method === 'PUT' && key.startsWith('state/') ? 403 : undefined;
  await stops(run(0), 'save-state', /^http-403$/);
  // One file cannot be read on the next run, so its copy is listed as left over for a day.
  copy.fault = () => undefined;
  library.fault = (_, key) => key === file(8) ? 403 : undefined;
  await stops(run(1), 'files', /^1-files-failed /);
  library.fault = () => undefined;
  copy.calls.length = 0;
  assert.deepEqual((({ copied, deleted_kept, copy_files }) => [copied, deleted_kept, copy_files])(await run(2)), [1, 0, 12]);
  assert.ok(!copy.calls.some(call => call.startsWith('PUT files/')), 'the copies already there are used');
  assert.equal((await run(40)).removed, 0);
  assert.equal(held().length, 12);
});

test('old lists leave after 31 days', async () => {
  const { copy, run } = await setUp();
  for (const at of [0, 1, 20, 32]) await run(at);
  assert.deepEqual([...copy.objects.keys()].filter(key => key.startsWith('state/')).sort(), ['state/2027-01-21T070000Z.json', 'state/2027-02-02T070000Z.json']);
});

test('restore test: the library comes back identical in an empty bucket', async () => {
  const { library, copy, run } = await setUp();
  const original = new Map([...library.objects].filter(([key]) => key.startsWith('users/')));
  const first = (await run(0)).state;
  for (const n of [3, 4]) library.objects.delete(file(n));
  await run(1);
  const before = [...copy.objects.keys()], logs = [], log = line => logs.push(line);

  assert.deepEqual((({ files, failures }) => [files, failures])(await restore({ copy: copy.client })), [10, 0], 'a check writes nothing');
  const current = await bucket('current');
  assert.equal((await restore({ copy: copy.client, target: current.client })).files, 10);
  assert.ok(!current.objects.has(file(3)));
  for (const options of [{ withDeleted: true }, { stateKey: first }]) {
    const target = await bucket('target');
    const totals = await restore({ copy: copy.client, target: target.client, ...options });
    assert.deepEqual([totals.files, totals.failures], [12, 0]);
    assert.deepEqual([...target.objects.keys()].sort(), [...original.keys()].sort());
    for (const [key, value] of original) same(target.objects.get(key), value);
    assert.equal((await restore({ copy: copy.client, target: target.client, ...options })).failures, 0, 'safe to run again');
  }
  const one = await bucket('one');
  one.put(file(1), 'something else');
  const totals = await restore({ copy: copy.client, target: one.client, prefix: 'users/2/', log });
  assert.equal(totals.failures, 1);
  assert.match(logs[0], /another-file-has-this-name/);
  assert.equal(one.objects.get(file(1)).data.toString(), 'something else', 'nothing is replaced');
  assert.ok([...one.objects.keys()].every(key => key.startsWith('users/2/')));
  copy.objects.get('files/' + file(0)).data[5] ^= 1;
  assert.equal((await restore({ copy: copy.client, log })).failures, 1);
  assert.deepEqual([...copy.objects.keys()], before);
  assert.ok(![...copy.calls].some(call => call.startsWith('DELETE')));
});

test('the command fails with one clear line when a setting is missing', () => {
  const run = (script, env) => spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url))], { env: { SystemRoot: process.env.SystemRoot, ...env }, encoding: 'utf8' });
  const all = { BACKUP_R2_ACCOUNT_ID: 'a', BACKUP_R2_BUCKET: 'b', BACKUP_R2_ACCESS_KEY_ID: 'c', BACKUP_R2_SECRET_ACCESS_KEY: 'hidden', SOURCE_R2_BUCKET: 'b', SOURCE_R2_ACCESS_KEY_ID: 'd', SOURCE_R2_SECRET_ACCESS_KEY: 'hidden' };
  for (const [script, env, line] of [['backup.mjs', {}, 'MEDIA_BACKUP_FAILED step=start reason=missing-BACKUP_R2_ACCOUNT_ID,SOURCE_R2_BUCKET,SOURCE_R2_ACCESS_KEY_ID,SOURCE_R2_SECRET_ACCESS_KEY'],
    ['backup.mjs', all, 'MEDIA_BACKUP_FAILED step=start reason=same-bucket'],
    ['restore.mjs', { ...all, RESTORE_R2_BUCKET: 'b', RESTORE_R2_ACCESS_KEY_ID: 'e', RESTORE_R2_SECRET_ACCESS_KEY: 'hidden' }, 'MEDIA_RESTORE_FAILED reason=same-bucket']]) {
    const out = run(script, env);
    assert.deepEqual([out.status, out.stdout, out.stderr.trim()], [1, '', line]);
  }
});
