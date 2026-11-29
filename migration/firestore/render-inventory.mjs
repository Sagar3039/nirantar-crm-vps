#!/usr/bin/env node
// Renders docs/vps/INVENTORY.md from migration/firestore/inventory.json.
// With --export <dir>: also folds in the export's summary.json (counts, bytes, time) and replaces the sampled schema
// with the full-export schema (<dir>/<key>.schema.json: field names/types only), then rewrites inventory.json.
// Nothing from the export's NDJSON (customer data) is read.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shapeFromSchema, redactKey } from './lib/schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const INV = path.join(HERE, 'inventory.json');
const OUT_MD = path.join(REPO, 'docs/vps/INVENTORY.md');
const argv = process.argv.slice(2);
const exportDir = argv.includes('--export') ? argv[argv.indexOf('--export') + 1] : null;

const inv = JSON.parse(fs.readFileSync(INV, 'utf8'));
let summary = null;
if (exportDir) {
  summary = JSON.parse(fs.readFileSync(path.join(exportDir, 'summary.json'), 'utf8'));
  const by = Object.fromEntries(summary.collections.map((c) => [c.key, c]));
  const fold = (c, key) => {
    const s = by[key]; if (!s) return;
    c.export = { docs: s.docs, bytes: s.bytes, seconds: s.seconds, done: s.done };
    const f = path.join(exportDir, `${key}.schema.json`);
    if (fs.existsSync(f)) {
      const sch = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (!sch.partial) { c.schema = sch; c.schemaSource = 'full-export'; c.shape = shapeFromSchema(sch); }
    }
  };
  for (const c of inv.collections) fold(c, c.name);
  for (const c of inv.subcollections) fold(c, `_group.${c.name}`);
  inv.export = { finishedAt: summary.updatedAt, totals: summary.totals, runSeconds: summary.runSeconds, requests: summary.requests, retries: summary.retries, errors: summary.errors.length, dir: path.resolve(exportDir) };
}

// Re-apply key redaction to every schema path (defence in depth: schema files may come from an older redaction rule).
function sanitize(schema) {
  const merged = new Map();
  for (const f of schema.fields) {
    const p = f.path.split('.').map((seg) => { const arr = seg.endsWith('[]'); const k = arr ? seg.slice(0, -2) : seg; return redactKey(k) + (arr ? '[]' : ''); }).join('.');
    const m = merged.get(p) || { path: p, presentPct: 0, types: {} };
    m.presentPct = Math.max(m.presentPct, f.presentPct);
    for (const [t, n] of Object.entries(f.types)) m.types[t] = (m.types[t] || 0) + n;
    merged.set(p, m);
  }
  schema.fields = [...merged.values()].sort((a, b) => a.path.localeCompare(b.path));
  return schema;
}
for (const c of [...inv.collections, ...inv.subcollections]) { sanitize(c.schema); c.shape = shapeFromSchema(c.schema); }
fs.writeFileSync(INV, JSON.stringify(inv, null, 1));

const fmt = (n) => Number(n).toLocaleString('en-US');
const mb = (b) => (b / 1e6).toFixed(b < 1e5 ? 3 : 1);
const dur = (s) => (s >= 3600 ? `${(s / 3600).toFixed(1)} h` : s >= 60 ? `${(s / 60).toFixed(1)} min` : `${Math.round(s)} s`);
const esc = (s) => String(s).replace(/\|/g, '\\|');
const types = (t) => Object.entries(t).sort((a, b) => b[1] - a[1]).map(([k]) => k).join(', ');
const scopeStr = (sc) => Object.entries(sc || {}).filter(([, p]) => p > 0).map(([k, p]) => `${k} ${p}%`).join(', ') || '—';
const scoped = (sc) => ['sub_account_id', 'account_id', 'subAccountId', 'accountId'].some((k) => (sc?.[k] || 0) >= 50) ? 'sub-account'
  : ['agency_id', 'agencyId'].some((k) => (sc?.[k] || 0) >= 50) ? 'agency' : Object.values(sc || {}).some((p) => p > 0) ? 'partial' : 'global';

const L = [];
L.push('# Firestore data inventory (nirantarcrm)', '');
L.push(`Generated ${inv.generatedAt.slice(0, 10)} by \`migration/firestore/inventory.mjs\` (read-only REST: listCollectionIds, COUNT aggregation, runQuery) and rendered by \`migration/firestore/render-inventory.mjs\`. Machine-readable copy: [\`migration/firestore/inventory.json\`](../../migration/firestore/inventory.json).`, '');
L.push('This file holds **schema and counts only** — field names, types, presence and redacted shapes. No customer values. The exported data itself lives outside every git repository (see "Export" below).', '');
L.push('Scope column: `sub-account` = a sub-account id field (`sub_account_id` / `account_id` / camelCase variants) on ≥ 50 % of docs; `agency` = only an agency id; `partial` = some docs carry one; `global` = none (platform-wide or keyed by document id, e.g. `Users/{uid}`, `BillingAccount/sub_{id}`). Owner = the `functions/src` module (else `src` area) with the most `collection("X")` references.', '');
L.push('## Totals', '');
L.push(`- Top-level collections: **${inv.totals.topLevelCollections}**, documents: **${fmt(inv.totals.topLevelDocs)}**`);
L.push(`- Subcollection groups found: **${inv.totals.subcollectionGroups}** (${inv.subcollections.map((s) => `\`${s.parentPatterns.join('`, `') || '?'}/${s.name}\` ${fmt(s.groupCount)}`).join('; ') || 'none'}) — probed with listCollectionIds on the first ${inv.subcollectionProbeDocsPerCollection} docs of every collection, plus code search`);
L.push(`- Schema source: ${inv.export ? 'full export (every document) where available, else' : ''} first ${inv.sampleSize} documents by id per collection`);
if (inv.export) {
  const t = inv.export.totals;
  L.push(`- Export: **${fmt(t.docs)} documents**, **${mb(t.bytes)} MB** NDJSON, ${t.done}/${t.units} collections complete, ${dur(inv.export.runSeconds)} wall time, ${fmt(inv.export.requests)} requests, ${inv.export.retries} retries, ${inv.export.errors} errors (finished ${inv.export.finishedAt.slice(0, 16).replace('T', ' ')} UTC)`);
}
L.push('');

const all = [...inv.collections].sort((a, b) => b.count - a.count);
L.push('## Biggest collections', '');
L.push('| Collection | Docs | Export MB |', '|---|---:|---:|');
for (const c of all.slice(0, 10)) L.push(`| ${c.name} | ${fmt(c.count)} | ${c.export ? mb(c.export.bytes) : '—'} |`);
L.push('');

L.push('## Collections', '');
L.push('| Collection | Docs | Scope | Scope fields (% of docs) | Owner module | Top code refs | Subcollections | Lifecycle list | Fields | Export MB | Export time |');
L.push("|---|---:|---|---|---|---|---|---|---:|---:|---:|");
for (const c of [...inv.collections].sort((a, b) => a.name.localeCompare(b.name))) {
  L.push(`| ${c.name} | ${fmt(c.count)} | ${scoped(c.scope)} | ${scopeStr(c.scope)} | ${c.code?.owner ? `\`${c.code.owner}\`` : '— (no code refs)'} | ${(c.code?.directRefs || []).join('; ') || '—'} | ${c.subcollections.join(', ') || '—'} | ${(c.lifecycle || []).join(', ') || '—'} | ${c.schema.fields.filter((f) => !f.path.includes('.') && !f.path.includes('[')).length} | ${c.export ? mb(c.export.bytes) : '—'} | ${c.export ? dur(c.export.seconds) : '—'} |`);
}
L.push('');
if (inv.subcollections.length) {
  L.push('## Subcollections', '');
  L.push('| Subcollection | Parent path(s) | Docs (collection group) | Scope | Owner module | Export MB |', '|---|---|---:|---|---|---:|');
  for (const s of inv.subcollections) L.push(`| ${s.name} | ${s.parentPatterns.map((p) => `\`${p}\``).join(', ')} | ${fmt(s.groupCount)}${s.groupCountIncludesTopLevel ? ' (incl. top-level)' : ''} | ${scoped(s.scope)} (${scopeStr(s.scope)}) | ${s.code?.owner ? `\`${s.code.owner}\`` : '—'} | ${s.export ? mb(s.export.bytes) : '—'} |`);
  L.push('');
}

const noCode = inv.collections.filter((c) => !c.code?.totalDirect && !c.code?.totalLiteral).map((c) => c.name);
const zero = inv.collections.filter((c) => c.count === 0).map((c) => c.name);
L.push('## Notes', '');
if (noCode.length) L.push(`- In the database but not referenced by name in \`functions/src\` or \`src\`: ${noCode.join(', ')}.`);
if (zero.length) L.push(`- Collections that exist but have 0 documents (only phantom parents of subcollections, or emptied): ${zero.join(', ')}.`);
L.push('- Dates: most app timestamps are stored as ISO **strings** (`created_at`, `updated_at`), not Firestore timestamps; the type column shows which. Plan Postgres columns accordingly (`timestamptz` with a parse step).');
L.push('- Map fields keyed by data (ids, emails, dates) are collapsed to `<key>`/`<id>`/`<email>` in the schema so no values leak.', '');

if (inv.export) {
  L.push('## Export', '');
  L.push('- Tool: `node migration/firestore/export.mjs` (read-only, resumable per collection via `<name>.checkpoint.json`, ≤ 400 docs/s, retries 429/5xx with backoff).');
  const diffs = [...inv.collections, ...inv.subcollections].filter((c) => c.export && c.export.docs !== (c.count ?? c.groupCount));
  L.push('- Exported vs COUNT snapshot (the app stayed live during the export, so collections kept changing): ' + (diffs.map((c) => c.name + ' ' + fmt(c.export.docs) + ' exported vs ' + fmt(c.count ?? c.groupCount) + ' counted').join('; ') || 'all equal') + '. It is a rolling copy, not a consistent snapshot; the final cutover needs a write freeze or a delta pass on `updateTime`.');
  L.push(`- Location: \`${inv.export.dir || '(see summary)'}\` — **outside any git repo**; contains real customer data (PII). Do not commit, upload or share. \`.gitignore\` also blocks \`*.ndjson\`, checkpoints and \`nirantar-migration-data/\`.`);
  L.push('- Format: one NDJSON file per top-level collection (`<Collection>.ndjson`) and per subcollection group (`_group.<sub>.ndjson`); one line per document `{"path","id","createTime","updateTime","data"}`; timestamps → ISO strings, references → `Coll/id` paths, geopoints → `{latitude,longitude}`, bytes → base64. `summary.json` has counts/bytes/time per file; `<key>.schema.json` the full field schema.', '');
}

L.push('## Field schema per collection', '');
L.push('Top-level fields and one nested level (full nested paths in `inventory.json`). `%` = share of documents that have the field.', '');
for (const c of [...inv.collections, ...inv.subcollections.map((s) => ({ ...s, name: `${s.parentPatterns[0] || '?'}/${s.name}`, count: s.groupCount }))].sort((a, b) => a.name.localeCompare(b.name))) {
  const rows = c.schema.fields.filter((f) => f.path.split(/\.|\[\]\./).length <= 2 && (f.path.split('.').length <= 2));
  L.push(`<details><summary><b>${c.name}</b> — ${fmt(c.count)} docs, ${c.schema.fields.length} field paths (${c.schemaSource === 'full-export' ? 'all docs' : `sample of ${c.schema.docsScanned}`})</summary>`, '');
  L.push('| Field | Types | % |', '|---|---|---:|');
  const shown = rows.slice(0, 120);
  for (const f of shown) L.push(`| \`${esc(f.path)}\` | ${types(f.types)} | ${f.presentPct} |`);
  if (rows.length > shown.length) L.push(`| … ${rows.length - shown.length} more | | |`);
  L.push('', '</details>', '');
}

fs.mkdirSync(path.dirname(OUT_MD), { recursive: true });
fs.writeFileSync(OUT_MD, L.join('\n') + '\n');
console.log(`wrote ${OUT_MD}`);
