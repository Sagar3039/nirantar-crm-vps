#!/usr/bin/env node
// READ-ONLY, resumable export of the nirantarcrm Firestore database to NDJSON.
//
// One line per document: {"path","id","createTime","updateTime","data"} with typed values converted
// (timestamp -> ISO string, reference -> "Coll/id/..." path, geopoint -> {latitude,longitude}, bytes -> base64).
// Top-level collection X     -> <out>/X.ndjson
// Subcollection group "sub"  -> <out>/_group.sub.ndjson   (every <parent>/{id}/sub/{id} doc, via a collection-group query)
//
// THE OUTPUT IS REAL CUSTOMER DATA (PII). It must live outside any git repository; the script refuses otherwise.
//
// Usage:
//   node migration/firestore/export.mjs                       # everything, new timestamped folder
//   node migration/firestore/export.mjs --out <dir>           # resume / continue an export in <dir>
//   node migration/firestore/export.mjs --collections Contact,Tag --exclude Activity --last Activity,AuditLog
//   options: --pageSize 300  --parallel 2  --maxDocsPerSec 400 (env MAX_DOCS_PER_SEC)  --minFreeGB 5
//
// Delta export for a cutover (docs/vps/CUTOVER.md), still READ-ONLY:
//   node migration/firestore/export.mjs --sub-account <id> --since <ISO time> --out <new dir>
//   --sub-account <id>  top-level collections are read with `sub_account_id == <id>` (automatic single-field index);
//                       the tenancy collections (Users, Agency, SubAccount, TenantLock, SystemSettings) and any named in
//                       --full a,b are read whole; subcollection groups are skipped unless --collections names them
//   --since <ISO>       only documents with updateTime > since are written (Firestore cannot filter on updateTime, so
//                       the sub-account's documents are still read); every id seen goes to <key>.ids (one per line) so
//                       documents deleted since the first export can be found (cutover.sh verify reports them)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listCollectionIds, queryPage, relPath, decodeFields, stats, limiter } from './lib/rest.mjs';
import { SchemaStats } from './lib/schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const list = (v) => (v && v !== true ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : []);

const PAGE = Number(arg('pageSize', 300));
const SUB = arg('sub-account') && arg('sub-account') !== true ? String(arg('sub-account')) : null;
const SINCE = arg('since') && arg('since') !== true ? new Date(String(arg('since'))) : null;
if (SINCE && Number.isNaN(SINCE.getTime())) { console.error('--since must be an ISO time'); process.exit(2); }
if (SUB && !/^[A-Za-z0-9_-]{1,128}$/.test(SUB)) { console.error('--sub-account: invalid id'); process.exit(2); }
const FULL = new Set(['Users', 'Agency', 'SubAccount', 'TenantLock', 'SystemSettings', ...list(arg('full'))]);
const PARALLEL = Number(arg('parallel', 2));
const MIN_FREE_GB = Number(arg('minFreeGB', 5));
if (arg('maxDocsPerSec')) limiter.maxDocsPerSec = Number(arg('maxDocsPerSec'));

function defaultBase() {
  return fs.existsSync('D:\\') ? 'D:\\nirantar-migration-data\\firestore' : 'C:\\nirantar-migration-data\\firestore';
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const OUT = path.resolve(arg('out', path.join(defaultBase(), stamp)));

function insideGitRepo(dir) {
  let d = path.resolve(dir);
  for (;;) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    const p = path.dirname(d); if (p === d) return null; d = p;
  }
}
const repo = insideGitRepo(OUT);
if (repo) { console.error(`REFUSING: output ${OUT} is inside git repository ${repo}. Customer data must stay outside any repo.`); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const freeGB = () => { try { const s = fs.statfsSync(OUT); return (s.bavail * s.bsize) / 1e9; } catch { return Infinity; } };

// ---- plan ----
let inventory = null;
try { inventory = JSON.parse(fs.readFileSync(path.join(HERE, 'inventory.json'), 'utf8')); } catch {}
const invCount = new Map();
if (inventory) {
  for (const c of inventory.collections) invCount.set(c.name, c.count);
  for (const s of inventory.subcollections) invCount.set(`_group.${s.name}`, s.groupCount);
}

async function plan() {
  const top = await listCollectionIds('');
  let groups = inventory ? inventory.subcollections.map((s) => s.name) : [];
  const want = list(arg('collections'));
  const exclude = new Set(list(arg('exclude')));
  const last = list(arg('last'));
  let units = [
    ...top.map((c) => ({ key: c, collectionId: c, group: false })),
    ...groups.map((g) => ({ key: `_group.${g}`, collectionId: g, group: true, topLevelSameName: top.includes(g) })),
  ];
  if (want.length) units = units.filter((u) => want.includes(u.key) || want.includes(u.collectionId));
  else if (SUB) units = units.filter((u) => !u.group); // groups have no single-field index on sub_account_id
  if (SUB) units = units.map((u) => (FULL.has(u.collectionId) ? u : { ...u, whereEquals: { field: 'sub_account_id', value: SUB } }));
  units = units.filter((u) => !exclude.has(u.key) && !exclude.has(u.collectionId));
  // smallest first; the biggest (and any --last) at the end so progress is visible and huge ones don't block the rest
  units.sort((a, b) => (invCount.get(a.key) ?? 0) - (invCount.get(b.key) ?? 0));
  const lastSet = new Set(last);
  units = [...units.filter((u) => !lastSet.has(u.collectionId)), ...units.filter((u) => lastSet.has(u.collectionId))];
  return units;
}

// ---- one unit ----
const ckPath = (key) => path.join(OUT, `${key}.checkpoint.json`);
const readCk = (key) => { try { return JSON.parse(fs.readFileSync(ckPath(key), 'utf8')); } catch { return null; } };
const writeCk = (key, ck) => { fs.writeFileSync(ckPath(key) + '.tmp', JSON.stringify(ck)); fs.renameSync(ckPath(key) + '.tmp', ckPath(key)); };

let stopping = false;
process.on('SIGINT', () => { if (stopping) process.exit(130); stopping = true; console.log('\nstopping after current pages (Ctrl+C again to abort)...'); });

async function exportUnit(u) {
  const file = path.join(OUT, `${u.key}.ndjson`);
  let ck = readCk(u.key);
  if (ck?.done) { console.log(`= ${u.key}: already done (${ck.docs} docs)`); return ck; }
  const resumed = !!ck;
  ck = ck || { key: u.key, collectionId: u.collectionId, group: u.group, lastName: null, docs: 0, bytes: 0, done: false, startedAt: new Date().toISOString(), seconds: 0, skippedTopLevel: 0 };
  // drop any bytes written after the last checkpoint (a partial page from an interrupted run)
  const restart = () => { ck.bytes = 0; ck.docs = 0; ck.lastName = null; ck.skippedTopLevel = 0; ck.unchanged = 0; if (fs.existsSync(file)) fs.truncateSync(file, 0); if (fs.existsSync(path.join(OUT, `${u.key}.ids`))) fs.rmSync(path.join(OUT, `${u.key}.ids`)); };
  if (fs.existsSync(file)) { const sz = fs.statSync(file).size; if (sz < ck.bytes) restart(); else if (sz > ck.bytes) fs.truncateSync(file, ck.bytes); } else if (ck.bytes) restart();
  const fd = fs.openSync(file, 'a');
  const schema = new SchemaStats();
  const expected = invCount.get(u.key);
  const t0 = Date.now(); const secBefore = ck.seconds; let lastLog = 0;
  console.log(`> ${u.key}${resumed ? ` (resuming at ${ck.docs})` : ''}${expected != null ? `, ~${expected} docs` : ''}`);
  try {
    for (;;) {
      if (stopping) break;
      if (freeGB() < MIN_FREE_GB) throw new Error(`free disk below ${MIN_FREE_GB} GB, stopping`);
      const page = await queryPage(u.collectionId, { allDescendants: u.group, afterName: ck.lastName, limit: PAGE, whereEquals: u.whereEquals || null });
      await limiter.take(Math.max(1, page.length));
      if (!page.length) { ck.done = true; break; }
      let buf = '';
      let ids = '';
      for (const d of page) {
        const p = relPath(d.name);
        if (u.group && p.split('/').length <= 2) { ck.skippedTopLevel++; continue; } // top-level docs with the same collection id
        if (SINCE) {
          ids += `${p.slice(p.lastIndexOf('/') + 1)}\n`;
          if (!(new Date(d.updateTime) > SINCE)) { ck.unchanged = (ck.unchanged || 0) + 1; continue; }
        }
        schema.add(d.fields);
        buf += JSON.stringify({ path: p, id: p.slice(p.lastIndexOf('/') + 1), createTime: d.createTime, updateTime: d.updateTime, data: decodeFields(d.fields || {}) }) + '\n';
        ck.docs++;
      }
      if (buf) { const b = Buffer.from(buf, 'utf8'); fs.writeSync(fd, b); ck.bytes += b.length; }
      if (ids) fs.appendFileSync(path.join(OUT, `${u.key}.ids`), ids);
      ck.lastName = page[page.length - 1].name;
      ck.seconds = secBefore + (Date.now() - t0) / 1000;
      if (page.length < PAGE) ck.done = true;
      writeCk(u.key, ck);
      if (ck.done) break;
      if (Date.now() - lastLog > 15000) {
        lastLog = Date.now();
        const rate = (ck.docs - (resumed ? 0 : 0)) / Math.max(1, ck.seconds);
        const eta = expected ? Math.round((expected - ck.docs) / Math.max(1, rate) / 60) : null;
        console.log(`  ${u.key}: ${ck.docs}${expected ? `/${expected}` : ''} docs, ${(ck.bytes / 1e6).toFixed(1)} MB, ${rate.toFixed(0)} docs/s${eta != null ? `, ETA ~${eta} min` : ''}`);
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  ck.seconds = secBefore + (Date.now() - t0) / 1000;
  if (ck.done) {
    ck.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(OUT, `${u.key}.schema.json`), JSON.stringify({ ...schema.toJSON(), partial: resumed }, null, 1));
  }
  writeCk(u.key, ck);
  console.log(`${ck.done ? '<' : '|'} ${u.key}: ${ck.docs} docs, ${(ck.bytes / 1e6).toFixed(2)} MB, ${ck.seconds.toFixed(0)}s${ck.done ? '' : ' (incomplete)'}`);
  return ck;
}

function writeSummary(units, t0, errors) {
  const per = units.map((u) => readCk(u.key) || { key: u.key, docs: 0, bytes: 0, done: false });
  const sum = {
    project: 'nirantarcrm', out: OUT, updatedAt: new Date().toISOString(), subAccount: SUB, since: SINCE ? SINCE.toISOString() : null,
    runSeconds: Math.round((Date.now() - t0) / 1000), requests: stats.requests, retries: stats.retries,
    totals: { units: per.length, done: per.filter((c) => c.done).length, docs: per.reduce((a, c) => a + c.docs, 0), bytes: per.reduce((a, c) => a + c.bytes, 0), exportSeconds: Math.round(per.reduce((a, c) => a + (c.seconds || 0), 0)) },
    collections: per.map((c) => ({ key: c.key, docs: c.docs, bytes: c.bytes, seconds: Math.round(c.seconds || 0), done: !!c.done, expected: invCount.get(c.key) ?? null, skippedTopLevel: c.skippedTopLevel || 0 })),
    errors,
  };
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(sum, null, 1));
  return sum;
}

async function main() {
  const t0 = Date.now();
  fs.writeFileSync(path.join(OUT, 'README.txt'), 'Nirantar CRM Firestore export (nirantarcrm). REAL CUSTOMER DATA (PII). Do not commit, share or upload.\n');
  const units = await plan();
  console.log(`export -> ${OUT}\n${units.length} units, page ${PAGE}, parallel ${PARALLEL}, <= ${limiter.maxDocsPerSec} docs/s, free ${freeGB().toFixed(1)} GB`);
  const errors = [];
  // run the last (biggest) unit alone at the end; the rest with PARALLEL workers
  const tail = units.length > 1 ? [units[units.length - 1]] : [];
  const head = units.slice(0, units.length - tail.length);
  let i = 0;
  const run = async (u) => {
    try { await exportUnit(u); } catch (e) { errors.push({ key: u.key, error: e.message }); console.error(`! ${u.key}: ${e.message}`); }
    writeSummary(units, t0, errors);
  };
  await Promise.all(Array.from({ length: PARALLEL }, async () => { while (i < head.length && !stopping) await run(head[i++]); }));
  for (const u of tail) if (!stopping) await run(u);
  const sum = writeSummary(units, t0, errors);
  console.log(`\nDONE ${sum.totals.done}/${sum.totals.units} units, ${sum.totals.docs} docs, ${(sum.totals.bytes / 1e9).toFixed(3)} GB, ${sum.runSeconds}s, ${stats.requests} requests, ${stats.retries} retries, ${errors.length} errors`);
  if (errors.length || sum.totals.done < sum.totals.units) process.exitCode = 1;
}
main().catch((e) => { console.error(e); process.exit(1); });
