/**
 * Helpers shared by the tenancy writes (src/admin/team.js, src/admin/accounts.js): callable-style errors, the caller
 * checks of functions/src/lib/guard.js on PostgreSQL profiles, read-modify-write of Users / SubAccount documents in one
 * transaction (row lock), and the pure staff helpers of functions/src/auth.js (permissions normalisation, profile
 * sanitising, availability <-> CalendarSchedule).
 */
import { BRAND } from "../lib/brand.js";
import * as tenancy from "../repo/tenancy.js";
import { checkActiveUser, checkAccountAccess, isAdminOf, isAgencyOwner, isPlatformAdmin, isSubAccountAdmin, ROLES } from "../auth/permissions.js";
import { isId, newId } from "../lib/ids.js";

/** Error with a Firebase callable code; routes turn it into HttpError(STATUS_OF[code]). */
export class CallableError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "CallableError";
    this.code = code;
    this.details = details;
  }
}
export const fail = (code, message, details) => new CallableError(code, message, details);

export const STAFF_ROLES = [ROLES.SUB_ACCOUNT_ADMIN, ROLES.STAFF, ROLES.VIEWER];
export const VALID_ROLES = Object.values(ROLES);
export const BLOCKED_STATUSES = ["suspended", "removed", "disabled", "rejected", "deleted"];
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Profiles the VPS created for someone who has not signed in yet (invites): the only ones a sign-in may claim. */
export const PLACEHOLDER_PREFIX = "pending_";
export const isPlaceholderId = (id) => typeof id === "string" && id.startsWith(PLACEHOLDER_PREFIX);
export const newPlaceholderId = () => `${PLACEHOLDER_PREFIX}${newId(20)}`;

export const lowerTrim = (v) => String(v || "").trim().toLowerCase();
export const nowIso = (now = Date.now()) => new Date(now).toISOString();
export const requireString = (v, name) => {
  if (typeof v !== "string" || !v.trim()) throw fail("invalid-argument", `${name} is required.`);
  return v.trim();
};
export const assignedOf = (p) => (Array.isArray(p?.assigned_subaccounts) ? p.assigned_subaccounts : []);

export function maskEmail(email) {
  const s = String(email || "");
  const [user, domain] = s.split("@");
  if (!domain) return s ? "•••" : "";
  return `${user.slice(0, 2)}${"•".repeat(Math.max(1, Math.min(6, user.length - 2)))}@${domain}`;
}
export const maskPhone = (phone) => (phone ? `•••• ••${String(phone).replace(/\D/g, "").slice(-2)}` : null);

/** guard.normalizePhoneNumber. */
export function normalizePhoneNumber(rawPhone, defaultCountryCode = "91") {
  if (!rawPhone || typeof rawPhone !== "string") return null;
  const clean = rawPhone.trim();
  const hasPlus = clean.startsWith("+");
  const digits = clean.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  if (hasPlus) return `+${digits}`;
  const cc = String(defaultCountryCode || "91").replace(/\D/g, "");
  if (cc && digits.length > 10 && digits.startsWith(cc)) return `+${digits}`;
  return `+${cc}${digits}`;
}

/* ---- callers ----------------------------------------------------------------------------------------------- */

const isChat = (token) => Boolean(token?.chat_session || String(token?.uid || "").startsWith("chat_"));

/** guard.requireActiveUser on the PostgreSQL profile (read fresh: decisions about roles never use the cache). */
export async function activeCaller(db, req) {
  if (!req?.uid) throw fail("unauthenticated", "You must be signed in.");
  if (isChat(req.token)) throw fail("permission-denied", "This sign-in is for website chat only.");
  const profile = await tenancy.getUserDoc(db, req.uid);
  const r = checkActiveUser(req.token, profile);
  if (!r.ok) throw fail(r.code === "unauthenticated" ? "unauthenticated" : "permission-denied", r.message);
  return { uid: req.uid, token: req.token || {}, email: req.token?.email || null, profile };
}

export async function requirePlatformAdmin(db, req) {
  const c = await activeCaller(db, req);
  if (!isPlatformAdmin(c.profile)) throw fail("permission-denied", "This action requires a platform admin.");
  return c;
}

/** Platform admin, or the agency_owner of agencyId. */
export async function requireAgencyOwner(db, req, agencyId, caller = null) {
  const c = caller || (await activeCaller(db, req));
  if (isPlatformAdmin(c.profile)) return c;
  const agId = requireString(agencyId, "agencyId");
  if (isAgencyOwner(c.profile) && c.profile.agency_id === agId) return c;
  throw fail("permission-denied", "This action requires the agency owner.");
}

/** guard.requireAccountAccess + the sub-account. */
export async function requireAccountAccess(db, req, accountId) {
  const c = await activeCaller(db, req);
  const accId = requireString(accountId, "accountId");
  if (!isId(accId)) throw fail("invalid-argument", "accountId is required.");
  const subAccount = await tenancy.getSubAccountDoc(db, accId);
  const r = checkAccountAccess({ uid: c.uid, profile: c.profile, accountId: accId, subAccount });
  if (!r.ok) throw fail(r.code, r.message);
  return { ...c, accountId: accId, subAccount };
}

/** guard.requireSubAccountAdmin. */
export async function requireSubAccountAdmin(db, req, accountId) {
  const c = await requireAccountAccess(db, req, accountId);
  if (isAdminOf(c.profile, c.uid, c.accountId, c.subAccount)) return c;
  throw fail("permission-denied", "This action requires a sub-account admin.");
}

export const isAgencyOwnerOf = (profile, sub) => Boolean(isAgencyOwner(profile) && sub?.agency_id && profile?.agency_id === sub.agency_id);
export { isPlatformAdmin, isAgencyOwner, isSubAccountAdmin, isAdminOf, ROLES };

/** The caller as the outbox actor (crm.actor). */
export const actorOf = (c) => ({ type: "user", id: c.uid, name: c.profile?.full_name || c.profile?.display_name || c.email || null, source: "web" });

/* ---- documents ---------------------------------------------------------------------------------------------- */

/**
 * Read-modify-write of Users/{uid} in the caller's transaction: the row is locked, fn(doc) returns the new document
 * (or null to leave it), and it is stored whole (subaccount_access included). -> the stored document (or the old one).
 */
export async function mutateUser(db, uid, fn) {
  await db.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [uid]);
  const doc = await tenancy.getUserDoc(db, uid);
  const next = await fn(doc ? structuredClone(doc) : null);
  if (!next) return doc;
  const { id: _id, ...rest } = next;
  await tenancy.upsertUserDoc(db, uid, rest);
  return { ...rest, id: uid };
}

export async function mutateSubAccount(db, id, fn) {
  await db.query("SELECT id FROM sub_accounts WHERE id = $1 FOR UPDATE", [id]);
  const doc = await tenancy.getSubAccountDoc(db, id);
  const next = await fn(doc ? structuredClone(doc) : null);
  if (!next) return doc;
  const { id: _id, ...rest } = next;
  await tenancy.upsertSubAccountDoc(db, id, rest);
  return { ...rest, id };
}

export async function mutateAgency(db, id, fn) {
  await db.query("SELECT id FROM agencies WHERE id = $1 FOR UPDATE", [id]);
  const doc = await tenancy.getAgencyDoc(db, id);
  const next = await fn(doc ? structuredClone(doc) : null);
  if (!next) return doc;
  const { id: _id, ...rest } = next;
  await tenancy.upsertAgencyDoc(db, id, rest);
  return { ...rest, id };
}

/** Users with this e-mail (lower case), oldest first. */
export async function usersByEmail(db, email) {
  const { rows } = await db.query("SELECT id FROM users WHERE email = $1::citext ORDER BY created_at NULLS LAST, id", [lowerTrim(email)]);
  const out = [];
  for (const r of rows) out.push(await tenancy.getUserDoc(db, r.id));
  return out.filter(Boolean);
}

/** guard.findUserDocByPhone: same E.164, or the same last 10 digits. */
export async function userByPhone(db, rawPhone) {
  const digits = String(rawPhone || "").replace(/\D/g, "");
  if (digits.length < 7) return null;
  const { rows } = await db.query(
    `SELECT id FROM users WHERE right(regexp_replace(coalesce(phone_number, data->>'phone', ''), '\\D', '', 'g'), 10) = right($1, 10) ORDER BY created_at NULLS LAST, id LIMIT 1`,
    [digits],
  );
  return rows[0] ? tenancy.getUserDoc(db, rows[0].id) : null;
}

/* ---- staff editor (functions/src/auth.js, pure) ------------------------------------------------------------ */

export const PROFILE_FIELDS = ["first_name", "last_name", "display_name", "full_name", "phone", "phone_number", "extension",
  "avatar_url", "photo_url", "restrict_assigned_data", "call_settings", "notifications", "signature"];
const MAX_PROFILE_OBJECT_BYTES = 20000;
const MAX_AVATAR_CHARS = 200000;

export function sanitizeStaffProfile(profile) {
  const out = {};
  if (!profile || typeof profile !== "object") return out;
  for (const key of PROFILE_FIELDS) {
    const v = profile[key];
    if (v === undefined) continue;
    if (key === "avatar_url" || key === "photo_url") {
      const s = String(v || "");
      if (!s) { out[key] = ""; continue; }
      const isUrl = /^https:\/\//i.test(s) || /^\/api\/v1\/files\//.test(s);
      const ok = (/^data:image\/(png|jpe?g|webp);base64,/i.test(s) || isUrl) && s.length <= MAX_AVATAR_CHARS;
      if (!ok) throw fail("invalid-argument", "The profile photo is too large or not an image. Pick a smaller JPG or PNG.");
      out[key] = s;
    } else if (key === "restrict_assigned_data") {
      out[key] = Boolean(v);
    } else if (["call_settings", "notifications"].includes(key)) {
      if (v === null || typeof v !== "object") continue;
      if (JSON.stringify(v).length > MAX_PROFILE_OBJECT_BYTES) throw fail("invalid-argument", `The ${key.replace("_", " ")} settings are too large.`);
      out[key] = v;
    } else if (key === "signature") {
      out[key] = String(v || "").slice(0, 5000);
    } else {
      out[key] = String(v ?? "").trim().slice(0, 200);
    }
  }
  return out;
}

export const PERMISSION_ACTION_MAP = {
  contacts: { view: ["view_contacts"], create: ["edit_contacts"], edit: ["edit_contacts"], delete: ["delete_contacts"] },
  opportunities: { view: ["view_deals"], create: ["create_deals"], edit: ["edit_deals"], delete: ["delete_deals"] },
  automation: { view: ["view_workflows"], create: ["edit_workflows"], edit: ["edit_workflows"], delete: ["delete_workflows"] },
  calendars: { view: ["view_appointments"], create: ["book_appointments"], edit: ["book_appointments", "edit_availability"], delete: ["cancel_appointments"] },
  conversations: { view: ["view_conversations"], create: ["send_sms", "send_email"], edit: ["send_sms", "send_email"], delete: ["delete_messages"] },
  payments: { view: ["view_payments"], create: ["record_payments"], edit: ["record_payments"], delete: ["refund_payments"] },
};
const GENERIC_ACTIONS = ["view", "create", "edit", "delete"];
export const EXTRA_ACTION_MAP = {
  automation: { publish: "publish_workflows" },
  contacts: { import: "import_contacts", export: "export_contacts", bulk: "bulk_actions" },
};

/** auth.normalizeStaffPermissions: generic rule keys derived from the My Staff checkboxes. */
export function normalizeStaffPermissions(permissions) {
  const out = {};
  if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) return out;
  for (const [moduleId, raw] of Object.entries(permissions).slice(0, 60)) {
    if (!/^[a-z0-9_]{1,40}$/i.test(moduleId)) continue;
    if (typeof raw === "boolean") { out[moduleId] = { enabled: raw, ...Object.fromEntries(GENERIC_ACTIONS.map((a) => [a, raw])) }; continue; }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const mod = {};
    for (const [k, v] of Object.entries(raw).slice(0, 40)) if (/^[a-z0-9_]{1,40}$/i.test(k) && typeof v === "boolean") mod[k] = v;
    const granular = Object.keys(mod).filter((k) => k !== "enabled" && !GENERIC_ACTIONS.includes(k));
    if (mod.enabled === undefined && granular.length === 0) { out[moduleId] = mod; continue; }
    const enabled = mod.enabled !== false;
    const map = PERMISSION_ACTION_MAP[moduleId];
    for (const action of GENERIC_ACTIONS) {
      const boxes = map?.[action];
      mod[action] = enabled && (boxes ? boxes.some((b) => mod[b] !== false) : true);
    }
    for (const [action, box] of Object.entries(EXTRA_ACTION_MAP[moduleId] || {})) mod[action] = enabled && mod[box] !== false;
    out[moduleId] = mod;
  }
  return out;
}

/** auth.describePermissionChanges (audit summaries). */
export function describePermissionChanges(before = {}, after = {}) {
  const out = [];
  for (const moduleId of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
    const b = before?.[moduleId] || {};
    const a = after?.[moduleId] || {};
    const on = [];
    const off = [];
    for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
      if (GENERIC_ACTIONS.includes(key) || Object.keys(EXTRA_ACTION_MAP[moduleId] || {}).includes(key)) continue;
      const was = b[key] !== false;
      const now = a[key] !== false;
      if (was !== now) (now ? on : off).push(key === "enabled" ? "module" : key);
    }
    if (on.length || off.length) out.push(`${moduleId}${on.length ? ` +${on.join(",")}` : ""}${off.length ? ` -${off.join(",")}` : ""}`);
  }
  return out;
}

const DAY_KEYS = [["Monday", "Mon"], ["Tuesday", "Tue"], ["Wednesday", "Wed"], ["Thursday", "Thu"], ["Friday", "Fri"], ["Saturday", "Sat"], ["Sunday", "Sun"]];
const to12h = (hhmm) => {
  const [h, m] = String(hhmm || "").split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return `${String(((h + 11) % 12) + 1).padStart(2, "0")}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const to24h = (v) => {
  const x = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(String(v || "").trim());
  if (!x) return null;
  let h = Number(x[1]);
  if (x[3]) h = (h % 12) + (x[3].toUpperCase() === "PM" ? 12 : 0);
  return `${String(h).padStart(2, "0")}:${x[2]}`;
};

export function scheduleToAvailability(sched) {
  if (!sched?.weekly_hours) return null;
  const days = [];
  let start = null;
  let end = null;
  let split = false;
  for (const [full, short] of DAY_KEYS) {
    const d = sched.weekly_hours[short];
    if (!d?.enabled || !Array.isArray(d.slots) || !d.slots.length) continue;
    days.push(full);
    if (d.slots.length > 1) split = true;
    const s = to24h(d.slots[0].start);
    const e = to24h(d.slots[d.slots.length - 1].end);
    if (start === null) { start = s; end = e; } else if (s !== start || e !== end) split = true;
  }
  const tz = (/([A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)/.exec(String(sched.timezone || "")) || [])[1] || "";
  return { days, start_time: start || "09:00", end_time: end || "17:00", timezone: tz, split };
}

export function availabilityToSchedule(av) {
  const start = to12h(av?.start_time);
  const end = to12h(av?.end_time);
  if (!start || !end || String(av.start_time) >= String(av.end_time)) throw fail("invalid-argument", "Availability: the end time must be after the start time.");
  const on = new Set(Array.isArray(av.days) ? av.days : []);
  const weekly_hours = {};
  for (const [full, short] of DAY_KEYS) weekly_hours[short] = on.has(full) ? { enabled: true, slots: [{ start, end }] } : { enabled: false, slots: [] };
  const out = { weekly_hours };
  const tz = String(av.timezone || "").trim();
  if (tz) {
    try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); out.timezone = tz; } catch { throw fail("invalid-argument", "Availability: unknown time zone."); }
  }
  return out;
}

/** CalendarSchedule/{acc}_{uid} (calendar_schedules) from the editor's availability; split hours are edited in Calendars. */
export async function saveStaffSchedule(db, accId, uid, availability, agencyId) {
  if (!availability || typeof availability !== "object" || availability.split) return;
  const fields = availabilityToSchedule(availability);
  const doc = { ...fields, staff_id: uid, sub_account_id: accId, ...(agencyId ? { agency_id: agencyId } : {}), schedule_name: "Work Hours", updated_at: nowIso() };
  await db.query(
    `INSERT INTO calendar_schedules (id, sub_account_id, user_id, doc) VALUES ($1, $2, $3, $4)
     ON CONFLICT (sub_account_id, user_id) DO UPDATE SET doc = calendar_schedules.doc || EXCLUDED.doc, updated_at = now(), version = calendar_schedules.version + 1`,
    [`${accId}_${uid}`, accId, uid, JSON.stringify(doc)],
  );
}

export async function schedulesOf(db, accId, uids) {
  if (!uids.length) return new Map();
  const { rows } = await db.query("SELECT user_id, doc FROM calendar_schedules WHERE sub_account_id = $1 AND user_id = ANY($2::text[])", [accId, uids]);
  return new Map(rows.map((r) => [r.doc?.staff_id || r.user_id, r.doc]));
}

/* ---- simple system e-mails ---------------------------------------------------------------------------------- */

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** { subject, heading, greeting, intro, code, rows: [[k, v]], cta: { label, url }, after: [], footer } -> { subject, html, text } */
export function renderMail(spec, { brand = BRAND.name } = {}) {
  const p = (t) => `<p style="margin:0 0 14px;font:15px/1.5 Arial,sans-serif;color:#1f2937">${esc(t)}</p>`;
  const parts = [];
  const text = [];
  if (spec.heading) { parts.push(`<h1 style="font:600 20px Arial,sans-serif;color:#111827;margin:0 0 16px">${esc(spec.heading)}</h1>`); text.push(spec.heading, ""); }
  if (spec.greeting) { parts.push(p(spec.greeting)); text.push(spec.greeting); }
  if (spec.intro) { parts.push(p(spec.intro)); text.push(spec.intro, ""); }
  if (spec.code) { parts.push(`<p style="font:700 28px/1 monospace;letter-spacing:6px;margin:8px 0 18px">${esc(spec.code)}</p>`); text.push(spec.code, ""); }
  for (const [k, v] of spec.rows || []) { parts.push(p(`${k}: ${v}`)); text.push(`${k}: ${v}`); }
  if (spec.cta?.url) {
    parts.push(`<p style="margin:18px 0"><a href="${esc(spec.cta.url)}" style="background:#2563eb;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;font:600 14px Arial,sans-serif">${esc(spec.cta.label)}</a></p>`);
    text.push(`${spec.cta.label}: ${spec.cta.url}`, "");
  }
  for (const a of spec.after || []) { parts.push(p(a)); text.push(a); }
  if (spec.footer) { parts.push(`<p style="margin:24px 0 0;font:12px/1.5 Arial,sans-serif;color:#6b7280">${esc(spec.footer)}</p>`); text.push("", spec.footer); }
  const html = `<!doctype html><html><body style="background:#f3f4f6;padding:24px"><div style="max-width:560px;margin:0 auto;background:#fff;border-radius:8px;padding:28px">${parts.join("")}<p style="margin:24px 0 0;font:12px Arial,sans-serif;color:#9ca3af">${esc(brand)}</p></div></body></html>`;
  return { subject: spec.subject || spec.heading || brand, html, text: text.join("\n") };
}
