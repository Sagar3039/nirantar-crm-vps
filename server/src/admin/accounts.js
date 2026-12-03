/**
 * Sub-account, agency and platform writes on the VPS (ports, same inputs / answers / checks / audit entries):
 *
 *   createSubAccount({ agencyId?, account })            billing/api.js createSubAccount: plan limit under a per-agency
 *                                                         lock (SubAccountCreateLock -> pg_advisory_xact_lock), the
 *                                                         three default pipelines, billing event sub_account.created
 *   subAccountLifecycle({ accountId, action })           pause | resume | delete | undo_delete (billing/lifecycle.js):
 *                                                         workflows to draft, lock markers re-derived (billing/locks.js),
 *                                                         24 h undo, legal-hold check; the billing sweep purges later
 *   saveSubAccountSettings(accountId, patch)             what the browser wrote to SubAccount (firestore.rules update
 *                                                         rule: server-owned fields refused, staff limited to the
 *                                                         Business Profile / pipelines / tags fields, viewers never)
 *   listAgencies, createAgency, updateAgency, deleteAgency, saveAgencySettings, platform settings get / save,
 *   getPlatformStatus (public), subAccountContact (options / start / verify / complete: one-time code to the CURRENT
 *   main e-mail (SES) or phone (the conversations SMS service), then the change; the new e-mail becomes the owner)
 *   custom values CRUD, sub-account tag list (name / colour)
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { withTx } from "../db/tx.js";
import * as tenancy from "../repo/tenancy.js";
import { newId, isId } from "../lib/ids.js";
import { ensureDefaultPipelines } from "../repo/deals.js";
import { syncSubAccountLocks, syncAgencyLocks } from "../billing/locks.js";
import { agencyAccess, setPlatformSuspension } from "../billing/service.js";
import { ensureAccount, logEvent } from "../billing/accounts.js";
import { core } from "../billing/core.js";
import { cleanTags, tagKey } from "../lib/tags.js";
import { writeAudit, requestInfo } from "./audit.js";
import { hit } from "../lib/rateLimit.js";
import { MirrorError } from "./firestoreMirror.js";
import { backendDefaults, putOnVps, openAlert } from "./subAccountBackend.js";
import { expandPatch, applyExpanded, changedKeys, PatchError } from "./settingsPatch.js";
import {
  fail, lowerTrim, nowIso, requireString, maskEmail, maskPhone, normalizePhoneNumber, activeCaller, requirePlatformAdmin, requireAgencyOwner,
  requireAccountAccess, requireSubAccountAdmin, isAgencyOwnerOf, isPlatformAdmin, isAdminOf, isAgencyOwner, ROLES, actorOf, mutateUser,
  mutateSubAccount, mutateAgency, assignedOf, EMAIL_RE, renderMail,
} from "./people.js";

const require = createRequire(import.meta.url);
const platformRules = require("./vendor/platform.cjs");

/** billing/service.js PROTECTED_SUB_FIELDS + what nobody may set when creating one. */
const PROTECTED_SUB_FIELDS = ["id", "agency_id", "saas_plan_id", "plan_kind", "created_via", "created_date", "created_by", "lifecycle_status", "billing_locked", "billing_locked_at", "owner_uid"];
/** firestore.rules: never written from the browser (server-owned). */
const SERVER_SUB_FIELDS = ["owner_uid", "email", "phone", "owner_email", "saas_plan_id", "created_via", "plan_kind", "lifecycle_status", "paused_at", "paused_by",
  "pause_reason", "purge_at", "deletion_requested_at", "deletion_requested_by", "deletion_scope", "previous_lifecycle_status", "purge_started_at", "purge_pending",
  "purge_last_run_at", "legal_hold_changed_at", "stripe_connect", "billing_locked", "billing_locked_at", "agency_id", "id", "created_date", "created_by", "plan"];
const STAFF_EDITABLE = new Set(["name", "friendly_business_name", "legal_business_name", "logo_url", "branded_domain", "website", "business_niche", "business_currency",
  "business_type", "business_industry", "registration_id_type", "registration_number", "is_not_registered", "regions_of_operations", "address", "city", "postal_code",
  "state", "country", "timezone", "platform_language", "outbound_language", "rep_first_name", "rep_last_name", "rep_email", "rep_job_position", "rep_phone",
  "general_settings", "deduplication_settings", "lost_reasons", "opportunity_settings", "tags", "tags_meta", "tag_categories", "google_calendar_connected",
  "google_calendar_email", "google_calendar_connected_at", "google_calendar_disconnected_at", "updated_at"]);
const RECORDING_KEYS = ["call_recording_mode", "call_recording_notice", "call_recording_notice_text", "call_recording_retention_days"];
/** firestore.rules Agency update: never by the agency owner. */
const AGENCY_SERVER_FIELDS = ["status", "referral_code", "referred_by_agency_id", "referred_by_code", "billing_locked", "billing_locked_at", "id", "owner_uid", "created_at"];
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MAX_DOC_BYTES = 500000;

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_TRIES = 5;
const LOCK_MS = 15 * 60 * 1000;
const TOKEN_TTL_MS = 10 * 60 * 1000;
const SEND_COOLDOWN_MS = 30 * 1000;
const SEND_MAX = 4;
const SEND_WINDOW_MS = 10 * 60 * 1000;
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");

function cleanPatch(patch, what = "settings") {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw fail("invalid-argument", `The ${what} must be an object.`);
  for (const k of Object.keys(patch)) if (!FIELD_RE.test(k)) throw fail("invalid-argument", `${k} is not a valid field name.`);
  if (Buffer.byteLength(JSON.stringify(patch)) > MAX_DOC_BYTES) throw fail("invalid-argument", `The ${what} are too large.`);
  return patch;
}

/** A Firebase copy older than this is not a fresh mirror of the sub-account being created. */
const MIRROR_MAX_AGE_MS = 30 * 60 * 1000;

export function createAccounts({ pool, mail, sms, team, appUrl = "", now = () => Date.now(), invalidate = () => {}, log = () => {}, mirror = null, onBackendChange = () => {} }) {
  const tx = (c, fn) => withTx(pool, c ? actorOf(c) : { type: "system" }, fn);
  const done = (x) => { invalidate(); return x; };
  const subName = (s) => String(s?.name || s?.friendly_business_name || "your sub-account").trim();

  async function sendMail(accountId, to, spec, category, brand) {
    if (!mail || !to) return { sent: false, error: "Email is not set up on this server." };
    const m = renderMail(spec, { brand });
    try {
      await mail({ accountId, to, subject: m.subject, html: m.html, text: m.text, category });
      return { sent: true };
    } catch (err) {
      return { sent: false, error: err?.userMessage || err?.message || "The email could not be sent." };
    }
  }

  /** Fixed one-minute style windows in rate_limits (lib/rateLimit.js shape): throws resource-exhausted. */
  async function sendLimit(key, { cooldownMs = SEND_COOLDOWN_MS, max = SEND_MAX, windowMs = SEND_WINDOW_MS } = {}) {
    const k = `sa_contact|${sha(key).slice(0, 40)}`;
    const t = now();
    const { rows } = await pool.query("SELECT data FROM verification_codes WHERE key = $1", [`limit|${k}`]);
    const d = rows[0]?.data || { sends: [] };
    const sends = (d.sends || []).filter((x) => t - x < windowMs);
    if (sends.length && t - sends[sends.length - 1] < cooldownMs) throw fail("resource-exhausted", `Wait ${Math.ceil((cooldownMs - (t - sends[sends.length - 1])) / 1000)} seconds before asking for another code.`);
    if (sends.length >= max) throw fail("resource-exhausted", "Too many codes asked for. Try again in a few minutes.");
    sends.push(t);
    await pool.query(
      `INSERT INTO verification_codes (key, purpose, code_hash, data, expires_at) VALUES ($1, 'limit', '', $2, $3)
       ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, expires_at = EXCLUDED.expires_at`,
      [`limit|${k}`, JSON.stringify({ sends }), new Date(t + windowMs)],
    );
  }

  /* ---- sub-accounts --------------------------------------------------------------------------------------- */

  async function assertActive(db, agencyId) {
    const access = await agencyAccess(db, agencyId);
    if (access.state === "setup_required") throw fail("failed-precondition", "Add a card to start your free trial first (Settings → Billing).");
    if (access.state === "restricted") throw fail("failed-precondition", "Your subscription is inactive. Reactivate it in Settings → Billing to continue.");
    return access;
  }

  async function liveSubCount(db, agencyId, exceptId = null) {
    const { rows } = await db.query("SELECT count(*)::int AS n FROM sub_accounts WHERE agency_id = $1 AND coalesce(lifecycle_status, 'active') <> 'pending_deletion' AND id <> coalesce($2, '')", [agencyId, exceptId]);
    return rows[0].n;
  }

  /**
   * New sub-accounts are born on the VPS (billing/api.js createSubAccount + billing/service.js, ported, and more):
   *   data = { agencyId?, account, check?, mirrorId? }
   *   check: true      validation, rate limit and plan limit only, nothing written -> { ok: true, check: true }
   *   mirrorId         the id of the Firestore copy the Firebase createSubAccount callable just made for this person
   *                    (agency owners cannot create SubAccount documents themselves, firestore.rules): read with the
   *                    caller's own ID token and accepted only when it is theirs (same agency, created by them in the
   *                    last 30 minutes) and unknown here; the sub-account then gets that id, so both copies agree.
   * One transaction, under the per-agency lock: plan limit (active subscription, live count + 1), the SubAccount row,
   * the three default pipelines, lock markers, billing event, audit entry, the owner's access (owner_email: an agency
   * person is stamped, anyone else gets a placeholder claimed by their first verified sign-in) and the id in
   * backend_config.pg_accounts + born_accounts, so the app serves it from PostgreSQL from its first second.
   * backend_config.default_backend = 'firestore' (rollback switch) refuses with reason "firestore_default".
   * -> { id, ...doc, onVps: true, mirrored: Boolean(mirrorId), owner? }
   */
  async function createSubAccount(req, data = {}) {
    const c = await activeCaller(pool, req);
    const isPA = isPlatformAdmin(c.profile);
    const agencyId = isPA ? String(data.agencyId || c.profile.agency_id || "") : c.profile.agency_id;
    if (!agencyId) throw fail("failed-precondition", "No agency is linked to your account.");
    // An agency that is not the caller's is never swapped for theirs without a word (the create screen names one).
    if (!isPA && data.agencyId && String(data.agencyId) !== agencyId) throw fail("permission-denied", "Only a platform admin can create a sub-account in another agency.");
    await requireAgencyOwner(pool, req, agencyId, c);
    const input = data.account || {};
    if (!input || typeof input !== "object" || Array.isArray(input)) throw fail("invalid-argument", "The sub-account must be an object.");
    const name = String(input?.name || "").trim();
    if (!name) throw fail("invalid-argument", "Sub-account name is required.");
    cleanPatch(input, "sub-account");
    const defaults = await backendDefaults(pool);
    if (defaults.defaultBackend === "firestore") throw fail("failed-precondition", "New sub-accounts are created on Firebase right now.", { reason: "firestore_default" });
    const rate = await hit(pool, "create_subaccount", agencyId, 20, { now: now() });
    if (!rate.ok) throw fail("resource-exhausted", "Too many sub-accounts created in a minute. Please wait a minute and try again.");
    const planCheck = async (db) => {
      if (isPA) return;
      const access = await assertActive(db, agencyId);
      const limit = access.limits?.sub_accounts;
      if (limit !== undefined && limit !== -1 && (await liveSubCount(db, agencyId)) + 1 > limit) {
        throw fail("resource-exhausted", `Your ${access.plan_name} plan includes ${limit} sub-account${limit === 1 ? "" : "s"}. Upgrade your plan in Settings → Billing to add more.`);
      }
    };
    if (data.check === true) {
      await planCheck(pool);
      return { ok: true, check: true };
    }
    let id = newId();
    const mirrorId = data.mirrorId ? String(data.mirrorId) : "";
    if (mirrorId) {
      if (!isId(mirrorId)) throw fail("invalid-argument", "mirrorId is not a valid id.");
      const copy = await readMirror(req, mirrorId);
      const created = Date.parse(copy.created_date || copy._created_at || "");
      if (copy.agency_id !== agencyId || copy.created_by !== c.uid || !Number.isFinite(created) || Math.abs(now() - created) > MIRROR_MAX_AGE_MS) {
        throw fail("permission-denied", "That Firebase copy does not belong to this new sub-account.");
      }
      id = mirrorId;
    }
    const t = nowIso(now());
    const doc = {};
    for (const [k, v] of Object.entries(input)) {
      if (PROTECTED_SUB_FIELDS.includes(k) || k.startsWith("_") || v === undefined) continue;
      doc[k] = v;
    }
    if (input.owner_uid === c.uid) doc.owner_uid = c.uid; // may only name yourself
    Object.assign(doc, { name, agency_id: agencyId, created_date: t, created_by: c.uid, updated_at: t });
    const ownerEmail = lowerTrim(input.owner_email || ""); // only an invited owner gets a login (the wizard can leave it out)
    const out = await tx(c, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`sub_account_create:${agencyId}`]);
      if ((await db.query("SELECT 1 FROM sub_accounts WHERE id = $1", [id])).rows.length) throw fail("already-exists", "A sub-account with this id already exists.");
      await planCheck(db);
      await tenancy.upsertSubAccountDoc(db, id, doc);
      await ensureDefaultPipelines(db, id, agencyId);
      await syncSubAccountLocks(db, id);
      const acc = await ensureAccount(db, `agency_${agencyId}`, now());
      await logEvent(db, "sub_account.created", acc, { sub_account: id });
      await writeAudit(db, { agencyId, subAccountId: id, actor: c, action: "subaccount.created", targetType: "sub_account", targetId: id, documentName: name, summary: `Created sub-account "${name}"`,
        metadata: { on_vps: true, mirrored: Boolean(mirrorId) }, request: requestInfo(req) });
      let owner = null;
      if (ownerEmail && EMAIL_RE.test(ownerEmail) && team?.provisionOwner) {
        owner = await team.provisionOwner(db, id, ownerEmail, { firstName: input.first_name, lastName: input.last_name, phoneNumber: input.phone, callerProfile: c.profile, agencyId });
        await writeAudit(db, { agencyId, subAccountId: id, actor: c, action: "team.owner_assigned", targetType: "user", targetId: owner.uid, summary: `Assigned ${ownerEmail} as sub-account owner`,
          metadata: { is_new: Boolean(owner.isNew), pending_sign_in: Boolean(owner.pendingSignIn) } });
      }
      await putOnVps(db, id, { born: true, by: "createSubAccount" });
      return { result: { id, ...doc }, owner };
    });
    let { owner } = out;
    // Without a Firebase copy the Firebase owner trigger cannot create the login, so the VPS tells the owner itself.
    if (owner && !mirrorId && (owner.isNew || owner.pendingSignIn) && team?.accessMail) {
      const r = await team.accessMail({ accountId: id, subAccount: { ...doc, id }, email: ownerEmail, fullName: [input.first_name, input.last_name].filter(Boolean).join(" ") || ownerEmail.split("@")[0], role: ROLES.SUB_ACCOUNT_ADMIN, kind: owner.isNew ? "new" : "added" }).catch(() => ({ sent: false }));
      owner = { ...owner, emailSent: Boolean(r?.sent) };
    }
    onBackendChange();
    return done({ ...out.result, onVps: true, mirrored: Boolean(mirrorId), ...(owner ? { owner } : {}) });
  }

  async function readMirror(req, id) {
    if (!mirror?.enabled) throw fail("failed-precondition", "The Firebase copy cannot be checked on this server.");
    const idToken = String(req?.headers?.authorization || "").replace(/^Bearer\s+/i, "");
    try {
      return await mirror.getSubAccount(idToken, id);
    } catch (err) {
      if (err instanceof MirrorError) throw fail(err.code === "unavailable" ? "unavailable" : err.code, err.message);
      throw err;
    }
  }

  /**
   * The safety net in the browser: a sub-account somebody still created on Firebase (an old page, the SaaS sign-up,
   * a script) is moved onto the VPS automatically when it has no data yet. The agency's owner (or a platform admin)
   * sends its id; the server reads its Firestore copy and whether Firestore holds any contact / conversation with
   * the caller's own token. Empty -> the SubAccount row (from the Firestore copy), default pipelines, pg_accounts.
   * With data -> an alert (sub_account_backend_alerts, status page): the cutover is deploy/vps/cutover.sh.
   * -> { ok: true, adopted: true } | { ok: true, already: true } | { ok: false, reason: "has_data" }
   */
  async function adoptSubAccount(req, data = {}) {
    const accountId = String(data.accountId || "");
    if (!isId(accountId)) throw fail("invalid-argument", "accountId is required.");
    const c = await activeCaller(pool, req);
    if (!isPlatformAdmin(c.profile) && !isAgencyOwner(c.profile)) throw fail("permission-denied", "Only the agency can move a sub-account onto the new servers.");
    const defaults = await backendDefaults(pool);
    if (defaults.defaultBackend === "firestore") return { ok: false, reason: "firestore_default" };
    if (defaults.all || defaults.pgAccounts.includes(accountId)) return { ok: true, already: true };
    const copy = await readMirror(req, accountId);
    const agencyId = copy.agency_id || null;
    if (!agencyId) throw fail("failed-precondition", "This sub-account is not linked to an agency.");
    await requireAgencyOwner(pool, req, agencyId, c);
    const idToken = String(req?.headers?.authorization || "").replace(/^Bearer\s+/i, "");
    let hasData = false;
    try {
      hasData = (await mirror.hasDocs(idToken, "Contact", accountId)) || (await mirror.hasDocs(idToken, "Conversation", accountId));
    } catch (err) {
      if (err instanceof MirrorError) throw fail("unavailable", "Firebase could not be checked for this sub-account's data. Try again later.");
      throw err;
    }
    if (hasData) {
      await openAlert(pool, { id: accountId, agencyId, name: copy.name || null, reason: "firestore_only_with_data", detail: { created_date: copy.created_date || null } });
      return { ok: false, reason: "has_data" };
    }
    const t = nowIso(now());
    await tx(c, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`sub_account_create:${agencyId}`]);
      const existing = await tenancy.getSubAccountDoc(db, accountId);
      if (existing && existing.agency_id && existing.agency_id !== agencyId) throw fail("permission-denied", "This sub-account belongs to another agency here.");
      if (!existing) {
        const doc = {};
        for (const [k, v] of Object.entries(copy)) if (k !== "id" && !k.startsWith("_") && v !== undefined) doc[k] = v;
        Object.assign(doc, { agency_id: agencyId, created_date: copy.created_date || copy._created_at || t, updated_at: t });
        await tenancy.upsertSubAccountDoc(db, accountId, doc);
      }
      await ensureDefaultPipelines(db, accountId, agencyId);
      await syncSubAccountLocks(db, accountId);
      await writeAudit(db, { agencyId, subAccountId: accountId, actor: c, action: "subaccount.moved_to_vps", targetType: "sub_account", targetId: accountId, documentName: copy.name || null,
        summary: `Sub-account "${copy.name || accountId}" was created on Firebase and moved onto the new servers automatically (no data yet)`, request: requestInfo(req) });
      await putOnVps(db, accountId, { born: true, by: "adoptSubAccount" });
    });
    onBackendChange();
    return done({ ok: true, adopted: true });
  }

  async function draftWorkflows(db, accountId, reason) {
    const r = await db.query(
      `UPDATE automations SET status = 'draft', doc = doc || jsonb_build_object('status', 'draft', 'drafted_by_lifecycle', $2::text, 'drafted_at', $3::text), updated_at = now()
        WHERE sub_account_id = $1 AND status = 'active'`,
      [accountId, reason, nowIso(now())],
    );
    return r.rowCount;
  }

  /**
   * billing/lifecycle.js scheduleSubAccountDeletion (+ the agency owners' bell entries): `scope` "agency" (Sub-Accounts
   * page, 24 h) or "workspace" (asked from inside the sub-account, dataRights accountDeletion: SELF_DELETION_GRACE_DAYS).
   * Legal hold refuses; workflows go to draft; lock markers re-derived. -> { ok, purge_at, already? }
   */
  async function scheduleDeletion(c, accountId, { scope = "agency", graceHours = core.SUB_ACCOUNT_UNDO_HOURS, req = null, auditAction = "subaccount.deletion_scheduled", summary = null, metadata = null } = {}) {
    const sub0 = await tenancy.getSubAccountDoc(pool, accountId);
    if (!sub0) throw fail("not-found", "Sub-account not found.");
    const agencyId = sub0.agency_id || null;
    const t = nowIso(now());
    const hours = Number(graceHours);
    if (!Number.isFinite(hours) || hours < core.SUB_ACCOUNT_UNDO_HOURS) throw fail("failed-precondition", "The undo window cannot be shorter than 24 hours.");
    return tx(c, async (db) => {
      const s = await mutateSubAccount(db, accountId, async (x) => {
        if (x.lifecycle_status === "pending_deletion") return null;
        const held = (await db.query("SELECT count(*)::int AS n FROM call_recordings WHERE sub_account_id = $1 AND legal_hold", [accountId])).rows[0].n;
        if (held) throw fail("failed-precondition", `${held} call recording${held === 1 ? " is" : "s are"} on legal hold. Release the hold before deleting this sub-account.`);
        return { ...x, lifecycle_status: "pending_deletion", previous_lifecycle_status: x.lifecycle_status || "active", deletion_requested_at: t, deletion_requested_by: c.uid,
          deletion_scope: scope === "workspace" ? "workspace" : "agency", purge_at: nowIso(now() + hours * 3600000), updated_at: t };
      });
      if (s.lifecycle_status === "pending_deletion" && s.deletion_requested_at !== t) return { ok: true, purge_at: s.purge_at, already: true };
      const drafted = await draftWorkflows(db, accountId, "subaccount_deleted");
      await syncSubAccountLocks(db, accountId);
      if (agencyId) await logEvent(db, "sub_account.deletion_scheduled", await ensureAccount(db, `agency_${agencyId}`, now()), { sub_account: accountId, purge_at: s.purge_at, scope: s.deletion_scope, workflows_drafted: drafted });
      await writeAudit(db, { agencyId, subAccountId: accountId, actor: c, action: auditAction, targetType: "sub_account", targetId: accountId, documentName: sub0.name || null,
        summary: summary || `Scheduled sub-account "${subName(s)}" for deletion (undo until ${s.purge_at})`, metadata: { purge_at: s.purge_at, ...(metadata || {}) }, request: requestInfo(req) });
      // The agency's other owners hear about it (the bell).
      if (agencyId) {
        const { rows } = await db.query("SELECT id FROM users WHERE agency_id = $1 AND role IN ('agency_owner','agency_admin','admin','owner') AND status = 'active' AND id <> $2", [agencyId, c.uid]);
        const label = hours > 24 && hours % 24 === 0 ? `${hours / 24} days` : `${hours} hours`;
        for (const r of rows) {
          await db.query(
            `INSERT INTO staff_notifications (id, user_id, sub_account_id, sub_account_name, agency_id, type, title, body, link) VALUES ($1, $2, $3, $4, $5, 'account_deletion', $6, $7, '/agency/sub-accounts')
             ON CONFLICT (id) DO NOTHING`,
            [`account_deletion_${accountId}_${r.id}`.slice(0, 300), r.id, accountId, subName(s), agencyId, `${subName(s)} is scheduled for deletion`, `It is deleted for good after ${label} unless someone undoes it.`],
          );
        }
      }
      return { ok: true, purge_at: s.purge_at };
    });
  }

  /** billing/lifecycle.js undoSubAccountDeletion: `agencyWide` false = only a deletion the workspace asked for itself. */
  async function undoDeletion(c, accountId, { agencyWide = false, req = null, auditAction = "subaccount.deletion_undone", summary = null } = {}) {
    const sub0 = await tenancy.getSubAccountDoc(pool, accountId);
    if (!sub0) throw fail("failed-precondition", "This sub-account was already deleted and cannot be restored.");
    const agencyId = sub0.agency_id || null;
    const t = nowIso(now());
    return tx(c, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`sub_account_create:${agencyId}`]);
      const s = await tenancy.getSubAccountDoc(db, accountId);
      if (s.lifecycle_status !== "pending_deletion") throw fail("failed-precondition", "This sub-account is not scheduled for deletion.");
      if (s.purge_started_at) throw fail("failed-precondition", "The deletion has already started and cannot be undone.");
      if (!agencyWide && s.deletion_scope !== "workspace") throw fail("permission-denied", "The agency asked for this deletion, so only the agency owner can undo it.");
      if (Date.parse(s.purge_at) <= now()) {
        const hours = Math.round((Date.parse(s.purge_at) - Date.parse(s.deletion_requested_at)) / 3600000);
        const label = Number.isFinite(hours) && hours > 24 && hours % 24 === 0 ? `${hours / 24}-day` : "24-hour";
        throw fail("failed-precondition", `The ${label} undo window has passed.`);
      }
      if (agencyId && !isPlatformAdmin(c.profile)) {
        const access = await agencyAccess(db, agencyId);
        const limit = access?.limits?.sub_accounts;
        const live = await liveSubCount(db, agencyId, accountId);
        if (limit !== undefined && limit !== -1 && live + 1 > limit) {
          throw fail("resource-exhausted", `Your ${access.plan_name || "current"} plan includes ${limit} sub-account${limit === 1 ? "" : "s"} and you already have ${live}. Delete another sub-account or upgrade your plan before restoring this one.`);
        }
      }
      await mutateSubAccount(db, accountId, (x) => ({ ...x, lifecycle_status: x.previous_lifecycle_status === "paused" ? "paused" : "active", previous_lifecycle_status: null,
        deletion_requested_at: null, deletion_requested_by: null, deletion_scope: null, purge_at: null, updated_at: t }));
      await syncSubAccountLocks(db, accountId);
      if (agencyId) await logEvent(db, "sub_account.deletion_undone", await ensureAccount(db, `agency_${agencyId}`, now()), { sub_account: accountId });
      await writeAudit(db, { agencyId, subAccountId: accountId, actor: c, action: auditAction, targetType: "sub_account", targetId: accountId, documentName: sub0.name || null,
        summary: summary || `Restored sub-account "${subName(s)}" (deletion undone)`, request: requestInfo(req) });
      return { ok: true };
    });
  }

  async function subAccountLifecycle(req, data = {}) {
    const accountId = String(data.accountId || "");
    if (!accountId || !isId(accountId)) throw fail("invalid-argument", "accountId is required.");
    const sub0 = await tenancy.getSubAccountDoc(pool, accountId);
    if (!sub0) throw fail("not-found", "Sub-account not found.");
    const c = await requireAgencyOwner(pool, req, sub0.agency_id || "__none__");
    const agencyId = sub0.agency_id || null;
    const ev = async (db, type, extra) => { if (agencyId) await logEvent(db, type, await ensureAccount(db, `agency_${agencyId}`, now()), { sub_account: accountId, ...extra }); };
    const audit = (db, action, summary, metadata) => writeAudit(db, { agencyId, subAccountId: accountId, actor: c, action, targetType: "sub_account", targetId: accountId, documentName: sub0.name || null, summary, metadata, request: requestInfo(req) });
    const t = nowIso(now());
    switch (data.action) {
      case "pause": return done(await tx(c, async (db) => {
        const s = await tenancy.getSubAccountDoc(db, accountId);
        if (s.lifecycle_status === "pending_deletion") throw fail("failed-precondition", "This sub-account is scheduled for deletion.");
        if (s.lifecycle_status === "paused") return { ok: true, already: true };
        const drafted = await draftWorkflows(db, accountId, "subaccount_paused");
        await mutateSubAccount(db, accountId, (x) => ({ ...x, lifecycle_status: "paused", paused_at: t, paused_by: c.uid, pause_reason: String(data.reason || "").slice(0, 300), updated_at: t }));
        await syncSubAccountLocks(db, accountId);
        await ev(db, "sub_account.paused", { workflows_drafted: drafted });
        await audit(db, "subaccount.paused", `Paused sub-account "${subName(s)}"`, { workflows_drafted: drafted });
        return { ok: true, workflows_drafted: drafted };
      }));
      case "resume": return done(await tx(c, async (db) => {
        const s = await tenancy.getSubAccountDoc(db, accountId);
        if (s.lifecycle_status !== "paused") throw fail("failed-precondition", "This sub-account is not paused.");
        await mutateSubAccount(db, accountId, (x) => ({ ...x, lifecycle_status: "active", paused_at: null, paused_by: null, pause_reason: null, updated_at: t }));
        await syncSubAccountLocks(db, accountId);
        await ev(db, "sub_account.resumed");
        await audit(db, "subaccount.resumed", `Resumed sub-account "${subName(s)}"`);
        return { ok: true };
      }));
      case "delete": return done(await scheduleDeletion(c, accountId, { scope: "agency", graceHours: core.SUB_ACCOUNT_UNDO_HOURS, req }));
      case "undo_delete": return done(await undoDeletion(c, accountId, { agencyWide: true, req }));
      default: throw fail("invalid-argument", "Unknown action.");
    }
  }

  /**
   * Browser writes of SubAccount fields (src/lib/tenancyWrites.js writeSubAccount): the update the page gives Firestore
   * (dotted map paths and `__remove` = deleteField() understood, src/admin/settingsPatch.js), checked like the
   * firestore.rules update rule on the top-level fields it changes. The sub_accounts row trigger
   * (999b_sub_account_outbox.sql) tells open pages (SSE `sub_account` change) and the 30 s profile cache is dropped.
   */
  async function saveSubAccountSettings(req, accountId, raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw fail("invalid-argument", "The settings must be an object.");
    if (Buffer.byteLength(JSON.stringify(raw)) > MAX_DOC_BYTES) throw fail("invalid-argument", "The settings are too large.");
    const c = await requireAccountAccess(pool, req, accountId);
    const sub = c.subAccount;
    const { profile, uid } = c;
    let expanded;
    try {
      expanded = expandPatch(sub, raw);
    } catch (err) {
      if (err instanceof PatchError) throw fail("invalid-argument", err.message);
      throw err;
    }
    const patch = expanded.top;
    const isPA = isPlatformAdmin(profile);
    if (!isPA) {
      const { rows } = await pool.query("SELECT data->>'maintenanceMode' AS m FROM platform_settings WHERE id = 'platform_config'");
      if (rows[0]?.m === "true") throw fail("unavailable", "The platform is in maintenance mode; changes are paused for a few minutes.");
      const locks = await tenancy.getLocks(pool, accountId);
      if (locks.all || (locks.users && !isAgencyOwnerOf(profile, sub))) throw fail("permission-denied", "This sub-account is locked. Contact your agency.");
    }
    const touchesSettings = Object.prototype.hasOwnProperty.call(patch, "settings") || expanded.removed.includes("settings");
    if (touchesSettings) {
      const after = expanded.removed.includes("settings") ? {} : patch.settings;
      const afterMap = after && typeof after === "object" ? after : {};
      if (RECORDING_KEYS.some((k) => JSON.stringify(afterMap[k]) !== JSON.stringify(sub.settings?.[k]))) {
        throw fail("permission-denied", "Call recording settings change in Settings > Call Recording only.");
      }
    }
    const changed = changedKeys(sub, expanded);
    if (!isPA) {
      const forbidden = changed.filter((k) => SERVER_SUB_FIELDS.includes(k));
      if (forbidden.length) throw fail("permission-denied", forbidden.some((k) => ["email", "phone", "owner_email"].includes(k))
        ? "The main email and phone change through Change in Business Profile (a code goes to the current one)."
        : `These fields are managed by the server: ${forbidden.join(", ")}.`);
      const scoped = profile?.subaccount_access?.[accountId];
      const roleHere = scoped?.role || profile?.role;
      const owner = sub.owner_uid === uid || (c.token?.email_verified === true && lowerTrim(sub.owner_email) === lowerTrim(c.token?.email));
      const admin = isAgencyOwnerOf(profile, sub) || (owner && scoped?.status !== "suspended") || (assignedOf(profile).includes(accountId) && ["sub_account_admin", "sub_account_owner", "subaccount_admin"].includes(roleHere));
      if (!admin) {
        if (roleHere === "viewer" || !assignedOf(profile).includes(accountId)) throw fail("permission-denied", "Viewers have read-only access.");
        const notStaff = changed.filter((k) => !STAFF_EDITABLE.has(k));
        if (notStaff.length) throw fail("permission-denied", `Only an admin of this sub-account can change: ${notStaff.join(", ")}.`);
      }
    }
    const t = nowIso(now());
    const out = await tx(c, async (db) => {
      // merged again on the locked row, so two saves of different keys of one map never undo each other
      const next = await mutateSubAccount(db, accountId, (x) => ({ ...applyExpanded(x, expandPatch(x, raw)), updated_at: t }));
      if (changed.length) {
        await writeAudit(db, { agencyId: sub.agency_id, subAccountId: accountId, actor: c, action: "subaccount.settings_updated", targetType: "sub_account", targetId: accountId,
          documentName: sub.name || null, summary: `Updated sub-account settings (${changed.slice(0, 8).join(", ")}${changed.length > 8 ? ", ..." : ""})`,
          changes: changed.slice(0, 40).map((k) => ({ field: k, before: sub[k] ?? null, after: patch[k] ?? null })), request: requestInfo(req) });
      }
      return next;
    });
    return done({ subAccount: out, changed });
  }

  /* ---- agencies -------------------------------------------------------------------------------------------- */

  async function listAgencies(req) {
    const c = await activeCaller(pool, req);
    if (c.profile.role === ROLES.PLATFORM_ADMIN) return { agencies: await tenancy.listAgencies(pool) };
    if (c.profile.agency_id) {
      const a = await tenancy.getAgencyDoc(pool, c.profile.agency_id);
      return { agencies: a ? [a] : [] };
    }
    return { agencies: [] };
  }

  async function createAgency(req, data = {}) {
    const c = await requirePlatformAdmin(pool, req);
    const name = requireString(data.name, "name");
    const ownerEmail = typeof data.owner_email === "string" ? data.owner_email.trim() : null;
    const id = newId();
    const t = nowIso(now());
    await tx(c, async (db) => {
      await tenancy.upsertAgencyDoc(db, id, { name, owner_email: ownerEmail, status: "active", created_at: t, updated_at: t });
      await writeAudit(db, { agencyId: id, actor: c, action: "agency.created", targetType: "agency", targetId: id, summary: `Platform admin created agency "${name}"`, metadata: { owner_email: ownerEmail } });
    });
    return done({ id, name, owner_email: ownerEmail, status: "active" });
  }

  async function updateAgency(req, data = {}) {
    const agencyId = requireString(data.agencyId, "agencyId");
    const c = await requireAgencyOwner(pool, req, agencyId);
    const patch = { updated_at: nowIso(now()) };
    if (data.name !== undefined) patch.name = requireString(data.name, "name");
    if (data.status !== undefined) {
      if (!isPlatformAdmin(c.profile)) throw fail("permission-denied", "This action requires a platform admin.");
      if (!["active", "suspended"].includes(data.status)) throw fail("invalid-argument", "status must be 'active' or 'suspended'.");
      patch.status = data.status;
    }
    if (patch.name) await tx(c, (db) => mutateAgency(db, agencyId, (a) => (a ? { ...a, name: patch.name, updated_at: patch.updated_at } : null)));
    let billing = null;
    if (patch.status) {
      const reason = typeof data.reason === "string" ? data.reason.trim().slice(0, 300) : null;
      billing = await setPlatformSuspension(pool, agencyId, patch.status === "suspended", { by: c.uid, reason }, now());
      await syncAgencyLocks(pool, agencyId);
    }
    await writeAudit(pool, {
      agencyId, actor: c, action: patch.status ? `agency.${patch.status === "suspended" ? "suspended" : "reactivated"}` : "agency.updated", targetType: "agency", targetId: agencyId,
      summary: [patch.name ? `Renamed agency to "${patch.name}"` : null, patch.status ? `Agency status set to ${patch.status}${patch.status === "suspended" ? " (billing paused)" : " (billing restarted now)"}` : null].filter(Boolean).join("; ") || "Updated agency",
      request: requestInfo(req),
    });
    return done({ success: true, id: agencyId, ...patch, ...(billing ? { billing: { changed: true, status: patch.status === "suspended" ? "suspended" : "active" } } : {}) });
  }

  async function deleteAgency(req, data = {}) {
    const c = await requirePlatformAdmin(pool, req);
    const agencyId = requireString(data.agencyId, "agencyId");
    const out = await tx(c, async (db) => {
      if ((await db.query("SELECT 1 FROM sub_accounts WHERE agency_id = $1 LIMIT 1", [agencyId])).rowCount) throw fail("failed-precondition", "This agency still has sub-accounts. Delete or reassign them first.");
      const before = await tenancy.getAgencyDoc(db, agencyId);
      // Billing (manual provider, DECISIONS.md #10): the subscription is cancelled and open invoices voided.
      const acc = await db.query("SELECT id FROM billing_accounts WHERE id = $1 FOR UPDATE", [`agency_${agencyId}`]);
      let voided = 0;
      if (acc.rowCount) {
        await db.query("UPDATE billing_accounts SET status = 'canceled', doc = doc || jsonb_build_object('canceled_at', $2::bigint, 'cancel_reason', 'agency_deleted') WHERE id = $1", [`agency_${agencyId}`, now()]);
        voided = (await db.query("UPDATE billing_invoices SET status = 'void', updated_at = now() WHERE account_key = $1 AND status IN ('open', 'pending', 'requires_action')", [`agency_${agencyId}`])).rowCount;
      }
      await db.query("DELETE FROM agencies WHERE id = $1", [agencyId]);
      await db.query("DELETE FROM tenant_locks WHERE id = $1", [`agency_${agencyId}`]);
      await writeAudit(db, { agencyId, actor: c, action: "agency.deleted", targetType: "agency", targetId: agencyId, summary: `Platform admin deleted agency "${before?.name || agencyId}"${acc.rowCount ? "; subscription cancelled" : ""}`, metadata: { subscription_cancelled: Boolean(acc.rowCount), invoices_voided: voided } });
      return { success: true, id: agencyId, billing: { closed: Boolean(acc.rowCount), invoices_voided: voided } };
    });
    return done(out);
  }

  /** Agency settings the owner may write (firestore.rules Agency update): everything but status / billing / referral. */
  async function saveAgencySettings(req, agencyId, raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw fail("invalid-argument", "The agency settings must be an object.");
    if (Buffer.byteLength(JSON.stringify(raw)) > MAX_DOC_BYTES) throw fail("invalid-argument", "The agency settings are too large.");
    const c = await requireAgencyOwner(pool, req, agencyId);
    const current = await tenancy.getAgencyDoc(pool, agencyId);
    if (!current) throw fail("not-found", "Agency not found.");
    let expanded;
    try {
      expanded = expandPatch(current, raw); // dotted map paths / __remove, as the browser gives Firestore
    } catch (err) {
      if (err instanceof PatchError) throw fail("invalid-argument", err.message);
      throw err;
    }
    const patch = { ...expanded.top };
    for (const k of expanded.removed) patch[k] = null; // for the field checks below
    const isPA = isPlatformAdmin(c.profile);
    const forbidden = Object.keys(patch).filter((k) => AGENCY_SERVER_FIELDS.includes(k));
    if (forbidden.length && !isPA) throw fail("permission-denied", `These agency fields are managed by the platform: ${forbidden.join(", ")}.`);
    if (patch.status !== undefined) throw fail("invalid-argument", "Use updateAgency to suspend or reactivate an agency.");
    const t = nowIso(now());
    const out = await tx(c, async (db) => {
      const before = await tenancy.getAgencyDoc(db, agencyId);
      if (!before) throw fail("not-found", "Agency not found.");
      const next = await mutateAgency(db, agencyId, (a) => ({ ...applyExpanded(a, expandPatch(a, raw)), updated_at: t }));
      const changed = changedKeys(before, expandPatch(before, raw));
      if (changed.length) await writeAudit(db, { agencyId, actor: c, action: "agency.updated", targetType: "agency", targetId: agencyId, documentName: before.name || null,
        summary: `Updated agency settings (${changed.slice(0, 8).join(", ")})`, changes: changed.slice(0, 40).map((k) => ({ field: k, before: before[k] ?? null, after: patch[k] ?? null })), request: requestInfo(req) });
      return next;
    });
    if (out.billing_locked !== undefined || out.status !== undefined) await syncAgencyLocks(pool, agencyId);
    return done({ agency: out });
  }

  /* ---- platform settings ----------------------------------------------------------------------------------- */

  const LEGACY_KEYS = ["twilioAccountSid", "twilioAuthToken", "defaultSmsSender", "platformName", "supportEmail"];

  async function getPlatformSettings(req) {
    await requirePlatformAdmin(pool, req);
    return { settings: (await tenancy.getPlatformSetting(pool, "platform_config")) || {} };
  }

  /** Platform Settings save (usePlatformConfig.save): merged, legacy keys removed, updated_by stamped. */
  async function savePlatformSettings(req, raw) {
    const patch = cleanPatch(raw, "platform settings");
    const c = await requirePlatformAdmin(pool, req);
    const t = nowIso(now());
    const out = await tx(c, async (db) => {
      const before = (await tenancy.getPlatformSetting(db, "platform_config")) || {};
      const { id: _i, updated_at: _u, updated_by: _b, ...rest } = before;
      const next = { ...rest, ...patch };
      for (const k of LEGACY_KEYS) delete next[k];
      if (next.legal) next.legal = platformRules.normalizeLegal(next.legal);
      await tenancy.upsertPlatformSetting(db, "platform_config", { ...next, updated_at: t, updated_by: c.uid });
      const changed = Object.keys(patch).filter((k) => JSON.stringify(patch[k]) !== JSON.stringify(before[k]));
      await writeAudit(db, { agencyId: "platform", actor: c, action: "platform.settings_updated", targetType: "system_settings", targetId: "platform_config", documentName: "Platform settings",
        summary: `Updated platform settings (${changed.join(", ") || "no changes"})`, changes: changed.map((k) => ({ field: k, before: before[k] ?? null, after: patch[k] ?? null })), request: requestInfo(req) });
      return { ...next, updated_at: t, updated_by: c.uid };
    });
    return done({ settings: out });
  }

  async function getPlatformStatus() {
    const cfg = platformRules.normalizeConfig(await tenancy.getPlatformSetting(pool, "platform_config"));
    return { maintenanceMode: cfg.maintenanceMode, maintenanceMessage: cfg.maintenanceMode ? cfg.maintenanceMessage : "", allowSelfRegistration: cfg.allowSelfRegistration, legal: cfg.legal };
  }

  /* ---- main e-mail / phone (subAccountContact) -------------------------------------------------------------- */

  function currentContact(sub) {
    const email = lowerTrim(sub?.email || sub?.owner_email);
    const phone = String(sub?.phone || "").trim();
    return { email: EMAIL_RE.test(email) ? email : "", phone: /\d{6,}/.test(phone.replace(/\D/g, "")) ? phone : "" };
  }
  function e164(raw, sub) {
    const cc = String(sub?.phone_country_code || sub?.country_code || "").replace(/\D/g, "") || (String(sub?.country || "").toUpperCase() === "US" ? "1" : "91");
    const n = normalizePhoneNumber(String(raw || ""), cc);
    return /^\+[1-9]\d{7,14}$/.test(n || "") ? n : null;
  }
  const canOverride = (c, sub) => isPlatformAdmin(c.profile) || isAgencyOwnerOf(c.profile, sub);
  const parseChannel = (raw) => {
    const ch = String(raw || "");
    if (!["email", "sms"].includes(ch)) throw fail("invalid-argument", "Choose email or text message.");
    return ch;
  };
  async function contactCaller(req, data) {
    const accountId = String(data.accountId || "");
    if (!accountId || accountId.startsWith("agency_default")) throw fail("invalid-argument", "Open the sub-account first.");
    const c = await requireSubAccountAdmin(pool, req, accountId);
    if (!c.subAccount) throw fail("not-found", "Sub-account not found.");
    return { c, accountId, sub: c.subAccount };
  }
  const codeKey = (accountId, uid, channel) => `sa_contact|${accountId}|${uid}|${channel}`;

  async function issueCode(key, purpose) {
    const code = String(randomInt(0, 1000000)).padStart(6, "0");
    const t = now();
    const { rows } = await pool.query("SELECT locked_until FROM verification_codes WHERE key = $1", [key]);
    const locked = rows[0]?.locked_until ? new Date(rows[0].locked_until).getTime() : 0;
    if (locked > t) throw fail("resource-exhausted", `Too many wrong codes. Try again in ${Math.ceil((locked - t) / 60000)} minutes.`);
    await pool.query(
      `INSERT INTO verification_codes (key, purpose, code_hash, tries, locked_until, expires_at) VALUES ($1, $2, $3, 0, NULL, $4)
       ON CONFLICT (key) DO UPDATE SET code_hash = EXCLUDED.code_hash, tries = 0, locked_until = NULL, expires_at = EXCLUDED.expires_at, created_at = now()`,
      [key, purpose, sha(`${key}|${code}`), new Date(t + CODE_TTL_MS)],
    );
    return code;
  }

  /** One use; MAX_TRIES wrong codes lock the key for LOCK_MS. */
  async function redeemCode(key, code) {
    return withTx(pool, null, async (db) => {
      const { rows } = await db.query("SELECT * FROM verification_codes WHERE key = $1 FOR UPDATE", [key]);
      const r = rows[0];
      const t = now();
      if (!r || !r.code_hash) return false;
      if (r.locked_until && new Date(r.locked_until).getTime() > t) throw fail("resource-exhausted", `Too many wrong codes. Try again in ${Math.ceil((new Date(r.locked_until).getTime() - t) / 60000)} minutes.`);
      const want = Buffer.from(r.code_hash, "hex");
      const got = Buffer.from(sha(`${key}|${code}`), "hex");
      const ok = new Date(r.expires_at).getTime() > t && want.length === got.length && timingSafeEqual(want, got);
      if (ok) { await db.query("DELETE FROM verification_codes WHERE key = $1", [key]); return true; }
      const tries = r.tries + 1;
      await db.query("UPDATE verification_codes SET tries = $2, locked_until = $3 WHERE key = $1", [key, tries, tries >= MAX_TRIES ? new Date(t + LOCK_MS) : null]);
      return false;
    });
  }

  async function contactOptions(req, data) {
    const { c, sub } = await contactCaller(req, data);
    const { email, phone } = currentContact(sub);
    return { email: email ? maskEmail(email) : null, phone: maskPhone(phone), channels: { email: Boolean(email), sms: Boolean(phone && sms) }, canOverride: canOverride(c, sub) };
  }

  async function contactStart(req, data) {
    const { c, accountId, sub } = await contactCaller(req, data);
    const channel = parseChannel(data.channel);
    const { email, phone } = currentContact(sub);
    const to = channel === "email" ? email : phone;
    if (!to) {
      throw fail("failed-precondition", channel === "email" ? "This sub-account has no main email to send a code to. Use the phone, or ask your agency to change it."
        : "This sub-account has no main phone to text a code to. Use the email, or ask your agency to change it.", { reason: "channel_missing" });
    }
    await sendLimit(`${accountId}|${c.uid}|${channel}`);
    const code = await issueCode(codeKey(accountId, c.uid, channel), `sa_contact_${channel}`);
    if (channel === "email") {
      const r = await sendMail(accountId, to, {
        subject: `Your code to change the main contact of ${subName(sub)}`, heading: "Confirm the change",
        intro: `Someone with admin access is changing the main email or phone of ${subName(sub)}. Enter this code to confirm. It works once and expires in ${CODE_TTL_MS / 60000} minutes.`,
        code, footer: "If you did not ask for this, do not share the code: nothing changes without it. Tell your agency.",
      }, "security_code", subName(sub));
      if (!r.sent) throw fail("unavailable", `The code could not be emailed: ${r.error || "the email service refused it"}. Use the phone instead.`, { reason: "email_failed" });
    } else {
      const number = e164(to, sub);
      if (!number) throw fail("failed-precondition", "The main phone isn't a valid number, so no code can be texted. Use the email instead.", { reason: "channel_missing" });
      if (!sms) throw fail("unavailable", "Text messages are not set up on this server. Use the email instead.", { reason: "sms_failed" });
      try {
        await sms({ accountId, to: number, message: `${code} is your code to confirm a change of the main contact of ${subName(sub)}. It expires in ${CODE_TTL_MS / 60000} minutes.` });
      } catch (err) {
        throw fail("unavailable", `The code could not be texted: ${err?.message || "the SMS service refused it"}. Use the email instead.`, { reason: "sms_failed" });
      }
    }
    return { ok: true, channel, sentTo: channel === "email" ? maskEmail(to) : maskPhone(to), expiresInSeconds: CODE_TTL_MS / 1000, resendInSeconds: SEND_COOLDOWN_MS / 1000 };
  }

  async function contactVerify(req, data) {
    const { c, accountId } = await contactCaller(req, data);
    const channel = parseChannel(data.channel);
    const code = String(data.code ?? "").replace(/\D/g, "");
    if (code.length !== 6) throw fail("invalid-argument", "Enter the 6-digit code.");
    const ok = await redeemCode(codeKey(accountId, c.uid, channel), code);
    if (!ok) throw fail("invalid-argument", "That code is not right or has expired. Check the newest message, or ask for a new code.");
    const token = randomBytes(32).toString("base64url");
    await pool.query("INSERT INTO verification_codes (key, purpose, code_hash, data, expires_at) VALUES ($1, 'sa_contact_token', $2, $3, $4)",
      [`sa_contact_token|${sha(token)}`, sha(token), JSON.stringify({ accountId, uid: c.uid, channel }), new Date(now() + TOKEN_TTL_MS)]);
    return { ok: true, changeToken: token, expiresInSeconds: TOKEN_TTL_MS / 1000 };
  }

  async function takeToken(db, token, accountId, uid) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const { rows } = await db.query("DELETE FROM verification_codes WHERE key = $1 RETURNING data, expires_at", [`sa_contact_token|${sha(token)}`]);
    const r = rows[0];
    return r && r.data.accountId === accountId && r.data.uid === uid && new Date(r.expires_at).getTime() > now() ? r.data : null;
  }

  async function contactComplete(req, data) {
    const { c, accountId, sub } = await contactCaller(req, data);
    const wantsEmail = data.email !== undefined && data.email !== null && data.email !== "";
    const wantsPhone = data.phone !== undefined && data.phone !== null && data.phone !== "";
    if (wantsEmail === wantsPhone) throw fail("invalid-argument", "Change either the email or the phone.");
    const current = currentContact(sub);
    const who = c.profile?.full_name || c.profile?.display_name || c.profile?.email || "An admin";
    const t = nowIso(now());
    const notices = [];
    const result = await tx(c, async (db) => {
      let how;
      if (data.override) {
        if (!canOverride(c, sub)) throw fail("permission-denied", "Only the agency or a platform admin can change it without a code.");
        const reason = String(data.override?.reason || "").trim();
        if (reason.length < 5) throw fail("invalid-argument", "Say why the change is made without a code (at least a few words).");
        how = { override: true, reason: reason.slice(0, 300) };
      } else {
        const tok = await takeToken(db, data.changeToken, accountId, c.uid);
        if (!tok) throw fail("failed-precondition", "The confirmation expired. Ask for a new code.", { reason: "token_invalid" });
        how = { override: false, channel: tok.channel };
      }
      const out = { email: current.email || null, phone: current.phone || null, owner: null };
      if (wantsEmail) {
        const email = lowerTrim(data.email);
        if (!EMAIL_RE.test(email)) throw fail("invalid-argument", "That email address doesn't look valid.");
        if (email === current.email) throw fail("invalid-argument", "That is already the main email.");
        const oldUid = sub.owner_uid || null;
        await db.query("UPDATE sub_accounts SET email = $2, owner_email = $2, updated_at = now() WHERE id = $1", [accountId, email]);
        const owner = await team.provisionOwner(db, accountId, email, { callerProfile: c.profile, agencyId: sub.agency_id || null });
        // The previous owner keeps the sub-account as staff.
        let demoted = false;
        if (oldUid && oldUid !== owner.uid) {
          await mutateUser(db, oldUid, (u) => {
            if (!u || u.role === "platform_admin" || u.role === "agency_owner") return null;
            demoted = true;
            return { ...u, subaccount_access: { ...(u.subaccount_access || {}), [accountId]: { ...(u.subaccount_access?.[accountId] || {}), role: "staff", demoted_at: t, demoted_reason: "main_email_changed" } },
              assigned_subaccounts: [...new Set([...assignedOf(u), accountId])], updated_at: t };
          });
        }
        out.email = email;
        out.owner = { uid: owner.uid || null, isNew: Boolean(owner.isNew), previousOwnerKeptAsStaff: demoted, ...(owner.pendingSignIn ? { pendingSignIn: true } : {}) };
        if (current.email) notices.push([current.email, { heading: "The main email was changed", intro: `${who} changed the main email of ${subName(sub)}. The new address now owns the sub-account; you keep access as staff.`,
          rows: [["New main email", maskEmail(email)], ["Confirmed by", how.override ? "Agency override" : how.channel === "email" ? "Code to this address" : "Code to the main phone"]] }]);
        notices.push([email, owner.isNew || owner.pendingSignIn
          ? { heading: "You are now the admin", intro: `${who} made this address the main email of ${subName(sub)}. Create your login with this email address (or sign in with Google using it) to open it.`, cta: { label: "Create your login", url: `${String(appUrl).replace(/\/+$/, "")}/login?signup=1` } }
          : { heading: "You are now the admin", intro: `${who} made this address the main email of ${subName(sub)}, so you are now its admin.`, rows: [["Sub-account", subName(sub)]] }]);
      } else {
        const phone = e164(data.phone, sub);
        if (!phone) throw fail("invalid-argument", "That phone number doesn't look valid. Include the country code.");
        if (current.phone && e164(current.phone, sub) === phone) throw fail("invalid-argument", "That is already the main phone.");
        await db.query("UPDATE sub_accounts SET phone = $2, updated_at = now() WHERE id = $1", [accountId, phone]);
        out.phone = phone;
        if (current.email) notices.push([current.email, { heading: "The main phone was changed", intro: `${who} changed the main phone of ${subName(sub)}.`,
          rows: [["New main phone", maskPhone(phone)], ["Confirmed by", how.override ? "Agency override" : how.channel === "email" ? "Code to the main email" : "Code to the previous phone"]] }]);
      }
      await writeAudit(db, {
        agencyId: sub.agency_id || c.profile?.agency_id || null, subAccountId: accountId, actor: c, action: wantsEmail ? "subaccount.main_email_changed" : "subaccount.main_phone_changed",
        targetType: "sub_account", targetId: accountId,
        summary: wantsEmail ? `Changed the main email (owner) from ${current.email ? maskEmail(current.email) : "none"} to ${maskEmail(out.email)}${how.override ? " without a code (agency override)" : ""}`
          : `Changed the main phone from ${maskPhone(current.phone) || "none"} to ${maskPhone(out.phone)}${how.override ? " without a code (agency override)" : ""}`,
        metadata: { confirmed_by: how.override ? "override" : how.channel, ...(how.override ? { reason: how.reason } : {}) }, request: requestInfo(req),
      });
      return out;
    });
    for (const [to, spec] of notices) await sendMail(accountId, to, { subject: `${subName(sub)}: ${spec.heading.toLowerCase()}`, footer: "If you did not expect this, contact your agency right away.", ...spec }, "security_notice", subName(sub));
    return done({ ok: true, ...result });
  }

  async function subAccountContact(req, data = {}) {
    const fn = { options: contactOptions, start: contactStart, verify: contactVerify, complete: contactComplete }[String(data.action || "")];
    if (!fn) throw fail("invalid-argument", "Unknown action.");
    return fn(req, data);
  }

  /* ---- custom values + the tag list --------------------------------------------------------------------- */

  const valueDoc = (r) => ({ ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id, name: r.name, key: r.key, value: r.value, folder: r.folder,
    created_at: new Date(r.created_at).toISOString(), updated_at: new Date(r.updated_at).toISOString() });
  const valueKey = (name) => String(name || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80);

  /** The customSchema "values" check: Contacts create / edit permission and the Account Tools box not unticked. */
  async function valuesCaller(req, accountId, write) {
    const c = await requireAccountAccess(pool, req, accountId);
    if (!write || isAdminOf(c.profile, c.uid, accountId, c.subAccount)) return c;
    const scoped = c.profile?.subaccount_access?.[accountId];
    if ((scoped?.role || c.profile?.role) === "viewer") throw fail("permission-denied", "Viewers have read-only access.");
    const perms = (scoped?.permissions || c.profile?.permissions || {});
    if (perms.contacts?.edit === false || perms.contacts?.edit_contacts === false || perms.account_tools?.custom_fields === false) {
      throw fail("permission-denied", "You don't have permission to manage custom fields and custom values in this sub-account. Ask an admin to change your role.");
    }
    return c;
  }

  async function listCustomValues(req, accountId) {
    await valuesCaller(req, accountId, false);
    const { rows } = await pool.query("SELECT * FROM custom_values WHERE sub_account_id = $1 ORDER BY lower(name), id", [accountId]);
    return { values: rows.map(valueDoc) };
  }

  async function saveCustomValue(req, accountId, id, body = {}) {
    const c = await valuesCaller(req, accountId, true);
    const name = body.name !== undefined ? String(body.name || "").trim().slice(0, 200) : undefined;
    if (!id && !name) throw fail("invalid-argument", "A custom value needs a name.");
    const value = body.value !== undefined ? String(body.value ?? "").slice(0, 20000) : undefined;
    const folder = body.folder !== undefined ? (body.folder ? String(body.folder).slice(0, 200) : null) : undefined;
    return tx(c, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`custom_values:${accountId}`]);
      const before = id ? (await db.query("SELECT * FROM custom_values WHERE id = $1 AND sub_account_id = $2 FOR UPDATE", [id, accountId])).rows[0] : null;
      if (id && !before) throw fail("not-found", "Custom value not found.");
      const nextName = name ?? before.name;
      const dup = (await db.query("SELECT id, name, folder FROM custom_values WHERE sub_account_id = $1 AND lower(name) = lower($2) AND id <> coalesce($3, '')", [accountId, nextName, id || null])).rows[0];
      if (dup) throw fail("already-exists", `A custom value called "${dup.name}" already exists.`, { existing: { id: dup.id, name: dup.name, folder: dup.folder } });
      const rowId = id || newId();
      const { rows } = await db.query(
        `INSERT INTO custom_values (id, sub_account_id, agency_id, name, key, value, folder) VALUES ($1, $2, $3, $4, $5, coalesce($6, ''), $7)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, key = EXCLUDED.key, value = coalesce($6, custom_values.value), folder = $8, updated_at = now() RETURNING *`,
        [rowId, accountId, c.subAccount?.agency_id || null, nextName, before?.key && name === undefined ? before.key : valueKey(nextName), value ?? null, folder ?? before?.folder ?? null, folder !== undefined ? folder : before?.folder ?? null],
      );
      const doc = valueDoc(rows[0]);
      const secret = /secret|password|token|key/i.test(`${doc.name} ${doc.key}`);
      await writeAudit(db, { agencyId: doc.agency_id, subAccountId: accountId, actor: c, action: before ? "custom_value.updated" : "custom_value.created", module: "custom_values",
        targetType: "CustomValue", documentId: doc.id, documentName: doc.name, summary: `${before ? "Updated" : "Created"} custom value ${doc.name}`,
        changes: [...(name !== undefined && name !== before?.name ? [{ field: "name", before: before?.name ?? null, after: doc.name }] : []),
          ...(value !== undefined && value !== before?.value ? [{ field: "value", before: secret ? "[hidden]" : before?.value ?? null, after: secret ? "[hidden]" : doc.value }] : [])] });
      return { record: doc };
    });
  }

  async function deleteCustomValue(req, accountId, id) {
    const c = await valuesCaller(req, accountId, true);
    return tx(c, async (db) => {
      const { rows } = await db.query("DELETE FROM custom_values WHERE id = $1 AND sub_account_id = $2 RETURNING *", [id, accountId]);
      if (!rows[0]) throw fail("not-found", "Custom value not found.");
      await writeAudit(db, { agencyId: rows[0].agency_id, subAccountId: accountId, actor: c, action: "custom_value.deleted", module: "custom_values", targetType: "CustomValue", documentId: id, documentName: rows[0].name, summary: `Deleted custom value ${rows[0].name}` });
      return { ok: true, id };
    });
  }

  /** Settings > Tags: add a tag to the list / change its colour / drop it from the list (contacts keep it). */
  async function saveTag(req, accountId, body = {}) {
    const c = await requireAccountAccess(pool, req, accountId);
    if ((c.profile?.subaccount_access?.[accountId]?.role || c.profile?.role) === "viewer" && !isAdminOf(c.profile, c.uid, accountId, c.subAccount)) throw fail("permission-denied", "Viewers have read-only access.");
    const [name] = cleanTags([body.name]);
    if (!name) throw fail("invalid-argument", "A tag needs a name.");
    const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color || "")) ? body.color : null;
    return tx(c, async (db) => {
      const { rows } = await db.query(
        `INSERT INTO account_tags (sub_account_id, tag_key, name, color) VALUES ($1, $2, $3, coalesce($4, '#64748B'))
         ON CONFLICT (sub_account_id, tag_key) DO UPDATE SET color = coalesce($4, account_tags.color) RETURNING name, color, (xmax = 0) AS created`,
        [accountId, tagKey(name), name, color],
      );
      // The audit entry comes from the account_tags outbox row (992_audit_sources.sql), like every other tag-list change.
      return { tag: { name: rows[0].name, color: rows[0].color } };
    });
  }

  async function removeTagFromList(req, accountId, name) {
    const c = await requireAccountAccess(pool, req, accountId);
    if (!isAdminOf(c.profile, c.uid, accountId, c.subAccount) && (c.profile?.subaccount_access?.[accountId]?.role || c.profile?.role) === "viewer") throw fail("permission-denied", "Viewers have read-only access.");
    return tx(c, async (db) => {
      const r = await db.query("DELETE FROM account_tags WHERE sub_account_id = $1 AND tag_key = $2 RETURNING name", [accountId, tagKey(name)]);
      return { ok: true, removed: r.rowCount };
    });
  }

  return {
    createSubAccount, adoptSubAccount, subAccountLifecycle, saveSubAccountSettings, listAgencies, createAgency, updateAgency, deleteAgency, saveAgencySettings,
    getPlatformSettings, savePlatformSettings, getPlatformStatus, subAccountContact, scheduleDeletion, undoDeletion, listCustomValues, saveCustomValue, deleteCustomValue, saveTag, removeTagFromList,
    currentContact,
  };
}
