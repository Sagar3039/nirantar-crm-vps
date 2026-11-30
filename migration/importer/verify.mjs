#!/usr/bin/env node
/**
 * Checks a load against the Firestore export (DESIGN.md section 7 step 2):
 *   1. counts per sub-account: contacts (live and Recycle Bin), per status, per tag; companies; tags; activities;
 *      conversations, workflows, opportunities, intake (lib/verifyMore.mjs, plus a sample of activities);
 *      tenancy tables;
 *   2. a random sample of contacts compared field by field: the mapped export row vs the PostgreSQL row, and the
 *      original Firestore document vs the document the API returns (contactDoc);
 *   3. search spot checks with the API's own queries (server/src/repo/contacts.js): email, phone, name.
 * Prints counts and field NAMES only, never values. Exit code 1 when something does not match.
 *
 *   node migration/importer/verify.mjs --export <dir> (--local-pg <dir> | IMPORT_DATABASE_URL=...) [--sub-account <id>]
 *        [--sample 200] [--seed 1] [--expect-db nirantar_staging] [--via host:port] [--report <file>] [--allow-partial]
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readCollection, collectionState } from "./lib/ndjson.mjs";
import { newContext, mapContact, mapCompany, mapRecycleBin, toIso, tagKey, CONTACT_COLUMNS } from "./lib/map.mjs";
import { openTarget, connectChecked, assertOutsideGit } from "./lib/db.mjs";
import { parseArgs } from "./load.mjs";
import { contactDoc } from "../../server/src/lib/contactModel.js";
import { searchContacts, countContacts } from "../../server/src/repo/contacts.js";
import { verifyMore } from "./lib/verifyMore.mjs";
import { verifyApps } from "./lib/apps.mjs";
import { verifyRecords } from "./lib/records.mjs";
import { verifySupport } from "./lib/support.mjs";
import { verifyMeta } from "./lib/meta.mjs";

/** Small seeded PRNG (mulberry32) so a sample can be repeated. */
function rng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const nested = (m, a) => { let x = m.get(a); if (!x) m.set(a, (x = {})); return x; };

/** Canonical form for comparisons: timestamps as ms, objects with sorted keys, Dates as ms. */
function canon(v, type) {
  if (v === undefined) v = null;
  if (type === "timestamptz") { const t = toIso(v); return t ? Date.parse(t) : null; }
  if (v instanceof Date) return v.getTime();
  if (Array.isArray(v)) return v.map((x) => canon(x));
  if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v).sort()) o[k] = canon(v[k]); return o; }
  return v;
}
const same = (a, b, type) => JSON.stringify(canon(a, type)) === JSON.stringify(canon(b, type));

/** How the API document should show an original Firestore field (the documented transformations). */
const TEXTISH = new Set(["first_name", "last_name", "email", "phone", "job_title", "status", "source", "assigned_to", "created_source",
  "last_activity_type", "updated_by", "updated_by_source", "created_by", "address1", "address", "city", "state", "country", "postal_code", "zip", "timezone"]);
function expectedDocValue(key, v, mapped) {
  if (key === "company") return mapped.company_name;
  if (key === "tags") return mapped.tags;
  if (key === "dnd") return mapped.dnd;
  if (key === "dnd_settings") return mapped.dnd_settings;
  if (key === "custom_fields" && v === null) return {};
  if ((key === "import_lists" || key === "additional_emails" || key === "additional_phones") && Array.isArray(v)) return mapped[key];
  if (TEXTISH.has(key) && (typeof v === "string" || typeof v === "number" || typeof v === "boolean")) { const s = String(v).trim(); return s === "" ? null : s; }
  return v;
}
const DOC_TIME_KEYS = new Set(["created_date", "updated_at", "last_activity_at"]);

export async function runVerify(opts, { log = console.log } = {}) {
  const dir = path.resolve(String(opts.export || ""));
  if (!opts.export || !fs.existsSync(dir)) throw new Error("--export <dir> is required.");
  const allowPartial = !!opts.allowPartial;
  const onlySub = opts.subAccount && opts.subAccount !== true ? String(opts.subAccount) : null;
  const sampleSize = Number(opts.sample || 200);
  const rand = rng(Number(opts.seed || 1));
  const ctx = newContext({ onlySub, keepOrphans: !!opts.keepOrphans, files: { base: opts.filesBase && opts.filesBase !== true ? opts.filesBase : "/api/v1/files/" } });
  const report = { startedAt: new Date().toISOString(), subAccount: onlySub, problems: [], counts: {}, sample: {}, search: {} };
  const problem = (p) => { report.problems.push(p); };

  for await (const r of readCollection(dir, "SubAccount", { allowPartial })) if (r.id && r.data) ctx.subAccounts.set(r.id, { agency_id: r.data.agency_id || null });
  if (collectionState(dir, "Company").exists) for await (const r of readCollection(dir, "Company", { allowPartial })) { const m = mapCompany(r, ctx); if (m.row) ctx.companies.set(m.row.id, m.row.sub_account_id); }

  const t = await openTarget(opts);
  const { client, database } = await connectChecked(t.url, { expectDb: opts.expectDb && opts.expectDb !== true ? opts.expectDb : null, allowProduction: !!opts.allowProduction });
  report.database = database;
  try {
    /* ---- 1. counts ---- */
    // export side
    const exp = { live: {}, bin: {}, status: new Map(), tag: new Map(), companies: {} };
    const sample = [];
    let seenLive = 0;
    const contactSt = collectionState(dir, "Contact");
    if (contactSt.exists && (contactSt.done || allowPartial)) {
      for await (const r of readCollection(dir, "Contact", { allowPartial })) {
        const m = mapContact(r, ctx);
        if (!m.row) continue;
        const s = m.row.sub_account_id;
        bump(exp.live, s);
        bump(nested(exp.status, s), m.row.status ?? "(none)");
        const tg = nested(exp.tag, s);
        for (const k of new Set(m.row.tags.map(tagKey))) bump(tg, k);
        // reservoir sample
        seenLive++;
        if (sample.length < sampleSize) sample.push({ rec: r, row: m.row });
        else { const j = Math.floor(rand() * seenLive); if (j < sampleSize) sample[j] = { rec: r, row: m.row }; }
      }
    } else problem("Contact export not finished: contact counts not checked");
    if (collectionState(dir, "RecycleBin").exists) {
      // a contact that is live in the export stays live (the loader never puts it back into the bin)
      const live = new Set();
      for await (const r of readCollection(dir, "Contact", { allowPartial })) live.add(r.id);
      for await (const r of readCollection(dir, "RecycleBin", { allowPartial })) { const m = mapRecycleBin(r, ctx); if (m.row && !live.has(m.row.id)) bump(exp.bin, m.row.sub_account_id); }
    }
    for (const [, sub] of ctx.companies) if (!onlySub || sub === onlySub) bump(exp.companies, sub);

    // database side
    const subFilter = onlySub ? "WHERE sub_account_id = $1" : "";
    const args = onlySub ? [onlySub] : [];
    const q = async (sql) => (await client.query(sql, args)).rows;
    const dbLive = Object.fromEntries((await q(`SELECT sub_account_id s, count(*)::int n FROM contacts ${subFilter ? subFilter + " AND" : "WHERE"} deleted_at IS NULL GROUP BY 1`)).map((x) => [x.s, x.n]));
    const dbBin = Object.fromEntries((await q(`SELECT sub_account_id s, count(*)::int n FROM contacts ${subFilter ? subFilter + " AND" : "WHERE"} deleted_at IS NOT NULL GROUP BY 1`)).map((x) => [x.s, x.n]));
    const dbCompanies = Object.fromEntries((await q(`SELECT sub_account_id s, count(*)::int n FROM companies ${subFilter ? subFilter + " AND" : "WHERE"} deleted_at IS NULL GROUP BY 1`)).map((x) => [x.s, x.n]));
    const dbTags = Object.fromEntries((await q(`SELECT sub_account_id s, count(*)::int n FROM account_tags ${subFilter} GROUP BY 1`)).map((x) => [x.s, x.n]));
    const dbActs = Object.fromEntries((await q(`SELECT sub_account_id s, count(*)::int n FROM activities ${subFilter} GROUP BY 1`)).map((x) => [x.s, x.n]));
    const dbStatus = new Map();
    for (const x of await q(`SELECT sub_account_id s, coalesce(status, '(none)') st, count(*)::int n FROM contacts ${subFilter ? subFilter + " AND" : "WHERE"} deleted_at IS NULL GROUP BY 1, 2`)) nested(dbStatus, x.s)[x.st] = x.n;
    const dbTag = new Map();
    for (const x of await q(`SELECT sub_account_id s, k, count(*)::int n FROM contacts, unnest(tag_keys) k ${subFilter ? subFilter + " AND" : "WHERE"} deleted_at IS NULL GROUP BY 1, 2`)) nested(dbTag, x.s)[x.k] = x.n;

    const subs = [...new Set([...Object.keys(exp.live), ...Object.keys(dbLive), ...Object.keys(exp.companies), ...Object.keys(dbCompanies)])].sort();
    const perSub = [];
    let i = 0;
    for (const s of subs) {
      const label = `sub-account #${++i}`;
      const row = { sub: s, contactsExport: exp.live[s] || 0, contactsDb: dbLive[s] || 0, binExport: exp.bin[s] || 0, binDb: dbBin[s] || 0, companiesExport: exp.companies[s] || 0, companiesDb: dbCompanies[s] || 0, tagsDb: dbTags[s] || 0, activitiesDb: dbActs[s] || 0 };
      const es = exp.status.get(s) || {}; const ds = dbStatus.get(s) || {};
      row.statusMismatches = [...new Set([...Object.keys(es), ...Object.keys(ds)])].filter((k) => (es[k] || 0) !== (ds[k] || 0)).length;
      const et = exp.tag.get(s) || {}; const dt = dbTag.get(s) || {};
      row.tagCountMismatches = [...new Set([...Object.keys(et), ...Object.keys(dt)])].filter((k) => (et[k] || 0) !== (dt[k] || 0)).length;
      row.ok = row.contactsExport === row.contactsDb && row.binExport === row.binDb && row.companiesExport === row.companiesDb && !row.statusMismatches && !row.tagCountMismatches;
      if (!row.ok) problem(`${label} (${s}): counts differ`);
      perSub.push(row);
    }
    report.counts.perSubAccount = perSub;
    // tags: every tag on a live contact must be in the tag list
    const missingTags = await q(`SELECT count(*)::int n FROM (SELECT DISTINCT c.sub_account_id, k FROM contacts c, unnest(c.tag_keys) k ${subFilter ? "WHERE c.sub_account_id = $1" : ""}) x
      WHERE NOT EXISTS (SELECT 1 FROM account_tags a WHERE a.sub_account_id = x.sub_account_id AND a.tag_key = x.k)`);
    report.counts.contactTagsMissingFromTagList = missingTags[0].n;
    if (missingTags[0].n) problem(`${missingTags[0].n} contact tags are not in account_tags`);
    // tenancy
    if (!onlySub) {
      const ten = {};
      for (const [key, table] of [["Users", "users"], ["Agency", "agencies"], ["SubAccount", "sub_accounts"], ["TenantLock", "tenant_locks"], ["SystemSettings", "platform_settings"]]) {
        const st = collectionState(dir, key);
        const db = (await client.query(`SELECT count(*)::int n FROM ${table}`)).rows[0].n;
        ten[key] = { export: st.docs, db };
        if (st.docs !== db) problem(`${key}: export ${st.docs} vs ${table} ${db}`);
      }
      const acc = (await client.query("SELECT count(*)::int n FROM user_subaccount_access")).rows[0].n;
      ten.user_subaccount_access = { db: acc };
      report.counts.tenancy = ten;
    }

    /* ---- 2. sample, field by field ---- */
    const ids = sample.map((x) => x.row.id);
    const dbRows = new Map((await client.query("SELECT * FROM contacts WHERE id = ANY($1::text[])", [ids])).rows.map((r) => [r.id, r]));
    const colMismatch = {}; const docMismatch = {}; const invalidTimes = {}; let missing = 0; let perfect = 0;
    for (const { rec, row } of sample) {
      const got = dbRows.get(row.id);
      if (!got) { missing++; continue; }
      let ok = true;
      for (const [c, type] of Object.entries(CONTACT_COLUMNS)) if (!same(row[c], got[c], type)) { bump(colMismatch, c); ok = false; }
      // the original document vs what the API returns
      const apiDoc = contactDoc(got);
      const orig = ctx.urls.rewrite ? JSON.parse(JSON.stringify(rec.data), (_k, v) => (typeof v === "string" ? ctx.urls.rewrite(v.replace(/\u0000/g, "")) : v)) : rec.data;
      for (const [k, v] of Object.entries(orig)) {
        if (k === "agency_id" && !v) continue;
        const want = expectedDocValue(k, v, row);
        const type = DOC_TIME_KEYS.has(k) ? "timestamptz" : undefined;
        if (type && v !== null && !toIso(v)) { bump(invalidTimes, k); continue; } // not a date in Firestore: replaced on load (loader warning)
        if (k === "company_id" && row.company_id === null) continue; // kept in extra, not linked (counted by the loader)
        if (!same(want, apiDoc[k], type)) { bump(docMismatch, k); ok = false; }
      }
      if (ok) perfect++;
    }
    report.sample = { size: sample.length, missingInDb: missing, identical: perfect, columnMismatches: colMismatch, documentFieldMismatches: docMismatch, invalidTimestampsInFirestore: invalidTimes };
    if (missing) problem(`${missing} sampled contacts missing in PostgreSQL`);
    if (Object.keys(colMismatch).length) problem(`sample: columns differ: ${Object.keys(colMismatch).join(", ")}`);
    if (Object.keys(docMismatch).length) problem(`sample: API document fields differ from Firestore: ${Object.keys(docMismatch).join(", ")}`);

    /* ---- 2b. activities, conversations, workflows, opportunities, intake (lib/verifyMore.mjs) ---- */
    if (!opts.contactsOnly) await verifyMore({ dir, client, ctx, onlySub, allowPartial, sampleSize, rand, problem, report });
    // documents, reputation, live chat, AI agents (lib/apps.mjs)
    if (!opts.contactsOnly) {
      const apps = await verifyApps({ dir, ctx: { ...ctx, onlySub }, client, usable: (k) => (collectionState(dir, k).exists ? "ok" : "missing"), readCollection });
      report.apps = apps.counts;
      for (const d of apps.diffs) problem(`apps: ${d}`);
      // WhatsApp / Meta / Social Planner (lib/meta.mjs)
      const meta = await verifyMeta({ dir, ctx: { ...ctx, onlySub }, client, usable: (k) => (collectionState(dir, k).exists ? "ok" : "missing"), readCollection });
      report.meta = meta.counts;
      for (const d of meta.diffs) problem(`meta: ${d}`);
      // smart lists, SMS templates, snippets, workflow folders, tasks, ... (lib/records.mjs)
      const records = await verifyRecords({ dir, ctx: { ...ctx, onlySub }, client, usable: (k) => (collectionState(dir, k).exists ? "ok" : "missing"), readCollection });
      report.records = records.counts;
      for (const d of records.diffs) problem(`records: ${d}`);
      // customer support + suggestions board (lib/support.mjs; platform-wide)
      const support = await verifySupport({ dir, ctx, client, usable: (k) => (collectionState(dir, k).exists ? "ok" : "missing"), readCollection });
      report.support = support.counts;
      for (const d of support.diffs) problem(`support: ${d}`);
    }

    /* ---- 3. search spot checks (the API's own queries) ---- */
    const search = { email: { tried: 0, found: 0, top20: 0 }, phone: { tried: 0, found: 0, top20: 0 }, name: { tried: 0, found: 0, top20: 0 } };
    const tStart = Date.now();
    for (const { row } of sample.slice(0, 60)) {
      if (!dbRows.has(row.id)) continue;
      const tries = [];
      if (row.email) tries.push(["email", row.email]);
      const digits = (row.phone || "").replace(/\D/g, "");
      if (digits.length >= 7) tries.push(["phone", digits.slice(-10)]);
      const name = [row.first_name, row.last_name].filter(Boolean).join(" ");
      if (name.trim()) tries.push(["name", name]);
      for (const [kind, text] of tries) {
        search[kind].tried++;
        if ((await countContacts(client, row.sub_account_id, { q: text, ids: [row.id] })) === 1) search[kind].found++;
        const top = await searchContacts(client, row.sub_account_id, text, { limit: 20 });
        if (top.some((x) => x.id === row.id)) search[kind].top20++;
      }
    }
    search.seconds = Math.round((Date.now() - tStart) / 100) / 10;
    report.search = search;
    for (const k of ["email", "phone", "name"]) if (search[k].found !== search[k].tried) problem(`search by ${k}: ${search[k].tried - search[k].found} of ${search[k].tried} not found`);
  } finally {
    await client.end().catch(() => {});
    await t.stop();
  }
  report.ok = report.problems.length === 0;
  report.finishedAt = new Date().toISOString();
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const opts = parseArgs(process.argv.slice(2));
  runVerify(opts)
    .then((r) => {
      const tot = r.counts.perSubAccount || [];
      const sum = (k) => tot.reduce((a, x) => a + x[k], 0);
      console.log(`sub-accounts: ${tot.length}, matching: ${tot.filter((x) => x.ok).length}`);
      console.log(`contacts export ${sum("contactsExport")} / db ${sum("contactsDb")}; recycle bin ${sum("binExport")} / ${sum("binDb")}; companies ${sum("companiesExport")} / ${sum("companiesDb")}; tags db ${sum("tagsDb")}; activities db ${sum("activitiesDb")}`);
      if (r.counts.tenancy) console.log(`tenancy: ${Object.entries(r.counts.tenancy).map(([k, v]) => `${k} ${v.export ?? "-"}/${v.db}`).join(", ")}`);
      console.log(`sample ${r.sample.size}: identical ${r.sample.identical}, missing ${r.sample.missingInDb}, column mismatches ${JSON.stringify(r.sample.columnMismatches)}, document field mismatches ${JSON.stringify(r.sample.documentFieldMismatches)}`);
      console.log(`search: ${JSON.stringify(r.search)}`);
      for (const [k, v] of Object.entries(r.more || {})) console.log(`${k}: ${v.note || `export ${v.export ?? "-"} / db ${v.db}${v.differing ? `, ${v.differing} sub-account(s) differ` : ""}`}`);
      if (r.activitySample) console.log(`activity sample ${r.activitySample.size}: identical ${r.activitySample.identical}, missing ${r.activitySample.missingInDb}, column mismatches ${JSON.stringify(r.activitySample.columnMismatches)}, document field mismatches ${JSON.stringify(r.activitySample.documentFieldMismatches)}`);
      console.log(r.ok ? "VERIFY OK" : `VERIFY: ${r.problems.length} problem(s):\n  ${r.problems.join("\n  ")}`);
      const out = opts.report && opts.report !== true ? path.resolve(opts.report) : path.join(path.resolve(opts.export, "..", "..", "importer-reports"), `verify-${r.startedAt.replace(/[:.]/g, "-").slice(0, 19)}.json`);
      assertOutsideGit(path.dirname(out));
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(r, null, 1));
      console.log(`report: ${out}`);
      if (!r.ok) process.exitCode = 1;
    })
    .catch((e) => { console.error(`verify failed: ${e.message}`); process.exitCode = 1; });
}
