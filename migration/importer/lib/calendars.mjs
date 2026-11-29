/**
 * Calendars step of the importer (server/migrations/401_calendars_core.sql, 402_calendars_sync.sql):
 *
 *   BookingCalendar      -> booking_calendars    (name, slug, active, calendar_type, group, owner_uid columns; whole doc in `doc`)
 *   CalendarGroup        -> calendar_groups
 *   CalendarSchedule     -> calendar_schedules   (id <sub>_<uid | default>)
 *   CalendarPreferences  -> calendar_preferences (id = the sub-account id)
 *   Appointment          -> appointments         (blocked time included: type / status "blocked"; columns as
 *                                                  server/src/calendars/model.js, every other field in `extra`)
 *   CalendarConnections  -> calendar_connections  metadata only, status needs_reauth: the Firebase tokens are sealed
 *                                                  with MAILBOX_TOKEN_ENCRYPTION_KEY, which the VPS does not have, so
 *                                                  people reconnect; an existing VPS connection is never overwritten
 *   CalendarSecrets/manage_links -> calendar_secrets (the manage-link key, so reminder links of migrated appointments
 *                                                  stay identical; kept when one is already there)
 * BookingSlotLock and OAuthStates are transient and not loaded. Same rules as load.mjs: ids kept, upsert only when
 * something changed (version + 1), rejects counted with their reason, session has crm.suppress_outbox = on.
 */
import { cleanValue, toIso } from "./map.mjs";
import { upsertSql, runUpsert } from "./db.mjs";

export const CALENDAR_COLLECTIONS = ["BookingCalendar", "CalendarGroup", "CalendarSchedule", "CalendarPreferences", "Appointment", "CalendarConnections", "CalendarSecrets"];

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const validId = (id) => typeof id === "string" && id.length > 0 && id.length <= 200 && !id.includes("/");
function text(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") { const s = v.trim(); return s === "" ? null : s; }
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return null;
}
const lower = (v) => text(v)?.toLowerCase() ?? null;
const timeOf = (...c) => { for (const x of c) { const t = toIso(x); if (t) return t; } return null; };

function checkPath(rec, collection) {
  if (!rec || typeof rec !== "object" || !isObj(rec.data)) return "not an export record";
  if (!validId(rec.id)) return "invalid document id";
  if (rec.path !== `${collection}/${rec.id}`) return `path is not ${collection}/{id}`;
  return null;
}

function scope(doc, ctx, fallbackSub = null) {
  const sub = text(doc.sub_account_id) || fallbackSub;
  if (!sub) return { reject: "missing sub_account_id" };
  if (ctx.onlySub && sub !== ctx.onlySub) return { skip: "other sub-account" };
  if (!ctx.subAccounts.has(sub) && !ctx.keepOrphans) return { reject: "sub-account not in the SubAccount export" };
  return { sub, agency: text(doc.agency_id) || ctx.subAccounts.get(sub)?.agency_id || null };
}

const stamps = (doc, rec, ctx) => {
  const created = timeOf(doc.created_at, doc.created_date) || timeOf(rec.createTime) || new Date(ctx.now).toISOString();
  return { created_at: created, updated_at: timeOf(doc.updated_at, doc.updated_date) || timeOf(rec.updateTime) || created };
};
const strip = (doc, keys) => { const o = { ...doc }; for (const k of keys) delete o[k]; return o; };

/* ---- mappers (pure) --------------------------------------------------------------------------------------------- */

export const CALENDAR_COLUMNS = { id: "text", sub_account_id: "text", agency_id: "text", name: "text", slug: "text", active: "boolean", calendar_type: "text", group_id: "text", owner_uid: "text", doc: "jsonb", created_at: "timestamptz", updated_at: "timestamptz", created_by: "text", updated_by: "text" };
export function mapBookingCalendar(rec, ctx) {
  const bad = checkPath(rec, "BookingCalendar");
  if (bad) return { reject: bad };
  const doc = cleanValue(rec.data, ctx);
  const s = scope(doc, ctx);
  if (s.reject || s.skip) return s;
  const slug = text(doc.slug);
  return {
    row: {
      id: rec.id, sub_account_id: s.sub, agency_id: s.agency, name: text(doc.name) ?? text(doc.title) ?? "", slug: slug && !/[/\s]/.test(slug) ? slug : null,
      active: doc.active !== false, calendar_type: text(doc.calendar_type), group_id: validId(doc.group) ? doc.group : null, owner_uid: text(doc.owner_uid),
      doc: strip(doc, ["id", "sub_account_id", "agency_id", "group", "created_at", "updated_at", "created_by", "updated_by", "version"]),
      ...stamps(doc, rec, ctx), created_by: text(doc.created_by), updated_by: text(doc.updated_by),
    },
    warnings: slug && /[/\s]/.test(slug) ? ["slug with spaces or slashes (dropped, kept in doc)"] : [],
  };
}

export const GROUP_COLUMNS = { id: "text", sub_account_id: "text", agency_id: "text", name: "text", slug: "text", active: "boolean", doc: "jsonb", created_at: "timestamptz", updated_at: "timestamptz" };
export function mapCalendarGroup(rec, ctx) {
  const bad = checkPath(rec, "CalendarGroup");
  if (bad) return { reject: bad };
  const doc = cleanValue(rec.data, ctx);
  const s = scope(doc, ctx);
  if (s.reject || s.skip) return s;
  return {
    row: { id: rec.id, sub_account_id: s.sub, agency_id: s.agency, name: text(doc.name) ?? "", slug: text(doc.slug), active: doc.active !== false, doc: strip(doc, ["id", "sub_account_id", "agency_id", "name", "slug", "active", "created_at", "updated_at"]), ...stamps(doc, rec, ctx) },
    warnings: [],
  };
}

export const SCHEDULE_COLUMNS = { id: "text", sub_account_id: "text", user_id: "text", doc: "jsonb", created_at: "timestamptz", updated_at: "timestamptz" };
export function mapSchedule(rec, ctx) {
  const bad = checkPath(rec, "CalendarSchedule");
  if (bad) return { reject: bad };
  const doc = cleanValue(rec.data, ctx);
  const s = scope(doc, ctx);
  if (s.reject || s.skip) return s;
  if (!rec.id.startsWith(`${s.sub}_`)) return { reject: "id is not <sub_account_id>_<user>" };
  const user = rec.id.slice(s.sub.length + 1);
  if (!user) return { reject: "id is not <sub_account_id>_<user>" };
  return { row: { id: rec.id, sub_account_id: s.sub, user_id: user, doc: strip(doc, ["id", "created_at"]), ...stamps(doc, rec, ctx) }, warnings: [] };
}

export const PREFERENCES_COLUMNS = { id: "text", sub_account_id: "text", doc: "jsonb", updated_at: "timestamptz" };
export function mapPreferences(rec, ctx) {
  const bad = checkPath(rec, "CalendarPreferences");
  if (bad) return { reject: bad };
  const doc = cleanValue(rec.data, ctx);
  const s = scope(doc, ctx, rec.id);
  if (s.reject || s.skip) return s;
  if (s.sub !== rec.id) return { reject: "document id is not its sub_account_id" };
  return { row: { id: rec.id, sub_account_id: s.sub, doc: strip(doc, ["id", "updated_at"]), updated_at: stamps(doc, rec, ctx).updated_at }, warnings: [] };
}

export const APPOINTMENT_COLUMNS = {
  id: "text", sub_account_id: "text", agency_id: "text", booking_calendar_id: "text", calendar_id: "text", title: "text", description: "text",
  location: "text", type: "text", status: "text", start_time: "timestamptz", end_time: "timestamptz", all_day: "boolean", busy: "boolean",
  timezone: "text", owner_uid: "text", member_uids: "text[]", assigned_to: "text", contact_id: "text", contact_name: "text", contact_email: "text",
  contact_phone: "text", source: "text", meeting_url: "text", manage_token_hash: "text", manage_nonce: "text", manage_base_url: "text",
  reminders_sent: "jsonb", reschedule_count: "integer", automation_skip: "boolean", external_provider: "text", external_id: "text",
  external_connection_id: "text", external_calendar_id: "text", external_updated: "text", sync_hash: "text", last_synced_at: "timestamptz",
  extra: "jsonb", created_at: "timestamptz", updated_at: "timestamptz", created_by: "text", updated_by: "text",
};
const APPT_TEXT = ["booking_calendar_id", "calendar_id", "description", "location", "type", "timezone", "owner_uid", "contact_id", "contact_name", "contact_phone",
  "source", "meeting_url", "manage_token_hash", "manage_nonce", "manage_base_url", "external_provider", "external_id", "external_connection_id",
  "external_calendar_id", "external_updated", "sync_hash", "created_by", "updated_by"];

/** Appointment/{id} (blocked time too) -> appointments row. */
export function mapAppointment(rec, ctx) {
  const bad = checkPath(rec, "Appointment");
  if (bad) return { reject: bad };
  const doc = cleanValue(rec.data, ctx);
  const s = scope(doc, ctx);
  if (s.reject || s.skip) return s;
  const warnings = [];
  const used = new Set(["id", "sub_account_id", "agency_id", "created_at", "updated_at"]);
  const row = { id: rec.id, sub_account_id: s.sub, agency_id: s.agency };
  for (const k of APPT_TEXT) {
    if (!(k in doc)) { row[k] = null; continue; }
    const v = text(doc[k]);
    if (v === null && doc[k] !== null && doc[k] !== "" && doc[k] !== undefined) { warnings.push(`${k}: unexpected type (kept in extra)`); row[k] = null; continue; }
    used.add(k);
    row[k] = v;
  }
  row.title = text(doc.title) ?? ""; used.add("title");
  row.status = text(doc.status) ?? "scheduled"; used.add("status");
  row.assigned_to = lower(doc.assigned_to); used.add("assigned_to");
  row.contact_email = lower(doc.contact_email); used.add("contact_email");
  for (const k of ["start_time", "end_time", "last_synced_at"]) {
    if (!(k in doc) || doc[k] === null || doc[k] === "") { row[k] = null; continue; }
    const t = toIso(doc[k]);
    if (!t) { warnings.push(`${k}: not a date (kept in extra as ${k}_raw)`); row[k] = null; continue; }
    used.add(k);
    row[k] = t;
  }
  if (row.start_time && row.end_time && row.end_time < row.start_time) { warnings.push("end_time before start_time (set to start_time)"); row.end_time = row.start_time; }
  row.all_day = doc.all_day === true; used.add("all_day");
  row.busy = typeof doc.busy === "boolean" ? doc.busy : null; used.add("busy");
  row.automation_skip = doc.automation_skip === true; used.add("automation_skip");
  row.member_uids = Array.isArray(doc.member_uids) ? [...new Set(doc.member_uids.map(text).filter(Boolean))] : []; used.add("member_uids");
  row.reminders_sent = isObj(doc.reminders_sent) ? doc.reminders_sent : {}; used.add("reminders_sent");
  row.reschedule_count = Number.isFinite(Number(doc.reschedule_count)) ? Math.max(0, Math.round(Number(doc.reschedule_count))) : 0; used.add("reschedule_count");
  Object.assign(row, stamps(doc, rec, ctx));
  const extra = {};
  for (const [k, v] of Object.entries(doc)) if (!used.has(k)) extra[k.endsWith("_time") && !toIso(v) && ["start_time", "end_time", "last_synced_at"].includes(k) ? `${k}_raw` : k] = v;
  if ("created_date" in extra && !doc.created_at) delete extra.created_date;
  row.extra = extra;
  return { row, warnings };
}

export const CONNECTION_COLUMNS = {
  id: "text", sub_account_id: "text", uid: "text", provider: "text", email: "text", display_name: "text", status: "text", last_error: "text",
  user_uri: "text", sync_mode: "text", write_calendar_id: "text", read_calendar_ids: "text[]", all_day_blocks: "boolean", push_enabled: "boolean",
  can_list_calendars: "boolean", last_synced_at: "timestamptz", connected_at: "timestamptz", extra: "jsonb",
};
const REAUTH = "Reconnect this calendar: connections were moved to the new server without their sign-in.";
/** CalendarConnections -> metadata row WITHOUT any token (status needs_reauth). */
export function mapConnection(rec, ctx) {
  const bad = checkPath(rec, "CalendarConnections");
  if (bad) return { reject: bad };
  const doc = cleanValue(rec.data, ctx);
  const s = scope(doc, ctx);
  if (s.reject || s.skip) return s;
  const provider = text(doc.provider);
  if (!["google", "outlook", "calcom", "calendly"].includes(provider)) return { reject: "unknown provider" };
  const uid = text(doc.uid);
  if (!uid) return { reject: "missing uid" };
  return {
    row: {
      id: rec.id, sub_account_id: s.sub, uid, provider, email: lower(doc.email) ?? "", display_name: text(doc.display_name) ?? "", status: "needs_reauth", last_error: REAUTH,
      user_uri: text(doc.user_uri), sync_mode: ["one_way", "two_way", "disabled_triggers"].includes(doc.sync_mode) ? doc.sync_mode : "two_way",
      write_calendar_id: text(doc.write_calendar_id), read_calendar_ids: Array.isArray(doc.read_calendar_ids) ? doc.read_calendar_ids.map(text).filter(Boolean) : [],
      all_day_blocks: doc.all_day_blocks !== false, push_enabled: doc.push_enabled !== false, can_list_calendars: doc.can_list_calendars !== false,
      last_synced_at: toIso(doc.last_synced_at), connected_at: toIso(doc.connected_at) || timeOf(rec.createTime) || new Date(ctx.now).toISOString(),
      extra: { imported_from_firebase: true, firebase_status: text(doc.status), last_sync_summary: isObj(doc.last_sync_summary) ? doc.last_sync_summary : null },
    },
    warnings: [],
  };
}

/* ---- the step --------------------------------------------------------------------------------------------------- */

const STEPS = [
  { key: "BookingCalendar", table: "booking_calendars", cols: CALENDAR_COLUMNS, map: mapBookingCalendar, bump: true },
  { key: "CalendarGroup", table: "calendar_groups", cols: GROUP_COLUMNS, map: mapCalendarGroup, bump: true },
  { key: "CalendarSchedule", table: "calendar_schedules", cols: SCHEDULE_COLUMNS, map: mapSchedule, bump: true },
  { key: "CalendarPreferences", table: "calendar_preferences", cols: PREFERENCES_COLUMNS, map: mapPreferences, bump: true },
  { key: "Appointment", table: "appointments", cols: APPOINTMENT_COLUMNS, map: mapAppointment, bump: true },
  { key: "CalendarConnections", table: "calendar_connections", cols: CONNECTION_COLUMNS, map: mapConnection, insertOnly: true },
];

const recordDef = (cols) => Object.entries(cols).map(([c, t]) => `${c} ${t}`).join(", ");

/**
 * Runs the calendars step. h = { client (null on a dry run), readCollection, usable(key), newStats, reject, accept,
 * bump, noteVersion(collection, rec, sub), flushVersions(), finishStats, log, report, batchSize }.
 */
export async function loadCalendars(h) {
  const { client, readCollection, usable, newStats, reject, accept, bump, noteVersion, flushVersions, finishStats, log, report, batchSize } = h;
  for (const step of STEPS) {
    const u = usable(step.key);
    if (u !== "ok") { report.collections[step.key] = { note: u === "missing" ? "not in the export" : "export not finished (not loaded)" }; log(`${step.key}: ${report.collections[step.key].note}`); continue; }
    const st = (report.collections[step.key] = newStats());
    const sql = step.insertOnly
      ? `INSERT INTO ${step.table} (${Object.keys(step.cols).join(", ")}) SELECT ${Object.keys(step.cols).map((c) => `x.${c}`).join(", ")}
           FROM jsonb_to_recordset($1::jsonb) AS x(${recordDef(step.cols)}) ON CONFLICT (id) DO NOTHING RETURNING true AS inserted`
      : upsertSql(step.table, step.cols, { bump: step.bump });
    let batch = [];
    const flush = async () => {
      if (client && batch.length) { const r = await runUpsert(client, sql, batch); st.inserted += r.inserted; st.updated += r.updated; await flushVersions(); }
      batch = [];
    };
    for await (const rec of readCollection(step.key)) {
      st.read++;
      if (rec._bad) { reject(st, rec._bad); continue; }
      const m = step.map(rec, h.ctx);
      if (m.skip) { bump(st.skipped, m.skip); continue; }
      if (m.reject) { reject(st, m.reject, rec.id); continue; }
      accept(st, m, step.key === "Appointment" ? "extra" : "doc");
      noteVersion(step.key, rec, m.row.sub_account_id);
      batch.push(m.row);
      if (batch.length >= batchSize) await flush();
    }
    await flush();
    finishStats(st);
    log(`${step.key}: read ${st.read}, accepted ${st.accepted}, inserted ${st.inserted}, updated ${st.updated}, rejected ${Object.values(st.rejected).reduce((a, b) => a + b, 0)}`);
  }
  // CalendarSecrets/manage_links: the manage-link key (never printed).
  if (usable("CalendarSecrets") === "ok") {
    const st = (report.collections.CalendarSecrets = newStats());
    for await (const rec of readCollection("CalendarSecrets")) {
      st.read++;
      if (rec._bad || rec.id !== "manage_links" || typeof rec.data?.key !== "string" || rec.data.key.length < 16) { bump(st.skipped, "not the manage-link key"); continue; }
      st.accepted++;
      if (!client) continue;
      const r = await client.query("INSERT INTO calendar_secrets (id, value) VALUES ('manage_links', $1) ON CONFLICT (id) DO NOTHING RETURNING id", [rec.data.key]);
      if (r.rowCount) st.inserted++;
      else st.note = (await client.query("SELECT value = $1 AS same FROM calendar_secrets WHERE id = 'manage_links'", [rec.data.key])).rows[0].same ? "already loaded" : "a different key is already on the VPS (kept)";
    }
    finishStats(st);
    log(`CalendarSecrets: ${st.accepted} key(s), inserted ${st.inserted}${st.note ? ` (${st.note})` : ""}`);
  }
}
