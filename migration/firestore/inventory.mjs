#!/usr/bin/env node
// READ-ONLY inventory of the nirantarcrm Firestore database: collections, subcollections, counts, field schema.
// Writes migration/firestore/inventory.json (schema only, no customer values).
// Usage: node migration/firestore/inventory.mjs [--sample 500] [--subSample 25] [--only A,B]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listCollectionIds, count, queryPage, relPath, stats, limiter } from './lib/rest.mjs';
import { SchemaStats, shapeFromSchema } from './lib/schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (x.startsWith('--') ? a.concat([[x.slice(2), arr[i + 1]?.startsWith('--') || arr[i + 1] == null ? true : arr[i + 1]]]) : a), []));
const SAMPLE = Number(args.sample || 500);
const SUB_SAMPLE = Number(args.subSample || 25);
const OUT = path.join(HERE, 'inventory.json');

const SCOPE_FIELDS = ['sub_account_id', 'account_id', 'agency_id', 'subAccountId', 'accountId', 'agencyId', 'location_id', 'user_id', 'uid'];

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

async function sampleDocs(collectionId, opts) {
  const docs = []; let after = null;
  while (docs.length < SAMPLE) {
    const want = Math.min(300, SAMPLE - docs.length);
    const page = await queryPage(collectionId, { ...opts, afterName: after, limit: want });
    await limiter.take(page.length || 1);
    docs.push(...page);
    if (page.length < want) break;
    after = page[page.length - 1].name;
  }
  return docs;
}

function scopeOf(schema) {
  const out = {};
  for (const f of SCOPE_FIELDS) { const e = schema.fields.find((x) => x.path === f); if (e) out[f] = e.presentPct; }
  return out;
}

// ---- code cross-reference ----
function walkFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, acc);
    else if (/\.(m?jsx?|tsx?)$/.test(e.name) && !/\.test\.|__tests__|\.spec\./.test(p)) acc.push(p);
  }
  return acc;
}
function codeXref(names) {
  const files = [...walkFiles(path.join(REPO, 'functions/src')), ...walkFiles(path.join(REPO, 'src'))];
  const res = Object.fromEntries(names.map((n) => [n, { direct: {}, literal: {} }]));
  const set = new Set(names);
  const direct = /collection(?:Group)?\(\s*(?:[\w.$]+(?:\(\))?\s*,\s*)?["'`]([A-Za-z_]+)["'`]/g;
  const literal = /["'`]([A-Z][A-Za-z_]+|Users)["'`]/g;
  for (const f of files) {
    const rel = path.relative(REPO, f).replace(/\\/g, '/');
    const mod = rel.startsWith('functions/src/') ? 'functions/' + rel.split('/')[2].replace(/\.js$/, '')
      : rel.startsWith('src/pages/') || rel.startsWith('src/components/') ? rel.split('/').slice(0, 3).join('/').replace(/\.jsx?$/, '') : rel.split('/').slice(0, 2).join('/');
    const modK = rel === 'functions/src/billing/lifecycle.js' ? 'functions/billing:lifecycle' : mod;
    const txt = fs.readFileSync(f, 'utf8');
    for (const m of txt.matchAll(direct)) if (set.has(m[1])) res[m[1]].direct[modK] = (res[m[1]].direct[modK] || 0) + 1;
    for (const m of txt.matchAll(literal)) if (set.has(m[1])) res[m[1]].literal[modK] = (res[m[1]].literal[modK] || 0) + 1;
  }
  const top = (o, k = 3) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, k).map(([m, n]) => `${m} (${n})`);
  return Object.fromEntries(names.map((n) => {
    const r = res[n]; const d = top(r.direct), l = top(r.literal);
    // cross-cutting modules (tenant deletion/export, migrations, snapshots, shared lib) touch everything; don't let them "own"
    const CROSS = /^functions\/(billing:lifecycle|dataRights|migrations|snapshots|recycleBin|lib|accountExport|audit|observability)$/;
    const rank = (o, pred) => Object.entries(o).filter(([m]) => pred(m)).sort((a, b) => b[1] - a[1])[0];
    const fn = (m) => m.startsWith('functions/') && !CROSS.test(m);
    const owner = (rank(r.direct, fn) || rank(r.literal, fn) || rank(r.direct, (m) => m.startsWith('src/')) || rank(r.direct, () => true) || rank(r.literal, (m) => m.startsWith('src/')) || rank(r.literal, () => true) || [null])[0];
    return [n, { owner, directRefs: d, literalRefs: l, totalDirect: Object.values(r.direct).reduce((a, b) => a + b, 0), totalLiteral: Object.values(r.literal).reduce((a, b) => a + b, 0) }];
  }));
}

function tenantLists() {
  // lifecycle.js lists which collections are deleted per tenant / agency (useful "scope" evidence)
  try {
    const t = fs.readFileSync(path.join(REPO, 'functions/src/billing/lifecycle.js'), 'utf8');
    const grab = (name) => { const m = t.match(new RegExp(`const ${name}\\s*=\\s*\\[([\\s\\S]*?)\\]`)); return m ? [...m[1].matchAll(/["']([A-Za-z_]+)["']/g)].map((x) => x[1]) : []; };
    return { TENANT_COLLECTIONS: grab('TENANT_COLLECTIONS'), AGENCY_COLLECTIONS: grab('AGENCY_COLLECTIONS'), DOC_PER_SUB_ACCOUNT: grab('DOC_PER_SUB_ACCOUNT') };
  } catch { return {}; }
}

async function main() {
  const t0 = Date.now();
  let top = await listCollectionIds('');
  if (args.only) top = top.filter((c) => String(args.only).split(',').includes(c));
  console.log(`${top.length} top-level collections`);

  const subFound = new Map(); // subId -> Set(parent collection pattern)
  const collections = await pool(top, 4, async (c) => {
    const n = await count(c);
    const docs = await sampleDocs(c, {});
    const s = new SchemaStats(); for (const d of docs) s.add(d.fields);
    const subs = new Set();
    for (const d of docs.slice(0, SUB_SAMPLE)) for (const id of await listCollectionIds(relPath(d.name))) subs.add(id);
    for (const id of subs) { if (!subFound.has(id)) subFound.set(id, new Set()); subFound.get(id).add(c); }
    const schema = s.toJSON();
    console.log(`  ${c}: ${n} docs, sampled ${docs.length}, ${schema.fields.length} field paths${subs.size ? `, subs: ${[...subs].join(',')}` : ''}`);
    return { name: c, path: c, level: 0, count: n, sampled: docs.length, subcollections: [...subs], scope: scopeOf(schema), schema, shape: shapeFromSchema(schema) };
  });

  // Subcollections: count + schema via collection-group query from the root; recurse one more level.
  const subcollections = [];
  const queue = [...subFound.keys()].map((id) => ({ id, level: 1 }));
  const done = new Set();
  while (queue.length) {
    const { id, level } = queue.shift();
    if (done.has(id)) continue; done.add(id);
    const n = await count(id, { allDescendants: true });
    const docs = (await sampleDocs(id, { allDescendants: true })).filter((d) => relPath(d.name).split('/').length > 2);
    const s = new SchemaStats(); for (const d of docs) s.add(d.fields);
    const parents = new Set(docs.map((d) => relPath(d.name).split('/').slice(0, -2).map((p, i) => (i % 2 ? '{id}' : p)).join('/')));
    const subs = new Set();
    if (level < 3) for (const d of docs.slice(0, SUB_SAMPLE)) for (const x of await listCollectionIds(relPath(d.name))) subs.add(x);
    for (const x of subs) queue.push({ id: x, level: level + 1 });
    const topLevelSameName = top.includes(id);
    const schema = s.toJSON();
    console.log(`  [sub] ${id}: group count ${n}${topLevelSameName ? ' (includes top-level docs of same name)' : ''}, parents ${[...parents].join(' | ')}`);
    subcollections.push({ name: id, level, parentPatterns: [...parents], groupCount: n, groupCountIncludesTopLevel: topLevelSameName, sampled: docs.length, subcollections: [...subs], scope: scopeOf(schema), schema, shape: shapeFromSchema(schema) });
  }

  const xref = codeXref([...top, ...subcollections.map((s) => s.name)]);
  for (const c of collections) c.code = xref[c.name];
  for (const c of subcollections) c.code = xref[c.name];
  const lists = tenantLists();
  for (const c of collections) c.lifecycle = Object.entries(lists).filter(([, v]) => v.includes(c.name)).map(([k]) => k);

  const inv = {
    generatedAt: new Date().toISOString(), project: 'nirantarcrm', database: '(default)',
    note: 'Schema only: field names and types from a sample of documents (first N by document id). No customer values.',
    sampleSize: SAMPLE, subcollectionProbeDocsPerCollection: SUB_SAMPLE,
    totals: { topLevelCollections: collections.length, topLevelDocs: collections.reduce((a, c) => a + c.count, 0), subcollectionGroups: subcollections.length },
    requests: stats.requests, seconds: Math.round((Date.now() - t0) / 1000),
    collections, subcollections,
  };
  fs.writeFileSync(OUT, JSON.stringify(inv, null, 1));
  console.log(`wrote ${OUT} in ${inv.seconds}s, ${stats.requests} requests`);
}
main().catch((e) => { console.error(e); process.exit(1); });
