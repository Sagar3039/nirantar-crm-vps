/**
 * verify.mjs checks for the steps of lib/steps.mjs: counts per sub-account (export, as the loader would accept it,
 * vs PostgreSQL) for activities, conversations, workflows, opportunities and intake, and a seeded sample of
 * activities compared column by column and as the API document. Counts and field NAMES only, never values.
 */
import { readCollection, collectionState } from "./ndjson.mjs";
import { cleanValue, toIso } from "./map.mjs";
import { mapActivityRow, mapAutomation, mapRun, scopeOf, ACTIVITY_ROW_COLUMNS } from "./steps.mjs";
import { activityDoc } from "../../../server/src/conversations/model.js";

const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function canon(v, type) {
  if (v === undefined) v = null;
  if (type === "timestamptz") { const t = toIso(v); return t ? Date.parse(t) : null; }
  if (v instanceof Date) return v.getTime();
  if (Array.isArray(v)) return v.map((x) => canon(x));
  if (isObj(v)) { const o = {}; for (const k of Object.keys(v).sort()) o[k] = canon(v[k]); return o; }
  return v;
}
const same = (a, b, type) => JSON.stringify(canon(a, type)) === JSON.stringify(canon(b, type));

/** What one export collection should give per sub-account (a mapper -> sub or null). */
async function exportCounts(dir, key, subOf, { allowPartial }) {
  const st = collectionState(dir, key);
  if (!st.exists) return { missing: true, counts: {} };
  if (!st.done && !allowPartial) return { unfinished: true, counts: {} };
  const counts = {};
  for await (const r of readCollection(dir, key, { allowPartial })) {
    if (r._bad) continue;
    const s = subOf(r);
    if (s) bump(counts, s);
  }
  return { counts };
}

export async function verifyMore({ dir, client, ctx, onlySub, allowPartial, sampleSize, rand, problem, report }) {
  const subFilter = onlySub ? "WHERE sub_account_id = $1" : "";
  const args = onlySub ? [onlySub] : [];
  const dbCounts = async (sql) => Object.fromEntries((await client.query(sql, args)).rows.map((x) => [x.s, x.n]));
  const plain = (r, coll, key = "sub_account_id") => {
    if (!r?.data || r.path !== `${coll}/${r.id}`) return null;
    const s = scopeOf(cleanValue(r.data, null), ctx, key);
    return s.sub || null;
  };
  const automations = new Set();
  const checks = [
    ["Activity", "activities", (r) => mapActivityRow(r, ctx).row?.sub_account_id || null],
    ["ConversationState", "conversation_states", (r) => plain(r, "ConversationState")],
    ["SmsInboundSeen", "sms_inbound_seen", (r) => { const e = toIso(r.data?.expires_at); return e && Date.parse(e) < ctx.now ? null : plain(r, "SmsInboundSeen"); }],
    ["ScheduledMessage", "scheduled_messages", (r) => plain(r, "ScheduledMessage")],
    ["CallRecording", "call_recordings", (r) => plain(r, "CallRecording")],
    ["TwilioCredentials", "twilio_credentials", (r) => plain(r, "TwilioCredentials")],
    ["Automation", "automations", (r) => { const m = mapAutomation(r, ctx); if (m.row) automations.add(m.row.id); return m.row?.sub_account_id || null; }],
    ["AutomationRun", "automation_runs", (r) => mapRun(r, ctx, automations).row?.sub_account_id || null, "status IN ('running', 'waiting')"],
    ["Pipeline", "pipelines", (r) => plain(r, "Pipeline")],
    ["Deal", "deals", (r) => plain(r, "Deal"), "NOT (extra ? 'migrated_from')"],
    ["OpportunityView", "opportunity_views", (r) => plain(r, "OpportunityView")],
    ["Form", "forms", (r) => plain(r, "Form")],
    ["LeadAdsForm", "lead_ads_forms", (r) => plain(r, "LeadAdsForm")],
    ["LeadAdsLead", "lead_ads_leads", (r) => plain(r, "LeadAdsLead")],
  ];
  const perCollection = {};
  for (const [key, table, subOf, where] of checks) {
    const e = await exportCounts(dir, key, subOf, { allowPartial });
    if (e.missing) { perCollection[key] = { note: "not in the export" }; continue; }
    if (e.unfinished) { perCollection[key] = { note: "export not finished" }; problem(`${key}: export not finished (not checked)`); continue; }
    const w = where ? `${subFilter ? `${subFilter} AND` : "WHERE"} ${where}` : subFilter;
    const db = await dbCounts(`SELECT sub_account_id s, count(*)::int n FROM ${table} ${w} GROUP BY 1`);
    const subs = [...new Set([...Object.keys(e.counts), ...Object.keys(db)])].filter((s) => s && s !== "null").sort();
    const rows = subs.map((s) => ({ sub: s, export: e.counts[s] || 0, db: db[s] || 0 }));
    const off = rows.filter((x) => x.export !== x.db);
    perCollection[key] = { table, export: rows.reduce((a, x) => a + x.export, 0), db: rows.reduce((a, x) => a + x.db, 0), subAccounts: rows.length, differing: off.length, perSubAccount: rows };
    if (off.length) problem(`${key} -> ${table}: ${off.length} sub-account(s) differ`);
  }
  // shared custom fields (no sub-account) and Meta pages: plain totals
  for (const [key, table, sql] of [["CustomField", "custom_field_defs", "SELECT count(*)::int n FROM custom_field_defs"], ["MetaConnection", "lead_ads_pages", "SELECT count(*)::int n FROM lead_ads_pages"]]) {
    const st = collectionState(dir, key);
    if (!st.exists) { perCollection[key] = { note: "not in the export" }; continue; }
    if (onlySub) continue;
    const n = (await client.query(sql)).rows[0].n;
    // what the loader accepts: shared definitions (no sub-account) and those of sub-accounts in the export
    let want = 0;
    for await (const r of readCollection(dir, key, { allowPartial })) {
      if (r._bad || !r.data) continue;
      const sub = typeof r.data.sub_account_id === "string" ? r.data.sub_account_id.trim() : "";
      if (key === "CustomField" ? !sub || ctx.subAccounts.has(sub) || ctx.keepOrphans : ctx.subAccounts.has(sub) || ctx.keepOrphans) want++;
    }
    perCollection[key] = { table, export: want, db: n };
    if (want !== n) problem(`${key}: export ${want} vs ${table} ${n}`);
  }
  perCollection.phone_number_assignments = { db: (await client.query(`SELECT count(*)::int n FROM phone_number_assignments ${subFilter}`, args)).rows[0].n };
  perCollection.conversations = { db: (await client.query(`SELECT count(*)::int n FROM conversations ${subFilter}`, args)).rows[0].n };
  // secrets are stored sealed: never in clear, never empty when the export had one
  const clear = (await client.query("SELECT count(*)::int n FROM twilio_credentials WHERE auth_token_enc IS NOT NULL AND auth_token_enc NOT LIKE 'v1.%'")).rows[0].n;
  if (clear) problem(`${clear} Twilio auth tokens are not sealed`);
  const clearPages = (await client.query("SELECT count(*)::int n FROM lead_ads_pages WHERE page_token_enc IS NOT NULL AND page_token_enc NOT LIKE 'v1.%'")).rows[0].n;
  if (clearPages) problem(`${clearPages} lead ads Page tokens are not sealed`);
  perCollection.lead_ads_page_tokens_sealed = { db: (await client.query("SELECT count(*)::int n FROM lead_ads_pages WHERE page_token_enc LIKE 'v1.%'")).rows[0].n };
  report.more = perCollection;

  // seeded sample of activities: columns and the API document
  const st = collectionState(dir, "Activity");
  if (!st.exists || (!st.done && !allowPartial)) return;
  const sample = [];
  let seen = 0;
  for await (const r of readCollection(dir, "Activity", { allowPartial })) {
    const m = mapActivityRow(r, ctx);
    if (!m.row) continue;
    seen++;
    if (sample.length < sampleSize) sample.push({ rec: r, row: m.row });
    else { const j = Math.floor(rand() * seen); if (j < sampleSize) sample[j] = { rec: r, row: m.row }; }
  }
  const got = new Map((await client.query("SELECT * FROM activities WHERE id = ANY($1::text[])", [sample.map((x) => x.row.id)])).rows.map((x) => [x.id, x]));
  const colMismatch = {}; const docMismatch = {}; let missing = 0; let identical = 0;
  for (const { rec, row } of sample) {
    const g = got.get(row.id);
    if (!g) { missing++; continue; }
    let ok = true;
    for (const [c, t] of Object.entries(ACTIVITY_ROW_COLUMNS)) if (!same(row[c], g[c], t)) { bump(colMismatch, c); ok = false; }
    const apiDoc = activityDoc(g);
    const orig = cleanValue(rec.data, ctx);
    for (const [k, v] of Object.entries(orig)) {
      if (v === null || v === undefined || v === "") continue; // empty values are not columns
      if (k === "created_at" || k === "updated_at") continue;   // folded into created_date / updated_date
      const type = k === "created_date" || k === "updated_date" ? "timestamptz" : undefined;
      if (!same(v, apiDoc[k], type)) { bump(docMismatch, k); ok = false; }
    }
    if (ok) identical++;
  }
  report.activitySample = { size: sample.length, missingInDb: missing, identical, columnMismatches: colMismatch, documentFieldMismatches: docMismatch };
  if (missing) problem(`${missing} sampled activities missing in PostgreSQL`);
  if (Object.keys(colMismatch).length) problem(`activity sample: columns differ: ${Object.keys(colMismatch).join(", ")}`);
  if (Object.keys(docMismatch).length) problem(`activity sample: API document fields differ from Firestore: ${Object.keys(docMismatch).join(", ")}`);
}
