/**
 * Loader steps beyond contacts (load.mjs): the Activity collection, conversations, workflows, opportunities and
 * intake (forms, custom fields, lead ads). Each step reads finished export collections, maps documents with the
 * server's own mappers / upserts where they exist, and writes in the importer's session (crm.suppress_outbox = on).
 *
 *   activities     Activity                -> activities (conversations/model.js activityRowFromDoc; batched upsert, only
 *                                             changed rows rewritten). The conversations summary fills itself (triggers).
 *   conversations  TwilioCredentials       -> twilio_credentials + phone_number_assignments (repo.upsertTwilioCredDoc;
 *                                             secrets sealed with CREDENTIALS_KEY from the environment, never printed)
 *                  ConversationState       -> conversation_states (repo.upsertConversationStateDoc)
 *                  SmsInboundSeen          -> sms_inbound_seen (repo.markInboundSeen + the export's times; expired skipped)
 *                  ScheduledMessage        -> scheduled_messages (repo.upsertScheduledMessageDoc). Pending ones are loaded
 *                                             as "canceled" unless --keep-scheduled (cutover only): Firebase still sends them.
 *                  CallRecording           -> call_recordings (repo.upsertCallRecordingDoc, legal holds kept)
 *                  TriggerLink             -> trigger_links (counters; clicks are not copied)
 *                  SmsProviderConfig / DltRegistry / DltTemplate -> sms_provider_configs (key + token sealed) / dlt_registry / dlt_templates
 *                  EmailSettings (from / name / reply-to, mode; a workspace's own SendGrid key / AWS keys sealed with
 *                                             CREDENTIALS_KEY) / EmailDomain (re-verified on the VPS) -> email_sender_settings / email_domains
 *   workflows      Automation              -> automations (+ automation_secrets for inbound-webhook secrets, never in doc)
 *                  AutomationVersion       -> automation_versions
 *                  AutomationRun           -> automation_runs: active runs (running / waiting) only, unless --all-runs
 *   opportunities  Pipeline, Deal (+ legacy Opportunity), OpportunityView -> pipelines, deals, opportunity_views
 *   intake         Form, CustomField, MetaConnection, LeadAdsForm, LeadAdsLead -> forms, custom_field_defs, lead_ads_pages
 *                  (Page token sealed with CREDENTIALS_KEY), lead_ads_forms (form -> field mapping; a newer VPS save is
 *                  kept), lead_ads_leads (lead log / dedupe keys, never queued)
 *                                             (server/src/repo/intake.js upsert*Doc)
 */
import { readCollection } from "./ndjson.mjs";
import { cleanValue, toIso } from "./map.mjs";
import { upsertSql, runUpsert } from "./db.mjs";
import * as convRepo from "../../../server/src/conversations/repo.js";
import { activityRowFromDoc } from "../../../server/src/conversations/model.js";
import { createSecretBox } from "../../../server/src/lib/secretBox.js";
import { upsertSmsProviderDoc, upsertDltRegistryDoc, upsertDltTemplateDoc } from "../../../server/src/sms/index.js";
import { upsertTriggerLinkDoc } from "../../../server/src/conversations/triggerLinks.js";
import { upsertEmailSettingsDoc, upsertEmailDomainDoc } from "../../../server/src/email/identities.js";
import { engine } from "../../../server/src/workflows/engine.js";
import { upsertFormDoc, upsertCustomFieldDoc, upsertLeadAdsPageDoc, upsertLeadAdsFormDoc, upsertLeadAdsLeadDoc } from "../../../server/src/repo/intake.js";

export const MORE_STEPS = ["activities", "conversations", "workflows", "opportunities", "intake"];

const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v) => (v === null || v === undefined ? null : typeof v === "string" ? (v.trim() === "" ? null : v.trim()) : typeof v === "number" || typeof v === "boolean" ? String(v) : null);

export function newStats() {
  return { read: 0, accepted: 0, inserted: 0, updated: 0, unchanged: 0, rejected: {}, skipped: {}, warnings: {}, extraFields: {}, rejectSamples: {} };
}
function reject(st, reason, id) {
  bump(st.rejected, reason);
  const s = (st.rejectSamples[reason] ||= []);
  if (s.length < 20 && id) s.push(id);
}

/** Document scope: { sub } | { reject } | { skip } (same rules as map.mjs: sub-account must be in the export). */
export function scopeOf(doc, ctx, key = "sub_account_id") {
  const sub = text(doc?.[key]);
  if (!sub) return { reject: `missing ${key}` };
  if (ctx.onlySub && sub !== ctx.onlySub) return { skip: "other sub-account" };
  if (!ctx.subAccounts.has(sub) && !ctx.keepOrphans) return { reject: "sub-account not in the SubAccount export" };
  return { sub, agency: text(doc.agency_id) || ctx.subAccounts.get(sub)?.agency_id || null };
}
const validRec = (r, coll) => r && !r._bad && typeof r.id === "string" && r.id && !r.id.includes("/") && isObj(r.data) && r.path === `${coll}/${r.id}`;

/* ---- Activity -> activities --------------------------------------------------------------------------------------- */

export const ACTIVITY_ROW_COLUMNS = {
  id: "text", sub_account_id: "text", agency_id: "text", contact_id: "text", type: "text", direction: "text", status: "text", title: "text",
  body: "text", from_number: "text", to_number: "text", provider_sid: "text", sender_id: "text", data: "jsonb", created_at: "timestamptz", updated_at: "timestamptz",
};

/** Activity/{id} -> activities row (the conversations module's mapper; times made valid first). */
export function mapActivityRow(rec, ctx) {
  if (!validRec(rec, "Activity")) return { reject: "not an Activity/{id} record" };
  const doc = cleanValue(rec.data, ctx);
  const s = scopeOf(doc, ctx);
  if (s.reject || s.skip) return s;
  const warnings = [];
  const created = toIso(doc.created_date) || toIso(doc.created_at);
  if (!created) warnings.push("created_date missing or invalid (document create time used)");
  const updated = toIso(doc.updated_date) || toIso(doc.updated_at) || toIso(rec.updateTime);
  if (!text(doc.type)) warnings.push("type missing (\"note\" used)");
  const row = activityRowFromDoc(rec.id, {
    ...doc, sub_account_id: s.sub, agency_id: doc.agency_id || s.agency || null,
    created_date: created || toIso(rec.createTime) || new Date(ctx.now).toISOString(), updated_date: updated || null,
  });
  if (!row.updated_at) row.updated_at = row.created_at;
  // created_at / updated_at of the document are columns; a different spelling of them stays in data
  for (const k of ["created_at", "updated_at"]) if (doc[k] !== undefined && toIso(doc[k]) !== row[k === "created_at" ? "created_at" : "updated_at"]) row.data[`fs_${k}`] = doc[k];
  return { row, warnings };
}

export async function loadActivities({ dir, client, ctx, st, batchSize, allowPartial, noteVersion, flushVersions, log }) {
  const sql = upsertSql("activities", ACTIVITY_ROW_COLUMNS);
  let batch = [];
  let ids = new Set();
  const flush = async () => {
    if (client && batch.length) { const r = await runUpsert(client, sql, batch); st.inserted += r.inserted; st.updated += r.updated; await flushVersions(); }
    batch = []; ids = new Set();
  };
  let lastLog = Date.now();
  for await (const r of readCollection(dir, "Activity", { allowPartial })) {
    st.read++;
    if (r._bad) { reject(st, r._bad); continue; }
    const m = mapActivityRow(r, ctx);
    if (m.skip) { bump(st.skipped, m.skip); continue; }
    if (m.reject) { reject(st, m.reject, r.id); continue; }
    if (ids.has(m.row.id)) await flush();
    st.accepted++;
    for (const w of m.warnings) bump(st.warnings, w);
    bump(st.byType ||= {}, m.row.type);
    ids.add(m.row.id);
    noteVersion("Activity", r, m.row.sub_account_id);
    batch.push(m.row);
    if (batch.length >= batchSize) await flush();
    if (Date.now() - lastLog > 15000) { lastLog = Date.now(); log(`  Activity: ${st.read} read, ${st.accepted} accepted`); }
  }
  await flush();
}

/* ---- conversations ---------------------------------------------------------------------------------------------- */

const isDefaultKey = (k) => k === "agency_default" || String(k || "").startsWith("agency_default:");

export async function loadConversations({ dir, client, ctx, report, usable, allowPartial, keepScheduled, credentialsKey, noteVersion, flushVersions, log }) {
  const out = {};
  const each = async (key, fn) => {
    const u = usable(key);
    if (u !== "ok") { out[key] = { note: u === "missing" ? "not in the export" : "export not finished (not loaded)" }; return; }
    const st = (out[key] = newStats());
    for await (const r of readCollection(dir, key, { allowPartial })) {
      st.read++;
      if (!validRec(r, key)) { reject(st, r._bad || `path is not ${key}/{id}`, r.id); continue; }
      const doc = cleanValue(r.data, ctx);
      const res = await fn(r, doc, st);
      if (res?.reject) { reject(st, res.reject, r.id); continue; }
      if (res?.skip) { bump(st.skipped, res.skip); continue; }
      st.accepted++;
      noteVersion(key, r, res?.sub || null);
    }
    if (client) await flushVersions();
    log(`${key}: read ${st.read}, accepted ${st.accepted}, rejected ${Object.values(st.rejected).reduce((a, b) => a + b, 0)}, skipped ${Object.values(st.skipped).reduce((a, b) => a + b, 0)}`);
  };

  // Twilio credentials: secrets sealed with the TARGET environment's key (staging has its own).
  let box = null;
  if (client && usable("TwilioCredentials") === "ok") {
    if (!credentialsKey) throw new Error("CREDENTIALS_KEY is not set: Twilio credentials cannot be stored (to-vps.sh reads it from the VPS).");
    box = createSecretBox(credentialsKey);
  }
  const agenciesOf = new Set([...ctx.subAccounts.entries()].filter(([id]) => !ctx.onlySub || id === ctx.onlySub).map(([, v]) => v.agency_id).filter(Boolean));
  await each("TwilioCredentials", async (r, doc) => {
    const k = text(doc.sub_account_id);
    if (!k) return { reject: "missing sub_account_id" };
    if (isDefaultKey(k)) {
      if (ctx.onlySub && k !== "agency_default" && !agenciesOf.has(k.slice("agency_default:".length))) return { skip: "other agency" };
    } else {
      const s = scopeOf(doc, ctx);
      if (s.reject || s.skip) return s;
    }
    if (client) await convRepo.upsertTwilioCredDoc(client, box, r.id, doc);
    return { sub: isDefaultKey(k) ? null : k };
  });
  if (client && out.TwilioCredentials?.accepted) {
    out.phone_number_assignments = { db: Number((await client.query("SELECT count(*)::int n FROM phone_number_assignments")).rows[0].n) };
  }

  await each("ConversationState", async (r, doc) => {
    const s = scopeOf(doc, ctx);
    if (s.reject || s.skip) return s;
    if (!text(doc.contact_id)) return { reject: "missing contact_id" };
    if (client) await convRepo.upsertConversationStateDoc(client, r.id, { ...doc, sub_account_id: s.sub, updated_at: toIso(doc.updated_at) || toIso(r.updateTime) });
    return { sub: s.sub };
  });

  const seenTimes = [];
  await each("SmsInboundSeen", async (r, doc) => {
    const s = scopeOf(doc, ctx);
    if (s.reject || s.skip) return s;
    const expires = toIso(doc.expires_at);
    if (expires && Date.parse(expires) < ctx.now) return { skip: "expired (past its 120 days)" };
    if (client) {
      await convRepo.markInboundSeen(client, r.id, s.sub);
      seenTimes.push({ id: r.id, seen_at: toIso(doc.at) || toIso(r.createTime), expires_at: expires });
    }
    return { sub: s.sub };
  });
  if (client && seenTimes.length) {
    await client.query(`UPDATE sms_inbound_seen m SET seen_at = coalesce(x.seen_at, m.seen_at), expires_at = coalesce(x.expires_at, m.expires_at)
      FROM jsonb_to_recordset($1::jsonb) AS x(id text, seen_at timestamptz, expires_at timestamptz) WHERE m.message_sid = x.id`, [JSON.stringify(seenTimes)]);
  }

  await each("ScheduledMessage", async (r, doc, st) => {
    const s = scopeOf(doc, ctx);
    if (s.reject || s.skip) return s;
    if (!text(doc.contact_id) || !text(doc.to) || !text(doc.channel) || !toIso(doc.send_at)) return { reject: "missing contact_id / to / channel / send_at" };
    let status = text(doc.status) || "scheduled";
    if ((status === "scheduled" || status === "sending") && !keepScheduled) { status = "canceled"; bump(st.warnings, "pending in Firebase: loaded as canceled (--keep-scheduled at cutover)"); }
    if (client) await convRepo.upsertScheduledMessageDoc(client, r.id, { ...doc, sub_account_id: s.sub, status, send_at: toIso(doc.send_at), created_by: text(doc.created_by) || "unknown",
      created_at: toIso(doc.created_at), updated_at: toIso(doc.updated_at), sent_at: toIso(doc.sent_at) });
    return { sub: s.sub };
  });

  await each("CallRecording", async (r, doc) => {
    const s = scopeOf(doc, ctx);
    if (s.reject || s.skip) return s;
    if (client) {
      try { await client.query("SAVEPOINT rec"); await convRepo.upsertCallRecordingDoc(client, r.id, { ...doc, sub_account_id: s.sub }); await client.query("RELEASE SAVEPOINT rec"); }
      catch (e) { await client.query("ROLLBACK TO SAVEPOINT rec"); return { reject: `recording not stored (${String(e.message).slice(0, 80)})` }; }
    }
    return { sub: s.sub };
  });
  await each("TriggerLink", async (r, doc) => {
    const s = scopeOf(doc, ctx);
    if (s.reject || s.skip) return s;
    if (!text(doc.key) || !text(doc.target_url)) return { reject: "missing key / target_url" };
    if (client) await upsertTriggerLinkDoc(client, r.id, { ...doc, sub_account_id: s.sub, created_date: toIso(doc.created_date), last_clicked_at: toIso(doc.last_clicked_at) });
    return { sub: s.sub };
  });

  const smsBox = client && usable("SmsProviderConfig") === "ok" && credentialsKey ? createSecretBox(credentialsKey) : null;
  await each("SmsProviderConfig", async (r, doc) => {
    const s = scopeOf({ ...doc, sub_account_id: doc.sub_account_id || r.id }, ctx);
    if (s.reject || s.skip) return s;
    if (client && !smsBox) throw new Error("CREDENTIALS_KEY is not set: the MSG91 key cannot be stored.");
    if (client) await upsertSmsProviderDoc(client, smsBox, s.sub, { ...doc, sub_account_id: s.sub, updated_at: toIso(doc.updated_at) });
    return { sub: s.sub };
  });
  await each("DltRegistry", async (r, doc) => {
    const s = scopeOf({ ...doc, sub_account_id: doc.sub_account_id || r.id }, ctx);
    if (s.reject || s.skip) return s;
    if (client) await upsertDltRegistryDoc(client, s.sub, { ...doc, sub_account_id: s.sub, updated_at: toIso(doc.updated_at) });
    return { sub: s.sub };
  });
  await each("DltTemplate", async (r, doc) => {
    const s = scopeOf(doc, ctx);
    if (s.reject || s.skip) return s;
    if (!text(doc.template_id)) return { reject: "missing template_id" };
    if (client) await upsertDltTemplateDoc(client, r.id, { ...doc, sub_account_id: s.sub, created_at: toIso(doc.created_at), updated_at: toIso(doc.updated_at) });
    return { sub: s.sub };
  });
  const emailBox = client && usable("EmailSettings") === "ok" && credentialsKey ? createSecretBox(credentialsKey) : null;
  await each("EmailSettings", async (r, doc) => {
    const k = text(doc.sub_account_id);
    if (!k) return { reject: "missing sub_account_id" };
    if (isDefaultKey(k)) {
      if (k === "agency_default") return { skip: "platform sender (set in the VPS environment)" };
      if (ctx.onlySub && !agenciesOf.has(k.slice("agency_default:".length))) return { skip: "other agency" };
    } else {
      const s = scopeOf(doc, ctx);
      if (s.reject || s.skip) return s;
    }
    if (client && !emailBox && (doc.api_key || doc.ses?.access_key_id || doc.ses?.secret_access_key)) throw new Error("CREDENTIALS_KEY is not set: own email keys cannot be stored.");
    if (client) await upsertEmailSettingsDoc(client, { ...doc, sub_account_id: k, updated_at: toIso(doc.updated_at) }, { box: emailBox });
    return { sub: isDefaultKey(k) ? null : k };
  });
  await each("EmailDomain", async (r, doc) => {
    const owner = text(doc.owner_key) || text(doc.sub_account_id);
    if (!owner || !text(doc.token)) return { reject: "missing owner_key / token" };
    if (!isDefaultKey(owner)) {
      const s = scopeOf({ ...doc, sub_account_id: owner }, ctx);
      if (s.reject || s.skip) return s;
    } else if (ctx.onlySub && !agenciesOf.has(owner.slice("agency_default:".length))) return { skip: "other agency" };
    if (client) await upsertEmailDomainDoc(client, r.id, { ...doc, owner_key: owner, claimed_at: toIso(doc.claimed_at), checked_at: toIso(doc.checked_at) });
    return { sub: isDefaultKey(owner) ? null : owner };
  });
  Object.assign(report.collections, out);
}

/* ---- workflows -------------------------------------------------------------------------------------------------- */

const COUNTERS = ["enrolled_total", "enrolled_active", "run_count", "completed_count", "failed_count", "stopped_count", "goal_count"];
const AUTO_COLUMNS = {
  id: "text", sub_account_id: "text", name: "text", status: "text", folder_id: "text", owner_uid: "text", trigger_types: "text[]", doc: "jsonb",
  ...Object.fromEntries(COUNTERS.map((c) => [c, "integer"])), last_run_at: "timestamptz", last_run_status: "text", published_at: "timestamptz",
  created_at: "timestamptz", updated_at: "timestamptz", created_by: "text", updated_by: "text", deleted_at: "timestamptz",
};

/** Removes inbound-webhook secrets from a trigger list (they live in automation_secrets) -> the first secret found. */
function takeSecrets(triggers, found) {
  if (!Array.isArray(triggers)) return triggers;
  return triggers.map((t) => {
    if (!isObj(t) || !isObj(t.config) || !("webhook_secret" in t.config)) return t;
    const { webhook_secret: secret, ...config } = t.config;
    if (typeof secret === "string" && secret && !found.secret) found.secret = secret;
    return { ...t, config };
  });
}

/** Automation/{id} -> automations row (+ its webhook secret). */
export function mapAutomation(rec, ctx) {
  if (!validRec(rec, "Automation")) return { reject: "not an Automation/{id} record" };
  const d = cleanValue(rec.data, ctx);
  const s = scopeOf(d, ctx);
  if (s.reject || s.skip) return s;
  const found = {};
  const doc = {};
  for (const [k, v] of Object.entries(d)) if (!(k in AUTO_COLUMNS) && k !== "version") doc[k] = v;
  doc.triggers = takeSecrets(doc.triggers, found);
  if (isObj(doc.draft)) doc.draft = { ...doc.draft, triggers: takeSecrets(doc.draft.triggers, found) };
  if (doc.triggers === undefined) delete doc.triggers;
  const status = ["draft", "active", "inactive"].includes(d.status) ? d.status : d.status === "published" ? "active" : "draft";
  const created = toIso(d.created_at) || toIso(d.created_date) || toIso(rec.createTime);
  const row = {
    id: rec.id, sub_account_id: s.sub, name: text(d.name) || "", status, folder_id: text(d.folder_id), owner_uid: text(d.owner_uid) || text(d.created_by),
    trigger_types: engine.getTriggers({ ...doc, ...(d.trigger ? { trigger: d.trigger } : {}) }).map((t) => t.type).filter(Boolean), doc,
    ...Object.fromEntries(COUNTERS.map((c) => [c, Math.max(0, Math.trunc(Number(d[c]) || 0))])),
    last_run_at: toIso(d.last_run_at), last_run_status: text(d.last_run_status), published_at: toIso(d.published_at),
    created_at: created, updated_at: toIso(d.updated_at) || created, created_by: text(d.created_by), updated_by: text(d.updated_by), deleted_at: toIso(d.deleted_at),
  };
  return { row, secret: found.secret || null, warnings: status !== d.status ? [`status ${d.status} loaded as ${status}`] : [] };
}

const VERSION_COLUMNS = { id: "text", sub_account_id: "text", automation_id: "text", label: "text", name: "text", triggers: "jsonb", steps: "jsonb", settings: "jsonb", notes: "jsonb", created_by: "text", created_by_uid: "text", created_at: "timestamptz" };
const RUN_COLUMNS = {
  id: "text", sub_account_id: "text", automation_id: "text", automation_name: "text", trigger_type: "text", trigger_id: "text", trigger_payload: "jsonb",
  record_id: "text", record_collection: "text", contact_id: "text", contact_name: "text", lock_record: "text", status: "text", skip_reason: "text", steps: "jsonb",
  step_seq: "integer", current_node_id: "text", wait_node_id: "text", resume_at: "timestamptz", queued: "boolean", wait_for_reply: "boolean", wait_for_link: "text",
  wait_event: "jsonb", watch_events: "text[]", goal_watch: "boolean", goal_wake: "jsonb", wait_anchor: "jsonb", wait_anchor_appointment_id: "text", last_wait_result: "text",
  jump_count: "integer", hops: "integer", retry: "jsonb", retry_mode: "text", opportunity_id: "text", ai_output: "text", goal_reached_at: "timestamptz", goal_node_id: "text",
  source: "text", is_test: "boolean", created_at: "timestamptz", updated_at: "timestamptz", finished_at: "timestamptz", expires_at: "timestamptz",
};

export function mapRun(rec, ctx, automations, { allRuns = false } = {}) {
  if (!validRec(rec, "AutomationRun")) return { reject: "not an AutomationRun/{id} record" };
  const d = cleanValue(rec.data, ctx);
  const s = scopeOf(d, ctx);
  if (s.reject || s.skip) return s;
  const active = d.status === "running" || d.status === "waiting";
  if (!active && !allRuns) return { skip: "finished run (history not loaded; --all-runs)" };
  if (!automations.has(d.automation_id)) return { reject: "workflow not loaded" };
  const row = {};
  for (const [c, t] of Object.entries(RUN_COLUMNS)) {
    const v = d[c];
    if (t === "timestamptz") row[c] = toIso(v);
    else if (t === "jsonb") row[c] = v === undefined ? null : v;
    else if (t === "boolean") row[c] = Boolean(v);
    else if (t === "integer") row[c] = Math.trunc(Number(v) || 0);
    else if (t === "text[]") row[c] = Array.isArray(v) ? v.map(String) : [];
    else row[c] = text(v);
  }
  row.id = rec.id;
  row.sub_account_id = s.sub;
  row.automation_name = row.automation_name || "";
  row.contact_name = row.contact_name || "";
  row.ai_output = row.ai_output || "";
  row.trigger_payload = isObj(d.trigger_payload) ? d.trigger_payload : {};
  row.steps = Array.isArray(d.steps) ? d.steps.slice(-200) : [];
  row.step_seq = Math.trunc(Number(d.step_seq) || row.steps.length || 0);
  // the enrollment lock: record-scoped only for appointment / opportunity triggers (enroll.js isRecordScoped)
  row.lock_record = (row.record_collection === "Appointment" || row.record_collection === "Deal") && row.record_id ? row.record_id : "";
  if (d.status === "running") { row.status = "waiting"; row.resume_at = row.resume_at || new Date(ctx.now).toISOString(); }
  else row.status = text(d.status) || "failed";
  row.created_at = row.created_at || toIso(rec.createTime);
  row.updated_at = row.updated_at || row.created_at;
  return { row, warnings: d.status === "running" ? ["running in Firebase: loaded as waiting, due now"] : [] };
}

export async function loadWorkflows({ dir, client, ctx, report, usable, allowPartial, allRuns, noteVersion, flushVersions, log }) {
  const automations = new Set();
  // Automation
  const ast = (report.collections.Automation = newStats());
  if (usable("Automation") === "ok") {
    const rows = [];
    const secrets = [];
    for await (const r of readCollection(dir, "Automation", { allowPartial })) {
      ast.read++;
      const m = mapAutomation(r, ctx);
      if (m.skip) { bump(ast.skipped, m.skip); continue; }
      if (m.reject) { reject(ast, m.reject, r?.id); continue; }
      ast.accepted++;
      for (const w of m.warnings) bump(ast.warnings, w);
      automations.add(m.row.id);
      rows.push(m.row);
      if (m.secret) secrets.push({ automation_id: m.row.id, sub_account_id: m.row.sub_account_id, secret: m.secret });
      noteVersion("Automation", r, m.row.sub_account_id);
    }
    if (client) {
      for (let i = 0; i < rows.length; i += 200) { const x = await runUpsert(client, upsertSql("automations", AUTO_COLUMNS, { bump: true }), rows.slice(i, i + 200)); ast.inserted += x.inserted; ast.updated += x.updated; }
      if (secrets.length) await client.query(`INSERT INTO automation_secrets (automation_id, sub_account_id, secret) SELECT x.automation_id, x.sub_account_id, x.secret
        FROM jsonb_to_recordset($1::jsonb) AS x(automation_id text, sub_account_id text, secret text)
        ON CONFLICT (automation_id) DO UPDATE SET secret = EXCLUDED.secret WHERE automation_secrets.secret IS DISTINCT FROM EXCLUDED.secret`, [JSON.stringify(secrets)]);
      ast.webhookSecrets = secrets.length;
      await flushVersions();
      // workflows already in the database (an earlier run) count for versions / runs
      for (const x of (await client.query("SELECT id FROM automations")).rows) automations.add(x.id);
    }
  } else ast.note = usable("Automation");
  log(`Automation: read ${ast.read}, accepted ${ast.accepted}, inserted ${ast.inserted}, updated ${ast.updated}`);

  // AutomationVersion (documents carry no sub_account_id: it comes from the workflow)
  const vst = (report.collections.AutomationVersion = newStats());
  if (usable("AutomationVersion") === "ok") {
    const subOf = client ? new Map((await client.query("SELECT id, sub_account_id FROM automations")).rows.map((x) => [x.id, x.sub_account_id])) : new Map();
    const rows = [];
    for await (const r of readCollection(dir, "AutomationVersion", { allowPartial })) {
      vst.read++;
      if (!validRec(r, "AutomationVersion")) { reject(vst, "not an AutomationVersion/{id} record", r?.id); continue; }
      const d = cleanValue(r.data, ctx);
      const aid = text(d.automation_id);
      if (!aid || !automations.has(aid)) { reject(vst, "workflow not loaded", r.id); continue; }
      const sub = text(d.sub_account_id) || subOf.get(aid);
      if (ctx.onlySub && sub !== ctx.onlySub) { bump(vst.skipped, "other sub-account"); continue; }
      const found = {};
      rows.push({ id: r.id, sub_account_id: sub, automation_id: aid, label: text(d.label) || "", name: text(d.name) || "", triggers: takeSecrets(Array.isArray(d.triggers) ? d.triggers : [], found),
        steps: Array.isArray(d.steps) ? d.steps : [], settings: isObj(d.settings) ? d.settings : {}, notes: Array.isArray(d.notes) ? d.notes : [], created_by: text(d.created_by),
        created_by_uid: text(d.created_by_uid), created_at: toIso(d.created_at) || toIso(r.createTime) });
      vst.accepted++;
      noteVersion("AutomationVersion", r, sub);
    }
    if (client && rows.length) { const x = await runUpsert(client, upsertSql("automation_versions", VERSION_COLUMNS), rows); vst.inserted += x.inserted; vst.updated += x.updated; await flushVersions(); }
  } else vst.note = usable("AutomationVersion");
  log(`AutomationVersion: read ${vst.read}, accepted ${vst.accepted}`);

  // AutomationRun: the enrollments still in progress (finished history only with --all-runs)
  const rst = (report.collections.AutomationRun = newStats());
  if (usable("AutomationRun") === "ok") {
    const rows = [];
    for await (const r of readCollection(dir, "AutomationRun", { allowPartial })) {
      rst.read++;
      const m = mapRun(r, ctx, automations, { allRuns });
      if (m.skip) { bump(rst.skipped, m.skip); continue; }
      if (m.reject) { reject(rst, m.reject, r?.id); continue; }
      rst.accepted++;
      for (const w of m.warnings) bump(rst.warnings, w);
      bump(rst.byStatus ||= {}, m.row.status);
      rows.push(m.row);
      noteVersion("AutomationRun", r, m.row.sub_account_id);
    }
    if (client && rows.length) {
      // an active run must not break the "one active run per workflow + contact" lock: the newest wins
      const x = await runUpsert(client, upsertSql("automation_runs", RUN_COLUMNS), rows);
      rst.inserted += x.inserted; rst.updated += x.updated;
      await flushVersions();
      await client.query("SELECT pg_notify('crm_workflows', 'due')");
    }
  } else rst.note = usable("AutomationRun");
  log(`AutomationRun: read ${rst.read}, accepted ${rst.accepted} (${JSON.stringify(rst.byStatus || {})})`);
}

/* ---- opportunities ---------------------------------------------------------------------------------------------- */

const PIPELINE_COLUMNS = { id: "text", sub_account_id: "text", agency_id: "text", name: "text", is_default: "boolean", stages: "jsonb", lost_reasons: "jsonb", created_via: "text", extra: "jsonb", created_at: "timestamptz", updated_at: "timestamptz", created_by: "text", updated_by: "text" };
const DEAL_COLUMNS = {
  id: "text", sub_account_id: "text", agency_id: "text", pipeline_id: "text", stage_id: "text", stage: "text", title: "text", value: "numeric", currency: "text", status: "text",
  probability: "numeric", close_date: "text", owner_id: "text", owner_name: "text", follower_ids: "text[]", follower_names: "text[]", lost_reason: "text", lost_note: "text",
  source: "text", tags: "text[]", contact_id: "text", contact_name: "text", contact_email: "text", contact_phone: "text", contact_company: "text", contact_deleted: "boolean",
  company_id: "text", custom_fields: "jsonb", extra: "jsonb", created_by: "text", created_via: "text", import_batch_id: "text", skip_automation: "boolean",
  created_bulk_action_id: "text", created_at: "timestamptz", updated_at: "timestamptz", updated_by: "text", last_stage_change: "timestamptz", last_status_change: "timestamptz",
  won_at: "timestamptz", lost_at: "timestamptz",
};
const VIEW_COLUMNS = { id: "text", sub_account_id: "text", agency_id: "text", owner_uid: "text", name: "text", shared: "boolean", filters: "jsonb", sort: "jsonb", created_at: "timestamptz", updated_at: "timestamptz" };

/** Generic document -> row for a column spec; unknown fields into `bag` (or dropped when bag is null). */
function rowFor(doc, cols, { bag = "extra", rename = {} } = {}) {
  const row = {};
  const rest = {};
  const warnings = [];
  const src = { ...doc };
  for (const [from, to] of Object.entries(rename)) if (src[to] === undefined && src[from] !== undefined) { src[to] = src[from]; delete src[from]; }
  for (const [k, v] of Object.entries(src)) {
    const t = cols[k];
    if (!t || k === bag) { if (k !== "id") rest[k] = v; continue; }
    if (t === "timestamptz") { const x = toIso(v); if (v !== null && v !== undefined && v !== "" && !x) { rest[k] = v; warnings.push(`${k}: not a date (kept in ${bag})`); } row[k] = x; }
    else if (t === "jsonb") row[k] = v ?? null;
    else if (t === "boolean") row[k] = v === true;
    else if (t === "numeric") { const n = Number(v); row[k] = v === null || v === undefined || v === "" || !Number.isFinite(n) ? null : n; }
    else if (t === "text[]") row[k] = Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined).map(String) : [];
    else { const s = text(v); if (s === null && v !== null && v !== undefined && v !== "") rest[k] = v; row[k] = s; }
  }
  for (const c of Object.keys(cols)) if (!(c in row)) row[c] = cols[c] === "text[]" ? [] : cols[c] === "boolean" ? false : null;
  if (bag && cols[bag]) row[bag] = { ...(isObj(doc[bag]) ? doc[bag] : {}), ...rest };
  return { row, warnings };
}

export async function loadOpportunities({ dir, client, ctx, report, usable, allowPartial, noteVersion, flushVersions, log }) {
  // Pipelines
  const pst = (report.collections.Pipeline = newStats());
  const pipelines = new Map();
  if (usable("Pipeline") === "ok") {
    const rows = [];
    for await (const r of readCollection(dir, "Pipeline", { allowPartial })) {
      pst.read++;
      if (!validRec(r, "Pipeline")) { reject(pst, "not a Pipeline/{id} record", r?.id); continue; }
      const d = cleanValue(r.data, ctx);
      const s = scopeOf(d, ctx);
      if (s.skip) { bump(pst.skipped, s.skip); continue; }
      if (s.reject) { reject(pst, s.reject, r.id); continue; }
      const { row, warnings } = rowFor({ ...d, id: r.id }, PIPELINE_COLUMNS);
      Object.assign(row, { id: r.id, sub_account_id: s.sub, agency_id: row.agency_id || s.agency, name: row.name || "", stages: Array.isArray(d.stages) ? d.stages : [], lost_reasons: Array.isArray(d.lost_reasons) ? d.lost_reasons : [] });
      row.created_at = row.created_at || toIso(d.created_date) || toIso(r.createTime);
      row.updated_at = row.updated_at || row.created_at;
      for (const w of warnings) bump(pst.warnings, w);
      rows.push(row);
      pipelines.set(r.id, s.sub);
      pst.accepted++;
      noteVersion("Pipeline", r, s.sub);
    }
    // one default per sub-account (pipelines_one_default): the first of the export wins
    const seenDefault = new Set();
    for (const row of rows) if (row.is_default) { if (seenDefault.has(row.sub_account_id)) { row.is_default = false; bump(pst.warnings, "second default pipeline in a sub-account (not default)"); } else seenDefault.add(row.sub_account_id); }
    if (client && rows.length) {
      const defaults = rows.filter((x) => x.is_default);
      if (defaults.length) await client.query("UPDATE pipelines SET is_default = false WHERE is_default AND sub_account_id = ANY($1::text[]) AND NOT (id = ANY($2::text[]))", [defaults.map((x) => x.sub_account_id), defaults.map((x) => x.id)]);
      const x = await runUpsert(client, upsertSql("pipelines", PIPELINE_COLUMNS, { bump: true }), rows);
      pst.inserted += x.inserted; pst.updated += x.updated;
      await flushVersions();
    }
  } else pst.note = usable("Pipeline");
  log(`Pipeline: read ${pst.read}, accepted ${pst.accepted}, inserted ${pst.inserted}, updated ${pst.updated}`);

  // Deals (and legacy Opportunity documents not yet moved to Deal in Firebase)
  const companies = client ? new Map((await client.query("SELECT id, sub_account_id FROM companies")).rows.map((x) => [x.id, x.sub_account_id])) : ctx.companies;
  for (const key of ["Deal", "Opportunity"]) {
    const st = (report.collections[key] = newStats());
    if (usable(key) !== "ok") { st.note = usable(key); continue; }
    const rows = [];
    for await (const r of readCollection(dir, key, { allowPartial })) {
      st.read++;
      if (!validRec(r, key)) { reject(st, `not a ${key}/{id} record`, r?.id); continue; }
      const d = cleanValue(r.data, ctx);
      const s = scopeOf(d, ctx);
      if (s.skip) { bump(st.skipped, s.skip); continue; }
      if (s.reject) { reject(st, s.reject, r.id); continue; }
      const { row, warnings } = rowFor({ ...d, id: r.id }, DEAL_COLUMNS, { rename: { name: "title", assigned_to: "owner_id", monetary_value: "value" } });
      Object.assign(row, { id: r.id, sub_account_id: s.sub, agency_id: row.agency_id || s.agency, title: row.title || "", value: row.value ?? 0, custom_fields: isObj(d.custom_fields) ? d.custom_fields : {} });
      if (!["open", "won", "lost", "abandoned"].includes(row.status)) { if (row.status) row.extra.original_status = row.status; row.status = "open"; bump(st.warnings, "unknown status (open used)"); }
      if (row.probability !== null && (row.probability < 0 || row.probability > 100)) { row.extra.original_probability = row.probability; row.probability = null; bump(st.warnings, "probability out of range (stage default used)"); }
      if (row.company_id && companies.get(row.company_id) !== s.sub) { row.extra.company_id = row.company_id; row.company_id = null; bump(st.warnings, "company not loaded (kept in extra)"); }
      if (row.pipeline_id && !pipelines.has(row.pipeline_id)) bump(st.warnings, "pipeline not in the export (orphan deal)");
      if (key === "Opportunity") row.extra.migrated_from = "Opportunity";
      row.created_at = row.created_at || toIso(d.created_date) || toIso(r.createTime);
      row.updated_at = row.updated_at || row.created_at;
      for (const w of warnings) bump(st.warnings, w);
      rows.push(row);
      st.accepted++;
      noteVersion(key, r, s.sub);
    }
    if (client && rows.length) {
      for (let i = 0; i < rows.length; i += 500) { const x = await runUpsert(client, upsertSql("deals", DEAL_COLUMNS, { bump: true }), rows.slice(i, i + 500)); st.inserted += x.inserted; st.updated += x.updated; }
      await flushVersions();
    }
    log(`${key}: read ${st.read}, accepted ${st.accepted}, inserted ${st.inserted}, updated ${st.updated}`);
  }

  // Saved board views
  const vst = (report.collections.OpportunityView = newStats());
  if (usable("OpportunityView") === "ok") {
    const rows = [];
    for await (const r of readCollection(dir, "OpportunityView", { allowPartial })) {
      vst.read++;
      if (!validRec(r, "OpportunityView")) { reject(vst, "not an OpportunityView/{id} record", r?.id); continue; }
      const d = cleanValue(r.data, ctx);
      const s = scopeOf(d, ctx);
      if (s.skip) { bump(vst.skipped, s.skip); continue; }
      if (s.reject) { reject(vst, s.reject, r.id); continue; }
      const owner = text(d.owner_uid) || text(d.created_by) || text(d.user_id);
      if (!owner) { reject(vst, "missing owner_uid", r.id); continue; }
      const { row } = rowFor({ ...d, id: r.id }, VIEW_COLUMNS, { bag: null });
      Object.assign(row, { id: r.id, sub_account_id: s.sub, agency_id: row.agency_id || s.agency, owner_uid: owner, name: row.name || "View", filters: isObj(d.filters) ? d.filters : {}, sort: isObj(d.sort) ? d.sort : {} });
      row.created_at = row.created_at || toIso(r.createTime);
      row.updated_at = row.updated_at || row.created_at;
      rows.push(row);
      vst.accepted++;
      noteVersion("OpportunityView", r, s.sub);
    }
    if (client && rows.length) { const x = await runUpsert(client, upsertSql("opportunity_views", VIEW_COLUMNS), rows); vst.inserted += x.inserted; vst.updated += x.updated; await flushVersions(); }
  } else vst.note = usable("OpportunityView");
}

/* ---- intake: forms, custom fields, lead ads ---------------------------------------------------------------------- */

export async function loadIntake({ dir, client, ctx, report, usable, allowPartial, noteVersion, flushVersions, log, credentialsKey }) {
  // Page access tokens: sealed with the TARGET environment's CREDENTIALS_KEY (like the Twilio secrets)
  let pageBox = null;
  if (client && usable("MetaConnection") === "ok") {
    if (!credentialsKey) throw new Error("CREDENTIALS_KEY is not set: lead ads Page tokens cannot be stored (to-vps.sh reads it from the VPS).");
    pageBox = createSecretBox(credentialsKey);
  }
  const plan = [
    ["Form", (id, d) => upsertFormDoc(client, id, d), { needSub: true }],
    // CustomField: sub_account_id NULL = shared by every sub-account (kept)
    ["CustomField", (id, d) => upsertCustomFieldDoc(client, id, { ...d, name: d.name || d.field_name || d.label }), { needSub: false }],
    ["MetaConnection", (id, d) => upsertLeadAdsPageDoc(client, d.page_id || id, d, { box: pageBox }), { needSub: true }],
    ["LeadAdsForm", (id, d) => upsertLeadAdsFormDoc(client, id, d), { needSub: true }],
    // the lead log + dedupe keys (nothing is queued for processing on the VPS: repo/intake.js upsertLeadAdsLeadDoc)
    ["LeadAdsLead", (id, d) => upsertLeadAdsLeadDoc(client, id, d), { needSub: true }],
  ];
  for (const [key, upsert, { needSub }] of plan) {
    const st = (report.collections[key] = newStats());
    if (usable(key) !== "ok") { st.note = usable(key) === "missing" ? "not in the export" : "export not finished"; continue; }
    for await (const r of readCollection(dir, key, { allowPartial })) {
      st.read++;
      if (!validRec(r, key)) { reject(st, `not a ${key}/{id} record`, r?.id); continue; }
      const d = cleanValue(r.data, ctx);
      let sub = text(d.sub_account_id);
      if (needSub || sub) {
        const s = scopeOf(d, ctx);
        if (s.skip) { bump(st.skipped, s.skip); continue; }
        if (s.reject) { reject(st, s.reject, r.id); continue; }
        sub = s.sub;
        if (!d.agency_id && s.agency) d.agency_id = s.agency;
      } else if (ctx.onlySub) { bump(st.skipped, "shared definition (loaded without --sub-account)"); continue; }
      if (key === "LeadAdsForm" && (!text(d.page_id) || !text(d.form_id))) { reject(st, "missing page_id / form_id", r.id); continue; }
      if (client) {
        await client.query("SAVEPOINT intake");
        try { await upsert(r.id, d); await client.query("RELEASE SAVEPOINT intake"); }
        catch (e) { await client.query("ROLLBACK TO SAVEPOINT intake"); reject(st, `not stored (${String(e.message).slice(0, 80)})`, r.id); continue; }
      }
      st.accepted++;
      noteVersion(key, r, sub || null);
    }
    if (client) await flushVersions();
    log(`${key}: read ${st.read}, accepted ${st.accepted}`);
  }
}
