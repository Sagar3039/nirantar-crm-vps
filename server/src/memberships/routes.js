/**
 * Memberships API. Port of the memberGrantAccess / memberRevokeAccess / membershipsStaff / memberPortalInfo /
 * memberClaimFreeOffer / memberPortalSession / memberMarkLessonComplete callables and of the Firestore writes the
 * staff builder made directly (Course, CourseModule, Lesson, Offer delete). Permissions as Firebase: the "general"
 * module (staff actions need edit, like membershipsStaff's staffContext; deletes of offers need an explicit delete
 * grant like firestore.rules), reads need access to the sub-account; the memberships plan check is a hook
 * (repo.hooks.planAllows, billing).
 *
 * Staff (inside the authenticated /v1 scope), prefix /accounts/:a/memberships:
 *   GET    /content/:kind?course_id&module_id          kind = Course | CourseModule | Lesson -> { items }
 *   POST   /content/:kind, GET/PATCH /content/:kind/:id, DELETE /content/:kind/:id (course / module / lesson with
 *          their progress; a course is removed from offers and grants)
 *   POST   /content/:kind/order                         { orders: [{ id, order, module_id? }] } (drag and drop)
 *   GET    /courses/:id/lesson-count                    { count }
 *   GET    /offers, GET /offers/:id, POST /offers (saveOffer; with id = update), DELETE /offers/:id
 *   GET    /offers/:id/grants                           active grants of one offer
 *   GET    /members?cursor&limit&q&offer_id&status      { members, nextCursor } newest first
 *   POST   /members/lookup { ids }, POST /members/grants { memberIds }
 *   GET    /members/:id                                 memberDetail
 *   POST   /members/:id/resend-login                    login reminder e-mail (3 per member per hour)
 *   POST   /grant { offerId, email, name, sendWelcomeEmail }   POST /revoke { memberId, offerId? }
 *   GET    /stats
 *   POST   /accounts/:a/jobs/members-imports            { offerId, sendWelcome, fileName, decided } -> preparing job
 * Member portal (signed in with the member's Firebase ID token; no staff profile needed):
 *   GET    /portal/:a/session                           courses, lessons (drip), progress
 *   POST   /portal/:a/lessons/:lessonId/complete        { completed } -> { completed, course_progress }
 * Public (no sign-in; registered outside /v1 by membershipsPublicRoutes):
 *   GET    /membersPublic/:a/info                       portal name, free offers, paid offers (billing hook)
 *   POST   /membersPublic/:a/claim                      { offerId, email, name } join a free offer -> { ok, welcome_sent }
 *   POST   /membersPublic/:a/sign-in-link               { email, url? } the portal's "email me a sign-in link": an active
 *          member gets a Firebase sign-in link (Admin SDK, generateSignInWithEmailLink) by OUR email sender; anyone else
 *          gets the same answer and no email -> { ok, sent }. Replaces Firebase Auth emailing its own link.
 */
import { withTx } from "../db/tx.js";
import { InputError } from "../lib/contactModel.js";
import { isId } from "../lib/ids.js";
import { clientIp, hit } from "../lib/rateLimit.js";
import * as jobs from "../repo/jobs.js";
import { automatedSendsOff } from "../workflows/services.js";
import { registeredWorkflowService } from "../workflows/services.js";
import { sitesConfig } from "../sites/config.js";
import { composeMemberEmail, memberEmailContext } from "./email.js";
import { sharedAuthAdmin } from "../auth/firebaseAdmin.js";
import { renderMail } from "../admin/people.js";
import * as R from "./repo.js";
import * as M from "./model.js";

const GEN = (action) => ({ module: "general", action });
const KINDS = Object.keys(M.CONTENT);

function toHttp(HttpError, err) {
  if (err instanceof R.MembershipError) {
    const e = new HttpError(err.statusCode, err.code, err.message);
    if (err.reason) e.reason = err.reason;
    return e;
  }
  return err;
}

/** The login reminder (staff "Resend login", a known member claiming a free offer again). Never throws. */
async function sendLogin(db, { email, accountId, memberId, origin, trustedNames = true }) {
  try {
    const info = await memberEmailContext(db, { accountId, memberId, origin, trustedNames });
    if (!info) return { status: "failed", error: "Member not found.", at: new Date().toISOString() };
    const msg = composeMemberEmail({ kind: "login", ctx: info.ctx });
    if (!email) throw new Error("Email sending is not set up on the VPS (WORKFLOW_EMAIL_FROM and the AWS credentials).");
    await email.send({ accountId, to: info.member.email, ...msg, fromName: info.ctx.accountName || undefined, tags: { category: "membership" } });
    return { status: "sent", at: new Date().toISOString(), link: "portal", delivery: "platform_email" };
  } catch (err) {
    return { status: "failed", error: String(err?.message || "Email failed").slice(0, 300), at: new Date().toISOString() };
  }
}

export function membershipsRoutes(api, { pool, guard, HttpError, config = sitesConfig(), email = undefined }) {
  const mail = () => (email === undefined ? registeredWorkflowService("email") : email);
  const P = "/accounts/:accountId/memberships";
  const run = (fn) => async (req, reply) => {
    try { return await fn(req, reply); } catch (err) { throw toHttp(HttpError, err); }
  };
  const staff = async (req, action) => {
    const ctx = await guard(req, req.params.accountId, GEN(action));
    if (action !== "view") {
      const ok = await R.hooks.planAllows(pool, ctx.accountId);
      if (ok !== true) throw new HttpError(403, "permission-denied", String(ok || "Memberships are not included in this account's plan."));
    }
    return ctx;
  };
  const tx = (ctx, fn) => withTx(pool, ctx.actor, fn);
  const kindOf = (req) => {
    if (!KINDS.includes(req.params.kind)) throw new HttpError(404, "not-found", "Unknown content type.");
    return req.params.kind;
  };
  const subOf = (ctx) => ({ id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, name: ctx.subAccount?.name || "" });

  /* ---- content ---------------------------------------------------------------------------------------------- */

  api.get(`${P}/content/:kind`, run(async (req) => {
    const kind = kindOf(req);
    const ctx = await staff(req, "view");
    const q = req.query || {};
    const rows = await R.listContent(pool, ctx.accountId, kind, { courseId: isId(q.course_id) ? q.course_id : null, moduleId: isId(q.module_id) ? q.module_id : null });
    return { items: rows.map((r) => M.contentDoc(kind, r)) };
  }));

  api.get(`${P}/content/:kind/:id`, run(async (req) => {
    const kind = kindOf(req);
    const ctx = await staff(req, "view");
    const row = await R.getContent(pool, ctx.accountId, kind, req.params.id);
    if (!row) throw new HttpError(404, "not-found", "Not found in this account.");
    return { item: M.contentDoc(kind, row) };
  }));

  api.post(`${P}/content/:kind`, run(async (req, reply) => {
    const kind = kindOf(req);
    const ctx = await staff(req, "create");
    const { cols, data } = M.parseContentInput(kind, req.body, { create: true });
    const row = await tx(ctx, (db) => R.createContent(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, kind, cols, data }));
    return reply.code(201).send({ item: M.contentDoc(kind, row) });
  }));

  api.patch(`${P}/content/:kind/:id`, run(async (req) => {
    const kind = kindOf(req);
    const ctx = await staff(req, "edit");
    const { cols, data } = M.parseContentInput(kind, req.body || {});
    const row = await tx(ctx, (db) => R.updateContent(db, { accountId: ctx.accountId, kind, id: req.params.id, cols, data }));
    if (!row) throw new HttpError(404, "not-found", "Not found in this account.");
    return { item: M.contentDoc(kind, row) };
  }));

  api.post(`${P}/content/:kind/order`, run(async (req) => {
    const kind = kindOf(req);
    const ctx = await staff(req, "edit");
    const changed = await tx(ctx, (db) => R.setOrders(db, { accountId: ctx.accountId, kind, orders: req.body?.orders }));
    return { ok: true, changed };
  }));

  api.delete(`${P}/content/:kind/:id`, run(async (req) => {
    const kind = kindOf(req);
    const ctx = await staff(req, "edit");
    const map = { Course: "course", CourseModule: "module", Lesson: "lesson" };
    return tx(ctx, (db) => R.deleteContent(db, { accountId: ctx.accountId, kind: map[kind], id: req.params.id }));
  }));

  api.get(`${P}/courses/:id/lesson-count`, run(async (req) => {
    const ctx = await staff(req, "view");
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM lessons WHERE sub_account_id = $1 AND course_id = $2", [ctx.accountId, req.params.id]);
    return { count: rows[0].n };
  }));

  /* ---- offers ------------------------------------------------------------------------------------------------ */

  api.get(`${P}/offers`, run(async (req) => {
    const ctx = await staff(req, "view");
    const { rows } = await pool.query("SELECT * FROM offers WHERE sub_account_id = $1 ORDER BY created_at, id LIMIT 1000", [ctx.accountId]);
    return { offers: rows.map(M.offerDoc) };
  }));

  api.get(`${P}/offers/:id`, run(async (req) => {
    const ctx = await staff(req, "view");
    const row = await R.getOffer(pool, ctx.accountId, req.params.id);
    if (!row) throw new HttpError(404, "not-found", "Offer not found in this account.");
    return { offer: M.offerDoc(row) };
  }));

  api.post(`${P}/offers`, run(async (req) => {
    const ctx = await staff(req, "edit");
    if (!(await hit(pool, "member_offer_save", ctx.accountId, 60)).ok) throw new HttpError(429, "resource-exhausted", "Too many changes at once. Try again in a minute.");
    const offer = req.body?.offer ?? req.body;
    return tx(ctx, (db) => R.saveOffer(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, uid: ctx.uid, input: offer }));
  }));

  api.delete(`${P}/offers/:id`, run(async (req) => {
    const ctx = await staff(req, "delete");
    const r = await tx(ctx, (db) => db.query("DELETE FROM offers WHERE id = $1 AND sub_account_id = $2", [req.params.id, ctx.accountId]));
    if (!r.rowCount) throw new HttpError(404, "not-found", "Offer not found in this account.");
    return { ok: true };
  }));

  api.get(`${P}/offers/:id/grants`, run(async (req) => {
    const ctx = await staff(req, "view");
    const { rows } = await pool.query("SELECT * FROM member_access WHERE sub_account_id = $1 AND offer_id = $2 AND status = 'active' ORDER BY created_at DESC LIMIT 20000", [ctx.accountId, req.params.id]);
    return { grants: rows.map(M.grantDoc) };
  }));

  /* ---- members ----------------------------------------------------------------------------------------------- */

  api.get(`${P}/members`, run(async (req) => {
    const ctx = await staff(req, "view");
    const q = req.query || {};
    const r = await R.listMembers(pool, ctx.accountId, { cursor: q.cursor || null, limit: q.limit, q: q.q || "", offerId: isId(q.offer_id) ? q.offer_id : null, status: ["active", "revoked"].includes(q.status) ? q.status : null });
    return { members: r.rows.map(M.memberDoc), nextCursor: r.nextCursor };
  }));

  const idsOf = (v, what) => {
    if (!Array.isArray(v) || v.length > 1000) throw new InputError(`${what} must be a list of at most 1,000 ids.`);
    return [...new Set(v.map(String))].filter(isId);
  };

  api.post(`${P}/members/lookup`, run(async (req) => {
    const ctx = await staff(req, "view");
    const { rows } = await pool.query("SELECT * FROM members WHERE sub_account_id = $1 AND id = ANY ($2::text[])", [ctx.accountId, idsOf(req.body?.ids, "ids")]);
    return { members: rows.map(M.memberDoc) };
  }));

  api.post(`${P}/members/grants`, run(async (req) => {
    const ctx = await staff(req, "view");
    const { rows } = await pool.query("SELECT * FROM member_access WHERE sub_account_id = $1 AND member_id = ANY ($2::text[])", [ctx.accountId, idsOf(req.body?.memberIds, "memberIds")]);
    return { grants: rows.map(M.grantDoc) };
  }));

  api.get(`${P}/members/:id`, run(async (req) => {
    const ctx = await staff(req, "edit");
    return R.memberDetail(pool, ctx.accountId, req.params.id);
  }));

  api.post(`${P}/members/:id/resend-login`, run(async (req) => {
    const ctx = await staff(req, "edit");
    const member = await R.getMember(pool, ctx.accountId, req.params.id);
    if (!member) throw new HttpError(404, "not-found", "Member not found.");
    if (member.status !== "active") throw new HttpError(412, "failed-precondition", "This membership is revoked.");
    if (await R.overHourlyLimit(pool, "member_login_resend", `${ctx.accountId}|${member.id}`, M.LIMITS.resendPerMemberPerHour)) {
      throw new HttpError(429, "resource-exhausted", "A sign-in email was sent to this member several times in the last hour. Try again later.");
    }
    const result = await sendLogin(pool, { email: mail(), accountId: ctx.accountId, memberId: member.id, origin: config.origin });
    return { ok: result.status === "sent", email: result };
  }));

  api.post(`${P}/grant`, run(async (req) => {
    const ctx = await staff(req, "edit");
    const b = req.body || {};
    if (!(await hit(pool, "member_grant", ctx.accountId, 60)).ok) throw new HttpError(429, "resource-exhausted", "Too many grants at once. Try again in a minute.");
    const out = await tx(ctx, async (db) => {
      const offer = await R.getOffer(db, ctx.accountId, b.offerId);
      if (!offer) throw new HttpError(404, "not-found", "Offer not found in this account.");
      return R.grantAccess(db, { subAccount: subOf(ctx), offer, email: b.email, name: b.name, source: "manual", grantedBy: ctx.uid, actorUid: ctx.uid, sendWelcome: b.sendWelcomeEmail !== false, planChecked: true });
    });
    return { success: true, ...out };
  }));

  api.post(`${P}/revoke`, run(async (req) => {
    const ctx = await staff(req, "edit");
    const b = req.body || {};
    if (!isId(b.memberId)) throw new InputError("memberId is required.");
    const out = await tx(ctx, (db) => R.revokeAccess(db, { accountId: ctx.accountId, memberId: b.memberId, offerId: isId(b.offerId) ? b.offerId : null, reason: "manual" }));
    return { success: true, ...out };
  }));

  api.get(`${P}/stats`, run(async (req) => {
    const ctx = await staff(req, "view");
    return R.stats(pool, ctx.accountId);
  }));

  /* ---- members import (job) -------------------------------------------------------------------------------- */

  api.post("/accounts/:accountId/jobs/members-imports", run(async (req, reply) => {
    const ctx = await staff(req, "edit");
    const b = req.body || {};
    const offer = await R.getOffer(pool, ctx.accountId, b.offerId);
    if (!offer) throw new HttpError(404, "not-found", "Offer not found in this account.");
    const fileName = String(b.fileName || "members.csv").slice(0, 200);
    const skipped = Math.max(0, Number(b.decided?.skipped) || 0);
    const failed = Math.max(0, Number(b.decided?.failed) || 0);
    const sample = (Array.isArray(b.decided?.sample) ? b.decided.sample : []).slice(0, 100);
    const job = await tx(ctx, (db) => jobs.createJob(db, {
      accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type: "members_import", title: `Import members: ${fileName}`, fileName, items: null,
      createdBy: { uid: ctx.uid, name: ctx.actor.name || null }, params: { op: "members_import", offer_id: offer.id, offer_name: offer.name, send_welcome: b.sendWelcome === true },
      totalExtra: skipped + failed, stats: { processed: skipped + failed, skipped, failed, granted: 0 }, errors: sample, errorCount: failed,
    }));
    return reply.code(201).send({ actionId: job.id, partMaxRows: jobs.PART_MAX_ROWS, total: job.total, status: job.status, job: jobs.jobDoc(job) });
  }));

  /* ---- member portal (the member's own Firebase sign-in) ----------------------------------------------------- */

  const portalMember = async (db, req) => {
    const accountId = String(req.params.accountId || "");
    if (!isId(accountId)) throw new InputError("accountId is required.");
    const ok = await R.hooks.planAllows(db, accountId);
    if (ok !== true) throw new HttpError(403, "permission-denied", String(ok || "Memberships are not included in this account's plan."));
    return R.activeMemberFor(db, accountId, req.token);
  };

  api.get("/portal/:accountId/session", run(async (req) => withTx(pool, { type: "member", id: req.uid, source: "portal" }, async (db) => {
    const member = await portalMember(db, req);
    return R.buildPortalSession(db, req.params.accountId, member, { origin: config.origin });
  })));

  api.post("/portal/:accountId/lessons/:lessonId/complete", run(async (req) => withTx(pool, { type: "member", id: req.uid, source: "portal" }, async (db) => {
    const member = await portalMember(db, req);
    const out = await R.markLessonComplete(db, req.params.accountId, member, req.params.lessonId, req.body?.completed !== false);
    return { success: true, ...out };
  })));
}

/** Public member-portal endpoints (no sign-in). Registered outside the /v1 auth scope. */
export function membershipsPublicRoutes(app, { pool, config = sitesConfig(), email = undefined, env = process.env, authAdmin = undefined }) {
  const mail = () => (email === undefined ? registeredWorkflowService("email") : email);
  const admin = () => (authAdmin === undefined ? sharedAuthAdmin() : authAdmin);
  const err = (reply, status, code, message) => reply.code(status).send({ error: { code, message } });

  app.get("/membersPublic/:accountId/info", async (req, reply) => {
    const accountId = String(req.params.accountId || "");
    if (!isId(accountId)) return err(reply, 400, "invalid-argument", "accountId is required.");
    if (!(await hit(pool, "member_portal_info", accountId, 300)).ok) return err(reply, 429, "resource-exhausted", "Too many requests. Try again in a minute.");
    const ok = await R.hooks.planAllows(pool, accountId);
    if (ok !== true) return err(reply, 403, "permission-denied", String(ok || "Memberships are not included in this account's plan."));
    try {
      return await R.portalInfo(pool, accountId);
    } catch (e) {
      if (e instanceof R.MembershipError) return err(reply, e.statusCode, e.code, e.message);
      throw e;
    }
  });

  app.post("/membersPublic/:accountId/claim", { bodyLimit: 16 * 1024 }, async (req, reply) => {
    const accountId = String(req.params.accountId || "");
    const b = req.body && typeof req.body === "object" ? req.body : {};
    if (!isId(accountId)) return err(reply, 400, "invalid-argument", "accountId is required.");
    const offerId = String(b.offerId ?? "").trim();
    if (!isId(offerId)) return err(reply, 400, "invalid-argument", "offerId is required.");
    const address = M.normalizeEmail(b.email);
    if (!M.validEmail(address)) return err(reply, 400, "invalid-argument", "Enter a valid email address.");
    const { rows: [sub] } = await pool.query("SELECT id, agency_id, name FROM sub_accounts WHERE id = $1", [accountId]);
    if (!sub) return err(reply, 404, "not-found", "This member portal does not exist.");
    const plan = await R.hooks.planAllows(pool, accountId);
    if (plan !== true) return err(reply, 403, "permission-denied", String(plan || "Memberships are not included in this account's plan."));
    const offer = await R.getOffer(pool, accountId, offerId);
    if (!offer || offer.status !== "active" || offer.price_type !== "free") return err(reply, 404, "not-found", "This free offer is not available.");
    if (!(await hit(pool, "member_claim", accountId, M.LIMITS.claimPerAccountPerMinute)).ok) return err(reply, 429, "resource-exhausted", "Too many requests. Please try again later.");
    const ip = clientIp(req);
    if (ip && (await R.overHourlyLimit(pool, "member_claim_ip", ip, M.LIMITS.claimPerIpPerHour))) return err(reply, 429, "resource-exhausted", "Too many requests. Please try again later.");
    if (await R.overHourlyLimit(pool, "member_claim_email", address, M.LIMITS.claimPerEmailPerHour)) return err(reply, 429, "resource-exhausted", "Too many requests for this email address. Please try again later.");
    let welcomeSent = false;
    try {
      const res = await withTx(pool, { type: "member", id: "portal", source: "portal" }, (db) => R.grantAccess(db, { subAccount: sub, offer, email: address, name: b.name, source: "free", planChecked: true }));
      if (res.newGrant) welcomeSent = res.welcome_email?.status === "pending";
      else if (!res.skipped && !automatedSendsOff(env)) {
        welcomeSent = (await sendLogin(pool, { email: mail(), accountId, memberId: res.memberId, origin: config.origin, trustedNames: false })).status === "sent";
      }
    } catch (e) {
      // A revoked member: the same answer as everyone else (nothing tells the caller who is a member).
      if (!(e instanceof R.MembershipError) || !["permission-denied", "failed-precondition"].includes(e.code)) throw e;
    }
    return { ok: true, success: true, welcome_sent: welcomeSent };
  });

  /** Where the link brings the member back: the portal page they asked from (this sub-account's portal only). */
  const continueUrlFor = (accountId, raw) => {
    const portal = `${String(config.origin || "").replace(/\/+$/, "")}/portal/${accountId}`;
    try {
      const u = new URL(String(raw || ""));
      if (u.origin === new URL(portal).origin && u.pathname === `/portal/${accountId}`) return u.toString();
    } catch { /* not a URL: the portal home */ }
    return portal;
  };

  app.post("/membersPublic/:accountId/sign-in-link", { bodyLimit: 8 * 1024 }, async (req, reply) => {
    const started = Date.now();
    const accountId = String(req.params.accountId || "");
    const b = req.body && typeof req.body === "object" ? req.body : {};
    if (!isId(accountId)) return err(reply, 400, "invalid-argument", "accountId is required.");
    const address = M.normalizeEmail(b.email);
    if (!M.validEmail(address)) return err(reply, 400, "invalid-argument", "Enter a valid email address.");
    const { rows: [sub] } = await pool.query("SELECT id, name, data FROM sub_accounts WHERE id = $1", [accountId]);
    if (!sub) return err(reply, 404, "not-found", "This member portal does not exist.");
    const plan = await R.hooks.planAllows(pool, accountId);
    if (plan !== true) return err(reply, 403, "permission-denied", String(plan || "Memberships are not included in this account's plan."));
    const ip = clientIp(req);
    if (ip && (await R.overHourlyLimit(pool, "member_link_ip", ip, M.LIMITS.linkPerIpPerHour))) return err(reply, 429, "resource-exhausted", "Too many sign-in links asked for. Try again later.");
    if (await R.overHourlyLimit(pool, "member_link_email", `${accountId}|${address}`, M.LIMITS.linkPerEmailPerHour)) return err(reply, 429, "resource-exhausted", "Too many sign-in links for this email address. Try again later.");
    const auth = admin();
    const sender = mail();
    if (!auth?.enabled || !sender) return err(reply, 503, "unavailable", "Sign-in links can't be emailed from this server right now.");
    let sent = true; // the same answer for members and everyone else (nothing tells the caller who is a member)
    const { rows: [member] } = await pool.query("SELECT id, status FROM members WHERE sub_account_id = $1 AND email = $2", [accountId, address]);
    if (member && member.status === "active") {
      const brand = M.plainText(sub.data?.business_name || sub.name, 80) || "your member portal";
      try {
        const link = await auth.signInLink(address, continueUrlFor(accountId, b.url));
        const m = renderMail({
          subject: `Sign in to ${brand}`, heading: "Your sign-in link",
          intro: `Use the button below to sign in to ${brand}. It works once and expires soon.`,
          cta: { label: "Sign in", url: link }, footer: "If you did not ask to sign in, ignore this email.",
        }, { brand });
        await sender.send({ accountId, to: address, subject: m.subject, html: m.html, text: m.text, fromName: brand, tags: { category: "membership" } });
      } catch (e) {
        req.log?.warn?.(`[memberships] sign-in link not sent: ${e?.message || e}`);
        sent = false;
      }
    }
    // answer in about the same time either way
    const wait = 400 - (Date.now() - started);
    if (wait > 0) await new Promise((r) => { setTimeout(r, wait); });
    return { ok: true, sent };
  });
}
