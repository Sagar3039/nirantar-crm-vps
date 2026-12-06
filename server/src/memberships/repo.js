/**
 * Memberships on PostgreSQL (migrations/702_memberships.sql): content, offers, members, grants, drip, progress,
 * payment-linked grants and revokes. Port of functions/src/growth/memberships.js. Every write function takes a client
 * inside a transaction (withTx: the actor goes to the outbox); reads take a pool or a client.
 *
 * Differences from Firebase, by design (DECISIONS.md #9, no Firebase credential on the VPS):
 *   - no Auth users are created and no `member_of` claim is set: a member is a row; the portal admits a signed-in
 *     Firebase user whose VERIFIED e-mail is an active member of the sub-account (activeMemberFor), and binds the uid;
 *   - welcome / login e-mails carry the portal URL, never a minted sign-in link. The portal's own "email me a link"
 *     (POST /membersPublic/:a/sign-in-link, routes.js) mints one for an active member only, sent to that member's
 *     own address by our sender;
 *   - e-mails are sent after commit by the outbox handler (handlers.js), not inside the grant.
 */
import { InputError } from "../lib/contactModel.js";
import { newId } from "../lib/ids.js";
import { findIntakeContact, saveIntakeContact } from "../repo/intake.js";
import { engine } from "../workflows/engine.js";
import { fileUrl } from "../lib/fileUrls.js";
import * as M from "./model.js";

const J = (v) => JSON.stringify(v ?? null);
const iso = (v) => (v ? new Date(v).toISOString() : null);
const tsOr = (v) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : new Date().toISOString());
const nowIso = () => new Date().toISOString();

export class MembershipError extends Error {
  constructor(statusCode, code, message, reason = null) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    if (reason) this.reason = reason;
  }
}
const revokedError = () => new MembershipError(403, "permission-denied", "This membership was revoked. Contact the business to get access again.", "revoked");

/**
 * What other modules plug in (registration lines at start-up; tests replace them):
 *   planAllows(db, accountId) -> true | "reason"     memberships in the sub-account's plan (billing). Default: allowed.
 *   payLink(db, accountId, payLinkId) -> { id, account_id, is_active, public_token, total_cents, currency } | null | undefined
 *       the payment link (default: the billing module's pay_links table); undefined = unknown (not checked, no "buy" card).
 */
/** The billing module's payment link (602_payments.sql pay_links), shaped like the PayLink document. */
export async function payLinkFromBilling(db, accountId, id) {
  if (!M.ID_REGEX.test(String(id || ""))) return null;
  const { rows } = await db.query("SELECT * FROM pay_links WHERE id = $1", [id]);
  const r = rows[0];
  if (!r) return null;
  return { ...(r.doc || {}), id: r.id, account_id: r.doc?.account_id || r.sub_account_id, is_active: r.status ? r.status === "active" : r.doc?.is_active !== false, public_token: r.public_token || r.doc?.public_token || null };
}

export const hooks = {
  planAllows: async () => true,
  payLink: payLinkFromBilling,
};
export function setMembershipHooks(h = {}) {
  for (const k of Object.keys(hooks)) if (typeof h[k] === "function") hooks[k] = h[k];
}

/* ---- loader (Firestore export -> rows) ------------------------------------------------------------------------- */

function splitDoc(doc, known) {
  const rest = {};
  for (const [k, v] of Object.entries(doc || {})) if (!known.includes(k)) rest[k] = v;
  return rest;
}

export async function upsertContentDoc(db, kind, id, doc) {
  const spec = M.CONTENT[kind];
  const known = ["sub_account_id", "agency_id", "order", "created_at", "updated_at", ...Object.keys(spec.cols), ...(kind === "Lesson" ? ["drip_days", "files"] : [])];
  const cols = { sub_account_id: doc.sub_account_id, agency_id: doc.agency_id || null, ord: Number(doc.order) || 0 };
  for (const k of Object.keys(spec.cols)) cols[k] = doc[k] === undefined || doc[k] === null ? (k === "module_id" ? null : k === "status" ? "draft" : k === "type" ? "text" : k === "body_format" ? "plain" : "") : String(doc[k]);
  if (kind === "Lesson") {
    const d = Number(doc.drip_days);
    cols.drip_days = Number.isFinite(d) && d > 0 ? Math.trunc(d) : null;
    cols.files = J(Array.isArray(doc.files) ? doc.files : []);
  }
  cols.data = J(splitDoc(doc, known));
  const names = Object.keys(cols);
  await db.query(
    `INSERT INTO ${spec.table} (id, ${names.join(", ")}, created_at, updated_at) VALUES ($1, ${names.map((_, i) => `$${i + 2}`).join(", ")}, $${names.length + 2}, $${names.length + 3})
     ON CONFLICT (id) DO UPDATE SET ${names.map((n) => `${n} = EXCLUDED.${n}`).join(", ")}, updated_at = EXCLUDED.updated_at`,
    [id, ...Object.values(cols), tsOr(doc.created_at), tsOr(doc.updated_at || doc.created_at)],
  );
}

export async function upsertOfferDoc(db, id, d) {
  const known = ["sub_account_id", "agency_id", "name", "description", "course_ids", "price_type", "pay_link_id", "status", "welcome_email_enabled", "welcome_subject",
    "welcome_body", "grant_on_test_payments", "created_by", "updated_by", "created_at", "updated_at"];
  await db.query(
    `INSERT INTO offers (id, sub_account_id, agency_id, name, description, course_ids, price_type, pay_link_id, status, welcome_email_enabled, welcome_subject, welcome_body,
                         grant_on_test_payments, data, created_by, updated_by, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
     ON CONFLICT (id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, name = EXCLUDED.name, description = EXCLUDED.description,
       course_ids = EXCLUDED.course_ids, price_type = EXCLUDED.price_type, pay_link_id = EXCLUDED.pay_link_id, status = EXCLUDED.status,
       welcome_email_enabled = EXCLUDED.welcome_email_enabled, welcome_subject = EXCLUDED.welcome_subject, welcome_body = EXCLUDED.welcome_body,
       grant_on_test_payments = EXCLUDED.grant_on_test_payments, data = EXCLUDED.data, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
    [id, d.sub_account_id, d.agency_id || null, String(d.name || ""), String(d.description || ""), Array.isArray(d.course_ids) ? d.course_ids.map(String) : [],
      d.price_type === "paid" ? "paid" : "free", d.pay_link_id || null, ["active", "inactive", "archived"].includes(d.status) ? d.status : "active",
      d.welcome_email_enabled !== false, String(d.welcome_subject || ""), String(d.welcome_body || ""), d.grant_on_test_payments === true,
      J(splitDoc(d, known)), d.created_by || null, d.updated_by || null, tsOr(d.created_at), tsOr(d.updated_at || d.created_at)],
  );
}

export async function upsertMemberDoc(db, id, d) {
  const known = ["sub_account_id", "agency_id", "email", "name", "uid", "contact_id", "status", "source", "progress", "last_login_at", "revoked_at", "created_at", "updated_at"];
  await db.query(
    `INSERT INTO members (id, sub_account_id, agency_id, email, name, uid, contact_id, status, source, progress, last_login_at, revoked_at, data, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     ON CONFLICT (id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, email = EXCLUDED.email, name = EXCLUDED.name, uid = EXCLUDED.uid,
       contact_id = EXCLUDED.contact_id, status = EXCLUDED.status, source = EXCLUDED.source, progress = EXCLUDED.progress, last_login_at = EXCLUDED.last_login_at,
       revoked_at = EXCLUDED.revoked_at, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
    [id, d.sub_account_id, d.agency_id || null, M.normalizeEmail(d.email), String(d.name || ""), d.uid || null, d.contact_id || null, d.status === "revoked" ? "revoked" : "active",
      d.source || null, J(d.progress && typeof d.progress === "object" ? d.progress : {}), iso(d.last_login_at), iso(d.revoked_at), J(splitDoc(d, known)), tsOr(d.created_at), tsOr(d.updated_at || d.created_at)],
  );
}

export async function upsertMemberAccessDoc(db, id, d) {
  const known = ["sub_account_id", "agency_id", "member_id", "member_email", "offer_id", "offer_name", "course_ids", "source", "granted_by", "status", "revoked_at", "revoked_reason",
    "transaction_id", "transaction_ids", "subscription_id", "history", "manual_override", "welcome_email", "bulk_action_id", "bulk_action_chunk", "created_at", "updated_at"];
  const txIds = Array.isArray(d.transaction_ids) ? d.transaction_ids.filter(Boolean).map(String) : d.transaction_id ? [String(d.transaction_id)] : [];
  await db.query(
    `INSERT INTO member_access (id, sub_account_id, agency_id, member_id, member_email, offer_id, offer_name, course_ids, source, granted_by, status, revoked_at, revoked_reason,
                                transaction_id, transaction_ids, subscription_id, history, manual_override, welcome_email, bulk_action_id, bulk_action_chunk, data, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
     ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, revoked_at = EXCLUDED.revoked_at, revoked_reason = EXCLUDED.revoked_reason, course_ids = EXCLUDED.course_ids,
       offer_name = EXCLUDED.offer_name, transaction_id = EXCLUDED.transaction_id, transaction_ids = EXCLUDED.transaction_ids, subscription_id = EXCLUDED.subscription_id,
       history = EXCLUDED.history, manual_override = EXCLUDED.manual_override, welcome_email = EXCLUDED.welcome_email, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
    [id, d.sub_account_id, d.agency_id || null, d.member_id, M.normalizeEmail(d.member_email) || null, d.offer_id, String(d.offer_name || ""), Array.isArray(d.course_ids) ? d.course_ids.map(String) : [],
      d.source || null, d.granted_by || null, M.isActiveGrant(d) ? "active" : "revoked", iso(d.revoked_at), d.revoked_reason || null, d.transaction_id || null, txIds,
      d.subscription_id || null, J(Array.isArray(d.history) ? d.history : []), d.manual_override === true, d.welcome_email ? J(d.welcome_email) : null,
      d.bulk_action_id || null, d.bulk_action_chunk || null, J(splitDoc(d, known)), tsOr(d.created_at), tsOr(d.updated_at || d.created_at)],
  );
}

export async function upsertLessonProgressDoc(db, id, d) {
  await db.query(
    `INSERT INTO lesson_progress (id, sub_account_id, agency_id, member_id, course_id, lesson_id, completed_at) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO UPDATE SET course_id = EXCLUDED.course_id, completed_at = EXCLUDED.completed_at`,
    [id, d.sub_account_id, d.agency_id || null, d.member_id, d.course_id, d.lesson_id, tsOr(d.completed_at)],
  );
}

/* ---- reads ------------------------------------------------------------------------------------------------------- */

const one = async (db, sql, values) => (await db.query(sql, values)).rows[0] || null;
export const getOffer = (db, accountId, id) => (M.ID_REGEX.test(String(id || "")) ? one(db, "SELECT * FROM offers WHERE id = $1 AND sub_account_id = $2", [id, accountId]) : null);
export const getMember = (db, accountId, id) => (M.ID_REGEX.test(String(id || "")) ? one(db, "SELECT * FROM members WHERE id = $1 AND sub_account_id = $2", [id, accountId]) : null);
export const getContent = (db, accountId, kind, id) => (M.ID_REGEX.test(String(id || "")) ? one(db, `SELECT * FROM ${M.CONTENT[kind].table} WHERE id = $1 AND sub_account_id = $2`, [id, accountId]) : null);

/** A member's grants plus the live offers behind them ({ [offerId]: offer }). */
export async function loadGrantContext(db, accountId, memberId) {
  const { rows: grants } = await db.query("SELECT * FROM member_access WHERE sub_account_id = $1 AND member_id = $2", [accountId, memberId]);
  const ids = [...new Set(grants.map((g) => g.offer_id).filter(Boolean))];
  const { rows: offers } = ids.length ? await db.query("SELECT * FROM offers WHERE sub_account_id = $1 AND id = ANY ($2::text[])", [accountId, ids]) : { rows: [] };
  return { grants, offersById: Object.fromEntries(offers.map((o) => [o.id, o])) };
}

/* ---- content (staff builder) ------------------------------------------------------------------------------------ */

export async function listContent(db, accountId, kind, { courseId = null, moduleId = null } = {}) {
  const spec = M.CONTENT[kind];
  const values = [accountId];
  let where = "sub_account_id = $1";
  if (courseId) where += ` AND course_id = $${values.push(courseId)}`;
  if (moduleId) where += ` AND module_id = $${values.push(moduleId)}`;
  const { rows } = await db.query(`SELECT * FROM ${spec.table} WHERE ${where} ORDER BY ord, created_at, id LIMIT 5000`, values);
  return rows;
}

export async function createContent(db, { accountId, agencyId, kind, cols, data }) {
  const spec = M.CONTENT[kind];
  if (spec.parent && !(await getContent(db, accountId, "Course", cols.course_id))) throw new InputError("That course is not in this sub-account.");
  const id = newId();
  const all = { ...cols, ...(cols.files ? { files: J(cols.files) } : {}), data: J(data || {}) };
  const names = Object.keys(all);
  const { rows } = await db.query(
    `INSERT INTO ${spec.table} (id, sub_account_id, agency_id${names.map((n) => `, ${n}`).join("")}) VALUES ($1, $2, $3${names.map((_, i) => `, $${i + 4}`).join("")}) RETURNING *`,
    [id, accountId, agencyId || null, ...Object.values(all)],
  );
  return rows[0];
}

export async function updateContent(db, { accountId, kind, id, cols, data }) {
  const spec = M.CONTENT[kind];
  if (cols.course_id && !(await getContent(db, accountId, "Course", cols.course_id))) throw new InputError("That course is not in this sub-account.");
  const sets = [];
  const values = [id, accountId];
  for (const [k, v] of Object.entries(cols)) sets.push(`${k} = $${values.push(k === "files" ? J(v) : v)}`);
  if (data) sets.push(`data = data || $${values.push(J(data))}::jsonb`);
  if (!sets.length) return getContent(db, accountId, kind, id);
  const { rows } = await db.query(`UPDATE ${spec.table} SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 AND sub_account_id = $2 RETURNING *`, values);
  return rows[0] || null;
}

/** New `order` for each id (the builder's batch of order writes). -> number of rows changed */
export async function setOrders(db, { accountId, kind, orders }) {
  if (!Array.isArray(orders) || orders.length > 2000) throw new InputError("orders must be a list of at most 2,000 { id, order }.");
  const ids = orders.map((o) => String(o?.id || ""));
  const ords = orders.map((o) => Math.max(0, Math.trunc(Number(o?.order)) || 0));
  const extra = orders.map((o) => (o && "module_id" in o ? String(o.module_id || "") : null));
  const { rowCount } = await db.query(
    `UPDATE ${M.CONTENT[kind].table} t SET ord = u.ord, ${kind === "Lesson" ? "module_id = coalesce(nullif(u.mod, '__keep__'), t.module_id)," : ""} updated_at = now()
       FROM unnest($2::text[], $3::int[], $4::text[]) AS u(id, ord, mod) WHERE t.id = u.id AND t.sub_account_id = $1`,
    [accountId, ids, ords, extra.map((m) => (m === null ? "__keep__" : m))],
  );
  return rowCount;
}

/** deleteContent: a course with its modules, lessons and progress (removed from offers / grants); a module with its lessons. */
export async function deleteContent(db, { accountId, kind, id }) {
  const coll = { course: "Course", module: "CourseModule", lesson: "Lesson" }[kind];
  if (!coll) throw new InputError("kind must be course, module or lesson.");
  if (!(await getContent(db, accountId, coll, id))) throw new MembershipError(404, "not-found", "Not found in this account.");
  const counts = { courses: 0, modules: 0, lessons: 0, progress: 0, offers_updated: 0, grants_updated: 0 };
  const n = async (sql, values) => (await db.query(sql, values)).rowCount;
  if (kind === "course") {
    counts.progress = await n("DELETE FROM lesson_progress WHERE sub_account_id = $1 AND course_id = $2", [accountId, id]);
    counts.lessons = await n("DELETE FROM lessons WHERE sub_account_id = $1 AND course_id = $2", [accountId, id]);
    counts.modules = await n("DELETE FROM course_modules WHERE sub_account_id = $1 AND course_id = $2", [accountId, id]);
    counts.offers_updated = await n("UPDATE offers SET course_ids = array_remove(course_ids, $2), updated_at = now() WHERE sub_account_id = $1 AND $2 = ANY (course_ids)", [accountId, id]);
    counts.grants_updated = await n("UPDATE member_access SET course_ids = array_remove(course_ids, $2), updated_at = now() WHERE sub_account_id = $1 AND $2 = ANY (course_ids)", [accountId, id]);
    counts.courses = await n("DELETE FROM courses WHERE sub_account_id = $1 AND id = $2", [accountId, id]);
  } else if (kind === "module") {
    counts.progress = await n("DELETE FROM lesson_progress WHERE sub_account_id = $1 AND lesson_id IN (SELECT id FROM lessons WHERE sub_account_id = $1 AND module_id = $2)", [accountId, id]);
    counts.lessons = await n("DELETE FROM lessons WHERE sub_account_id = $1 AND module_id = $2", [accountId, id]);
    counts.modules = await n("DELETE FROM course_modules WHERE sub_account_id = $1 AND id = $2", [accountId, id]);
  } else {
    counts.progress = await n("DELETE FROM lesson_progress WHERE sub_account_id = $1 AND lesson_id = $2", [accountId, id]);
    counts.lessons = await n("DELETE FROM lessons WHERE sub_account_id = $1 AND id = $2", [accountId, id]);
  }
  return { ...counts, batches: 1 };
}

/* ---- offers ------------------------------------------------------------------------------------------------------- */

export async function saveOffer(db, { accountId, agencyId, uid, input }) {
  const clean = M.validateOfferInput(input);
  if (clean.course_ids.length) {
    const { rows } = await db.query("SELECT count(*)::int AS n FROM courses WHERE sub_account_id = $1 AND id = ANY ($2::text[])", [accountId, clean.course_ids]);
    if (rows[0].n !== clean.course_ids.length) throw new InputError("Choose courses of this account.");
  }
  if (clean.price_type === "paid") {
    const link = await hooks.payLink(db, accountId, clean.pay_link_id);
    if (link === null || (link && link.account_id !== accountId)) throw new InputError("Choose a payment link of this account.");
  }
  const values = [clean.name, clean.description, clean.course_ids, clean.price_type, clean.pay_link_id, clean.status, clean.welcome_email_enabled, clean.welcome_subject, clean.welcome_body, clean.grant_on_test_payments, uid || null];
  if (input?.id) {
    const { rows } = await db.query(
      `UPDATE offers SET name = $3, description = $4, course_ids = $5, price_type = $6, pay_link_id = $7, status = $8, welcome_email_enabled = $9, welcome_subject = $10,
              welcome_body = $11, grant_on_test_payments = $12, updated_by = $13, updated_at = now() WHERE id = $1 AND sub_account_id = $2 RETURNING id`,
      [String(input.id), accountId, ...values],
    );
    if (!rows[0]) throw new MembershipError(404, "not-found", "Offer not found in this account.");
    return { id: rows[0].id };
  }
  const id = newId();
  await db.query(
    `INSERT INTO offers (id, sub_account_id, agency_id, name, description, course_ids, price_type, pay_link_id, status, welcome_email_enabled, welcome_subject, welcome_body,
                         grant_on_test_payments, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)`,
    [id, accountId, agencyId || null, ...values],
  );
  return { id };
}

/* ---- workflow events ------------------------------------------------------------------------------------------- */

/** emitMembership on PostgreSQL: one workflow.event outbox row in the caller's transaction (crm_workflow_event). */
export async function emitMembership(db, kind, args, eventId = null) {
  const ev = engine.membershipEvent(kind, args);
  if (!ev) return null;
  const p = ev.payload || {};
  const key = eventId || `${ev.type}_${args?.member?.id || "member"}_${p.lesson_id || p.course_id || p.offer_id || "all"}_${Date.now()}`;
  const { rows } = await db.query("SELECT crm_workflow_event($1, $2, $3, $4, $5, $6, $7) AS id", [
    ev.subAccountId, ev.type, ev.contactId || null, J(ev.payload || {}), J({ collection: "Member", id: ev.recordId }), key, ev.contactEmail || null,
  ]);
  return rows[0].id;
}

/* ---- grant / revoke ----------------------------------------------------------------------------------------------- */

async function ensureContact(db, { accountId, agencyId, email, name, source, actorUid }) {
  const existing = await findIntakeContact(db, accountId, { email });
  if (existing) return existing.id;
  const [first, ...rest] = M.plainText(name, 120).split(/\s+/).filter(Boolean);
  const { row } = await saveIntakeContact(db, {
    accountId, agencyId, actorUid, source: "membership", existing: null, email,
    fields: { first_name: first || email.split("@")[0], last_name: rest.join(" ") || "" },
    createDefaults: { status: source === "purchase" ? "customer" : "lead", source: "Membership", created_source: "membership" },
  });
  return row?.id || null;
}

/**
 * Give `email` access to `offer`. Idempotent: one member per (account, email), one grant per (member, offer).
 * A new (or re-activated) grant queues the welcome e-mail (welcome_email.status "pending", sent by handlers.js after
 * commit) unless sendWelcome is false, and writes the "Membership access granted" workflow event.
 * -> { memberId, created, newGrant, welcome_email, grantId } or { skipped: "plan", reason }
 */
export async function grantAccess(db, {
  subAccount, offer, email: rawEmail, name = "", source = "manual", grantedBy = null, sendWelcome = true, transactionId = null, subscriptionId = null,
  planChecked = false, bulkAction = null, actorUid = null,
}) {
  const email = M.normalizeEmail(rawEmail);
  if (!M.validEmail(email)) throw new InputError("Enter a valid email address.");
  if (!offer || offer.sub_account_id !== subAccount.id) throw new MembershipError(404, "not-found", "Offer not found in this account.");
  if (!planChecked) {
    const ok = await hooks.planAllows(db, subAccount.id);
    if (ok !== true) return { memberId: null, created: false, newGrant: false, welcome_email: null, skipped: "plan", reason: String(ok || "Memberships are not included in this account's plan.") };
  }
  const accountId = subAccount.id;
  const agencyId = subAccount.agency_id || null;
  const cleanName = M.plainText(name, 120);
  const free = source === "free";
  const memberId = M.memberDocId(accountId, email);

  // Serialise grants of one person in one sub-account (two payments at once make one member, one contact).
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`member:${accountId}:${email}`]);
  let member = await one(db, "SELECT * FROM members WHERE sub_account_id = $1 AND email = $2 FOR UPDATE", [accountId, email]);
  if (free && member?.status === "revoked") throw revokedError();
  let contactId = member?.contact_id || null;
  if (contactId && !(await one(db, "SELECT id FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL", [accountId, contactId]))) contactId = null;
  if (!contactId) contactId = await ensureContact(db, { accountId, agencyId, email, name: cleanName, source, actorUid: actorUid || grantedBy });
  let created = false;
  if (!member) {
    member = await one(db,
      `INSERT INTO members (id, sub_account_id, agency_id, email, name, contact_id, status, source) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7)
       ON CONFLICT (sub_account_id, email) DO UPDATE SET updated_at = members.updated_at RETURNING *`,
      [memberId, accountId, agencyId, email, cleanName, contactId, source]);
    created = true;
  } else {
    member = await one(db,
      `UPDATE members SET status = 'active', revoked_at = NULL, name = CASE WHEN name = '' THEN $2 ELSE name END, contact_id = coalesce(contact_id, $3), updated_at = now()
        WHERE id = $1 RETURNING *`,
      [member.id, cleanName, contactId]);
  }

  const grantId = `${member.id}_${offer.id}`;
  const prior = await one(db, "SELECT * FROM member_access WHERE id = $1 FOR UPDATE", [grantId]);
  if (free && prior && !M.isActiveGrant(prior)) throw revokedError();
  const stillActive = prior && M.isActiveGrant(prior);
  const newGrant = !stillActive;
  const now = nowIso();
  const txIds = stillActive ? M.paidByTransactions(prior) : [];
  const overrideNow = Boolean(stillActive && M.STAFF_GRANT_SOURCES.includes(source) && prior.source === "purchase" && prior.manual_override !== true);
  const manualOverride = Boolean(stillActive && prior.manual_override === true) || overrideNow;
  let history = newGrant ? M.appendHistory(prior?.history, { action: "granted", source, at: now, ...(transactionId ? { transaction_id: transactionId } : {}) }) : prior.history || [];
  if (overrideNow) history = M.appendHistory(history, { action: "manual_override", source, at: now, ...(grantedBy ? { by: grantedBy } : {}) });
  const welcome = newGrant
    ? (sendWelcome ? (offer.welcome_email_enabled === false ? { status: "disabled" } : { status: "pending", kind: "welcome", queued_at: now }) : prior?.welcome_email || null)
    : prior.welcome_email || null;
  const row = [
    grantId, accountId, agencyId, member.id, email, offer.id, offer.name || "", Array.isArray(offer.course_ids) ? offer.course_ids.map(String) : [],
    stillActive ? prior.source || source : source, stillActive ? prior.granted_by ?? grantedBy : grantedBy,
    transactionId || (stillActive ? prior.transaction_id || null : null), transactionId ? [...new Set([...txIds, transactionId])] : txIds,
    subscriptionId || (stillActive ? prior.subscription_id || null : null), J(history), manualOverride, welcome ? J(welcome) : null,
    newGrant && bulkAction?.id ? String(bulkAction.id) : prior?.bulk_action_id || null, newGrant && bulkAction?.id ? String(bulkAction.chunk ?? "") : prior?.bulk_action_chunk || null,
    stillActive ? prior.created_at : now,
  ];
  await db.query(
    `INSERT INTO member_access (id, sub_account_id, agency_id, member_id, member_email, offer_id, offer_name, course_ids, source, granted_by, status, revoked_at, revoked_reason,
                                transaction_id, transaction_ids, subscription_id, history, manual_override, welcome_email, bulk_action_id, bulk_action_chunk, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active', NULL, NULL, $11, $12, $13, $14, $15, $16, $17, $18, $19, now())
     ON CONFLICT (id) DO UPDATE SET member_email = EXCLUDED.member_email, offer_name = EXCLUDED.offer_name, course_ids = EXCLUDED.course_ids, source = EXCLUDED.source,
       granted_by = EXCLUDED.granted_by, status = 'active', revoked_at = NULL, revoked_reason = NULL, transaction_id = EXCLUDED.transaction_id,
       transaction_ids = EXCLUDED.transaction_ids, subscription_id = EXCLUDED.subscription_id, history = EXCLUDED.history, manual_override = EXCLUDED.manual_override,
       welcome_email = EXCLUDED.welcome_email, bulk_action_id = EXCLUDED.bulk_action_id, bulk_action_chunk = EXCLUDED.bulk_action_chunk,
       created_at = EXCLUDED.created_at, updated_at = now()`,
    row,
  );
  if (newGrant) {
    await emitMembership(db, "granted", { subAccountId: accountId, member: { id: member.id, email, contact_id: member.contact_id || contactId }, offer: { id: offer.id, name: offer.name }, source },
      `membership_granted_${grantId}_${Date.parse(now)}`);
  }
  return { memberId: member.id, grantId, created, newGrant, welcome_email: newGrant ? welcome : null };
}

async function revokeGrant(db, grant, reason, extraTxIds = undefined) {
  const now = nowIso();
  await db.query(
    `UPDATE member_access SET status = 'revoked', revoked_at = now(), revoked_reason = $2, history = $3, updated_at = now()${extraTxIds ? ", transaction_ids = $4" : ""} WHERE id = $1`,
    extraTxIds ? [grant.id, reason, J(M.appendHistory(grant.history, { action: "revoked", reason, at: now })), extraTxIds] : [grant.id, reason, J(M.appendHistory(grant.history, { action: "revoked", reason, at: now }))],
  );
  const member = await one(db, "SELECT id, email, contact_id FROM members WHERE id = $1", [grant.member_id]);
  await emitMembership(db, "revoked", {
    subAccountId: grant.sub_account_id, member: { id: grant.member_id, email: member?.email || grant.member_email || "", contact_id: member?.contact_id || null },
    offer: { id: grant.offer_id, name: grant.offer_name || "" }, source: reason,
  }, `membership_revoked_${grant.id}_${Date.parse(now)}`);
}

/** Revoke one offer, or (no offerId) the whole membership. -> { revoked } */
export async function revokeAccess(db, { accountId, memberId, offerId = null, reason = "manual" }) {
  const member = await one(db, "SELECT * FROM members WHERE id = $1 AND sub_account_id = $2 FOR UPDATE", [memberId, accountId]);
  if (!member) throw new MembershipError(404, "not-found", "Member not found.");
  const { rows } = await db.query("SELECT * FROM member_access WHERE sub_account_id = $1 AND member_id = $2 FOR UPDATE", [accountId, memberId]);
  let revoked = 0;
  for (const g of rows) {
    if (offerId && g.offer_id !== offerId) continue;
    if (!M.isActiveGrant(g)) continue;
    await revokeGrant(db, g, reason);
    revoked++;
  }
  if (!offerId) await db.query("UPDATE members SET status = 'revoked', revoked_at = now(), updated_at = now() WHERE id = $1", [memberId]);
  return { revoked };
}

/** A payment no longer pays (refund, chargeback, cancelled subscription). -> number revoked */
export async function revokeForTransactions(db, accountId, txIds, reason) {
  const ids = [...new Set((txIds || []).filter(Boolean).map(String))];
  if (!accountId || !ids.length) return 0;
  const { rows } = await db.query("SELECT * FROM member_access WHERE sub_account_id = $1 AND (transaction_ids && $2::text[] OR transaction_id = ANY ($2::text[])) FOR UPDATE", [accountId, ids]);
  let revoked = 0;
  for (const g of rows) {
    const paidBy = M.paidByTransactions(g);
    if (!paidBy.some((x) => ids.includes(x))) continue;
    const remaining = paidBy.filter((x) => !ids.includes(x));
    if (M.isActiveGrant(g) && g.source === "purchase" && g.manual_override !== true && !remaining.length) {
      await revokeGrant(db, g, reason, remaining);
      revoked++;
    } else {
      await db.query("UPDATE member_access SET transaction_ids = $2, updated_at = now() WHERE id = $1", [g.id, remaining]);
    }
  }
  return revoked;
}

/**
 * The billing module's payment event (PayTransaction shape: { account_id, status, source, source_id, mode,
 * customer_email, customer_name, ... }). Succeeded link payment -> grant the offers on that link (test payments only
 * when the offer allows it); refunded / disputed -> revoke what it paid for. -> { granted, revoked, failures }
 */
export async function handlePaymentWrite(db, before, after, txId = null, { subscriptionId = null } = {}) {
  const out = { granted: 0, revoked: 0, failures: [] };
  if (!after) return out;
  const accountId = after.account_id || after.sub_account_id;
  const tx = { ...after, account_id: accountId };
  const ended = M.paymentEnded(before, tx);
  if (ended) {
    if (txId) out.revoked = await revokeForTransactions(db, accountId, [txId], ended);
    return out;
  }
  if (tx.status !== "succeeded" || before?.status === "succeeded") return out;
  if (tx.source !== "link" || !accountId || !tx.source_id) return out;
  const { rows: offers } = await db.query("SELECT * FROM offers WHERE sub_account_id = $1 AND pay_link_id = $2", [accountId, tx.source_id]);
  const matching = offers.filter((o) => M.offerMatchesTransaction(o, tx));
  const eligible = tx.mode === "test" ? matching.filter((o) => o.grant_on_test_payments === true) : matching;
  if (!eligible.length) return out;
  const sub = await one(db, "SELECT id, agency_id, name FROM sub_accounts WHERE id = $1", [accountId]);
  if (!sub) return out;
  const email = M.normalizeEmail(tx.customer_email);
  if (!M.validEmail(email)) {
    out.failures.push(...eligible.map((o) => ({ offer_id: o.id, code: "no_email", reason: "The payment has no email address. Grant access by hand in Memberships." })));
    return out;
  }
  for (const offer of eligible) {
    await db.query("SAVEPOINT member_grant");
    try {
      const r = await grantAccess(db, { subAccount: sub, offer, email, name: tx.customer_name || "", source: "purchase", transactionId: txId, subscriptionId });
      await db.query("RELEASE SAVEPOINT member_grant");
      if (r.skipped) out.failures.push({ offer_id: offer.id, code: r.skipped, reason: r.reason });
      else out.granted++;
    } catch (err) {
      await db.query("ROLLBACK TO SAVEPOINT member_grant");
      out.failures.push({ offer_id: offer.id, code: err.reason || err.code || "error", reason: String(err.message || "The grant failed.").slice(0, 300) });
    }
  }
  return out;
}

/** A cancelled subscription ends the access its payments bought. */
export async function onSubscriptionWrite(db, id, before, after) {
  const accountId = after?.account_id || after?.sub_account_id;
  if (!id || !after || after.status !== "canceled" || before?.status === "canceled" || !accountId) return 0;
  const { rows } = await db.query("SELECT transaction_id FROM member_access WHERE subscription_id = $1 AND sub_account_id = $2", [id, accountId]);
  return revokeForTransactions(db, accountId, [after.first_transaction_id, ...rows.map((r) => r.transaction_id)], "subscription_canceled");
}

/* ---- staff reads -------------------------------------------------------------------------------------------------- */

export async function listMembers(db, accountId, { cursor = null, limit = 50, q = "", offerId = null, status = null } = {}) {
  const size = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const values = [accountId];
  let where = "m.sub_account_id = $1";
  if (q) where += ` AND (m.email LIKE $${values.push(`%${String(q).toLowerCase().replace(/[%_\\]/g, "\\$&").slice(0, 100)}%`)} OR lower(m.name) LIKE $${values.length})`;
  if (status) where += ` AND m.status = $${values.push(status)}`;
  if (offerId) where += ` AND EXISTS (SELECT 1 FROM member_access a WHERE a.member_id = m.id AND a.offer_id = $${values.push(offerId)} AND a.status = 'active')`;
  if (cursor) {
    const [at, id] = Buffer.from(String(cursor), "base64url").toString("utf8").split("|");
    if (at && id) where += ` AND (m.created_at, m.id) < ($${values.push(at)}::timestamptz, $${values.push(id)})`;
  }
  const { rows } = await db.query(`SELECT m.* FROM members m WHERE ${where} ORDER BY m.created_at DESC, m.id DESC LIMIT ${size + 1}`, values);
  const page = rows.slice(0, size);
  const last = page[page.length - 1];
  return { rows: page, nextCursor: rows.length > size ? Buffer.from(`${last.created_at.toISOString()}|${last.id}`).toString("base64url") : null };
}

export async function memberDetail(db, accountId, memberId) {
  const member = await getMember(db, accountId, memberId);
  if (!member) throw new MembershipError(404, "not-found", "Member not found.");
  const [{ grants, offersById }, { rows: progress }] = await Promise.all([
    loadGrantContext(db, accountId, member.id),
    db.query("SELECT * FROM lesson_progress WHERE sub_account_id = $1 AND member_id = $2", [accountId, member.id]),
  ]);
  const done = progress.map((p) => p.lesson_id);
  const courseIds = [...M.effectiveCourseIds(grants, offersById)];
  const { rows: courses } = courseIds.length ? await db.query("SELECT id, title FROM courses WHERE sub_account_id = $1 AND id = ANY ($2::text[])", [accountId, courseIds]) : { rows: [] };
  const { rows: lessons } = courseIds.length ? await db.query("SELECT id, course_id, title FROM lessons WHERE sub_account_id = $1 AND course_id = ANY ($2::text[])", [accountId, courseIds]) : { rows: [] };
  const out = {};
  for (const c of courses) out[c.id] = { title: c.title || "Course", ...M.courseProgress(lessons.filter((l) => l.course_id === c.id).map((l) => l.id), done) };
  const latest = progress.reduce((best, p) => (!best || p.completed_at > best.completed_at ? p : best), null);
  let lastLesson = null;
  if (latest) {
    const l = await one(db, "SELECT title FROM lessons WHERE id = $1", [latest.lesson_id]);
    lastLesson = { course_id: latest.course_id || null, lesson_id: latest.lesson_id, title: l?.title || "Lesson", completed_at: iso(latest.completed_at) };
  }
  return {
    member: { id: member.id, email: member.email, name: member.name || "", status: member.status, created_at: iso(member.created_at), last_login_at: iso(member.last_login_at), contact_id: member.contact_id || null },
    grants: grants.map((g) => ({ offer_id: g.offer_id, offer_name: offersById[g.offer_id]?.name || g.offer_name || "", granted_at: iso(g.created_at), source: g.source || "", status: M.isActiveGrant(g) ? "active" : "revoked", welcome_email: g.welcome_email || null })),
    progress: out,
    last_lesson: lastLesson,
  };
}

export async function stats(db, accountId) {
  const { rows: [m] } = await db.query("SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'active')::int AS active FROM members WHERE sub_account_id = $1", [accountId]);
  const { rows: [c] } = await db.query("SELECT count(*)::int AS n FROM lesson_progress WHERE sub_account_id = $1", [accountId]);
  const { rows: by } = await db.query("SELECT offer_id, count(*)::int AS n FROM member_access WHERE sub_account_id = $1 AND status = 'active' GROUP BY offer_id", [accountId]);
  return { members: m.total, active_members: m.active, enrollments_by_offer: Object.fromEntries(by.map((r) => [r.offer_id, r.n])), completions: c.n };
}

/* ---- member portal ------------------------------------------------------------------------------------------------ */

/**
 * The signed-in member of `accountId` (replaces the Firebase member_of claim check): the Firebase ID token must carry a
 * verified e-mail (email-link sign-in, or Google / Apple with that address) that is an active member here. The uid is
 * bound (or re-bound: the same proven address under a new Firebase user) on the way.
 */
export async function activeMemberFor(db, accountId, token) {
  if (!token?.uid) throw new MembershipError(401, "unauthenticated", "Sign in to open your courses.");
  if (token.email_verified !== true) throw new MembershipError(403, "permission-denied", "Confirm your email address: sign in with the link we email you.", "email_not_verified");
  const email = M.normalizeEmail(token.email);
  const member = email ? await one(db, "SELECT * FROM members WHERE sub_account_id = $1 AND email = $2", [accountId, email]) : null;
  if (!member || member.status !== "active") throw new MembershipError(403, "permission-denied", "No membership found for this email.");
  if (member.uid !== token.uid) {
    await db.query("UPDATE members SET uid = $2, updated_at = now() WHERE id = $1", [member.id, token.uid]);
    member.uid = token.uid;
  }
  return member;
}

function lessonView(l, { unlocked, completed, grantedAt, accountId, origin }) {
  const base = { id: l.id, title: l.title || "Untitled lesson", type: l.type || "text", completed, unlocked };
  if (!unlocked) return { ...base, unlocks_at: Number.isFinite(grantedAt) ? new Date(grantedAt + Number(l.drip_days) * M.DAY_MS).toISOString() : null };
  const f = (u) => M.safeUrl(fileUrl(u, { accountId, origin }));
  return {
    ...base,
    video_url: f(l.video_url),
    body: l.body || "",
    body_format: l.body_format === "markdown" ? "markdown" : "plain",
    files: (Array.isArray(l.files) ? l.files : []).map((x) => ({ name: String(x?.name || "File").slice(0, 200), url: f(x?.url) })).filter((x) => x.url),
  };
}

/** memberPortalSession: the member's published courses with modules, lessons (drip-locked ones without content) and progress. */
export async function buildPortalSession(db, accountId, member, { now = Date.now(), origin = "" } = {}) {
  const [{ grants, offersById }, { rows: progress }] = await Promise.all([
    loadGrantContext(db, accountId, member.id),
    db.query("SELECT lesson_id FROM lesson_progress WHERE sub_account_id = $1 AND member_id = $2", [accountId, member.id]),
  ]);
  const completed = new Set(progress.map((p) => p.lesson_id));
  const courseIds = [...M.effectiveCourseIds(grants, offersById)];
  const { rows: courseRows } = courseIds.length ? await db.query("SELECT * FROM courses WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND status = 'published'", [accountId, courseIds]) : { rows: [] };
  const courses = courseRows.map((r) => ({ ...r, order: r.ord })).sort(M.byOrder);
  const ids = courses.map((c) => c.id);
  const { rows: mods } = ids.length ? await db.query("SELECT * FROM course_modules WHERE sub_account_id = $1 AND course_id = ANY ($2::text[])", [accountId, ids]) : { rows: [] };
  const { rows: lessons } = ids.length ? await db.query("SELECT * FROM lessons WHERE sub_account_id = $1 AND course_id = ANY ($2::text[])", [accountId, ids]) : { rows: [] };
  const progressMap = {};
  const out = courses.map((course) => {
    const cm = mods.filter((m) => m.course_id === course.id).map((m) => ({ ...m, order: m.ord })).sort(M.byOrder);
    const cl = lessons.filter((l) => l.course_id === course.id).map((l) => ({ ...l, order: l.ord })).sort(M.byOrder);
    const grantedAt = M.courseGrantedAt(grants, course.id, offersById);
    const view = (l) => lessonView(l, { unlocked: M.lessonUnlocked(l, grantedAt, now), completed: completed.has(l.id), grantedAt, accountId, origin });
    const modules = cm.map((m) => ({ id: m.id, title: m.title || "Module", lessons: cl.filter((l) => l.module_id === m.id).map(view) }));
    const loose = cl.filter((l) => !cm.some((m) => m.id === l.module_id));
    if (loose.length) modules.push({ id: "_other", title: "More lessons", lessons: loose.map(view) });
    const p = M.courseProgress(cl.map((l) => l.id), [...completed]);
    progressMap[course.id] = p;
    return {
      id: course.id, title: course.title || "Course", description: course.description || "", cover_url: M.safeUrl(fileUrl(course.cover_url, { accountId, origin })),
      progress: p.pct, lessons_done: p.done, lessons_total: p.total, modules,
    };
  });
  const last = member.last_login_at ? new Date(member.last_login_at).getTime() : NaN;
  const touch = !Number.isFinite(last) || now - last >= M.LOGIN_TOUCH_MS;
  if (touch || JSON.stringify(member.progress || {}) !== JSON.stringify(progressMap)) {
    await db.query(`UPDATE members SET progress = $2${touch ? ", last_login_at = now()" : ""} WHERE id = $1`, [member.id, J(progressMap)]);
  }
  return { member: { id: member.id, name: member.name || "", email: member.email }, courses: out };
}

/** memberMarkLessonComplete. Idempotent; the first completion writes the lesson (and course) completed workflow events. */
export async function markLessonComplete(db, accountId, member, lessonId, completedFlag = true) {
  const lesson = await getContent(db, accountId, "Lesson", lessonId);
  if (!lesson) throw new MembershipError(404, "not-found", "Lesson not found.");
  const course = await getContent(db, accountId, "Course", lesson.course_id);
  if (!course || course.status !== "published") throw new MembershipError(404, "not-found", "Lesson not found.");
  const { grants, offersById } = await loadGrantContext(db, accountId, member.id);
  if (!M.effectiveCourseIds(grants, offersById).has(course.id)) throw new MembershipError(403, "permission-denied", "You do not have access to this course.");
  if (!M.lessonUnlocked(lesson, M.courseGrantedAt(grants, course.id, offersById))) throw new MembershipError(412, "failed-precondition", "This lesson is not unlocked yet.");
  const id = `${member.id}_${lesson.id}`;
  let newly = false;
  if (completedFlag === false) await db.query("DELETE FROM lesson_progress WHERE id = $1", [id]);
  else {
    const r = await db.query("INSERT INTO lesson_progress (id, sub_account_id, agency_id, member_id, course_id, lesson_id) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING",
      [id, accountId, member.agency_id || null, member.id, course.id, lesson.id]);
    newly = r.rowCount === 1;
  }
  const { rows: ls } = await db.query("SELECT id FROM lessons WHERE sub_account_id = $1 AND course_id = $2", [accountId, course.id]);
  const { rows: done } = await db.query("SELECT lesson_id FROM lesson_progress WHERE sub_account_id = $1 AND member_id = $2 AND course_id = $3", [accountId, member.id, course.id]);
  const p = M.courseProgress(ls.map((l) => l.id), done.map((d) => d.lesson_id));
  await db.query("UPDATE members SET progress = progress || jsonb_build_object($2::text, $3::jsonb), updated_at = now() WHERE id = $1", [member.id, course.id, J(p)]);
  if (newly) {
    const who = { id: member.id, contact_id: member.contact_id || null, email: member.email };
    const offerId = M.offerForCourse(grants, course.id, offersById);
    await emitMembership(db, "lesson_completed", { subAccountId: accountId, member: who, course_id: course.id, lesson_id: lesson.id, offer_id: offerId, progress_pct: p.pct, course_name: course.title || "", lesson_name: lesson.title || "" },
      `membership_lesson_completed_${member.id}_${lesson.id}`);
    if (p.total > 0 && p.done >= p.total) {
      await emitMembership(db, "course_completed", { subAccountId: accountId, member: who, course_id: course.id, offer_id: offerId, progress_pct: 100, course_name: course.title || "" },
        `membership_course_completed_${member.id}_${course.id}`);
    }
  }
  return { completed: completedFlag !== false, course_progress: p };
}

/** memberPortalInfo: account name, free offers, and paid offers whose payment link is live (billing hook). */
export async function portalInfo(db, accountId) {
  const sub = await one(db, "SELECT id, name, data FROM sub_accounts WHERE id = $1", [accountId]);
  if (!sub) throw new MembershipError(404, "not-found", "This member portal does not exist.");
  const { rows: offers } = await db.query("SELECT * FROM offers WHERE sub_account_id = $1 AND status = 'active' ORDER BY created_at LIMIT 200", [accountId]);
  const paid = [];
  for (const o of offers.filter((x) => x.price_type === "paid" && x.pay_link_id).slice(0, 50)) {
    const link = await hooks.payLink(db, accountId, o.pay_link_id);
    if (!link || link.account_id !== accountId || link.is_active === false || !/^[A-Za-z0-9_-]{8,128}$/.test(String(link.public_token || ""))) continue;
    const cents = Math.max(Math.round(Number(link.total_cents) || 0), 0);
    const currency = String(link.currency || "inr").toLowerCase();
    let label;
    try { label = new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100); } catch { label = `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`; }
    paid.push({ id: o.id, name: o.name || "Membership", description: o.description || "", pay_url: `/pay/link/${link.public_token}`, price_label: label, price: cents, currency });
  }
  return {
    name: sub.data?.business_name || sub.name || "Member portal",
    free_offers: offers.filter((o) => o.price_type === "free").map((o) => ({ id: o.id, name: o.name || "Free access", description: o.description || "" })),
    paid_offers: paid,
  };
}

/** Hour-window counter in rate_limits (window_start = the hour). -> true when this call goes over `limit`. */
export async function overHourlyLimit(db, bucket, key, limit, cost = 1) {
  // Keyed by the window's END: the shared pruning in lib/rateLimit.js drops rows 10 minutes after window_start, so an
  // hour window stored under its end survives until 10 minutes after the hour is over.
  const start = new Date((Math.floor(Date.now() / M.HOUR_MS) + 1) * M.HOUR_MS);
  try {
    const { rows } = await db.query(
      `INSERT INTO rate_limits (bucket, key, window_start, count) VALUES ($1, $2, $3, $4)
       ON CONFLICT (bucket, key, window_start) DO UPDATE SET count = rate_limits.count + $4 RETURNING count`,
      [`${bucket}_h`, M.hashKey(key), start, cost],
    );
    return rows[0].count > limit;
  } catch {
    return false;
  }
}
