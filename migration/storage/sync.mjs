#!/usr/bin/env node
// Mirror a Google Cloud / Firebase Storage bucket to a local folder (and optionally on to an S3-compatible store).
//
// READ-ONLY against Google: it only lists objects and downloads their bytes (storage/v1 JSON API, alt=media).
//
//   node migration/storage/sync.mjs --dest C:/nirantar-migration-data/storage/<ts>            # full mirror
//   node migration/storage/sync.mjs --dest <dir> --list-only                                    # manifest + summary only
//   node migration/storage/sync.mjs --dest <dir> --max-bytes 1073741824                         # ~1 GB sample
//   node migration/storage/sync.mjs --dest <dir> --prefix accounts/abc/                         # one prefix
//   node migration/storage/sync.mjs --dest <dir> --s3 s3://bucket/prefix --s3-endpoint https://... # mirror + push
//   node migration/storage/sync.mjs --dest <dir> --s3 s3://bucket --from-local                  # push existing mirror only
//
// Options: --bucket (default nirantarcrm.firebasestorage.app), --concurrency 8, --verify-local (re-hash files already
// marked done). Auth: GOOGLE_OAUTH_ACCESS_TOKEN env if set (e.g. on the VPS: `gcloud auth print-access-token`),
// otherwise the owner's firebase-tools login via lib/gauth.cjs. S3: needs `npm i @aws-sdk/client-s3` and the usual
// AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_REGION env vars (works with MinIO, R2, B2, Wasabi via --s3-endpoint).
//
// Layout under --dest:
//   objects/<object name, Windows-unsafe characters %-encoded>   the bytes
//   _sync/manifest.jsonl   one line per object: name, size, contentType, md5Hash, crc32c, generation, updated, metadata
//                          (metadata.firebaseStorageDownloadTokens is needed to map old download URLs -> keep private)
//   _sync/state.jsonl      append-only log of verified downloads/uploads (what makes reruns resumable)
//   _sync/summary.json     counts and bytes by top-level prefix, by accounts/<id>/<kind>, and by content type
//
// Resumable: finished objects (same generation, file present with the right size) are skipped; an interrupted
// download continues from its .part file with an HTTP Range request and the whole file is checksummed at the end
// (md5Hash when the object has one, else crc32c - composite objects only carry crc32c). Mismatch -> retried.

import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Crc32c } from './lib/crc32c.mjs';

const require = createRequire(import.meta.url);

// ---------- args ----------
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const flag = (k) => argv.includes(`--${k}`);
const BUCKET = opt('bucket', 'nirantarcrm.firebasestorage.app');
const DEST = opt('dest');
const PREFIX = opt('prefix', '');
const CONC = Number(opt('concurrency', '8'));
const MAX_BYTES = opt('max-bytes') ? Number(opt('max-bytes')) : Infinity;
const LIST_ONLY = flag('list-only');
const FROM_LOCAL = flag('from-local');
const VERIFY_LOCAL = flag('verify-local');
const S3 = opt('s3');
const S3_ENDPOINT = opt('s3-endpoint');
if (!DEST) { console.error('--dest <dir> is required'); process.exit(2); }

const OBJ_DIR = path.join(DEST, 'objects');
const META_DIR = path.join(DEST, '_sync');
fs.mkdirSync(OBJ_DIR, { recursive: true });
fs.mkdirSync(META_DIR, { recursive: true });

// ---------- google auth ----------
let gauth;
async function gHeaders() {
  if (process.env.GOOGLE_OAUTH_ACCESS_TOKEN) return { Authorization: `Bearer ${process.env.GOOGLE_OAUTH_ACCESS_TOKEN}` };
  gauth ??= require('./lib/gauth.cjs');
  return gauth.headers();
}

async function fetchRetry(url, init = {}, tries = 6) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { ...init, headers: { ...(await gHeaders()), ...(init.headers || {}) } });
      if (r.ok || r.status === 206 || (r.status < 500 && r.status !== 429 && r.status !== 408)) return r;
      if (i >= tries) return r;
      await r.body?.cancel();
    } catch (e) {
      if (i >= tries) throw e;
    }
    await new Promise((res) => setTimeout(res, Math.min(30000, 500 * 2 ** i)));
  }
}

// ---------- paths ----------
// Object names are '/'-separated; each segment is made safe for Windows/Linux filesystems by %-encoding
// \ : * ? " < > | % and control chars, plus trailing dots/spaces and reserved device names.
function localPath(name) {
  const segs = name.split('/').map((s) => {
    let e = s.replace(/[\\:*?"<>|%\x00-\x1f]/g, (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase());
    e = e.replace(/[. ]+$/, (m) => [...m].map((c) => (c === '.' ? '%2E' : '%20')).join(''));
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(e)) e = '%' + e;
    return e === '' ? '%' : e;
  });
  return path.join(OBJ_DIR, ...segs);
}

// ---------- listing ----------
async function listAll() {
  const out = [];
  let pageToken;
  do {
    const u = new URL(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(BUCKET)}/o`);
    u.searchParams.set('maxResults', '1000');
    u.searchParams.set('fields', 'nextPageToken,items(name,size,contentType,md5Hash,crc32c,generation,updated,timeCreated,metadata,componentCount)');
    if (PREFIX) u.searchParams.set('prefix', PREFIX);
    if (pageToken) u.searchParams.set('pageToken', pageToken);
    const r = await fetchRetry(u.toString());
    if (!r.ok) throw new Error(`list ${r.status} ${(await r.text()).slice(0, 300)}`);
    const j = await r.json();
    for (const it of j.items || []) out.push({ ...it, size: Number(it.size) });
    pageToken = j.nextPageToken;
    process.stdout.write(`\rlisted ${out.length}`);
  } while (pageToken);
  process.stdout.write('\n');
  return out;
}

function summarise(objs) {
  const add = (m, k, o) => { const e = (m[k] ??= { count: 0, bytes: 0 }); e.count++; e.bytes += o.size; };
  const byTop = {}, byKind = {}, byType = {}, byTopType = {};
  let bytes = 0, withToken = 0, folderMarkers = 0;
  for (const o of objs) {
    bytes += o.size;
    if (o.metadata?.firebaseStorageDownloadTokens) withToken++;
    if (o.name.endsWith('/') && o.size === 0) folderMarkers++;
    const segs = o.name.split('/');
    add(byTop, segs.length > 1 ? segs[0] + '/' : '(root)', o);
    if (segs[0] === 'accounts' && segs.length > 3) add(byKind, `accounts/*/${segs[2]}/`, o);
    const ct = o.contentType || '(none)';
    add(byType, ct, o);
    add(byTopType, ct.split('/')[0], o);
  }
  const sort = (m) => Object.fromEntries(Object.entries(m).sort((a, b) => b[1].bytes - a[1].bytes));
  return {
    bucket: BUCKET, prefix: PREFIX || null, listed_at: new Date().toISOString(),
    objects: objs.length, bytes, gib: +(bytes / 2 ** 30).toFixed(3), with_download_token: withToken, folder_markers: folderMarkers,
    accounts: new Set(objs.filter((o) => o.name.startsWith('accounts/')).map((o) => o.name.split('/')[1])).size,
    by_top_prefix: sort(byTop), by_account_kind: sort(byKind), by_content_family: sort(byTopType), by_content_type: sort(byType),
  };
}

// ---------- state ----------
const STATE = path.join(META_DIR, 'state.jsonl');
function loadState() {
  const m = new Map();
  if (fs.existsSync(STATE)) {
    for (const line of fs.readFileSync(STATE, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { const s = JSON.parse(line); m.set(s.name, { ...(m.get(s.name) || {}), ...s }); } catch { /* torn last line */ }
    }
  }
  return m;
}
const stateOut = fs.createWriteStream(STATE, { flags: 'a' });
const record = (s) => stateOut.write(JSON.stringify(s) + '\n');

async function hashFile(file) {
  const md5 = createHash('md5'), crc = new Crc32c();
  for await (const chunk of fs.createReadStream(file)) { md5.update(chunk); crc.update(chunk); }
  return { md5: md5.digest('base64'), crc32c: crc.base64() };
}
const matches = (o, h) => (o.md5Hash ? h.md5 === o.md5Hash : true) && (o.crc32c ? h.crc32c === o.crc32c : true);

// ---------- download ----------
async function download(o) {
  const file = localPath(o.name);
  const part = file + '.part';
  await fsp.mkdir(path.dirname(file), { recursive: true });
  if (o.name.endsWith('/') && o.size === 0) { // "folder" placeholder objects
    await fsp.mkdir(file, { recursive: true });
    return true;
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    let have = 0;
    try { have = (await fsp.stat(part)).size; } catch { /* none */ }
    if (have > o.size) { await fsp.rm(part, { force: true }); have = 0; }
    if (have < o.size || o.size === 0) {
      const u = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(BUCKET)}/o/${encodeURIComponent(o.name)}?alt=media&generation=${o.generation}`;
      const r = await fetchRetry(u, have ? { headers: { Range: `bytes=${have}-` } } : {});
      if (r.status === 404) { console.warn(`\n404 (deleted since listing?) ${o.name}`); return false; }
      if (!(r.ok || r.status === 206)) throw new Error(`download ${o.name} -> ${r.status}`);
      if (have && r.status !== 206) have = 0; // server ignored Range: start over
      const ws = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
      try {
        for await (const chunk of r.body) { if (!ws.write(chunk)) await new Promise((res) => ws.once('drain', res)); }
      } finally { await new Promise((res) => ws.end(res)); }
    }
    const h = await hashFile(part);
    if (matches(o, h)) {
      await fsp.rm(file, { force: true, recursive: true });
      await fsp.rename(part, file);
      try { await fsp.utimes(file, new Date(), new Date(o.updated)); } catch { /* cosmetic */ }
      return true;
    }
    console.warn(`\nchecksum mismatch ${o.name} (attempt ${attempt + 1}), refetching`);
    await fsp.rm(part, { force: true });
  }
  throw new Error(`checksum failed 4 times: ${o.name}`);
}

// ---------- s3 ----------
let s3, s3Bucket, s3Prefix;
async function s3Init() {
  if (!S3) return;
  const m = /^s3:\/\/([^/]+)\/?(.*)$/.exec(S3);
  if (!m) throw new Error('--s3 must look like s3://bucket/optional/prefix');
  [, s3Bucket, s3Prefix] = m;
  if (s3Prefix && !s3Prefix.endsWith('/')) s3Prefix += '/';
  const { S3Client } = await import('@aws-sdk/client-s3');
  s3 = new S3Client({ endpoint: S3_ENDPOINT, forcePathStyle: !!S3_ENDPOINT, region: process.env.AWS_REGION || 'auto' });
}
async function s3Put(o) {
  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  const file = localPath(o.name);
  const body = await fsp.readFile(file); // objects here are capped at 500 MB by storage.rules; fine for a one-off
  const meta = { ...(o.metadata || {}) };
  delete meta.firebaseStorageDownloadTokens; // never publish tokens as object metadata
  await s3.send(new PutObjectCommand({
    Bucket: s3Bucket, Key: (s3Prefix || '') + o.name, Body: body, ContentType: o.contentType,
    ContentMD5: o.md5Hash || undefined, Metadata: Object.fromEntries(Object.entries(meta).map(([k, v]) => [k, String(v)])),
  }));
}

// ---------- pool ----------
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const it = items[i++]; await fn(it); }
  }));
}

// ---------- main ----------
const t0 = Date.now();
let objs;
if (FROM_LOCAL) {
  objs = fs.readFileSync(path.join(META_DIR, 'manifest.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
} else {
  objs = await listAll();
  fs.writeFileSync(path.join(META_DIR, 'manifest.jsonl'), objs.map((o) => JSON.stringify(o)).join('\n') + '\n');
  const sum = summarise(objs);
  fs.writeFileSync(path.join(META_DIR, 'summary.json'), JSON.stringify(sum, null, 2));
  console.log(`${sum.objects} objects, ${sum.gib} GiB in ${BUCKET}${PREFIX ? '/' + PREFIX : ''}`);
}
if (LIST_ONLY) { stateOut.end(); process.exit(0); }
await s3Init();

const state = loadState();
let doneBytes = 0, done = 0, skipped = 0, failed = 0, budget = MAX_BYTES, pushed = 0;
const todo = [];
for (const o of objs) {
  const s = state.get(o.name);
  let present = false;
  if (s?.generation === o.generation && s.downloaded) {
    try { const st = fs.statSync(localPath(o.name)); present = st.isDirectory() || st.size === o.size; } catch { /* gone */ }
  }
  if (present && VERIFY_LOCAL && !o.name.endsWith('/')) present = matches(o, await hashFile(localPath(o.name)));
  const needPush = S3 && !(s?.generation === o.generation && s.s3 === S3);
  if (present && !needPush) { skipped++; continue; }
  if (!present && FROM_LOCAL) { console.warn(`missing locally, skipped: ${o.name}`); continue; }
  if (!present) { if (o.size > budget) continue; budget -= o.size; }
  todo.push({ o, present });
}
const totalBytes = todo.reduce((a, t) => a + (t.present ? 0 : t.o.size), 0);
console.log(`${skipped} already done, ${todo.length} to process (${(totalBytes / 2 ** 20).toFixed(1)} MiB to download)`);

const tick = setInterval(() => {
  const s = (Date.now() - t0) / 1000;
  process.stdout.write(`\r${done}/${todo.length} objects, ${(doneBytes / 2 ** 20).toFixed(1)}/${(totalBytes / 2 ** 20).toFixed(1)} MiB, ${(doneBytes / 2 ** 20 / s).toFixed(2)} MiB/s, ${failed} failed   `);
}, 2000);

await pool(todo, CONC, async ({ o, present }) => {
  try {
    if (!present) {
      const ok = await download(o);
      if (!ok) { failed++; return; }
      record({ name: o.name, generation: o.generation, size: o.size, downloaded: true, at: new Date().toISOString() });
      doneBytes += o.size;
    }
    if (S3) { await s3Put(o); record({ name: o.name, generation: o.generation, s3: S3 }); pushed++; }
    done++;
  } catch (e) {
    failed++;
    console.warn(`\nFAILED ${o.name}: ${e.message}`);
  }
});
clearInterval(tick);
await new Promise((res) => stateOut.end(res));
const result = { finished_at: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), processed: done, skipped, failed,
  downloaded_bytes: doneBytes, pushed_to_s3: pushed, sample_limited: Number.isFinite(MAX_BYTES) };
fs.writeFileSync(path.join(META_DIR, 'last-run.json'), JSON.stringify(result, null, 2));
console.log('\n' + JSON.stringify(result));
process.exit(failed ? 1 : 0);
