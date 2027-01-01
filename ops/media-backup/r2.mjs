// The few S3 calls that the media backup needs, signed by hand (AWS Signature
// Version 4) so that the job has no dependencies to install or keep up to date.
import { createHash, createHmac } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as pause } from 'node:timers/promises';

const hex = (data, algorithm = 'sha256') => createHash(algorithm).update(data).digest('hex');
const hmac = (key, text) => createHmac('sha256', key).update(text).digest();
const encode = text => encodeURIComponent(text).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const EMPTY = hex('');

/** The Authorization header. `headers` are the signed ones, with lower-case names. */
export function signature({ method, path, query = {}, headers, hash, accessKeyId, secretAccessKey, region = 'auto' }) {
  const names = Object.keys(headers).sort();
  const day = headers['x-amz-date'].slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const canonical = [method, path, queryText(query),
    ...names.map(name => `${name}:${String(headers[name]).trim().replace(/ +/g, ' ')}`), '', names.join(';'), hash].join('\n');
  const key = [day, region, 's3', 'aws4_request'].reduce(hmac, 'AWS4' + secretAccessKey);
  const signed = hmac(key, ['AWS4-HMAC-SHA256', headers['x-amz-date'], scope, hex(canonical)].join('\n')).toString('hex');
  return `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope},SignedHeaders=${names.join(';')},Signature=${signed}`;
}
const queryText = query => Object.keys(query).sort().map(name => encode(name) + '=' + encode(query[name])).join('&');

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const text = (xml, tag) => xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1]
  .replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, x, d, name) => name ? entities[name] ?? whole : String.fromCodePoint(x ? parseInt(x, 16) : Number(d)));

export class R2 {
  /** `readOnly` refuses anything but GET before it leaves this process. */
  constructor({ endpoint, bucket, accessKeyId, secretAccessKey, readOnly = false, retryMs = 2000, idleMs = 60000 }) {
    Object.assign(this, { endpoint: new URL(endpoint), bucket, accessKeyId, secretAccessKey, readOnly, retryMs, idleMs });
  }

  /**
   * One request, tried again after a network error or a busy server. Resolves with any
   * final status. The body goes to `saveTo`, or is only measured with `measure`.
   */
  async send(method, key, options = {}) {
    if (this.readOnly && method !== 'GET') throw Error('read-only-bucket');
    for (let attempt = 1; ; attempt++) {
      try {
        const answer = await this.#once(method, key, options);
        if (attempt === 4 || !(answer.status >= 500 || answer.status === 429 || answer.status === 408)) return answer;
      } catch (error) {
        if (attempt === 4) throw Error('network-' + (error.code || error.message || 'error'));
      }
      await pause(this.retryMs * 4 ** (attempt - 1));
    }
  }

  #once(method, key, { query = {}, headers = {}, body = '', file, saveTo, measure = false }) {
    const path = '/' + [this.bucket, ...(key === null ? [] : key.split('/'))].map(encode).join('/');
    const hash = file ? file.sha256 : body ? hex(body) : EMPTY;
    const signed = { host: this.endpoint.host, 'x-amz-content-sha256': hash,
      'x-amz-date': new Date().toISOString().replace(/[-:]|\.\d{3}/g, '') };
    for (const [name, value] of Object.entries(headers)) signed[name.toLowerCase()] = value;
    const size = file ? file.bytes : Buffer.byteLength(body);
    const all = { ...signed, ...(method === 'PUT' && { 'content-length': size }),
      authorization: signature({ method, path, query, headers: signed, hash, ...this }) };
    const search = queryText(query);
    return new Promise((resolve, reject) => {
      const request = (this.endpoint.protocol === 'http:' ? httpRequest : httpsRequest)({
        hostname: this.endpoint.hostname, port: this.endpoint.port, method, path: path + (search && '?' + search), headers: all });
      // A refusal can arrive before the whole body was sent: let that answer win over the
      // broken connection that follows it.
      const fail = error => setTimeout(reject, 250, error);
      request.on('error', fail);
      request.setTimeout(this.idleMs, () => request.destroy(Error('timeout')));
      request.on('response', response => {
        const { statusCode: status, headers: got } = response;
        receive(response, status === 200 ? saveTo : undefined, measure && status === 200)
          .then(result => {
            // A connection cut in the middle must never look like a shorter file.
            if (got['content-length'] !== undefined && Number(got['content-length']) !== result.bytes) throw Error('cut-short');
            resolve({ status, headers: got, ...result });
          }).catch(reject);
      });
      if (file) pipeline(createReadStream(file.path), request).catch(fail);
      else request.end(body || undefined);
    });
  }

  /** Every object under a prefix: Map of key to {key, size, etag}. */
  async list(prefix) {
    const found = new Map();
    for (let token; ;) {
      const answer = await this.send('GET', null, { query: { 'list-type': '2', 'max-keys': '1000', prefix, ...(token && { 'continuation-token': token }) } });
      if (answer.status !== 200) throw Error('http-' + answer.status);
      const xml = answer.body.toString('utf8');
      const items = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) ?? [];
      const count = text(xml, 'KeyCount');
      if (!/<\/ListBucketResult>\s*$/.test(xml) || (count !== undefined && Number(count) !== items.length)) throw Error('listing-incomplete');
      for (const item of items) {
        const key = text(item, 'Key'), size = Number(text(item, 'Size')), etag = (text(item, 'ETag') ?? '').replace(/"/g, '');
        if (!key?.startsWith(prefix) || !Number.isSafeInteger(size) || !etag) throw Error('listing-invalid');
        found.set(key, { key, size, etag });
      }
      if (text(xml, 'IsTruncated') !== 'true') return found;
      const next = text(xml, 'NextContinuationToken');
      if (!next || next === token) throw Error('listing-incomplete');
      token = next;
    }
  }
}

/** Reads a whole answer and measures it: {bytes, sha256, md5, body?}. */
async function receive(response, saveTo, measure) {
  const sha256 = createHash('sha256'), md5 = createHash('md5'), chunks = [];
  let bytes = 0;
  const meter = new Transform({ transform(chunk, _, done) { bytes += chunk.length; sha256.update(chunk); md5.update(chunk); done(null, chunk); } });
  const end = saveTo ? createWriteStream(saveTo, { mode: 0o600 })
    : new Writable({ write(chunk, _, done) { if (!measure) chunks.push(chunk); done(); } });
  await pipeline(response, meter, end);
  return { bytes, sha256: sha256.digest('hex'), md5: md5.digest('hex'), ...(!saveTo && !measure && { body: Buffer.concat(chunks) }) };
}

const COPIED = /^(content-(type|disposition|encoding|language)|cache-control|x-amz-meta-.+)$/;
/** What the browser sees with the file, to put it back the same way. */
export const keptHeaders = headers => Object.fromEntries(Object.entries(headers).filter(([name]) => COPIED.test(name)));

/**
 * Puts a downloaded file in a bucket without ever replacing what is there, then reads it
 * back. Resolves with 'ok', or 'other' when a different file already has this name.
 */
export async function store(bucket, key, file, headers, { taken = false } = {}) {
  const put = taken ? { status: 412 } : await bucket.send('PUT', key, { file, headers: { ...headers, 'if-none-match': '*',
    'content-md5': Buffer.from(file.md5, 'hex').toString('base64') } });
  const back = await bucket.send('GET', key, { measure: true });
  if (back.status === 200 && back.bytes === file.bytes && back.sha256 === file.sha256) return 'ok';
  if (put.status === 412 || put.status === 409) return 'other';
  throw Error(put.status === 200 ? 'copy-differs' : 'http-' + put.status);
}

/** Runs `work` over the items, a few at a time. */
export async function each(items, atOnce, work) {
  const queue = items[Symbol.iterator]();
  await Promise.all(Array.from({ length: atOnce }, async () => { for (const item of queue) await work(item); }));
}

/** The settings of one bucket from variables like BACKUP_R2_BUCKET. */
export function bucketFromEnv(prefix, env, options = {}) {
  const names = ['BUCKET', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'].map(name => `${prefix}_R2_${name}`);
  const missing = ['BACKUP_R2_ACCOUNT_ID', ...names].filter(name => !env[name]);
  if (missing.length) throw Error('missing-' + missing.join(','));
  const [bucket, accessKeyId, secretAccessKey] = names.map(name => env[name]);
  return new R2({ endpoint: `https://${env.BACKUP_R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, bucket, accessKeyId, secretAccessKey, ...options });
}
