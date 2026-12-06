/**
 * Memberships: pure helpers, ported from functions/src/growth/memberships.js (same names, same rules) plus the row ->
 * document shapes the app reads (Course, CourseModule, Lesson, Offer, Member, MemberAccess, LessonProgress).
 * Keep in step with the Firebase file. No I/O.
 */
import { createHash } from "node:crypto";
import { InputError } from "../lib/contactModel.js";

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;
export const DAY_MS = 86400000;
export const HOUR_MS = 3600000;
export const LOGIN_TOUCH_MS = 15 * 60 * 1000;
export const IMPORT_MAX_ROWS = 5000;
export const HISTORY_MAX = 20;
export const LIMITS = {
  claimPerAccountPerMinute: 20,
  claimPerEmailPerHour: 3,
  claimPerIpPerHour: 10,
  resendPerMemberPerHour: 3,
  linkPerEmailPerHour: 5,
  linkPerIpPerHour: 20,
  importRowsPerMinute: 400,
};
export const STAFF_GRANT_SOURCES = ["manual", "import"];

export const normalizeEmail = (v) => String(v || "").trim().toLowerCase();
export const validEmail = (email) => email.length <= 254 && EMAIL_REGEX.test(email);
export const isActiveGrant = (g) => Boolean(g) && !g.revoked_at && g.status !== "revoked";
export const hashKey = (s) => createHash("sha256").update(String(s)).digest("hex").slice(0, 32);
export const memberDocId = (accountId, email) => `m_${hashKey(`${accountId}|${normalizeEmail(email)}`)}`;
export const appendHistory = (history, entry) => [...(Array.isArray(history) ? history : []), entry].slice(-HISTORY_MAX);
export const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const ms = (v) => (v instanceof Date ? v.getTime() : Date.parse(v || ""));

export function paidByTransactions(grant) {
  // Rows always carry the list (the loader folds a legacy transaction_id into it), so an emptied list stays empty.
  if (Array.isArray(grant?.transaction_ids)) return grant.transaction_ids.filter(Boolean);
  return grant?.transaction_id ? [grant.transaction_id] : [];
}

export function grantCourseIds(grant, offersById = null) {
  const live = offersById ? offersById[grant?.offer_id] : null;
  const ids = live && live.status !== "archived" && Array.isArray(live.course_ids) ? live.course_ids : grant?.course_ids;
  return Array.isArray(ids) ? ids.filter(Boolean).map(String) : [];
}

export function effectiveCourseIds(accessDocs, offersById = null) {
  const ids = new Set();
  for (const a of Array.isArray(accessDocs) ? accessDocs : []) {
    if (!isActiveGrant(a)) continue;
    for (const id of grantCourseIds(a, offersById)) ids.add(id);
  }
  return ids;
}

export function courseGrantedAt(accessDocs, courseId, offersById = null) {
  let best = null;
  for (const a of accessDocs || []) {
    if (!isActiveGrant(a) || !grantCourseIds(a, offersById).includes(courseId)) continue;
    const t = ms(a.created_at);
    if (Number.isFinite(t) && (best === null || t < best)) best = t;
  }
  return best;
}

export function offerForCourse(accessDocs, courseId, offersById = null) {
  let best = null;
  for (const a of accessDocs || []) {
    if (!isActiveGrant(a) || !grantCourseIds(a, offersById).includes(courseId)) continue;
    if (!best || ms(a.created_at) < ms(best.created_at)) best = a;
  }
  return best?.offer_id || null;
}

/** drip_days counts from when the member got the course. */
export function lessonUnlocked(lesson, grantedAtMs, now = Date.now()) {
  const days = Number(lesson?.drip_days);
  if (!Number.isFinite(days) || days <= 0) return true;
  if (!Number.isFinite(grantedAtMs)) return false;
  return now >= grantedAtMs + days * DAY_MS;
}

export function courseProgress(lessonIds, completedIds) {
  const all = Array.from(new Set(lessonIds || []));
  const done = new Set(completedIds || []);
  const n = all.filter((id) => done.has(id)).length;
  return { done: n, total: all.length, pct: all.length ? Math.round((n / all.length) * 100) : 0 };
}

export function offerMatchesTransaction(offer, tx) {
  return Boolean(
    offer && tx &&
    offer.price_type === "paid" &&
    offer.status !== "archived" &&
    offer.pay_link_id &&
    tx.source === "link" &&
    tx.source_id === offer.pay_link_id &&
    tx.account_id === offer.sub_account_id,
  );
}

/** Why a payment write ends what it paid for ("refunded" / "disputed"), or null. */
export function paymentEnded(before, after) {
  if (!after) return null;
  if (after.status === "refunded" && before?.status !== "refunded") return "refunded";
  const disputed = (t) => Boolean(t) && (t.status === "disputed" || Boolean(t.disputed_at) || Boolean(t.dispute_status));
  if (disputed(after) && !disputed(before)) return "disputed";
  return null;
}

export function safeUrl(v) {
  const s = String(v ?? "").trim();
  // eslint-disable-next-line no-control-regex
  if (!s || s.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(s)) return "";
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? s : "";
  } catch {
    return "";
  }
}

const URL_LIKE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"']*|\bwww\.[^\s<>"']+|\b(?:javascript|vbscript|data|file|blob):(?=\S)[^\s<>"']*|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"']*/gi;
export const stripUrls = (v) => String(v ?? "").replace(URL_LIKE, "").replace(/\s{2,}/g, " ").trim();
// eslint-disable-next-line no-control-regex
export const plainText = (v, max = 80) => stripUrls(String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ")).slice(0, max).trim();

export const SAFE_TAGS = new Set([
  "contact.first_name", "contact.last_name", "contact.name", "contact.full_name", "contact.email",
  "location.name", "location.phone", "location.email", "membership.offer_name", "membership.greeting",
]);
const TAG_RE = /\{\{\s*([^{}]*?)\s*\}\}/g;
export const filterTemplateTags = (tpl) => String(tpl ?? "").replace(TAG_RE, (m, key) => (SAFE_TAGS.has(String(key).trim().toLowerCase()) ? `{{${String(key).trim()}}}` : ""));
const unknownTags = (tpl) => [...String(tpl ?? "").matchAll(TAG_RE)].map((m) => String(m[1]).trim()).filter((k) => !SAFE_TAGS.has(k.toLowerCase()));
/** Renders the SAFE_TAGS only (everything else was filtered out before). */
export const renderSafe = (tpl, ctx) => filterTemplateTags(tpl).replace(TAG_RE, (m, key) => String(ctx[String(key).trim().toLowerCase()] ?? ""));

const OFFER_STATUSES = ["active", "inactive", "archived"];
const PRICE_TYPES = ["free", "paid"];

/** membershipsStaff.saveOffer input checks (same messages). Throws InputError. */
export function validateOfferInput(input) {
  const o = input && typeof input === "object" ? input : {};
  const bad = (m) => { throw new InputError(m); };
  const name = String(o.name ?? "").trim();
  if (!name) bad("Give the offer a name.");
  if (name.length > 120) bad("The offer name can be at most 120 characters.");
  const description = String(o.description ?? "").trim();
  if (description.length > 2000) bad("The description can be at most 2,000 characters.");
  const courseIds = Array.isArray(o.course_ids) ? Array.from(new Set(o.course_ids.map((x) => String(x || "").trim()).filter(Boolean))) : [];
  if (courseIds.length > 100) bad("An offer can include at most 100 courses.");
  if (courseIds.some((id) => !ID_REGEX.test(id))) bad("Invalid course id.");
  const priceType = o.price_type === undefined || o.price_type === null || o.price_type === "" ? "free" : String(o.price_type);
  if (!PRICE_TYPES.includes(priceType)) bad("Price type must be free or paid.");
  const payLinkId = priceType === "paid" ? String(o.pay_link_id ?? "").trim() : "";
  if (priceType === "paid" && !ID_REGEX.test(payLinkId)) bad("Choose the payment link buyers pay through.");
  const status = o.status === undefined || o.status === null || o.status === "" ? "active" : String(o.status);
  if (!OFFER_STATUSES.includes(status)) bad("Status must be active, inactive or archived.");
  const subject = String(o.welcome_subject ?? "").trim();
  if (subject.length > 150) bad("The welcome email subject can be at most 150 characters.");
  if (/[\r\n]/.test(subject)) bad("The welcome email subject must be one line.");
  if (subject.match(URL_LIKE)) bad("The welcome email subject cannot contain links.");
  const body = String(o.welcome_body ?? "").replace(/\r\n?/g, "\n").trim();
  if (body.length > 5000) bad("The welcome email text can be at most 5,000 characters.");
  const links = body.match(URL_LIKE) || [];
  for (const l of links) {
    let ok = false;
    try { ok = /^https:\/\//i.test(l) && new URL(l).protocol === "https:"; } catch { ok = false; }
    if (!ok) bad("Links in the welcome email must start with https:// (javascript:, data: and http: links are not allowed).");
  }
  if (links.length > 1) bad("The welcome email can contain at most one link. The sign-in link is added automatically below your text.");
  const tags = [...unknownTags(subject), ...unknownTags(body)];
  if (tags.length) bad(`Unknown merge tag {{${tags[0]}}}. The sign-in link is added automatically below your text; available tags: ${[...SAFE_TAGS].map((t) => `{{${t}}}`).join(", ")}.`);
  return {
    name, description, course_ids: courseIds, price_type: priceType, pay_link_id: priceType === "paid" ? payLinkId : null, status,
    welcome_email_enabled: o.welcome_email_enabled !== false, welcome_subject: subject, welcome_body: body, grant_on_test_payments: o.grant_on_test_payments === true,
  };
}

export const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.title || "").localeCompare(String(b.title || ""));

/* ---- content (Course / CourseModule / Lesson) written by the staff builder -------------------------------------- */

/** Columns per content table; anything else the builder sends is kept in `data` (40 keys, 20 KB). */
export const CONTENT = {
  Course: { table: "courses", cols: { title: 200, description: 20000, cover_url: 2048, status: 20 }, parent: null },
  CourseModule: { table: "course_modules", cols: { title: 200, course_id: 128 }, parent: "course_id" },
  Lesson: { table: "lessons", cols: { title: 200, course_id: 128, module_id: 128, type: 20, video_url: 2048, body: 200000, body_format: 20 }, parent: "course_id" },
};
const CONTENT_RESERVED = new Set(["id", "sub_account_id", "agency_id", "created_at", "updated_at", "order", "drip_days", "files"]);

export function parseContentInput(kind, body, { create = false } = {}) {
  const spec = CONTENT[kind];
  if (!spec) throw new InputError("Unknown content type.");
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new InputError("The body must be an object.");
  const cols = {};
  for (const [k, max] of Object.entries(spec.cols)) {
    if (body[k] === undefined) continue;
    cols[k] = body[k] === null ? (k === "module_id" ? null : "") : String(body[k]).slice(0, max);
  }
  if (cols.course_id !== undefined && !ID_REGEX.test(cols.course_id)) throw new InputError("course_id is required.");
  if (create && spec.parent && !cols.course_id) throw new InputError("course_id is required.");
  if (cols.module_id && !ID_REGEX.test(cols.module_id)) throw new InputError("Invalid module_id.");
  if (kind === "Course" && cols.status !== undefined && !["draft", "published"].includes(cols.status)) cols.status = "draft";
  if (kind === "Lesson" && cols.body_format !== undefined && cols.body_format !== "markdown") cols.body_format = "plain";
  if (body.order !== undefined) cols.ord = Math.max(0, Math.min(Math.trunc(Number(body.order)) || 0, 100000));
  if (kind === "Lesson" && body.drip_days !== undefined) {
    const d = body.drip_days === null || body.drip_days === "" ? null : Math.trunc(Number(body.drip_days));
    cols.drip_days = d === null || !Number.isFinite(d) || d <= 0 ? null : Math.min(d, 3650);
  }
  if (kind === "Lesson" && body.files !== undefined) {
    if (!Array.isArray(body.files) || body.files.length > 50) throw new InputError("files must be a list of at most 50 files.");
    cols.files = body.files.filter((f) => f && typeof f === "object").map((f) => ({ name: String(f.name || "File").slice(0, 200), url: String(f.url || "").slice(0, 2048) }));
  }
  const extra = Object.entries(body).filter(([k]) => !CONTENT_RESERVED.has(k) && !(k in spec.cols) && /^[a-z][a-z0-9_]{0,60}$/.test(k));
  if (extra.length > 40 || JSON.stringify(extra).length > 20000) throw new InputError("Too many extra fields.");
  return { cols, data: extra.length ? Object.fromEntries(extra) : undefined };
}

export function contentDoc(kind, r) {
  if (!r) return null;
  const out = { ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id || null, order: r.ord, created_at: iso(r.created_at), updated_at: iso(r.updated_at) };
  for (const k of Object.keys(CONTENT[kind].cols)) out[k] = r[k] ?? (k === "module_id" ? null : "");
  if (kind === "Lesson") { out.drip_days = r.drip_days ?? null; out.files = r.files || []; }
  return out;
}

export function offerDoc(r) {
  if (!r) return null;
  return {
    ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id || null, name: r.name, description: r.description, course_ids: r.course_ids || [],
    price_type: r.price_type, pay_link_id: r.pay_link_id || null, status: r.status, welcome_email_enabled: r.welcome_email_enabled, welcome_subject: r.welcome_subject,
    welcome_body: r.welcome_body, grant_on_test_payments: r.grant_on_test_payments, created_by: r.created_by || null, updated_by: r.updated_by || null,
    created_at: iso(r.created_at), updated_at: iso(r.updated_at),
  };
}

export function memberDoc(r) {
  if (!r) return null;
  return {
    ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id || null, email: r.email, name: r.name, uid: r.uid || null,
    contact_id: r.contact_id || null, status: r.status, source: r.source || null, progress: r.progress || {}, last_login_at: iso(r.last_login_at),
    revoked_at: iso(r.revoked_at), created_at: iso(r.created_at), updated_at: iso(r.updated_at),
  };
}

export function grantDoc(r) {
  if (!r) return null;
  return {
    ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id || null, member_id: r.member_id, member_email: r.member_email,
    offer_id: r.offer_id, offer_name: r.offer_name, course_ids: r.course_ids || [], source: r.source, granted_by: r.granted_by || null, status: r.status,
    revoked_at: iso(r.revoked_at), revoked_reason: r.revoked_reason || null, transaction_id: r.transaction_id || null, transaction_ids: r.transaction_ids || [],
    subscription_id: r.subscription_id || null, history: r.history || [], ...(r.manual_override ? { manual_override: true } : {}),
    ...(r.welcome_email ? { welcome_email: r.welcome_email } : {}), ...(r.bulk_action_id ? { bulk_action_id: r.bulk_action_id, bulk_action_chunk: r.bulk_action_chunk } : {}),
    created_at: iso(r.created_at), updated_at: iso(r.updated_at),
  };
}
