/**
 * SMS list hygiene: texts only go to numbers that can receive them (carriers count landlines and dead numbers
 * against the sender, and keep filtering a brand that sends to them).
 *
 *   lineTypeFor(cx, accountId, phone, { cache })      known line type of a number, or a paid Twilio Lookup when the
 *                                                     sub-account turned lookups on and is under its monthly cap
 *   lineTypeFromError(code)                           Twilio's answer to a send -> "landline" | "invalid" | null (free)
 *   recordLineType(db, accountId, phone, type, src)   remember it (sms_number_health)
 *   noteDelivery(db, act, status, errorCode)          a status report of an outbound SMS: a delivery resets the run of
 *                                                     failures; N unreachable / unknown / landline failures in a row
 *                                                     (30003, 30005, 30006) give the contact SMS Do Not Disturb, with a
 *                                                     note on its timeline (sub-account setting, default 3, on)
 *   undoAutoDnd(db, { accountId, contactId, actor })  "Turn SMS back on": DND off, the run starts again, a note
 *   loadSettings / saveSettings                       sms_hygiene_settings (lookups off by default; cap per month)
 *
 * A number whose contact replied STOP stays blocked by the opt-out rules (optOut.js), whatever happens here.
 * Numbers are matched on their last 10 digits in the sub-account, like the opt-out rules.
 */
import { newId } from "../lib/ids.js";
import * as repo from "./repo.js";
import * as M from "./model.js";
import { smsOptOutOf } from "./optOut.js";

export const UNREACHABLE_CODES = Object.freeze(["30003", "30005", "30006"]);
export const SKIP_LINE_TYPES = Object.freeze(["landline", "invalid"]);
export const DEFAULTS = Object.freeze({ lookup_enabled: false, lookup_monthly_cap: 1000, auto_dnd_enabled: true, auto_dnd_threshold: 3 });
export const MAX_LOOKUP_CAP = 100000;
const LINE_TYPE_TTL_MS = 180 * 24 * 3600 * 1000;
const LOOKUP_URL = "https://lookups.twilio.com/v2/PhoneNumbers";
const CODE_TEXT = { 30003: "unreachable handset", 30005: "unknown or inactive number", 30006: "landline or carrier can't deliver" };

const tail10 = (phone) => M.tailOf(phone);
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

/** Twilio error code of a send -> what it says about the number. 21614 "not a mobile number", 21635 landline.
 *  21211 ("invalid To") is not learned: Twilio rejects it at the API (no charge, no carrier signal) and it is often a
 *  formatting problem the owner fixes, so "Retry failed" must try it again. "invalid" comes from a paid Lookup only. */
export function lineTypeFromError(code) {
  const c = String(code ?? "");
  if (c === "21614" || c === "21635") return "landline";
  return null;
}

/** Lookup v2 line_type_intelligence -> our words. */
export function lineTypeFromLookup(body) {
  if (!body || body.valid === false) return "invalid";
  const t = String(body.line_type_intelligence?.type || "").toLowerCase();
  if (t === "landline") return "landline";
  if (t === "mobile") return "mobile";
  if (t === "fixedvoip" || t === "nonfixedvoip") return "voip";
  if (t === "tollfree") return "toll_free";
  return t ? "other" : null;
}

export function cleanSettings(input = {}, current = DEFAULTS) {
  const out = { ...DEFAULTS, ...current };
  if (input.lookup_enabled !== undefined) out.lookup_enabled = input.lookup_enabled === true;
  if (input.auto_dnd_enabled !== undefined) out.auto_dnd_enabled = input.auto_dnd_enabled === true;
  if (input.lookup_monthly_cap !== undefined) {
    const n = Math.floor(Number(input.lookup_monthly_cap));
    if (!Number.isFinite(n) || n < 0 || n > MAX_LOOKUP_CAP) throw Object.assign(new Error(`The monthly lookup limit must be between 0 and ${MAX_LOOKUP_CAP.toLocaleString("en-US")}.`), { code: "invalid-argument" });
    out.lookup_monthly_cap = n;
  }
  if (input.auto_dnd_threshold !== undefined) {
    const n = Math.floor(Number(input.auto_dnd_threshold));
    if (!Number.isFinite(n) || n < 2 || n > 10) throw Object.assign(new Error("Failed deliveries in a row must be between 2 and 10."), { code: "invalid-argument" });
    out.auto_dnd_threshold = n;
  }
  return out;
}

export async function loadSettings(db, accountId) {
  const { rows } = await db.query("SELECT lookup_enabled, lookup_monthly_cap, auto_dnd_enabled, auto_dnd_threshold FROM sms_hygiene_settings WHERE sub_account_id = $1", [accountId]);
  return { ...DEFAULTS, ...(rows[0] || {}) };
}

export async function lookupsThisMonth(db, accountId) {
  const { rows } = await db.query("SELECT count(*)::int AS n FROM sms_number_health WHERE sub_account_id = $1 AND lookup_at >= date_trunc('month', now())", [accountId]);
  return rows[0].n;
}

export async function saveSettings(db, accountId, input, uid = null) {
  const next = cleanSettings(input, await loadSettings(db, accountId));
  await db.query(
    `INSERT INTO sms_hygiene_settings (sub_account_id, lookup_enabled, lookup_monthly_cap, auto_dnd_enabled, auto_dnd_threshold, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (sub_account_id) DO UPDATE SET lookup_enabled = EXCLUDED.lookup_enabled, lookup_monthly_cap = EXCLUDED.lookup_monthly_cap,
       auto_dnd_enabled = EXCLUDED.auto_dnd_enabled, auto_dnd_threshold = EXCLUDED.auto_dnd_threshold, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [accountId, next.lookup_enabled, next.lookup_monthly_cap, next.auto_dnd_enabled, next.auto_dnd_threshold, uid],
  );
  return next;
}

export async function recordLineType(db, accountId, phone, type, source) {
  const t = tail10(phone);
  if (!accountId || t.length < 7 || !type) return;
  await db.query(
    `INSERT INTO sms_number_health (sub_account_id, phone_digits, line_type, line_type_source, line_type_at, lookup_at)
     VALUES ($1, $2, $3, $4, now(), CASE WHEN $4 = 'lookup' THEN now() END)
     ON CONFLICT (sub_account_id, phone_digits) DO UPDATE SET line_type = EXCLUDED.line_type, line_type_source = EXCLUDED.line_type_source,
       line_type_at = now(), lookup_at = coalesce(EXCLUDED.lookup_at, sms_number_health.lookup_at), updated_at = now()`,
    [accountId, t, type, source],
  );
}

/** One paid Twilio Lookup (line type) with the sub-account's credentials. -> line type | null (any failure). */
async function twilioLookup(cx, accountId, phone) {
  const cred = await repo.getCredFor(cx.pool, cx.box, accountId).catch(() => null);
  if (!cred?.account_sid) return null;
  const useKey = !cred.auth_token && cred.api_key_sid && cred.api_secret;
  const user = useKey ? cred.api_key_sid : cred.account_sid;
  const pass = useKey ? cred.api_secret : cred.auth_token;
  if (!pass) return null;
  const e164 = M.formatE164(phone, cred.default_country_code || "1");
  if (!e164) return "invalid";
  try {
    const res = await (cx.fetchImpl || fetch)(`${LOOKUP_URL}/${encodeURIComponent(e164)}?Fields=line_type_intelligence`, {
      headers: { authorization: `Basic ${Buffer.from(`${String(user).trim()}:${String(pass).trim()}`).toString("base64")}`, accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 404) return "invalid";
    if (!res.ok) return null;
    return lineTypeFromLookup(await res.json());
  } catch {
    return null;
  }
}

/**
 * The line type to act on before a bulk text, or null (unknown: send). Known types are kept for 180 days. A lookup is
 * made only when the sub-account turned lookups on and this month's lookups are under its cap. `cache` (a Map per
 * chunk) keeps the settings and the month's count.
 */
export async function lineTypeFor(cx, accountId, phone, { cache = new Map() } = {}) {
  const t = tail10(phone);
  if (t.length < 7) return null;
  const { rows } = await cx.pool.query("SELECT line_type, line_type_at FROM sms_number_health WHERE sub_account_id = $1 AND phone_digits = $2", [accountId, t]);
  const known = rows[0];
  if (known?.line_type && Date.now() - new Date(known.line_type_at).getTime() < LINE_TYPE_TTL_MS) return known.line_type;
  if (!cache.has("hygiene")) cache.set("hygiene", { settings: await loadSettings(cx.pool, accountId), used: null });
  const h = cache.get("hygiene");
  if (!h.settings.lookup_enabled) return known?.line_type || null;
  if (h.used === null) h.used = await lookupsThisMonth(cx.pool, accountId);
  if (h.used >= h.settings.lookup_monthly_cap) return known?.line_type || null;
  h.used += 1;
  const type = await twilioLookup(cx, accountId, phone);
  if (!type) return known?.line_type || null;
  await recordLineType(cx.pool, accountId, phone, type, "lookup");
  return type;
}

const contactName = (c, fallback) => (c ? `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || fallback : fallback);

/**
 * A status report of an outbound SMS (status webhook or the hourly re-check), inside their transaction.
 * -> { streak, autoDnd } (autoDnd: the contact got SMS DND now)
 */
export async function noteDelivery(db, act, status, errorCode = null) {
  if (!act || act.type !== "sms" || act.direction !== "outbound" || !act.to_number) return { streak: 0, autoDnd: false };
  const t = tail10(act.to_number);
  if (t.length < 7) return { streak: 0, autoDnd: false };
  const accountId = act.sub_account_id;
  const code = String(errorCode ?? "");
  if (status === "delivered") {
    await db.query("UPDATE sms_number_health SET fail_streak = 0, updated_at = now() WHERE sub_account_id = $1 AND phone_digits = $2 AND fail_streak > 0", [accountId, t]);
    return { streak: 0, autoDnd: false };
  }
  if (!["undelivered", "failed"].includes(status) || !UNREACHABLE_CODES.includes(code)) return { streak: null, autoDnd: false };
  const sid = act.provider_sid || act.id;
  // the same message reported twice counts once
  const { rows } = await db.query(
    `INSERT INTO sms_number_health (sub_account_id, phone_digits, fail_streak, last_error_code, last_failed_sid, last_failed_at)
     VALUES ($1, $2, 1, $3, $4, now())
     ON CONFLICT (sub_account_id, phone_digits) DO UPDATE SET
       fail_streak = CASE WHEN sms_number_health.last_failed_sid IS NOT DISTINCT FROM EXCLUDED.last_failed_sid THEN sms_number_health.fail_streak ELSE sms_number_health.fail_streak + 1 END,
       last_error_code = EXCLUDED.last_error_code, last_failed_sid = EXCLUDED.last_failed_sid, last_failed_at = now(), updated_at = now()
     RETURNING fail_streak, auto_dnd_at`,
    [accountId, t, code, sid],
  );
  const streak = rows[0].fail_streak;
  const settings = await loadSettings(db, accountId);
  if (!settings.auto_dnd_enabled || streak < settings.auto_dnd_threshold) return { streak, autoDnd: false };
  const contact = act.contact_id
    ? (await db.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL", [accountId, act.contact_id])).rows[0] || null
    : await repo.findContactByPhone(db, accountId, act.to_number);
  if (!contact) return { streak, autoDnd: false };
  const locked = (await db.query("SELECT dnd_settings, extra FROM contacts WHERE sub_account_id = $1 AND id = $2 FOR UPDATE", [accountId, contact.id])).rows[0];
  if (!locked || locked.dnd_settings?.sms === true) return { streak, autoDnd: false }; // already off: nothing to undo later
  const at = new Date().toISOString();
  const auto = { at, code, count: streak, phone: act.to_number };
  await db.query(
    `UPDATE contacts SET dnd_settings = $3::jsonb, extra = extra || jsonb_build_object('sms_auto_dnd', $4::jsonb), updated_at = now(), version = version + 1,
            updated_by = 'system', updated_by_source = 'webhook' WHERE sub_account_id = $1 AND id = $2`,
    [accountId, contact.id, JSON.stringify(M.applyOptKeyword(locked.dnd_settings, "sms", "stop")), JSON.stringify(auto)],
  );
  await db.query("UPDATE sms_number_health SET auto_dnd_at = now(), updated_at = now() WHERE sub_account_id = $1 AND phone_digits = $2", [accountId, t]);
  const { rows: [sub] } = await db.query("SELECT agency_id FROM sub_accounts WHERE id = $1", [accountId]);
  await repo.insertActivity(db, {
    id: newId(), sub_account_id: accountId, agency_id: sub?.agency_id || null, contact_id: contact.id, type: "note", direction: "internal", status: "completed",
    title: "SMS turned off automatically",
    body: `${streak} texts in a row to ${act.to_number} could not be delivered (last: error ${code}, ${CODE_TEXT[code] || "undeliverable"}), so SMS Do Not Disturb was turned on for ${contactName(contact, "this contact")}. Open the contact and choose "Turn SMS back on" if the number is fine.`,
    data: { contact_name: contactName(contact, ""), owner_email: "", sender_name: "System", visibility: "internal", automated: true, dnd_event: "auto_dnd", sms_auto_dnd: auto },
    created_at: at,
  });
  return { streak, autoDnd: true };
}

export class HygieneError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

/** "Turn SMS back on" after an automatic SMS DND. -> the contact's dnd_settings */
export async function undoAutoDnd(db, { accountId, contactId, actor = {} }) {
  const c = (await db.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE", [accountId, contactId])).rows[0];
  if (!c) throw new HygieneError(404, "not-found", "Contact not found.");
  const auto = c.extra?.sms_auto_dnd;
  if (!auto) throw new HygieneError(412, "failed-precondition", "SMS was not turned off automatically for this contact.");
  if (c.phone && (await smsOptOutOf(db, accountId, c.phone))) throw new HygieneError(412, "failed-precondition", "This contact replied STOP. SMS stays off until they reply START.");
  const next = M.applyOptKeyword(c.dnd_settings, "sms", "start");
  await db.query(
    `UPDATE contacts SET dnd_settings = $3::jsonb, extra = extra - 'sms_auto_dnd', updated_at = now(), version = version + 1, updated_by = $4, updated_by_source = 'web'
      WHERE sub_account_id = $1 AND id = $2`,
    [accountId, contactId, JSON.stringify(next), actor.id || null],
  );
  const t = tail10(auto.phone || c.phone);
  if (t.length >= 7) await db.query("UPDATE sms_number_health SET fail_streak = 0, auto_dnd_at = NULL, updated_at = now() WHERE sub_account_id = $1 AND phone_digits = $2", [accountId, t]);
  await repo.insertActivity(db, {
    id: newId(), sub_account_id: accountId, agency_id: c.agency_id || null, contact_id: contactId, type: "note", direction: "internal", status: "completed",
    title: "SMS turned back on",
    body: `${actor.name || "A user"} turned SMS back on after it was turned off automatically on ${String(iso(auto.at) || "").slice(0, 10)}.`,
    data: { contact_name: contactName(c, ""), owner_email: "", sender_name: actor.name || "", visibility: "internal", automated: true, dnd_event: "auto_dnd_undone" },
    created_at: new Date().toISOString(),
  });
  return next;
}

/**
 * The sub-account's SMS opt-out rate over the last 30 days: STOP keywords received / outbound texts delivered.
 * -> { stops, delivered, rate } (rate null under 100 deliveries: too few to judge)
 */
export async function stopRate30d(db, accountId) {
  const [{ rows: [s] }, { rows: [d] }] = await Promise.all([
    db.query("SELECT count(*)::int AS n FROM messaging_opt_events WHERE sub_account_id = $1 AND channel = 'sms' AND keyword = 'stop' AND created_at > now() - interval '30 days' AND coalesce(source, 'keyword') <> 'twilio_21610'", [accountId]),
    db.query("SELECT count(*)::int AS n FROM activities WHERE sub_account_id = $1 AND type = 'sms' AND direction = 'outbound' AND status = 'delivered' AND created_at > now() - interval '30 days'", [accountId]),
  ]);
  return { stops: s.n, delivered: d.n, rate: d.n >= 100 ? s.n / d.n : null };
}
export const STOP_RATE_WARN = 0.015;

/* ---- opt-out footer of bulk SMS ------------------------------------------------------------------------------- */

export const OPT_OUT_FOOTER = "Reply STOP to opt out.";
export const FOOTER_MODES = Object.freeze(["first", "always", "off"]);
/** The bulk composer's choice; new bulk texts default to "first" (the first text this sub-account sends the number). */
export const footerMode = (v) => (FOOTER_MODES.includes(v) ? v : "off"); // off unless chosen (owner, 2026-12-09)
const NAMES_STOP = /\bSTOP\b/i;

/** Has this sub-account texted this number before (any outbound SMS on record)? */
export async function textedBefore(db, accountId, phone) {
  const t = tail10(phone);
  if (t.length < 7) return false;
  const { rows } = await db.query("SELECT 1 FROM activities WHERE sub_account_id = $1 AND party_digits = $2 AND type = 'sms' AND direction = 'outbound' LIMIT 1", [accountId, t]);
  return rows.length > 0;
}

/** The message with "Reply STOP to opt out." when the mode asks for it (never twice: a message naming STOP is left alone). */
export async function withOptOutFooter(db, accountId, mode, phone, message) {
  const text = String(message ?? "");
  if (!mode || mode === "off" || NAMES_STOP.test(text)) return text;
  if (mode === "first" && (await textedBefore(db, accountId, phone))) return text;
  return text.trim() ? `${text.replace(/\s+$/, "")}\n\n${OPT_OUT_FOOTER}` : OPT_OUT_FOOTER;
}

/* ---- routes ---------------------------------------------------------------------------------------------------- */

const ROUTE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 *   GET  /accounts/:a/sms-hygiene                          settings + this month's lookups + the 30-day STOP rate
 *   PUT  /accounts/:a/sms-hygiene                          { lookup_enabled, lookup_monthly_cap, auto_dnd_enabled, auto_dnd_threshold } (sub-account admin)
 *   POST /accounts/:a/contacts/:id/sms-auto-dnd/undo       "Turn SMS back on" after an automatic SMS DND
 */
export function smsHygieneRoutes(api, { pool, guard, HttpError, withTx }) {
  const asHttp = (err) => {
    if (err instanceof HygieneError) return new HttpError(err.status, err.code, err.message);
    if (err?.code === "invalid-argument") return new HttpError(400, "invalid-argument", err.message);
    return err;
  };
  async function view(accountId) {
    const [settings, used, stopRate] = await Promise.all([loadSettings(pool, accountId), lookupsThisMonth(pool, accountId), stopRate30d(pool, accountId)]);
    return { ...settings, lookups_this_month: used, stop_rate: { ...stopRate, warn_at: STOP_RATE_WARN, high: stopRate.rate !== null && stopRate.rate > STOP_RATE_WARN } };
  }
  api.get("/accounts/:accountId/sms-hygiene", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "conversations", action: "view" });
    return view(ctx.accountId);
  });
  api.put("/accounts/:accountId/sms-hygiene", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "conversations", action: "edit", admin: true });
    try {
      await withTx(pool, ctx.actor, (db) => saveSettings(db, ctx.accountId, req.body || {}, ctx.uid));
    } catch (err) { throw asHttp(err); }
    return view(ctx.accountId);
  });
  api.post("/accounts/:accountId/contacts/:id/sms-auto-dnd/undo", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
    const id = String(req.params.id || "");
    if (!ROUTE_ID.test(id)) throw new HttpError(404, "not-found", "Contact not found.");
    if (ctx.onlyAssignedUid) {
      const { rows } = await pool.query("SELECT 1 FROM contacts WHERE sub_account_id = $1 AND id = $2 AND assigned_to = $3", [ctx.accountId, id, ctx.onlyAssignedUid]);
      if (!rows.length) throw new HttpError(404, "not-found", "Contact not found.");
    }
    try {
      const dnd = await withTx(pool, ctx.actor, (db) => undoAutoDnd(db, { accountId: ctx.accountId, contactId: id, actor: { id: ctx.uid, name: ctx.actor?.name || null } }));
      return { success: true, dnd_settings: dnd };
    } catch (err) { throw asHttp(err); }
  });
}
