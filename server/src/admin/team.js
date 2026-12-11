/**
 * Team and identity writes on the VPS: ports of the functions/src/auth.js callables, with the same inputs, answers,
 * checks and audit entries. Login stays on Firebase Authentication (DECISIONS.md #9). The VPS has NO Firebase admin
 * credential: new people are invited (the placeholder flow below: they create their own login on our sign-up page and
 * are linked by verified e-mail on their first token), suspension is enforced here (403 + sessions revoked,
 * src/auth/sessions.js). Optional, only if a service-account key ever exists (src/auth/firebaseAdmin.js, `authAdmin`):
 *
 *   - With `authAdmin.enabled`, someone new gets a real login at once (owner, team member, sub-account staff): the
 *     profile is created under their Firebase uid and the invitation e-mail (our SES mail) carries a "set your
 *     password" link (generatePasswordResetLink). This replaces the Cloud Functions owner / welcome-e-mail triggers.
 *     Suspending someone (setUserStatus) disables the login and revokes its sessions; reactivating enables it again.
 *
 * Without the credential (tests, a server not set up yet) the placeholder flow below is used:
 *
 *   - Someone new (an invite to an address nobody uses here yet) gets a PLACEHOLDER profile (`pending_<id>`) with the
 *     role and access the admin chose, and an e-mail asking them to sign up with that address. Their first sign-in
 *     (ensureUserProfile, or GET /v1/me) moves the placeholder to their Firebase uid - only with a token whose e-mail is
 *     VERIFIED (Google / Apple sign-in, or a confirmed password account), exactly like Firebase's invite placeholders.
 *     The e-mail's button is /join/<token> (joinLink): the token was sent to that mailbox and nowhere else, so whoever
 *     signs up with it, as that address, needs no second confirmation e-mail. It ends with the placeholder or after
 *     INVITE_DAYS; only its hash is kept.
 *   - Someone who already belongs to ANOTHER agency gets a one-use invitation restricted to their address (they accept
 *     it signed in with their own login), as on Firebase. The Firebase version can also pull an existing Auth account
 *     straight in when it can prove the login is theirs (Admin SDK lookups); the VPS always takes the invitation path.
 *   - A new main e-mail (owner) of a sub-account is stamped as owner_email; the person becomes owner on their first
 *     verified sign-in (the ensureUserProfile heal), unless they already have a profile in that agency.
 *
 * ensureProfile / linkOnSignIn   ensureUserProfile (first sign-in: placeholder, invite link, owner e-mail, new agency)
 * listUsers, setUserStatus (incl. scoped_role), addTeamMember
 * listSubAccountStaff, inviteSubAccountStaff, resendStaffInvite, updateSubAccountStaff, assignSubAccountStaff,
 * removeSubAccountStaff, assignSubAccountOwner (+ provisionOwner), createSubAccountInvite, getSubAccountInvite,
 * acceptSubAccountInvite, listSubAccountInvites, revokeSubAccountInvite, updateOwnProfile
 */
import { BRAND } from "../lib/brand.js";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { newId } from "../lib/ids.js";
import { withTx } from "../db/tx.js";
import * as tenancy from "../repo/tenancy.js";
import { writeAudit, requestInfo } from "./audit.js";
import { emitPlatformEvent } from "../platformEvents/emit.js";
import { revokeNow } from "../auth/sessions.js";
import { expandPatch, applyExpanded, PatchError } from "./settingsPatch.js";
import {
  fail, STAFF_ROLES, VALID_ROLES, BLOCKED_STATUSES, EMAIL_RE, isPlaceholderId, newPlaceholderId, lowerTrim, nowIso, requireString,
  assignedOf, maskEmail, normalizePhoneNumber, activeCaller, requireSubAccountAdmin, isAgencyOwnerOf, isPlatformAdmin, isAgencyOwner,
  ROLES, actorOf, mutateUser, mutateSubAccount, usersByEmail, userByPhone, sanitizeStaffProfile, normalizeStaffPermissions,
  describePermissionChanges, saveStaffSchedule, schedulesOf, scheduleToAvailability, renderMail,
} from "./people.js";

const require = createRequire(import.meta.url);

/** Platform events (src/platformEvents): who was invited, as the catalogue's invitee merge fields. */
const invitee = (email, name) => ({ name: name || "", email: email || "", label: name || email || "" });
const platformRules = require("./vendor/platform.cjs");
const systemEmails = require("./vendor/systemEmails.cjs");

/** agency/systemEmails.js buildSystemEmail on the VPS: the Agency row instead of the Firestore doc. Never throws. */
export async function buildSystemEmail(db, agencyId, kind, vars, fallback, { credential = false } = {}) {
  if (!agencyId || !systemEmails.KINDS.includes(kind)) return { ...fallback, custom: false };
  try {
    const agency = await tenancy.getAgencyDoc(db, agencyId);
    if (!agency) return { ...fallback, custom: false };
    return systemEmails.renderSystemEmail(agency, kind, vars, fallback, { credential });
  } catch (err) {
    console.warn("buildSystemEmail failed, using default:", err?.message || err);
    return { ...fallback, custom: false };
  }
}

const STAFF_ROLE_LABELS = { sub_account_admin: "Sub-Account Admin", sub_account_owner: "Sub-Account Owner", staff: "Staff Member", viewer: "Viewer (Read Only)" };
const INVITE_DAYS = 14;
const JOIN_PREFIX = "join_";
const verifiedEmailOf = (token) => (token?.email_verified === true || ["google.com", "apple.com"].includes(token?.firebase?.sign_in_provider)) && token?.email ? lowerTrim(token.email) : null;

/** The answer ensureUserProfile gives (auth._profileResponse). */
export function profileResponse(d) {
  return {
    email: d.email || null, display_name: d.display_name || null, phone_number: d.phone_number || null,
    first_name: d.first_name || null, last_name: d.last_name || null, photo_url: d.photo_url || null,
    status: d.status || "active", role: d.role || ROLES.AGENCY_OWNER, agency_id: d.agency_id || null,
    assigned_subaccounts: Array.isArray(d.assigned_subaccounts) ? d.assigned_subaccounts : [],
    subaccount_access: d.subaccount_access || {}, permissions: d.permissions || {}, must_change_password: Boolean(d.must_change_password),
  };
}

const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

export function createTeam({ pool, mail, appUrl = "", now = () => Date.now(), invalidate = () => {}, log = () => {}, authAdmin = null }) {
  const link = (path) => `${String(appUrl || "").replace(/\/+$/, "")}${path}`;
  const tx = (caller, fn) => withTx(pool, caller ? actorOf(caller) : { type: "system" }, fn);
  const platformConfig = async (db = pool) => platformRules.normalizeConfig(await tenancy.getPlatformSetting(db, "platform_config"));
  const done = (out) => { invalidate(); return out; };
  /** {{login_details}}: the sign-in block (no password: the person creates their login, or uses their own). */
  const loginDetailsSet = (email, url) => `<p><strong>Email:</strong> ${escHtml(email)}<br/><strong>Password:</strong> <a href="${escHtml(url)}">Set your password</a></p>`;
  const loginDetails = (email, isNew, url = link("/signup")) => `<p><strong>Email:</strong> ${escHtml(email)}<br/><strong>Password:</strong> ${isNew ? `<a href="${escHtml(url)}">Create your login</a> with this email address (or sign in with Google using it)` : "Use your existing password"}<br/><a href="${escHtml(link("/login"))}">Log in</a></p>`;

  /**
   * `system` { agencyId, kind, vars }: the agency's own System Emails template (Agency.system_emails, vendored
   * agency/systemEmails.js) replaces the built-in layout when it is switched on. The VPS never mails a one-time
   * credential (people create their login through Firebase Auth), so the template is used as written (credential: false).
   */
  async function sendMail(accountId, to, spec, category, brand, system = null) {
    if (!mail || !to) return { sent: false, error: "Email is not set up on this server." };
    let m = renderMail(spec, { brand });
    if (system?.agencyId) m = await buildSystemEmail(pool, system.agencyId, system.kind || "invite", system.vars || {}, m);
    try {
      await mail({ accountId, to, subject: m.subject, html: m.html, text: m.text, category });
      return { sent: true, error: null };
    } catch (err) {
      return { sent: false, error: err?.userMessage || err?.message || "The email could not be sent." };
    }
  }

  const hashToken = (token) => createHash("sha256").update(String(token)).digest("hex");

  /** The button of an invitation e-mail: a new /join link for this placeholder (the newest five keep working). */
  async function joinLink(placeholderId, by = null) {
    if (!isPlaceholderId(placeholderId)) return link("/signup");
    const token = `${JOIN_PREFIX}${randomBytes(24).toString("base64url")}`;
    const name = by?.profile?.display_name || by?.profile?.full_name || null;
    const { rowCount } = await pool.query(
      `UPDATE users SET data = data || jsonb_build_object('invite_links',
         (SELECT jsonb_agg(x) FROM (SELECT x FROM jsonb_array_elements(coalesce(data->'invite_links', '[]'::jsonb) || $2::jsonb) WITH ORDINALITY q(x, n) ORDER BY n DESC LIMIT 5) keep))
        WHERE id = $1`,
      [placeholderId, JSON.stringify([{ hash: hashToken(token), at: nowIso(now()), ...(name ? { by: name } : {}) }])],
    );
    return rowCount ? link(`/join/${token}`) : link("/signup");
  }

  /** The person a /join link belongs to -> { user, at, by, expired } (user.id is a placeholder until someone used it), or null. */
  async function personByJoinToken(db, token) {
    if (!String(token || "").startsWith(JOIN_PREFIX)) return null;
    const hash = hashToken(token);
    const { rows } = await db.query("SELECT id FROM users WHERE data->'invite_links' @> $1::jsonb LIMIT 1", [JSON.stringify([{ hash }])]);
    const user = rows[0] ? await tenancy.getUserDoc(db, rows[0].id) : null;
    const entry = user?.invite_links?.find((x) => x.hash === hash);
    if (!entry) return null;
    return { user, at: entry.at, by: entry.by || null, expired: now() - (Date.parse(entry.at) || 0) > INVITE_DAYS * 86400000 };
  }

  /** A sign-in with a /join link may take the invitation: the link is theirs, still good, and for this address. */
  function checkJoin(person, token) {
    if (!person) throw fail("not-found", "This invitation is no longer valid. Ask for a new one.");
    if (person.expired) throw fail("failed-precondition", "This invitation link has expired. Ask for a new one.");
    const email = lowerTrim(token.email);
    if (!email || email !== lowerTrim(person.user.email)) {
      throw fail("permission-denied", `This invitation is for ${maskEmail(person.user.email)}. You are signed in as ${email || "another account"}.`, { reason: "invite_email" });
    }
  }

  /** "You've been added" / "sign up with this address" e-mail of a team member (sendStaffAccessEmail). */
  function accessMail({ accountId, subAccount, email, fullName, role, kind, setPasswordUrl = null, joinUrl = link("/signup") }) {
    const subName = subAccount?.name || subAccount?.business_name || "your workspace";
    const roleName = STAFF_ROLE_LABELS[role] || role;
    const loginUrl = link("/login");
    if (kind === "new" && setPasswordUrl) {
      return sendMail(accountId, email, {
        subject: `You've been added to ${subName}`, heading: `You've been added to ${subName}`, greeting: `Hello ${fullName},`,
        intro: `Your role is ${roleName}. Your login is ${email}. Set your password to get started (or sign in with Google using this address).`,
        cta: { label: "Set your password", url: setPasswordUrl },
        after: [`The link works once. Afterwards, log in at ${loginUrl}`],
      }, "team_invite", subName, { agencyId: subAccount?.agency_id || null, kind: "invite",
        vars: { invitee_name: fullName, sub_account_name: subName, role: roleName, link: setPasswordUrl, login_details: loginDetailsSet(email, setPasswordUrl) } });
    }
    const system = { agencyId: subAccount?.agency_id || null, kind: "invite",
      vars: { invitee_name: fullName, sub_account_name: subName, role: roleName, link: kind === "new" ? joinUrl : loginUrl, login_details: loginDetails(email, kind === "new", joinUrl) } };
    if (kind === "new") {
      return sendMail(accountId, email, {
        subject: `You've been added to ${subName}`, heading: `You've been added to ${subName}`, greeting: `Hello ${fullName},`,
        intro: `Your role is ${roleName}. Choose a password for ${email} to get started, or sign in with Google using this address.`,
        cta: { label: "Create your login", url: joinUrl },
        after: [`The link works for ${INVITE_DAYS} days. Afterwards, log in at ${loginUrl}`],
      }, "team_invite", subName, system);
    }
    return sendMail(accountId, email, {
      subject: `You now have access to ${subName}`, heading: `You now have access to ${subName}`, greeting: `Hello ${fullName},`,
      intro: `Your role is ${roleName}. Log in with ${email} and your existing password.`, cta: { label: "Log in", url: loginUrl },
    }, "notification", subName, system);
  }

  /**
   * The Firebase login of someone just invited (replaces the Cloud Functions owner / welcome triggers). With
   * authAdmin: the login is created (or found by e-mail), the placeholder profile `id` moves to that uid, and a
   * "set your password" link is made for a NEW login. -> { uid, created, setPasswordUrl } (uid = id without authAdmin,
   * or when the move is not possible: that login already has a profile - then the placeholder waits for their sign-in).
   */
  async function provisionLogin(id, { email, fullName = null, phone = null } = {}) {
    const none = { uid: id, created: false, setPasswordUrl: null };
    if (!authAdmin?.enabled || !email || !isPlaceholderId(id)) return none;
    let login;
    try {
      login = await authAdmin.ensureUser({ email, displayName: fullName || null, phoneNumber: phone && /^\+[1-9]\d{6,14}$/.test(phone) ? phone : null });
    } catch (err) {
      log(`[team] login for ${maskEmail(email)} not created: ${err?.message || err}`);
      return none;
    }
    const moved = await withTx(pool, { type: "system", source: "auth_admin" }, async (db) => {
      const ph = await tenancy.getUserDoc(db, id);
      if (!ph) return false;
      if (await tenancy.getUserDoc(db, login.uid)) return false;
      await claimPlaceholder(db, login.uid, { name: fullName || ph.display_name || null }, { ...ph, id }, email, phone);
      await db.query(
        `UPDATE calendar_schedules SET user_id = $2, id = sub_account_id || '_' || $2, doc = doc || jsonb_build_object('staff_id', $2::text), updated_at = now()
          WHERE user_id = $1`, [id, login.uid]);
      return true;
    }).catch((err) => { log(`[team] placeholder ${id} not moved: ${err?.message || err}`); return false; });
    if (!moved) return none;
    let setPasswordUrl = null;
    if (login.created || !login.login?.lastSignInTime) {
      try { setPasswordUrl = await authAdmin.passwordSetLink(email, link("/login")); } catch (err) { log(`[team] set-password link for ${maskEmail(email)}: ${err?.message || err}`); }
    }
    return { uid: login.uid, created: login.created, setPasswordUrl };
  }

  /* ---- first sign-in -------------------------------------------------------------------------------------- */

  /** Moves a placeholder profile to the signed-in uid (the invite placeholder branch of ensureUserProfile). */
  async function claimPlaceholder(db, uid, token, placeholder, email, phone) {
    const t = nowIso(now());
    const cleanPhone = phone ? normalizePhoneNumber(phone) || phone : placeholder.phone_number || placeholder.phone || null;
    const { id: oldId, ...rest } = placeholder;
    const data = {
      ...rest,
      email: email || rest.email || null,
      display_name: token.name || rest.display_name || null,
      photo_url: token.picture || rest.photo_url || null,
      phone_number: cleanPhone, phone: cleanPhone,
      status: BLOCKED_STATUSES.includes(rest.status) ? rest.status : "active",
      role: rest.role || ROLES.STAFF,
      agency_id: rest.agency_id || null,
      assigned_subaccounts: assignedOf(rest),
      permissions: rest.permissions || {},
      onboarding_completed: true,
      must_change_password: false,
      claimed_from: oldId,
      updated_at: t,
    };
    delete data.placeholder;
    delete data.pending_signup;
    await tenancy.upsertUserDoc(db, uid, data);
    await db.query("DELETE FROM users WHERE id = $1", [oldId]);
    // Sub-accounts this placeholder owns now name the real uid.
    await db.query("UPDATE sub_accounts SET owner_uid = $2 WHERE owner_uid = $1", [oldId, uid]);
    const firstSub = assignedOf(data)[0] || null;
    await emitPlatformEvent(db, "account.invitation_accepted", { scope: firstSub ? "sub_account" : "agency", invitee: invitee(data.email, data.display_name || data.full_name), role: data.role,
      role_label: STAFF_ROLE_LABELS[data.role] || data.role, via: "email" }, { agencyId: data.agency_id, subAccountId: firstSub, userId: uid, dedupeKey: `account.invitation_accepted:${oldId}` });
    return data;
  }

  /**
   * The linking part of ensureUserProfile for someone without a profile, using only the VERIFIED token e-mail (or the
   * phone of a phone sign-in): a placeholder profile, then a sub-account whose owner_email is theirs. -> profile | null
   * (never creates an agency). Runs in `db` (a transaction).
   */
  async function linkOnSignIn(db, req) {
    const token = req.token || {};
    const email = verifiedEmailOf(token);
    const phone = token.phone_number || null;
    const t = nowIso(now());
    if (email) {
      const matches = await usersByEmail(db, email);
      const owned = matches.find((u) => u.id !== req.uid && !isPlaceholderId(u.id));
      const placeholder = matches.find((u) => isPlaceholderId(u.id));
      if (placeholder) return claimPlaceholder(db, req.uid, token, placeholder, email, phone);
      if (owned) throw fail("failed-precondition", "This email address already belongs to another login. Sign in the way you signed in before, or ask your administrator to add this login.", { reason: "identity_in_use" });
    }
    if (phone) {
      const m = await userByPhone(db, phone);
      if (m && isPlaceholderId(m.id)) return claimPlaceholder(db, req.uid, token, m, email, phone);
      if (m && m.id !== req.uid) throw fail("failed-precondition", "This phone number already belongs to another login. Sign in the way you signed in before, or ask your administrator to add this login.", { reason: "identity_in_use" });
    }
    if (email) {
      const { rows } = await db.query("SELECT id FROM sub_accounts WHERE owner_email = $1::citext AND owner_uid IS NULL ORDER BY created_at NULLS LAST, id LIMIT 5", [email]);
      if (rows[0]) {
        const sub = await tenancy.getSubAccountDoc(db, rows[0].id);
        const data = {
          email, display_name: token.name || email.split("@")[0], photo_url: token.picture || null,
          phone_number: phone || sub.phone || null, phone: phone || sub.phone || null, status: "active", role: ROLES.SUB_ACCOUNT_ADMIN,
          agency_id: sub.agency_id || null, assigned_subaccounts: [sub.id],
          subaccount_access: { [sub.id]: { role: ROLES.SUB_ACCOUNT_ADMIN, assigned_at: t } }, permissions: {}, onboarding_completed: true, created_at: t, updated_at: t,
        };
        await tenancy.upsertUserDoc(db, req.uid, data);
        await db.query("UPDATE sub_accounts SET owner_uid = $2, owner_email = $3, updated_at = now() WHERE id = $1", [sub.id, req.uid, email]);
        return data;
      }
    }
    return null;
  }

  /** ensureUserProfile({ inviteToken?, ref? }). */
  async function ensureProfile(req, data = {}) {
    const token = req.token || {};
    if ((Array.isArray(token.member_of) && token.member_of.length) || token.portal_login === true) {
      const existing = await tenancy.getUserDoc(pool, req.uid);
      if (!existing) return { member: true };
    }
    if (token.chat_session || String(req.uid || "").startsWith("chat_")) throw fail("permission-denied", "This sign-in is for website chat only.");
    const config = await platformConfig();
    const enforce = (opts) => {
      const d = platformRules.platformAccessDecision(config, opts);
      if (!d.allowed) throw fail(d.code, d.message);
    };
    const t = nowIso(now());
    const out = await withTx(pool, { type: "user", id: req.uid, source: "web" }, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`ensure_profile:${req.uid}`]);
      const existing = await tenancy.getUserDoc(db, req.uid);
      enforce({ profile: existing });
      if (!existing) {
        const linked = await linkOnSignIn(db, req);
        if (linked) return { profile: linked };
        // A brand-new person from an invite link joins the inviting agency (the accept call adds the sub-account).
        const inviteToken = typeof data.inviteToken === "string" ? data.inviteToken.trim() : "";
        if (inviteToken.startsWith(JOIN_PREFIX)) {
          // From an invitation e-mail: take the place kept for them. Never a new agency by mistake.
          const person = await personByJoinToken(db, inviteToken);
          checkJoin(person, token);
          if (!isPlaceholderId(person.user.id)) throw fail("failed-precondition", "This invitation was already used. Log in with the login that was made for it.", { reason: "identity_in_use" });
          return { profile: await claimPlaceholder(db, req.uid, token, person.user, lowerTrim(token.email), token.phone_number || null) };
        }
        if (inviteToken) {
          const inv = await inviteByToken(db, inviteToken);
          const email = verifiedEmailOf(token);
          if (inv && inviteUsable(inv) === null && inv.agency_id && (!inv.restrict_email || email === lowerTrim(inv.restrict_email))) {
            const joined = { email: token.email || null, display_name: token.name || null, photo_url: token.picture || null, status: "active", role: ROLES.STAFF,
              agency_id: inv.agency_id, assigned_subaccounts: [], permissions: {}, onboarding_completed: true, created_at: t, updated_at: t };
            await tenancy.upsertUserDoc(db, req.uid, joined);
            return { profile: joined };
          }
        }
        enforce({ profile: null, creatingAgency: true });
        const agencyId = newId();
        const displayName = token.name || token.email || "New Agency";
        const referral = await referralOf(db, data.ref, agencyId);
        await tenancy.upsertAgencyDoc(db, agencyId, {
          name: `${displayName}'s Agency`, owner_email: token.email || null, owner_uid: req.uid, status: "active",
          ...(referral ? { referred_by_agency_id: referral.agencyId, referred_by_code: referral.code } : {}), created_at: t, updated_at: t,
        });
        const profile = { email: token.email || null, display_name: token.name || null, photo_url: token.picture || null, status: "active", role: ROLES.AGENCY_OWNER,
          agency_id: agencyId, assigned_subaccounts: [], permissions: {}, onboarding_completed: false, created_at: t, updated_at: t };
        await tenancy.upsertUserDoc(db, req.uid, profile);
        await writeAudit(db, { agencyId, actor: { uid: req.uid, profile, email: token.email }, action: "agency.created", targetType: "agency", targetId: agencyId, summary: `Signed up and created agency "${displayName}'s Agency"` });
        return { profile };
      }

      const isStaffRole = [ROLES.STAFF, ROLES.VIEWER, ROLES.SUB_ACCOUNT_ADMIN].includes(existing.role);
      const blocked = BLOCKED_STATUSES.includes(existing.status);
      if (!blocked && !existing.agency_id && existing.role !== ROLES.PLATFORM_ADMIN && !isStaffRole && !assignedOf(existing).length) {
        enforce({ profile: existing, creatingAgency: true });
        const agencyId = newId();
        const displayName = token.name || existing.display_name || token.email || existing.email || "New Agency";
        await tenancy.upsertAgencyDoc(db, agencyId, { name: `${displayName}'s Agency`, owner_email: token.email || existing.email || null, owner_uid: req.uid, status: "active", created_at: t, updated_at: t });
        const next = await mutateUser(db, req.uid, (u) => ({ ...u, email: token.email || u.email || null, status: "active",
          role: u.role && u.role !== ROLES.AGENCY_OWNER ? u.role : ROLES.AGENCY_OWNER, agency_id: agencyId, updated_at: t }));
        return { profile: next };
      }

      // Return visit: safe display fields, a confirmed change of sign-in address, owned sub-accounts healed in.
      const emailVerified = token.email_verified === true;
      const next = await mutateUser(db, req.uid, async (u) => {
        let changed = false;
        if (token.email && emailVerified && !u.email) { u.email = lowerTrim(token.email); changed = true; }
        if (u.pending_email && emailVerified && lowerTrim(u.pending_email) === lowerTrim(token.email) && lowerTrim(u.email) !== lowerTrim(token.email)) {
          u.email = lowerTrim(token.email); u.pending_email = null; changed = true;
        }
        if (token.name && !u.display_name) { u.display_name = token.name; changed = true; }
        if (token.picture && !u.photo_url) { u.photo_url = token.picture; changed = true; }
        const owned = new Set(assignedOf(u));
        const same = (s) => !u.agency_id || u.role === ROLES.PLATFORM_ADMIN || s.agency_id === u.agency_id;
        const byUid = (await db.query("SELECT id, agency_id FROM sub_accounts WHERE owner_uid = $1", [req.uid])).rows;
        for (const s of byUid) if (same(s)) owned.add(s.id);
        const email = verifiedEmailOf(token);
        if (email) {
          const byEmail = (await db.query("SELECT id, agency_id FROM sub_accounts WHERE owner_email = $1::citext AND owner_uid IS NULL", [email])).rows;
          for (const s of byEmail) {
            if (!same(s)) continue;
            owned.add(s.id);
            await db.query("UPDATE sub_accounts SET owner_uid = $2 WHERE id = $1 AND owner_uid IS NULL", [s.id, req.uid]);
          }
        }
        const cur = assignedOf(u);
        if (owned.size > cur.length || ![...owned].every((id) => cur.includes(id))) { u.assigned_subaccounts = [...owned]; changed = true; }
        if (!changed) return null;
        u.updated_at = t;
        return u;
      });
      // A self-heal: an agency owner whose agency row is missing gets it created under the same id.
      if (next.agency_id && next.role === ROLES.AGENCY_OWNER && !(await tenancy.getAgencyDoc(db, next.agency_id))) {
        await tenancy.upsertAgencyDoc(db, next.agency_id, { name: `${next.display_name || token.name || next.email || "My"}'s Agency`, owner_email: next.email || token.email || null, owner_uid: req.uid, status: "active", created_at: t, updated_at: t });
      }
      if (existing.status === "active" && token.auth_time) {
        await writeAudit(db, { agencyId: next.agency_id || "platform", actor: { uid: req.uid, profile: next, email: token.email }, action: "auth.signed_in",
          targetType: "user", targetId: req.uid, summary: `Signed in${token.firebase?.sign_in_provider ? ` (${token.firebase.sign_in_provider})` : ""}`, request: requestInfo(req) },
        { id: `signin_${req.uid}_${token.auth_time}`, replace: false });
      }
      return { profile: next };
    });
    invalidate();
    return out.member ? out : profileResponse(out.profile);
  }

  async function referralOf(db, raw, excludeAgencyId) {
    if (!platformRules.isReferralCode(raw)) return null;
    const code = String(raw).trim().toUpperCase();
    const { rows } = await db.query("SELECT id, status FROM agencies WHERE referral_code = $1 LIMIT 1", [code]);
    if (!rows[0] || rows[0].id === excludeAgencyId || rows[0].status === "suspended") return null;
    return { agencyId: rows[0].id, code };
  }

  /* ---- agency team (Users page) --------------------------------------------------------------------------- */

  async function listUsers(req) {
    const c = await activeCaller(pool, req);
    if (!isPlatformAdmin(c.profile) && !isAgencyOwner(c.profile)) throw fail("permission-denied", "This action requires a platform admin or agency owner.");
    const { rows } = isPlatformAdmin(c.profile)
      ? await pool.query("SELECT id FROM users ORDER BY coalesce(created_at, updated_at) DESC NULLS LAST, id")
      : await pool.query("SELECT id FROM users WHERE agency_id = $1 ORDER BY coalesce(created_at, updated_at) DESC NULLS LAST, id", [c.profile.agency_id || "__none__"]);
    const users = [];
    for (const r of rows) {
      const d = await tenancy.getUserDoc(pool, r.id);
      // No Firebase Admin: whether the login proved its email / phone is unknown here (contact_verification null).
      users.push({ ...d, id: r.id, assigned_subaccounts: assignedOf(d), permissions: d.permissions || {}, contact_verification: null, pending_signup: isPlaceholderId(r.id) || undefined });
    }
    return { users };
  }

  async function assertSubAccountsInAgency(db, ids, agencyId) {
    if (!Array.isArray(ids) || !ids.length) return;
    if (!agencyId) throw fail("invalid-argument", "An agency is required before sub-accounts can be assigned.");
    const { rows } = await db.query("SELECT id, agency_id FROM sub_accounts WHERE id = ANY($1::text[])", [[...new Set(ids)]]);
    const by = new Map(rows.map((r) => [r.id, r.agency_id]));
    for (const id of new Set(ids)) if (by.get(id) !== agencyId) throw fail("permission-denied", `Sub-account ${id} does not belong to this agency.`);
  }

  const countActive = async (db, role, agencyId = null) => (await db.query(
    `SELECT count(*)::int AS n FROM users WHERE status = 'active' AND role = $1 ${agencyId ? "AND agency_id = $2" : ""}`, agencyId ? [role, agencyId] : [role])).rows[0].n;

  /** setUserStatus({ uid, status?, role?, agency_id?, assigned_subaccounts?, permissions?, scoped_role? }). */
  async function setUserStatus(req, data = {}) {
    const c = await activeCaller(pool, req);
    const isPA = isPlatformAdmin(c.profile);
    if (!isPA && !isAgencyOwner(c.profile)) throw fail("permission-denied", "This action requires a platform admin or agency owner.");
    const uid = requireString(data.uid, "uid");
    const { status, role, agency_id, assigned_subaccounts, permissions } = data;
    const scopedRole = data.scoped_role === true;
    if (scopedRole) {
      if (!STAFF_ROLES.includes(role)) throw fail("invalid-argument", "A per-sub-account role must be Sub-Account Admin, Staff or Viewer.");
      if (!agency_id) throw fail("invalid-argument", "Choose the agency.");
      if (!Array.isArray(assigned_subaccounts) || !assigned_subaccounts.length) throw fail("invalid-argument", "Choose at least one sub-account for this role.");
    }
    if (status !== undefined && !["pending", "active", "suspended"].includes(status)) throw fail("invalid-argument", "status must be one of: pending, active, suspended");
    if (role !== undefined && !VALID_ROLES.includes(role)) throw fail("invalid-argument", `role must be one of: ${VALID_ROLES.join(", ")}`);
    if (agency_id !== undefined && agency_id !== null && typeof agency_id !== "string") throw fail("invalid-argument", "agency_id must be a string or null.");
    if (assigned_subaccounts !== undefined && (!Array.isArray(assigned_subaccounts) || assigned_subaccounts.some((x) => typeof x !== "string"))) throw fail("invalid-argument", "assigned_subaccounts must be an array of subaccount ID strings.");
    if (permissions !== undefined && (typeof permissions !== "object" || permissions === null || Array.isArray(permissions))) throw fail("invalid-argument", "permissions must be an object.");

    const result = await tx(c, async (db) => {
      const target = await tenancy.getUserDoc(db, uid);
      if (!target) throw fail("not-found", "User not found.");
      if (!isPA) {
        const cur = target.agency_id || null;
        const nextAgency = agency_id !== undefined ? agency_id : cur;
        if (cur !== c.profile.agency_id) throw fail("permission-denied", "You can only manage users in your own agency.");
        if (nextAgency !== c.profile.agency_id) throw fail("permission-denied", "You cannot move a user out of your own agency.");
        if (role !== undefined && [ROLES.PLATFORM_ADMIN, ROLES.AGENCY_OWNER].includes(role)) throw fail("permission-denied", "Agency owners cannot grant platform admin or agency owner access. Ask a platform admin.");
        if (target.role === ROLES.PLATFORM_ADMIN) throw fail("permission-denied", "Agency owners cannot modify a platform admin.");
      }
      if (assigned_subaccounts?.length) {
        const nextRole = role !== undefined ? role : target.role;
        const nextAgency = role === ROLES.PLATFORM_ADMIN ? null : agency_id !== undefined ? agency_id : target.agency_id || null;
        if (nextRole !== ROLES.PLATFORM_ADMIN) await assertSubAccountsInAgency(db, assigned_subaccounts, nextAgency);
      }
      const losing = (r) => target.role === r && target.status === "active" && ((role !== undefined && role !== r) || (status !== undefined && status !== "active"));
      if (losing(ROLES.PLATFORM_ADMIN) && (await countActive(db, ROLES.PLATFORM_ADMIN)) <= 1) throw fail("failed-precondition", "Can't remove the last active platform admin. Promote another user first.");
      if (losing(ROLES.AGENCY_OWNER) && target.agency_id && !isPA && (await countActive(db, ROLES.AGENCY_OWNER, target.agency_id)) <= 1) {
        throw fail("failed-precondition", "Can't remove the last active owner of this agency. Promote another owner first, or ask a platform admin.");
      }
      const t = nowIso(now());
      const patch = { updated_at: t };
      if (status !== undefined) patch.status = status;
      if (role !== undefined) patch.role = role;
      if (agency_id !== undefined) patch.agency_id = agency_id;
      if (role === ROLES.PLATFORM_ADMIN) patch.agency_id = null;
      if (assigned_subaccounts !== undefined) patch.assigned_subaccounts = assigned_subaccounts;
      if (permissions !== undefined) patch.permissions = permissions;
      await mutateUser(db, uid, async (u) => {
        Object.assign(u, patch);
        if (scopedRole) {
          const before = target.subaccount_access || {};
          const currentIds = [...new Set([...assignedOf(target), ...Object.keys(before)])];
          const { rows } = await db.query("SELECT id, agency_id FROM sub_accounts WHERE id = ANY($1::text[])", [currentIds]);
          const agencyOf = new Map(rows.map((r) => [r.id, r.agency_id]));
          const elsewhere = currentIds.filter((id) => agencyOf.get(id) && agencyOf.get(id) !== agency_id);
          const access = Object.fromEntries(Object.entries(before).filter(([id]) => elsewhere.includes(id)));
          for (const id of assigned_subaccounts) access[id] = { ...(before[id] || {}), role, assigned_at: before[id]?.assigned_at || t };
          u.assigned_subaccounts = [...new Set([...elsewhere, ...assigned_subaccounts])];
          u.subaccount_access = access;
        }
        if (role === ROLES.PLATFORM_ADMIN) {
          delete u.subaccount_access; delete u.permissions; delete u.restrict_assigned_data;
        } else if (role === ROLES.AGENCY_OWNER) {
          const own = u.agency_id || null;
          const ids = Object.keys(u.subaccount_access || {});
          if (own && ids.length) {
            const { rows } = await db.query("SELECT id FROM sub_accounts WHERE id = ANY($1::text[]) AND agency_id = $2", [ids, own]);
            for (const r of rows) delete u.subaccount_access[r.id];
          }
        }
        return u;
      });
      const changes = [];
      if (status !== undefined && status !== target.status) changes.push(`status ${target.status || "none"} -> ${status}`);
      if (role !== undefined && role !== target.role) changes.push(`role ${target.role || "none"} -> ${role}`);
      if (assigned_subaccounts !== undefined) changes.push("sub-account assignments");
      if (permissions !== undefined) changes.push("permissions");
      await writeAudit(db, {
        agencyId: patch.agency_id !== undefined ? patch.agency_id || target.agency_id : target.agency_id, actor: c,
        action: role !== undefined && role !== target.role ? "team.role_changed" : "team.user_updated", targetType: "user", targetId: uid,
        summary: `Updated ${target.email || target.display_name || uid}: ${changes.join(", ") || "no changes"}`,
        metadata: { status: patch.status, role: patch.role, previous_role: target.role, previous_status: target.status }, request: requestInfo(req),
      });
      if (status !== undefined && status !== target.status && (status === "suspended" || target.status === "suspended")) {
        const agencyName = target.agency_id ? (await tenancy.getAgencyDoc(db, target.agency_id))?.name : null;
        await emitPlatformEvent(db, status === "suspended" ? "account.disabled" : "account.enabled",
          { scope: "user", target: { name: agencyName || BRAND.name, id: uid }, scope_label: "account", person: invitee(target.email, target.display_name || target.full_name) },
          { agencyId: target.agency_id || null, userId: uid });
      }
      return { success: true, uid, ...patch, _before: target.status || null };
    });
    const before = result._before;
    delete result._before;
    // Disabled on the VPS itself (no admin credential needed): a suspended profile gets 403 on every call
    // (checkActiveUser) and its open sessions end (auth_sessions, src/auth/sessions.js).
    if (status === "suspended" && before !== "suspended" && !isPlaceholderId(uid)) {
      await revokeNow(pool, uid, now());
      result.sessionsRevoked = true;
    }
    // Optional (only with a service-account key): the Firebase login itself is disabled too.
    if (status !== undefined && status !== before && authAdmin?.enabled && !isPlaceholderId(uid)) {
      try {
        await authAdmin.setDisabled(uid, status === "suspended");
        result.loginDisabled = status === "suspended";
      } catch (err) {
        log(`[team] login of ${uid} not ${status === "suspended" ? "disabled" : "enabled"}: ${err?.message || err}`);
        result.loginWarning = "The profile was saved, but the login could not be updated. Try again in a minute.";
      }
    }
    return done(result);
  }

  /**
   * bootstrapFirstAdmin: the very first person on a fresh install becomes platform admin (auth.js). Refused once any
   * active platform admin exists or the bootstrap lock (platform_settings "bootstrap") is set.
   */
  async function bootstrapFirstAdmin(req) {
    if (!req?.uid) throw fail("unauthenticated", "You must be signed in.");
    const token = req.token || {};
    const t = nowIso(now());
    const taken = () => fail("already-exists", "A platform admin is already set up for this app. Ask them to approve your account from the Team page.");
    await withTx(pool, { type: "user", id: req.uid, source: "web" }, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('bootstrap_first_admin'))");
      if (await tenancy.getPlatformSetting(db, "bootstrap")) throw taken();
      if (await countActive(db, ROLES.PLATFORM_ADMIN)) throw taken();
      const existing = await tenancy.getUserDoc(db, req.uid);
      await tenancy.upsertPlatformSetting(db, "bootstrap", { uid: req.uid, created_at: t });
      await tenancy.upsertUserDoc(db, req.uid, {
        ...(existing || {}), email: token.email || existing?.email || null, display_name: existing?.display_name || token.name || null,
        photo_url: existing?.photo_url || token.picture || null, status: "active", role: ROLES.PLATFORM_ADMIN, agency_id: null,
        assigned_subaccounts: existing?.assigned_subaccounts || [], permissions: {}, updated_at: t, created_at: existing?.created_at || t,
      });
      if (!(await db.query("SELECT 1 FROM agencies LIMIT 1")).rows.length) {
        const agencyId = newId();
        await tenancy.upsertAgencyDoc(db, agencyId, { name: "Primary Agency", owner_email: token.email || null, status: "active", created_at: t, updated_at: t });
        const { rows } = await db.query("SELECT id FROM sub_accounts WHERE agency_id IS NULL");
        for (const r of rows) await mutateSubAccount(db, r.id, (sub) => ({ ...sub, agency_id: agencyId }));
      }
    });
    invalidate();
    return { status: "active", role: ROLES.PLATFORM_ADMIN, agency_id: null };
  }

  /** addTeamMember({ email, firstName, lastName, phoneNumber, role, agencyId, assignedSubaccounts, permissions }). */
  async function addTeamMember(req, data = {}) {
    const c = await activeCaller(pool, req);
    const isPA = isPlatformAdmin(c.profile);
    if (!isPA && !isAgencyOwner(c.profile)) throw fail("permission-denied", "Only Platform Admins and Agency Owners can add new team members.");
    const email = lowerTrim(requireString(data.email, "email"));
    if (!EMAIL_RE.test(email)) throw fail("invalid-argument", "A valid email address is required.");
    const role = data.role || ROLES.STAFF;
    if (!VALID_ROLES.includes(role)) throw fail("invalid-argument", `Invalid role: ${role}`);
    if (role === ROLES.PLATFORM_ADMIN && !isPA) throw fail("permission-denied", "Only Platform Admins can assign the Platform Admin role.");
    const agencyId = role === ROLES.PLATFORM_ADMIN ? null : isPA ? data.agencyId || c.profile.agency_id || null : c.profile.agency_id;
    if (role !== ROLES.PLATFORM_ADMIN && !agencyId) throw fail("invalid-argument", "An agency must be specified for this team member.");
    const subs = Array.isArray(data.assignedSubaccounts) ? data.assignedSubaccounts.filter((x) => typeof x === "string") : [];
    const phone = data.phoneNumber ? normalizePhoneNumber(String(data.phoneNumber)) : null;
    const fullName = [data.firstName, data.lastName].filter(Boolean).join(" ").trim() || email.split("@")[0];
    const t = nowIso(now());
    const res = await tx(c, async (db) => {
      await assertSubAccountsInAgency(db, role === ROLES.PLATFORM_ADMIN ? [] : subs, agencyId);
      const existing = (await usersByEmail(db, email))[0] || null;
      if (existing) {
        const same = existing.agency_id === agencyId;
        const privileged = [ROLES.PLATFORM_ADMIN, ROLES.AGENCY_OWNER].includes(existing.role);
        if (!isPA && (!same || privileged)) throw fail("already-exists", "This email already belongs to another account. Ask the person to sign up themselves, or use a different email.");
        await mutateUser(db, existing.id, (u) => ({ ...u, role, agency_id: agencyId, status: "active", assigned_subaccounts: [...new Set([...assignedOf(u), ...subs])],
          permissions: normalizeStaffPermissions(data.permissions || {}), updated_at: t }));
        await writeAudit(db, { agencyId: agencyId || "platform", actor: c, action: "team.user_updated", targetType: "user", targetId: existing.id, summary: `Updated ${email} (role ${role})`, request: requestInfo(req) });
        return { uid: existing.id, isNew: false };
      }
      const id = newPlaceholderId();
      const perms = normalizeStaffPermissions(data.permissions || {});
      await tenancy.upsertUserDoc(db, id, {
        email, first_name: data.firstName ? String(data.firstName).trim() : null, last_name: data.lastName ? String(data.lastName).trim() : null,
        display_name: fullName, full_name: fullName, phone_number: phone, phone, status: "active", role, agency_id: agencyId, assigned_subaccounts: subs,
        permissions: perms, onboarding_completed: true, placeholder: true, pending_signup: true, created_at: t, updated_at: t, invite_sent_at: null,
      });
      await writeAudit(db, { agencyId: agencyId || "platform", actor: c, action: "team.invite", targetType: "user", targetId: id, summary: `Invited ${maskEmail(email)} as ${role}`, metadata: { role }, request: requestInfo(req) });
      await emitPlatformEvent(db, "account.invited", { scope: "agency", invitee: invitee(email, fullName), role, role_label: STAFF_ROLE_LABELS[role] || role, via: "email", invite: { link: link("/login") }, invited_by: c.uid },
        { agencyId, userId: id });
      return { uid: id, isNew: true };
    });
    let emailSent = false;
    let emailError = null;
    let setPasswordUrl = null;
    if (res.isNew) {
      const lg = await provisionLogin(res.uid, { email, fullName, phone });
      res.uid = lg.uid;
      setPasswordUrl = lg.setPasswordUrl;
    }
    if (res.isNew && setPasswordUrl) {
      const agencyName = agencyId ? (await tenancy.getAgencyDoc(pool, agencyId))?.name || "" : "";
      const r = await sendMail(null, email, { subject: `You've been invited to ${BRAND.name}`, heading: "You've been invited", greeting: `Hello ${fullName},`,
        intro: `Your login is ${email}. Set your password to join the team (or sign in with Google using this address).`, cta: { label: "Set your password", url: setPasswordUrl },
        after: [`The link works once. Afterwards, log in at ${link("/login")}`] }, "team_invite", undefined,
        agencyId ? { agencyId, kind: "invite", vars: { invitee_name: fullName, sub_account_name: agencyName, role: STAFF_ROLE_LABELS[role] || role, link: setPasswordUrl, login_details: loginDetailsSet(email, setPasswordUrl) } } : null);
      emailSent = r.sent; emailError = r.error;
      if (emailSent) await pool.query("UPDATE users SET data = data || jsonb_build_object('invite_sent_at', $2::text) WHERE id = $1", [res.uid, nowIso(now())]);
    } else if (res.isNew) {
      const joinUrl = await joinLink(res.uid, c);
      const r = await sendMail(null, email, { subject: `You've been invited to ${BRAND.name}`, heading: "You've been invited", greeting: `Hello ${fullName},`,
        intro: `Choose a password for ${email} to join the team, or sign in with Google using this address.`, cta: { label: "Create your login", url: joinUrl },
        after: [`The link works for ${INVITE_DAYS} days. Afterwards, log in at ${link("/login")}`] }, "team_invite", undefined,
        agencyId ? { agencyId, kind: "invite", vars: { invitee_name: fullName, sub_account_name: (await tenancy.getAgencyDoc(pool, agencyId))?.name || "", role: STAFF_ROLE_LABELS[role] || role, link: joinUrl, login_details: loginDetails(email, true, joinUrl) } } : null);
      emailSent = r.sent; emailError = r.error;
      if (emailSent) await pool.query("UPDATE users SET data = data || jsonb_build_object('invite_sent_at', $2::text) WHERE id = $1", [res.uid, nowIso(now())]);
    }
    return done({ success: true, uid: res.uid, isNew: res.isNew, emailSent, emailError, passwordWasGenerated: false, pendingSignup: res.isNew && isPlaceholderId(res.uid), loginCreated: res.isNew && !isPlaceholderId(res.uid) });
  }

  /* ---- sub-account team (My Staff) ------------------------------------------------------------------------ */

  const isCrossAgency = (c, target) => Boolean(c.subAccount?.agency_id && target.agency_id && target.agency_id !== c.subAccount.agency_id);

  async function loadManageable(db, c, accId, uid) {
    const target = await tenancy.getUserDoc(db, uid);
    if (!target) throw fail("not-found", "Staff member not found.");
    if (isPlatformAdmin(target)) throw fail("permission-denied", "Platform admins cannot be changed from here.");
    if (!assignedOf(target).includes(accId) && !target.subaccount_access?.[accId]) throw fail("permission-denied", "That user is not assigned to this sub-account.");
    if (isAgencyOwner(target) && !isCrossAgency(c, target) && !isPlatformAdmin(c.profile) && !(isAgencyOwner(c.profile) && c.profile.agency_id === target.agency_id)) {
      throw fail("permission-denied", "Agency owners can only be changed from the agency Team page.");
    }
    return target;
  }

  async function listSubAccountStaff(req, data = {}) {
    const accId = requireString(data.accountId, "accountId");
    const c = await requireSubAccountAdmin(pool, req, accId);
    const sub = c.subAccount;
    if (!sub) throw fail("not-found", "Sub-account not found.");
    const agencyId = sub.agency_id || null;
    const ownerEmail = lowerTrim(sub.owner_email || sub.email);
    const { rows } = await pool.query(
      `SELECT DISTINCT u.id FROM users u LEFT JOIN user_subaccount_access a ON a.user_id = u.id AND a.sub_account_id = $1
        WHERE $1 = ANY(u.assigned_subaccounts) OR a.status = 'suspended' OR u.id = $2 OR ($3 <> '' AND u.email = $3::citext)
           OR ($4::text IS NOT NULL AND u.agency_id = $4 AND u.role = 'agency_owner')`,
      [accId, sub.owner_uid || "", ownerEmail, agencyId],
    );
    const docs = [];
    for (const r of rows) docs.push(await tenancy.getUserDoc(pool, r.id));
    const schedules = await schedulesOf(pool, accId, docs.map((d) => d.id));
    const staff = docs.map((d) => {
      const isOwner = Boolean(agencyId) && d.agency_id === agencyId && d.role === ROLES.AGENCY_OWNER;
      const isSubOwner = d.id === sub.owner_uid || Boolean(d.email && ownerEmail && lowerTrim(d.email) === ownerEmail);
      const scoped = d.subaccount_access?.[accId];
      return {
        id: d.id, uid: d.id, email: d.email || null,
        display_name: d.display_name || (d.first_name ? `${d.first_name} ${d.last_name || ""}`.trim() : null),
        phone_number: d.phone_number || d.phone || null, first_name: d.first_name || null, last_name: d.last_name || null, photo_url: d.photo_url || null,
        extension: d.extension || "", signature: d.signature || "", restrict_assigned_data: Boolean(d.restrict_assigned_data || d.only_assigned_data),
        call_settings: d.call_settings || null, availability: scheduleToAvailability(schedules.get(d.id)) || d.availability || null,
        notifications: d.notifications || null, invite_sent_at: d.invite_sent_at || null,
        status: scoped?.status === "suspended" ? "suspended" : d.status || "active",
        role: scoped?.role || (isSubOwner ? ROLES.SUB_ACCOUNT_ADMIN : isOwner ? ROLES.AGENCY_OWNER : d.role || ROLES.STAFF),
        assigned_subaccounts: assignedOf(d), permissions: scoped?.permissions || d.permissions || {}, created_at: d.created_at || null,
        isAgencyOwner: isOwner, isSubAccountOwner: isSubOwner, ...(isPlaceholderId(d.id) ? { pending_signup: true } : {}),
      };
    });
    return { staff };
  }

  async function inviteFromAnotherAgency(db, { c, accId, sub, email, role, permissions, target }) {
    const t = now();
    const inv = await insertInvite(db, {
      sub, role, permissions, createdBy: c, maxUses: 1, restrictEmail: email, expiresAt: new Date(t + INVITE_DAYS * 86400000).toISOString(),
      label: `Invitation for ${email}`, kind: "existing_login",
    });
    await writeAudit(db, { agencyId: inv.agency_id, subAccountId: accId, actor: c, action: "team.invite_link_created", targetType: "invite", targetId: inv.id,
      summary: `Invited ${maskEmail(email)} (already in another agency) as ${role}`, metadata: { role, existing_login: true } });
    await emitPlatformEvent(db, "account.invited", { scope: "sub_account", invitee: invitee(email, target?.display_name || target?.full_name), role, role_label: STAFF_ROLE_LABELS[role] || role, via: "invitation_link",
      invite: { id: inv.id, link: link(`/join/${inv.token}`) }, invited_by: c.uid }, { agencyId: inv.agency_id, subAccountId: accId, userId: target?.id || null });
    return { inv, target };
  }

  /** inviteSubAccountStaff({ accountId, email, phoneNumber, firstName, lastName, role, permissions, profile }). */
  async function inviteSubAccountStaff(req, data = {}) {
    const accId = requireString(data.accountId, "accountId");
    const c = await requireSubAccountAdmin(pool, req, accId);
    const sub = c.subAccount;
    if (!sub) throw fail("not-found", "Sub-account not found.");
    const role = data.role || ROLES.STAFF;
    if (!STAFF_ROLES.includes(role)) throw fail("invalid-argument", "Sub-account admins can only grant Sub-Account Admin, Staff, or Viewer roles.");
    const email = data.email ? lowerTrim(data.email) : null;
    if (!email) throw fail("invalid-argument", "An email address is required to add a team member.");
    if (!EMAIL_RE.test(email)) throw fail("invalid-argument", "That email address doesn't look valid.");
    const phone = data.phoneNumber ? normalizePhoneNumber(String(data.phoneNumber).trim()) : null;
    const cleanProfile = sanitizeStaffProfile(data.profile);
    const perms = normalizeStaffPermissions(data.permissions || {});
    const agencyId = sub.agency_id || c.profile.agency_id;
    const fullName = data.firstName || data.lastName ? `${data.firstName || ""} ${data.lastName || ""}`.trim() : email.split("@")[0];
    const t = nowIso(now());

    const out = await tx(c, async (db) => {
      let target = (await usersByEmail(db, email))[0] || null;
      if (!target && phone) {
        const m = await userByPhone(db, phone);
        if (m && (!m.email || lowerTrim(m.email) === email)) target = m;
      }
      if (target) {
        if (target.role === ROLES.PLATFORM_ADMIN) throw fail("failed-precondition", "That person is a platform admin and already has access to every sub-account.");
        if (target.role === ROLES.AGENCY_OWNER && target.agency_id === agencyId) throw fail("failed-precondition", "That person owns this agency and already has access to every sub-account.");
        if (target.agency_id && target.agency_id !== agencyId && !isPlatformAdmin(c.profile)) {
          if (assignedOf(target).includes(accId)) throw fail("already-exists", "That person is already on this sub-account's team.");
          return { kind: "cross", ...(await inviteFromAnotherAgency(db, { c, accId, sub, email, role, permissions: perms, target })) };
        }
        if (["suspended", "removed", "disabled"].includes(target.status)) throw fail("failed-precondition", "That user is suspended. Ask the agency owner to reactivate them under Settings > Team.");
        if (assignedOf(target).includes(accId)) {
          throw fail("already-exists", `${target.display_name || target.email || email} is already on this sub-account's team. Open them from the list to change their role or permissions.`);
        }
        // A profile without an agency is only pulled in when it is a placeholder (nobody has signed in to it) or ours.
        if (!(agencyId && target.agency_id === agencyId) && !isPlaceholderId(target.id) && !isPlatformAdmin(c.profile)) {
          return { kind: "cross", ...(await inviteFromAnotherAgency(db, { c, accId, sub, email, role, permissions: perms, target })) };
        }
        const next = await mutateUser(db, target.id, (u) => {
          u.agency_id = agencyId;
          u.assigned_subaccounts = [...new Set([...assignedOf(u), accId])];
          u.subaccount_access = { ...(u.subaccount_access || {}), [accId]: { role, permissions: perms, assigned_at: t } };
          u.updated_at = t;
          if (phone && !u.phone_number) { u.phone_number = phone; u.phone = phone; }
          if (data.firstName && !u.first_name) u.first_name = String(data.firstName).trim();
          if (data.lastName && !u.last_name) u.last_name = String(data.lastName).trim();
          if ((data.firstName || data.lastName) && !u.display_name) u.display_name = fullName;
          for (const [k, v] of Object.entries(cleanProfile)) if (u[k] === undefined || u[k] === null || u[k] === "") u[k] = v;
          return u;
        });
        await saveStaffSchedule(db, accId, target.id, data.profile?.availability, agencyId);
        await writeAudit(db, { agencyId, subAccountId: accId, actor: c, action: "team.staff_assigned", targetType: "user", targetId: target.id,
          summary: `Added ${target.email || phone || target.id} to the sub-account as ${role}`, metadata: { role }, request: requestInfo(req) });
        return { kind: "existing", target: next };
      }
      const id = newPlaceholderId();
      const doc = {
        ...cleanProfile, email, phone_number: phone, phone, first_name: data.firstName ? String(data.firstName).trim() : null,
        last_name: data.lastName ? String(data.lastName).trim() : null, display_name: fullName, full_name: fullName, status: "active", role,
        agency_id: agencyId, assigned_subaccounts: [accId], subaccount_access: { [accId]: { role, permissions: perms, assigned_at: t } },
        permissions: perms, onboarding_completed: true, must_change_password: false, invite_sent_at: null, placeholder: true, pending_signup: true,
        created_at: t, updated_at: t,
      };
      await tenancy.upsertUserDoc(db, id, doc);
      await saveStaffSchedule(db, accId, id, data.profile?.availability, agencyId);
      await writeAudit(db, { agencyId, subAccountId: accId, actor: c, action: "team.invite", targetType: "user", targetId: id,
        summary: `Invited ${email} as ${role}`, metadata: { role, pending_signup: true }, request: requestInfo(req) });
      await emitPlatformEvent(db, "account.invited", { scope: "sub_account", invitee: invitee(email, fullName), role, role_label: STAFF_ROLE_LABELS[role] || role, via: "email", invite: { link: link("/login") }, invited_by: c.uid },
        { agencyId, subAccountId: accId, userId: id });
      return { kind: "new", target: { ...doc, id } };
    });

    if (out.kind === "cross") {
      const inviteUrl = link(`/join/${out.inv.token}`);
      const subName = sub.name || "a sub-account";
      const r = await sendMail(accId, email, {
        subject: `You're invited to ${subName}`, heading: `Join ${subName}`, greeting: `Hello ${out.target?.display_name || out.target?.first_name || ""},`.replace(" ,", ","),
        intro: `${c.profile?.display_name || c.profile?.full_name || c.email || "An admin"} invited you to ${subName} as ${STAFF_ROLE_LABELS[role] || role}. Sign in with your existing login to accept: your own agency and access stay exactly as they are.`,
        cta: { label: "Accept the invitation", url: inviteUrl }, after: [`The invitation works once and expires in ${INVITE_DAYS} days.`],
        footer: "If you don't know this team, ignore this email: nothing changes unless you accept.",
      }, "team_invite", subName);
      return done({
        success: true, pending: true, inviteId: out.inv.id, emailSent: r.sent, inviteUrl,
        message: r.sent ? `${email} already has a login in another agency. We emailed them an invitation; they join as ${STAFF_ROLE_LABELS[role] || role} when they accept it.`
          : `${email} already has a login in another agency. The invitation email couldn't be sent, so share this link with them: ${inviteUrl}`,
      });
    }
    let target = out.target;
    const kind = out.kind === "new" || isPlaceholderId(target.id) ? "new" : "added";
    let setPasswordUrl = null;
    if (kind === "new") {
      const lg = await provisionLogin(target.id, { email: target.email || email, fullName: target.display_name || fullName, phone });
      if (lg.uid !== target.id) target = { ...target, id: lg.uid };
      setPasswordUrl = lg.setPasswordUrl;
    }
    const joinUrl = kind === "new" && !setPasswordUrl ? await joinLink(target.id, c) : undefined;
    const notice = await accessMail({ accountId: accId, subAccount: sub, email: target.email || email, fullName: target.display_name || fullName, role, kind, setPasswordUrl, joinUrl });
    if (notice.sent && kind === "new") await pool.query("UPDATE users SET data = data || jsonb_build_object('invite_sent_at', $2::text, 'invite_delivery', 'platform_email') WHERE id = $1", [target.id, nowIso(now())]);
    return done({
      success: true, isNew: out.kind === "new", emailSent: notice.sent, emailError: notice.error, delivery: notice.sent ? (kind === "new" ? "platform_email" : "tenant") : null,
      member: { id: target.id, uid: target.id, email: target.email || email, phone_number: target.phone_number || phone, display_name: target.display_name || fullName,
        role, status: target.status || "active", assigned_subaccounts: assignedOf(target), permissions: perms, ...(isPlaceholderId(target.id) ? { pending_signup: true } : {}) },
    });
  }

  /** resendStaffInvite({ accountId, uid }): only for people who have not signed up yet (placeholders). */
  async function resendStaffInvite(req, data = {}) {
    const accId = requireString(data.accountId, "accountId");
    const uid = requireString(data.uid, "uid");
    const c = await requireSubAccountAdmin(pool, req, accId);
    const target = await loadManageable(pool, c, accId, uid);
    const email = lowerTrim(target.email);
    if (!email) throw fail("failed-precondition", "This team member has no email address. Add one under User Info first.");
    if (now() - (Date.parse(target.invite_sent_at || "") || 0) < 60000) throw fail("resource-exhausted", "An invite was just sent. Wait a minute before sending another.");
    let setPasswordUrl = null;
    let sendTo = uid;
    if (!isPlaceholderId(uid)) {
      // A login made by the VPS that was never used: a fresh "set your password" link.
      const login = authAdmin?.enabled ? await authAdmin.getUser(uid).catch(() => null) : null;
      if (!login || login.lastSignInTime) throw fail("failed-precondition", `${email} has already signed in, so no new invite is sent. They can use "Forgot password" on the login page.`, { reason: "login_in_use" });
      setPasswordUrl = await authAdmin.passwordSetLink(email, link("/login")).catch(() => null);
    } else {
      const lg = await provisionLogin(uid, { email, fullName: target.display_name || null, phone: target.phone_number || null });
      sendTo = lg.uid;
      setPasswordUrl = lg.setPasswordUrl;
    }
    const role = target.subaccount_access?.[accId]?.role || target.role || ROLES.STAFF;
    const joinUrl = setPasswordUrl ? undefined : await joinLink(sendTo, c);
    const r = await accessMail({ accountId: accId, subAccount: c.subAccount, email, fullName: target.display_name || email.split("@")[0], role, kind: "new", setPasswordUrl, joinUrl });
    if (!r.sent) throw fail("failed-precondition", `Couldn't send the invite email. ${String(r.error || "Try again in a few minutes").replace(/\.+$/, "")}.`);
    await tx(c, async (db) => {
      await db.query("UPDATE users SET data = data || jsonb_build_object('invite_sent_at', $2::text, 'invite_delivery', 'platform_email') WHERE id = $1", [sendTo, nowIso(now())]);
      await writeAudit(db, { agencyId: c.subAccount?.agency_id || target.agency_id, subAccountId: accId, actor: c, action: "team.invite_resent", targetType: "user", targetId: sendTo, summary: `Resent the invite to ${email}`, metadata: { delivery: "platform_email" } });
    });
    return done({ success: true, email, delivery: "platform_email" });
  }

  /** updateSubAccountStaff({ accountId, uid, role?, permissions?, status?, profile? }): this sub-account's entry only. */
  async function updateSubAccountStaff(req, data = {}) {
    const accId = requireString(data.accountId, "accountId");
    const uid = requireString(data.uid, "uid");
    const c = await requireSubAccountAdmin(pool, req, accId);
    const { role, permissions, status, profile } = data;
    if (role !== undefined && !STAFF_ROLES.includes(role)) throw fail("invalid-argument", "Role must be Sub-Account Admin, Staff, or Viewer.");
    if (status !== undefined && !["active", "suspended"].includes(status)) throw fail("invalid-argument", "status must be 'active' or 'suspended'.");
    if (uid === c.uid && ((status !== undefined && status !== "active") || (role !== undefined && !isPlatformAdmin(c.profile) && !isAgencyOwner(c.profile) && role !== ROLES.SUB_ACCOUNT_ADMIN))) {
      throw fail("failed-precondition", "You can't disable yourself or remove your own admin role. Ask another admin.");
    }
    if (permissions !== undefined && (typeof permissions !== "object" || permissions === null || Array.isArray(permissions))) throw fail("invalid-argument", "permissions must be an object.");
    const out = await tx(c, async (db) => {
      const target = await loadManageable(db, c, accId, uid);
      const t = nowIso(now());
      const cur = target.subaccount_access?.[accId] || {};
      const entry = { ...cur, ...(role !== undefined ? { role } : {}), ...(permissions !== undefined ? { permissions: normalizeStaffPermissions(permissions) } : {}), ...(status !== undefined ? { status } : {}), updated_at: t };
      const profileLocked = isCrossAgency(c, target) && !isPlatformAdmin(c.profile);
      const patch = { updated_at: t };
      if (profile && typeof profile === "object" && !profileLocked) {
        Object.assign(patch, sanitizeStaffProfile(profile));
        const raw = patch.phone_number || patch.phone;
        const clean = raw ? normalizePhoneNumber(raw) : null;
        if (clean) { patch.phone_number = clean; patch.phone = clean; }
      }
      const next = await mutateUser(db, uid, (u) => {
        Object.assign(u, patch);
        u.subaccount_access = { ...(u.subaccount_access || {}), [accId]: entry };
        if (status !== undefined) {
          const a = assignedOf(u);
          u.assigned_subaccounts = status === "suspended" ? a.filter((x) => x !== accId) : [...new Set([...a, accId])];
        }
        return u;
      });
      if (profile?.availability) await saveStaffSchedule(db, accId, uid, profile.availability, c.subAccount?.agency_id || target.agency_id);
      const prevRole = cur.role || target.role;
      const permChanges = permissions !== undefined ? describePermissionChanges(cur.permissions || target.permissions || {}, entry.permissions) : [];
      await writeAudit(db, {
        agencyId: c.subAccount?.agency_id || target.agency_id, subAccountId: accId, actor: c,
        action: role !== undefined && role !== prevRole ? "team.role_changed" : "team.staff_updated", targetType: "user", targetId: uid,
        summary: `Updated ${target.email || target.display_name || uid}${role !== undefined ? ` (role ${prevRole || "none"} -> ${role})` : ""}${status !== undefined ? ` (status ${status})` : ""}${permChanges.length ? ` (permissions: ${permChanges.join("; ").slice(0, 300)})` : ""}`,
        metadata: { role, previous_role: prevRole, status, permission_changes: permChanges }, request: requestInfo(req),
      });
      if (status !== undefined && status !== (cur.status || "active")) {
        await emitPlatformEvent(db, status === "suspended" ? "account.disabled" : "account.enabled",
          { scope: "user", target: { name: c.subAccount?.name || "the sub-account", id: accId }, scope_label: "sub-account", person: invitee(target.email, target.display_name || target.full_name) },
          { agencyId: c.subAccount?.agency_id || target.agency_id || null, subAccountId: accId, userId: uid });
      }
      return { success: true, uid, ...patch, subaccount_access: next.subaccount_access, ...(status !== undefined ? { assigned_subaccounts: next.assigned_subaccounts } : {}) };
    });
    return done(out);
  }

  async function assignSubAccountStaff(req, data = {}) {
    const accId = requireString(data.accountId, "accountId");
    const uid = requireString(data.uid, "uid");
    const c = await requireSubAccountAdmin(pool, req, accId);
    const out = await tx(c, async (db) => {
      const target = await tenancy.getUserDoc(db, uid);
      if (!target) throw fail("not-found", "User not found.");
      if (target.role === ROLES.PLATFORM_ADMIN || target.role === ROLES.AGENCY_OWNER) throw fail("failed-precondition", "Agency owners already have access to every sub-account.");
      if (!isPlatformAdmin(c.profile) && (!c.subAccount?.agency_id || target.agency_id !== c.subAccount.agency_id)) throw fail("permission-denied", "That user is not part of this agency.");
      const next = await mutateUser(db, uid, (u) => ({ ...u, assigned_subaccounts: [...new Set([...assignedOf(u), accId])], updated_at: nowIso(now()) }));
      await writeAudit(db, { agencyId: c.subAccount?.agency_id || target.agency_id, subAccountId: accId, actor: c, action: "team.staff_assigned", targetType: "user", targetId: uid, summary: `Gave ${target.email || uid} access to the sub-account` });
      return { success: true, uid, assigned_subaccounts: next.assigned_subaccounts };
    });
    return done(out);
  }

  async function removeSubAccountStaff(req, data = {}) {
    const accId = requireString(data.accountId, "accountId");
    const uid = requireString(data.uid, "uid");
    const c = await requireSubAccountAdmin(pool, req, accId);
    if (uid === c.uid) throw fail("failed-precondition", "You cannot remove yourself from the sub-account.");
    const out = await tx(c, async (db) => {
      const target = await loadManageable(db, c, accId, uid);
      const next = await mutateUser(db, uid, (u) => {
        u.assigned_subaccounts = assignedOf(u).filter((x) => x !== accId);
        if (u.subaccount_access) delete u.subaccount_access[accId];
        u.updated_at = nowIso(now());
        return u;
      });
      await writeAudit(db, { agencyId: c.subAccount?.agency_id || target.agency_id, subAccountId: accId, actor: c, action: "team.staff_removed", targetType: "user", targetId: uid,
        summary: `Removed ${target.email || target.display_name || uid} from the sub-account` });
      // A placeholder that no longer belongs anywhere is removed with its last sub-account.
      if (isPlaceholderId(uid) && !next.assigned_subaccounts.length && !Object.keys(next.subaccount_access || {}).length) await db.query("DELETE FROM users WHERE id = $1", [uid]);
      return { success: true, uid, removedFrom: accId, remaining: next.assigned_subaccounts };
    });
    return done(out);
  }

  /* ---- sub-account owner ------------------------------------------------------------------------------------ */

  /**
   * provisionSubAccountOwnerInternal on the VPS: the person with this e-mail becomes the sub-account's admin and owner.
   * A profile already in the agency (or a placeholder) is stamped at once; anyone else becomes owner on their first
   * verified sign-in (owner_email, the ensureUserProfile heal). -> { success, isNew, uid, pendingSignIn? }
   */
  async function provisionOwner(db, accId, rawEmail, details = {}) {
    const email = lowerTrim(requireString(rawEmail, "email"));
    if (!EMAIL_RE.test(email)) throw fail("invalid-argument", "That email address doesn't look valid.");
    const sub = await tenancy.getSubAccountDoc(db, accId);
    if (!sub) throw fail("not-found", "Sub-account not found.");
    const agencyId = sub.agency_id || details.agencyId || details.callerProfile?.agency_id || null;
    if (!agencyId && !isPlatformAdmin(details.callerProfile)) throw fail("failed-precondition", "This sub-account is not linked to an agency yet.");
    const t = nowIso(now());
    const stamp = (uid) => db.query("UPDATE sub_accounts SET owner_uid = $2, owner_email = $3, updated_at = now() WHERE id = $1", [accId, uid, email]);
    const target = (await usersByEmail(db, email))[0] || null;
    const adminHere = (u) => ({ ...u, assigned_subaccounts: [...new Set([...assignedOf(u), accId])], subaccount_access: { ...(u.subaccount_access || {}), [accId]: { role: ROLES.SUB_ACCOUNT_ADMIN, assigned_at: t } }, updated_at: t });
    if (target) {
      if (target.role === ROLES.PLATFORM_ADMIN) {
        await mutateUser(db, target.id, (u) => ({ ...u, assigned_subaccounts: [...new Set([...assignedOf(u), accId])], updated_at: t }));
        await stamp(target.id);
        return { success: true, isNew: false, alreadyHasAccess: true, uid: target.id };
      }
      const sameAgency = agencyId && target.agency_id === agencyId;
      if (sameAgency || isPlaceholderId(target.id)) {
        await mutateUser(db, target.id, (u) => {
          const n = adminHere(u);
          if (!n.role) n.role = ROLES.SUB_ACCOUNT_ADMIN;
          if (!n.agency_id) n.agency_id = agencyId;
          n.onboarding_completed = true;
          return n;
        });
        await stamp(target.id);
        return { success: true, isNew: false, uid: target.id, ...(target.role === ROLES.AGENCY_OWNER ? { alreadyHasAccess: true } : {}) };
      }
      // Someone from another agency: they become owner when they next sign in with this verified address.
      await db.query("UPDATE sub_accounts SET owner_uid = NULL, owner_email = $2, updated_at = now() WHERE id = $1", [accId, email]);
      return { success: true, isNew: false, uid: null, pendingSignIn: true };
    }
    // Nobody has this address: a placeholder owner profile, claimed by their first verified sign-in.
    const id = newPlaceholderId();
    const first = details.firstName ? String(details.firstName).trim() : sub.first_name || null;
    const last = details.lastName ? String(details.lastName).trim() : sub.last_name || null;
    const fullName = [first, last].filter(Boolean).join(" ") || email.split("@")[0];
    const phone = normalizePhoneNumber(details.phoneNumber || details.phone || sub.phone || "") || null;
    await tenancy.upsertUserDoc(db, id, {
      email, first_name: first, last_name: last, display_name: fullName, full_name: fullName, phone_number: phone, phone, status: "active",
      role: ROLES.SUB_ACCOUNT_ADMIN, agency_id: agencyId, assigned_subaccounts: [accId], subaccount_access: { [accId]: { role: ROLES.SUB_ACCOUNT_ADMIN, assigned_at: t } },
      permissions: {}, onboarding_completed: true, placeholder: true, pending_signup: true, created_at: t, updated_at: t,
    });
    await stamp(id);
    return { success: true, isNew: true, uid: id, pendingSignIn: true };
  }

  async function assignSubAccountOwner(req, data = {}) {
    const accId = requireString(data.accountId, "accountId");
    const c = await requireSubAccountAdmin(pool, req, accId);
    if (!isPlatformAdmin(c.profile) && !isAgencyOwnerOf(c.profile, c.subAccount)) throw fail("permission-denied", "Only the agency can set up the sub-account's owner. To change the main email, use Change in Business Profile.");
    const currentMain = lowerTrim(c.subAccount?.email || c.subAccount?.owner_email);
    if (currentMain && lowerTrim(data.email) !== currentMain) throw fail("failed-precondition", "The owner is the sub-account's main email. Change the main email first (a code goes to the current one).");
    const res = await tx(c, async (db) => {
      const r = await provisionOwner(db, accId, data.email, { firstName: data.firstName, lastName: data.lastName, phoneNumber: data.phoneNumber || data.phone, callerProfile: c.profile });
      await writeAudit(db, { agencyId: c.subAccount?.agency_id || c.profile?.agency_id, subAccountId: accId, actor: c, action: "team.owner_assigned", targetType: "user", targetId: r.uid,
        summary: `Assigned ${lowerTrim(data.email)} as sub-account owner`, metadata: { is_new: Boolean(r.isNew), pending_sign_in: Boolean(r.pendingSignIn) } });
      return r;
    });
    if (res.isNew || res.pendingSignIn) {
      const fullName = [data.firstName, data.lastName].filter(Boolean).join(" ") || lowerTrim(data.email).split("@")[0];
      let setPasswordUrl = null;
      if (res.isNew && res.uid) {
        const lg = await provisionLogin(res.uid, { email: lowerTrim(data.email), fullName });
        if (lg.uid !== res.uid) { res.uid = lg.uid; res.pendingSignIn = false; res.loginCreated = true; }
        setPasswordUrl = lg.setPasswordUrl;
      }
      const joinUrl = res.isNew && !setPasswordUrl ? await joinLink(res.uid, c) : undefined;
      const r = await accessMail({ accountId: accId, subAccount: c.subAccount, email: lowerTrim(data.email), fullName, role: ROLES.SUB_ACCOUNT_ADMIN, kind: res.isNew ? "new" : "added", setPasswordUrl, joinUrl });
      res.emailSent = r.sent;
    }
    return done(res);
  }

  /* ---- invite links ----------------------------------------------------------------------------------------- */

  const inviteDoc = (r) => (r ? {
    ...(r.data || {}), id: r.id, token: r.token, sub_account_id: r.sub_account_id, agency_id: r.agency_id, role: r.role, permissions: r.permissions || {},
    status: r.status, max_uses: r.max_uses, used_count: r.used_count, used_by: r.used_by || [], restrict_email: r.restrict_email || null,
    expires_at: r.expires_at ? new Date(r.expires_at).toISOString() : null, kind: r.kind || undefined, label: r.label, created_by_uid: r.created_by_uid,
    created_at: new Date(r.created_at).toISOString(), updated_at: new Date(r.updated_at).toISOString(),
  } : null);

  async function inviteByToken(db, token, { forUpdate = false } = {}) {
    const { rows } = await db.query(`SELECT * FROM sub_account_invitations WHERE token = $1 ${forUpdate ? "FOR UPDATE" : ""}`, [token]);
    return inviteDoc(rows[0]);
  }

  /** null when usable, else "revoked" | "exhausted" | "expired". */
  const inviteUsable = (inv) => {
    if (inv.status === "revoked") return "revoked";
    if (inv.status === "exhausted" || (inv.max_uses > 0 && inv.used_count >= inv.max_uses)) return "exhausted";
    if (inv.expires_at && now() > Date.parse(inv.expires_at)) return "expired";
    return null;
  };

  async function insertInvite(db, { sub, role, permissions, createdBy, maxUses = 1, restrictEmail = null, expiresAt = null, label = "", kind = null }) {
    const id = newId();
    const token = `inv_${randomBytes(24).toString("base64url")}`;
    const data = { sub_account_name: sub.name || "Sub-Account", created_by_name: createdBy.profile?.display_name || createdBy.profile?.full_name || createdBy.email || "Admin" };
    const agencyId = sub.agency_id || createdBy.profile?.agency_id || null;
    await db.query(
      `INSERT INTO sub_account_invitations (id, token, sub_account_id, agency_id, role, permissions, max_uses, restrict_email, expires_at, kind, label, created_by_uid, data, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)`,
      [id, token, sub.id, agencyId, role, JSON.stringify(permissions || {}), maxUses, restrictEmail, expiresAt, kind, label, createdBy.uid, JSON.stringify(data), nowIso(now())],
    );
    return { id, token, agency_id: agencyId, sub_account_id: sub.id, role, permissions, max_uses: maxUses, used_count: 0, used_by: [], status: "active",
      restrict_email: restrictEmail, expires_at: expiresAt, label, kind, created_by_uid: createdBy.uid, created_at: nowIso(now()), ...data };
  }

  async function createSubAccountInvite(req, data = {}) {
    const accId = requireString(data.accountId, "accountId");
    const c = await requireSubAccountAdmin(pool, req, accId);
    if (!c.subAccount) throw fail("not-found", "Sub-account not found.");
    const role = data.role || ROLES.STAFF;
    if (!STAFF_ROLES.includes(role)) throw fail("invalid-argument", "Can only invite with Sub-Account Admin, Staff, or Viewer roles.");
    const days = data.expiresInDays === undefined ? 7 : Number(data.expiresInDays);
    const expiresAt = days && days > 0 ? new Date(now() + days * 86400000).toISOString() : null;
    const maxUses = data.maxUses === undefined ? 1 : Number(data.maxUses) >= 0 ? Math.floor(Number(data.maxUses)) : 1;
    const restrict = data.restrictEmail ? lowerTrim(data.restrictEmail) : null;
    const label = data.label ? String(data.label).trim().slice(0, 200) : `${role === ROLES.SUB_ACCOUNT_ADMIN ? "Admin" : "Staff"} Invite`;
    const inv = await tx(c, async (db) => {
      const x = await insertInvite(db, { sub: c.subAccount, role, permissions: normalizeStaffPermissions(data.permissions || {}), createdBy: c, maxUses, restrictEmail: restrict, expiresAt, label });
      await writeAudit(db, { agencyId: x.agency_id, subAccountId: accId, actor: c, action: "team.invite_link_created", targetType: "invite", targetId: x.id,
        summary: `Created a ${role} invite link (${x.max_uses || "unlimited"} use${x.max_uses === 1 ? "" : "s"})`, metadata: { role, max_uses: x.max_uses, expires_at: expiresAt, email_restricted: Boolean(restrict) } });
      if (restrict) {
        await emitPlatformEvent(db, "account.invited", { scope: "sub_account", invitee: invitee(restrict, ""), role, role_label: STAFF_ROLE_LABELS[role] || role, via: "invitation_link",
          invite: { id: x.id, link: link(`/join/${x.token}`), expires_on: expiresAt ? expiresAt.slice(0, 10) : "" }, invited_by: c.uid }, { agencyId: x.agency_id, subAccountId: accId });
      }
      return x;
    });
    return { success: true, inviteId: inv.id, token: inv.token, inviteDoc: inv };
  }

  /** Public preview (no sign-in needed). */
  async function getSubAccountInvite(_req, data = {}) {
    const token = requireString(data.token, "token");
    if (token.startsWith(JOIN_PREFIX)) {
      const person = await personByJoinToken(pool, token);
      if (!person) return { valid: false, reason: "not-found" };
      const u = person.user;
      if (!isPlaceholderId(u.id)) return { valid: false, reason: "exhausted" };
      if (person.expired) return { valid: false, reason: "expired" };
      const sub = assignedOf(u)[0] ? await tenancy.getSubAccountDoc(pool, assignedOf(u)[0]) : null;
      const team = sub || (u.agency_id ? await tenancy.getAgencyDoc(pool, u.agency_id) : null);
      const role = (sub && u.subaccount_access?.[sub.id]?.role) || u.role || ROLES.STAFF;
      // Whoever holds the link got it in that mailbox, so it may show their own name and address.
      return { valid: true, kind: "team", sub_account_id: sub?.id || null, sub_account_name: team?.name || BRAND.name, role,
        role_label: role === ROLES.AGENCY_OWNER ? "Agency Owner" : role === ROLES.SUB_ACCOUNT_ADMIN ? "Sub-Account Admin" : role === ROLES.VIEWER ? "Viewer" : "Staff",
        created_by_name: person.by, expires_at: new Date(Date.parse(person.at) + INVITE_DAYS * 86400000).toISOString(), email_restricted: false, email: u.email || null, name: u.full_name || u.display_name || null };
    }
    const inv = await inviteByToken(pool, token);
    if (!inv) return { valid: false, reason: "not-found" };
    const bad = inviteUsable(inv);
    if (bad) return { valid: false, reason: bad };
    return {
      valid: true, inviteId: inv.id, sub_account_id: inv.sub_account_id, sub_account_name: inv.sub_account_name, role: inv.role,
      role_label: inv.role === ROLES.SUB_ACCOUNT_ADMIN ? "Sub-Account Admin" : inv.role === ROLES.VIEWER ? "Viewer" : "Staff",
      created_by_name: inv.created_by_name, expires_at: inv.expires_at, email_restricted: Boolean(inv.restrict_email),
      restrict_email_hint: inv.restrict_email ? maskEmail(inv.restrict_email) : null, max_uses: inv.max_uses, used_count: inv.used_count, label: inv.label,
    };
  }

  /**
   * The /join link of an invitation e-mail, opened by someone signed in. Usually their first sign-in took their place
   * already (ensureProfile). Someone who signed up on their own first has an empty agency of their own: it goes, and
   * they take the place kept for them. Someone with a real profile gets the sub-accounts added to it.
   */
  async function acceptJoin(req, token) {
    const uid = req.uid;
    const tok = req.token || {};
    return withTx(pool, { type: "user", id: uid, source: "web" }, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`ensure_profile:${uid}`]);
      const person = await personByJoinToken(db, token);
      const answer = (u) => ({ success: true, subAccountId: assignedOf(u)[0] || null, subAccountName: null, role: u.role });
      if (person?.user.id === uid) return answer(person.user);
      checkJoin(person, tok);
      if (!isPlaceholderId(person.user.id)) throw fail("failed-precondition", "This invitation was already used. Log in with the login that was made for it.");
      const place = person.user;
      const mine = await tenancy.getUserDoc(db, uid);
      if (mine && BLOCKED_STATUSES.includes(mine.status)) throw fail("permission-denied", "Your account is suspended. Contact your administrator.");
      const empty = mine ? await emptyOwnAgency(db, uid, mine) : null;
      if (!mine || empty || !mine.role) {
        const joined = await claimPlaceholder(db, uid, tok, place, lowerTrim(tok.email), tok.phone_number || null);
        if (empty && empty !== joined.agency_id) {
          await db.query("DELETE FROM agencies WHERE id = $1", [empty]);
          await db.query("DELETE FROM billing_accounts WHERE id = $1", [`agency_${empty}`]);
        }
        return answer(joined);
      }
      if (mine.role === ROLES.PLATFORM_ADMIN) return answer(mine);
      const next = await mutateUser(db, uid, (u) => ({ ...u, assigned_subaccounts: [...new Set([...assignedOf(u), ...assignedOf(place)])],
        subaccount_access: { ...(place.subaccount_access || {}), ...(u.subaccount_access || {}) }, updated_at: nowIso(now()) }));
      await db.query("UPDATE sub_accounts SET owner_uid = $2 WHERE owner_uid = $1", [place.id, uid]);
      await db.query("DELETE FROM users WHERE id = $1", [place.id]);
      return { ...answer(next), subAccountId: assignedOf(place)[0] || null };
    });
  }

  /** The agency made for someone at sign-up that they never used (no accounts, nobody else, no plan) -> its id, or null. */
  async function emptyOwnAgency(db, uid, u) {
    if (u.role !== ROLES.AGENCY_OWNER || !u.agency_id || assignedOf(u).length) return null;
    const subs = (await db.query("SELECT 1 FROM sub_accounts WHERE agency_id = $1 LIMIT 1", [u.agency_id])).rowCount;
    const team = (await db.query("SELECT id FROM users WHERE agency_id = $1 LIMIT 2", [u.agency_id])).rows;
    const bill = (await db.query("SELECT status FROM billing_accounts WHERE id = $1", [`agency_${u.agency_id}`])).rows[0];
    return !subs && team.every((x) => x.id === uid) && (!bill || ["incomplete", "none"].includes(bill.status)) ? u.agency_id : null;
  }

  async function acceptSubAccountInvite(req, data = {}) {
    if (!req?.uid) throw fail("unauthenticated", "You must be signed in.");
    const token = requireString(data.token, "token");
    const uid = req.uid;
    const tok = req.token || {};
    if (token.startsWith(JOIN_PREFIX)) return done(await acceptJoin(req, token));
    const result = await withTx(pool, { type: "user", id: uid, source: "web" }, async (db) => {
      const inv = await inviteByToken(db, token, { forUpdate: true });
      if (!inv) throw fail("not-found", "Invitation link not found or invalid.");
      const bad = inviteUsable(inv);
      if (bad === "revoked") throw fail("failed-precondition", "This invitation link has been revoked by an administrator.");
      if (bad === "exhausted") throw fail("failed-precondition", "This invitation link has reached its maximum number of uses.");
      if (bad === "expired") throw fail("failed-precondition", "This invitation link has expired.");
      const existing = await tenancy.getUserDoc(db, uid);
      if (existing && BLOCKED_STATUSES.includes(existing.status)) throw fail("permission-denied", "Your account is suspended. Contact your administrator.");
      if (inv.restrict_email) {
        const tokenEmail = lowerTrim(tok.email);
        if (!tokenEmail || tokenEmail !== lowerTrim(inv.restrict_email)) {
          throw fail("permission-denied", `This invitation is restricted to a specific email address (${maskEmail(inv.restrict_email)}). You are logged in as ${tokenEmail || "another account"}.`);
        }
        if (!verifiedEmailOf(tok)) throw fail("failed-precondition", "Verify your email address first: open the verification link we sent you, then accept the invitation again.", { reason: "email-not-verified" });
      }
      const t = nowIso(now());
      const inviteAgency = inv.agency_id || null;
      const u = existing || { email: tok.email || "", display_name: tok.name || tok.email?.split("@")[0] || "Team Member", created_at: t };
      const isPA = u.role === ROLES.PLATFORM_ADMIN;
      const placeholderAgency = u.agency_id !== inviteAgency ? await emptyOwnAgency(db, uid, u) : null;
      const sameAgency = Boolean(u.agency_id && inviteAgency && u.agency_id === inviteAgency);
      const adopts = !isPA && !sameAgency && (!existing || Boolean(placeholderAgency) || !u.role);
      const accId = inv.sub_account_id;
      const next = { ...u };
      next.email = u.email || tok.email || null;
      next.display_name = u.display_name || tok.name || null;
      next.assigned_subaccounts = [...new Set([...assignedOf(u), accId])];
      next.subaccount_access = { ...(u.subaccount_access || {}), [accId]: { role: inv.role, permissions: inv.permissions || {}, joined_at: t, via_invite: token } };
      next.status = "active";
      next.updated_at = t;
      if (adopts) {
        if (inviteAgency) next.agency_id = inviteAgency;
        next.role = inv.role;
        next.permissions = inv.permissions || {};
        next.onboarding_completed = true;
      } else if (!isPA && !u.agency_id && inviteAgency) next.agency_id = inviteAgency;
      const { id: _i, ...doc } = next;
      await tenancy.upsertUserDoc(db, uid, doc);
      if (adopts && placeholderAgency) {
        await db.query("DELETE FROM agencies WHERE id = $1", [placeholderAgency]);
        await db.query("DELETE FROM billing_accounts WHERE id = $1", [`agency_${placeholderAgency}`]);
      }
      const used = (inv.used_count || 0) + 1;
      const usedBy = [...(inv.used_by || []), { uid, email: u.email || tok.email || "Unknown", used_at: t }];
      await db.query("UPDATE sub_account_invitations SET used_count = $2, used_by = $3, status = $4, updated_at = now() WHERE id = $1",
        [inv.id, used, JSON.stringify(usedBy), inv.max_uses > 0 && used >= inv.max_uses ? "exhausted" : "active"]);
      await writeAudit(db, { agencyId: inviteAgency, subAccountId: accId, actor: { uid, profile: next, email: tok.email }, action: "team.invite_accepted", targetType: "invite", targetId: inv.id,
        summary: `${tok.email || uid} joined as ${inv.role} via invite link`, metadata: { role: inv.role } });
      await emitPlatformEvent(db, "account.invitation_accepted", { scope: "sub_account", invitee: invitee(next.email || tok.email, next.display_name || next.full_name), role: inv.role,
        role_label: STAFF_ROLE_LABELS[inv.role] || inv.role, via: "invitation_link", invite: { id: inv.id }, invited_by: inv.created_by_uid || null },
        { agencyId: inviteAgency, subAccountId: accId, userId: uid, dedupeKey: `account.invitation_accepted:${inv.id}:${uid}` });
      return { subAccountId: accId, subAccountName: inv.sub_account_name, role: inv.role };
    });
    return done({ success: true, ...result });
  }

  async function listSubAccountInvites(req, data = {}) {
    const accId = requireString(data.accountId, "accountId");
    await requireSubAccountAdmin(pool, req, accId);
    const { rows } = await pool.query("SELECT * FROM sub_account_invitations WHERE sub_account_id = $1 ORDER BY created_at DESC", [accId]);
    return { invites: rows.map(inviteDoc) };
  }

  async function revokeSubAccountInvite(req, data = {}) {
    const accId = requireString(data.accountId, "accountId");
    const inviteId = requireString(data.inviteId, "inviteId");
    const c = await requireSubAccountAdmin(pool, req, accId);
    return tx(c, async (db) => {
      const { rows } = await db.query("SELECT * FROM sub_account_invitations WHERE id = $1 FOR UPDATE", [inviteId]);
      if (!rows[0]) throw fail("not-found", "Invitation not found.");
      if (rows[0].sub_account_id !== accId) throw fail("permission-denied", "Invitation does not belong to this sub-account.");
      await db.query("UPDATE sub_account_invitations SET status = 'revoked', data = data || jsonb_build_object('revoked_at', $2::text), updated_at = now() WHERE id = $1", [inviteId, nowIso(now())]);
      await writeAudit(db, { agencyId: rows[0].agency_id || c.subAccount?.agency_id, subAccountId: accId, actor: c, action: "team.invite_revoked", targetType: "invite", targetId: inviteId, summary: `Revoked invite link "${rows[0].label || inviteId}"` });
      return { success: true, inviteId };
    });
  }

  /* ---- own profile ------------------------------------------------------------------------------------------- */

  /** firestore.rules privilegedUserFields: what nobody changes on their own profile. */
  const PRIVILEGED = new Set(["role", "status", "agency_id", "assigned_subaccounts", "permissions", "subaccount_access", "email", "phone_number", "phone",
    "phone_verified", "restrict_assigned_data", "uid", "id", "login_deletion_started_at", "login_deletion_started_by", "status_before_login_deletion",
    "placeholder", "pending_signup", "claimed_from", "created_at", "invite_sent_at", "invite_delivery"]);

  /**
   * Interface languages a profile may store (src/i18n/languages.js LANGUAGES; tests/i18n-resources.test.js keeps
   * the two lists equal). Every registry code is accepted, enabled or not, so a choice survives until its language
   * ships; null clears it.
   */
  const INTERFACE_LANGUAGES = new Set(["en", "es", "pt-BR", "fr", "de", "hi", "ar"]);

  /** PATCH /v1/me/profile { ...fields }: display name, photo, notifications, ui_theme, availability, signature, ... */
  async function updateOwnProfile(req, patch = {}) {
    if (!req?.uid) throw fail("unauthenticated", "You must be signed in.");
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw fail("invalid-argument", "The profile must be an object.");
    if (Buffer.byteLength(JSON.stringify(patch)) > 300000) throw fail("invalid-argument", "The profile is too large.");
    // dotted map paths and __remove (deleteField) as the browser gives Firestore (src/admin/settingsPatch.js)
    let tops;
    try {
      const x = expandPatch({}, patch);
      tops = [...Object.keys(x.top), ...x.removed];
    } catch (err) {
      if (err instanceof PatchError) throw fail("invalid-argument", "A field name is not valid.");
      throw err;
    }
    const bad = tops.filter((k) => PRIVILEGED.has(k));
    if (bad.length) throw fail("permission-denied", `These fields can only be changed by an admin: ${bad.join(", ")}.`);
    if (Object.prototype.hasOwnProperty.call(patch, "preferred_language")) {
      const lang = patch.preferred_language;
      if (lang !== null && !INTERFACE_LANGUAGES.has(lang)) throw fail("invalid-argument", "That interface language is not supported.");
    }
    const out = await withTx(pool, { type: "user", id: req.uid, source: "web" }, async (db) => {
      const doc = await mutateUser(db, req.uid, (u) => (u ? { ...applyExpanded(u, expandPatch(u, patch)), updated_at: nowIso(now()) } : null));
      if (!doc) throw fail("not-found", "Your profile has not been created yet.");
      return doc;
    });
    return done({ profile: out });
  }

  return {
    ensureProfile, linkOnSignIn, provisionOwner, listUsers, setUserStatus, addTeamMember, listSubAccountStaff, inviteSubAccountStaff, resendStaffInvite,
    updateSubAccountStaff, assignSubAccountStaff, removeSubAccountStaff, assignSubAccountOwner, createSubAccountInvite, getSubAccountInvite,
    acceptSubAccountInvite, listSubAccountInvites, revokeSubAccountInvite, updateOwnProfile, inviteByToken, accessMail, joinLink, provisionLogin, bootstrapFirstAdmin,
  };
}
