/**
 * The support desk on the VPS (docs/vps/SUPPORT_DESK.md): wiring of src/support/desk/* into the `support` callable,
 * the public web form / satisfaction survey, email-to-case and the worker.
 *
 *   getDesk(pool, opts)                one desk per pool: the support store, the support mailer, bell alerts, events
 *   deskCallables(...)                 the `support` callable's desk actions (user: entitlement, csat; team: desk_*)
 *   afterSupportAction(...)            the case follows what the vendored service did (create, reply, solve, admin_*)
 *   supportPublicRoutes(app, ...)      POST /v1/public/support/web-form, GET|POST /v1/public/support/feedback
 *   receiveDeskEmail(pool, inbox, e)   src/email/inbound.js: mail to the support inbox
 *   startSupportDeskWorker(pool, ...)  the minute tick (auto-assign, SLA warnings / breaches, L1 -> L2, auto-close)
 */
import { createRequire } from "node:module";
import { createDesk } from "./desk/service.js";
import { createTicketEvents, directDelivery } from "./desk/events.js";
import { caseReplyAddress, csatToken, readCsatToken, supportInbox } from "./desk/inbox.js";
import { receiveSupportEmail } from "./desk/email.js";
import * as DM from "./desk/model.js";
import { supportStore, emailOf } from "./index.js";
import { supportMailer } from "./mail.js";
import { getUserDoc } from "../repo/tenancy.js";
import { HOUR, clientIp, failures, hit, ipHash } from "../lib/rateLimit.js";

const require = createRequire(import.meta.url);
const { createNotifier } = require("../apps/fb/notify.cjs");
const LM = require("./vendor/model.cjs");
const SM = require("./vendor/suggestionModel.cjs");

const desks = new WeakMap();
const actorOf = (uid, profile, type = "agent") => ({ type, uid: uid || null, name: (profile && SM.profileName(profile)) || null });

/** One desk per pool. opts: { config, env, email (tests: the e-mail service), log } */
export function getDesk(pool, { config = {}, env = process.env, log = (m) => console.warn(m) } = {}) {
  if (desks.has(pool)) return desks.get(pool);
  const store = supportStore(pool);
  const notifier = createNotifier(() => store, { queueEmails: true });
  const inbox = supportInbox(env, { secret: config.supportDeskSecret || "" });
  const secret = inbox.secret;
  let mailer;
  const mail = () => (mailer === undefined ? (mailer = supportMailer({ email: emailOf(pool, config, env), env })) : mailer);
  const emit = createTicketEvents({ deliver: (type, payload) => directDelivery({ mailer: mail() })(type, payload), log });
  let desk = null;
  /** Bell (+ the queued notification e-mail with the person's switches) for managers / the assigned agent. */
  async function alerts({ kind, uids = null, case: c, title, body }) {
    const to = uids?.length ? uids : await desk.managers();
    const minute = Math.floor(Date.now() / 60000);
    for (const uid of to) {
      await notifier.writeNotification(uid, {
        type: `support_desk_${kind}`, title: String(title).slice(0, 300), body: String(body || "").slice(0, 500), link: `/platform/support-desk?case=${c.id}`, record_id: c.id, sub_account_id: null,
      }, `support_desk_${kind}_${c.id}_${uid}_${minute}`, { email: kind === "warning" ? false : { id: `support_desk_${kind}_${c.id}_${minute}`, text: body, rows: [["Case", `#${c.number}`]], platform: true } });
    }
  }
  desk = createDesk({
    pool, store, emit, alerts, log, mailer: () => mail(),
    csatPath: (c) => { const t = csatToken(secret, c.id); return t ? `/help-desk/feedback/${t}` : null; },
    replyTo: (c) => caseReplyAddress(inbox, c.id),
  });
  desk.inbox = inbox;
  desk.secret = secret;
  desks.set(pool, desk);
  return desk;
}

/* ---- the case follows the vendored service --------------------------------------------------------------------- */

/** Before a `support` action. Throws DeskError (the callable turns it into its error). */
export async function beforeSupportAction(desk, action, { uid, profile, data, isAdmin }) {
  if (action === "create" && !isAdmin) await desk.assertCanOpen(profile, uid, data.accountId);
  if (action === "reply") {
    const c = await desk.findCase(data.requestId);
    if (c && c.requester_uid === uid) await desk.assertCanReply(c.id);
  }
}

/** After a `support` action succeeded: the case catches up. Never fails the action (logged). Returns extra answer fields. */
export async function afterSupportAction(desk, action, { uid, profile, data, out, log = (m) => console.warn(m) }) {
  try {
    const agent = actorOf(uid, profile, "agent");
    const customer = actorOf(uid, profile, "customer");
    const quiet = (p) => p.catch((err) => { if (!(err instanceof DM.DeskError)) throw err; return null; });
    if (action === "create" && out?.request?.id) {
      const c = await desk.openCase(out.request.id, { channel: "widget", actor: customer, profile, severity: data.severity, module: data.module });
      return { case: c ? { number: Number(c.number), severity: c.severity, status: c.status } : null };
    }
    if (action === "reply" && data.requestId) await desk.onCustomerMessage(data.requestId, customer, { skipLegacy: true });
    if (action === "solve" && data.requestId) {
      const c = await desk.findCase(data.requestId);
      if (c && DM.isOpenState(c.status)) await quiet(desk.transition(c.id, "resolved", { actor: customer, summary: "Marked solved by the customer.", skipLegacy: true }));
    }
    if (action === "admin_reply" && data.requestId && (await desk.findCase(data.requestId))) {
      await desk.onAgentReply(data.requestId, agent, { then: data.solve === true ? "resolved" : "waiting_on_customer", skipLegacy: true });
    }
    if (action === "admin_note" && data.requestId && (await desk.findCase(data.requestId))) {
      await desk.noteEvent?.(data.requestId, agent, out?.note?.id);
    }
    if (action === "admin_update" && data.requestId) {
      const c = await desk.findCase(data.requestId);
      const ch = data.changes && typeof data.changes === "object" ? data.changes : {};
      if (c && ch.status) {
        const to = ch.status === "answered" ? "waiting_on_customer" : ch.status === "solved" ? "resolved" : DM.DONE_STATES.includes(c.status) ? "reopened" : c.status === "waiting_on_customer" ? "in_progress" : null;
        if (to && to !== c.status) await quiet(desk.transition(c.id, to, { actor: agent, skipLegacy: true }));
      }
      if (c && ch.priority && DM.severityFromPriority(ch.priority)) await quiet(desk.update(c.id, { severity: DM.severityFromPriority(ch.priority) }, agent));
      if (c && ch.assignee !== undefined) await quiet(desk.assign(c.id, ch.assignee || null, agent));
    }
    if (action === "get" && out?.request?.id) {
      const c = await desk.findCase(out.request.id);
      if (c && c.requester_uid === uid) return { case: await customerView(desk, c) };
    }
  } catch (err) {
    log(`[support-desk] ${action}: the case did not catch up: ${err.message}`);
  }
  return null;
}

/** What the customer sees of their case: number, stage, severity, reopen window, rating. */
async function customerView(desk, c) {
  const s = await desk.settings();
  const until = DM.reopenUntil(c, s.reopen_days);
  return {
    number: Number(c.number), status: c.status, status_label: DM.STATE_LABELS[c.status], severity: c.severity, tier: c.tier,
    reopen_until: until && DM.DONE_STATES.includes(c.status) ? new Date(until).toISOString() : null,
    can_reopen: DM.canReopen(c, Date.now(), s.reopen_days), can_rate: DM.DONE_STATES.includes(c.status) && !c.csat_score,
    csat_score: c.csat_score ?? null, merged: Boolean(c.merged_into),
  };
}

/* ---- the desk actions of the `support` callable ------------------------------------------------------------------ */

/**
 * USER: anybody who may use support. TEAM: platform admins (the callable checks). Each gets ({ viewer, caller, profile,
 * data }) and the vendored `support` service (thread, replies, notes).
 */
export function deskCallables({ desk, support }) {
  const own = async (uid, requestId) => {
    const c = await desk.findCase(requestId);
    if (!c || c.requester_uid !== uid) throw new DM.DeskError("not-found", "This request no longer exists.");
    return c;
  };
  const agentOf = ({ viewer, profile }) => actorOf(viewer.uid, profile, "agent");
  const withThread = async ({ viewer }, caseId) => {
    const [d, thread] = await Promise.all([desk.detail(caseId), support.adminGet({ viewer, requestId: caseId }).catch(() => null)]);
    return { ...d, request: thread?.request || null, messages: thread?.messages || { items: [], nextCursor: null } };
  };
  async function reply(ctx, caseId, text, { then = "waiting_on_customer", summary = "" } = {}) {
    const { viewer, caller, profile } = ctx;
    const c = await desk.caseOf(caseId);
    await support.adminReply({ viewer, caller, profile, requestId: c.id, data: { message: text, ...(then === "resolved" ? { solve: true } : {}) } });
    await desk.onAgentReply(c.id, agentOf(ctx), { then, summary, text, skipLegacy: then === "resolved" || then === "waiting_on_customer" });
  }

  const USER = {
    entitlement: async ({ viewer, profile, data }) => ({ entitlement: await desk.entitlementForProfile(profile, viewer.uid, data.accountId) }),
    csat: async ({ viewer, profile, data }) => {
      const c = await own(viewer.uid, data.requestId);
      await desk.csat(c.id, { score: data.score, comment: data.comment }, actorOf(viewer.uid, profile, "customer"));
      return { case: await customerView(desk, await desk.caseOf(c.id)) };
    },
  };

  const TEAM = {
    desk_counts: async ({ viewer }) => ({ ...(await desk.counts(viewer.uid)), presence: await desk.presenceOf(viewer.uid) }),
    desk_queue: ({ viewer, data }) => desk.queue({ ...data, uid: viewer.uid }),
    desk_case: (ctx) => withThread(ctx, ctx.data.caseId),
    desk_transition: async (ctx) => {
      await desk.transition(ctx.data.caseId, ctx.data.to, { actor: agentOf(ctx), reason: ctx.data.reason || "", summary: ctx.data.summary || "" });
      return withThread(ctx, ctx.data.caseId);
    },
    desk_update: async (ctx) => { await desk.update(ctx.data.caseId, ctx.data.changes || {}, agentOf(ctx)); return withThread(ctx, ctx.data.caseId); },
    desk_assign: async (ctx) => { await desk.assign(ctx.data.caseId, ctx.data.assignee || null, agentOf(ctx)); return withThread(ctx, ctx.data.caseId); },
    desk_reply: async (ctx) => {
      const text = LM.checkMessage(ctx.data.message);
      const then = DM.STATES.includes(ctx.data.then) ? ctx.data.then : "waiting_on_customer";
      await reply(ctx, ctx.data.caseId, text, { then, summary: ctx.data.summary || "" });
      return withThread(ctx, ctx.data.caseId);
    },
    desk_note: async (ctx) => {
      const { viewer, caller, profile, data } = ctx;
      const out = await support.adminNote({ viewer, caller, profile, requestId: data.caseId, data: { body: data.body } });
      await desk.noteEvent(data.caseId, agentOf(ctx), out?.note?.id);
      return withThread(ctx, data.caseId);
    },
    desk_escalate: async (ctx) => {
      await desk.escalate(ctx.data.caseId, { to: ctx.data.to, summary: ctx.data.summary, war_room: ctx.data.war_room === true }, agentOf(ctx));
      return withThread(ctx, ctx.data.caseId);
    },
    desk_merge: async (ctx) => {
      const n = Number(String(ctx.data.into || "").replace(/^#/, ""));
      const target = Number.isInteger(n) && n > 0 ? await desk.caseByNumber(n) : await desk.findCase(ctx.data.into);
      if (!target) throw DM.bad("No case with that number.");
      await desk.merge(ctx.data.caseId, target.id, agentOf(ctx));
      return withThread(ctx, ctx.data.caseId);
    },
    desk_bulk: (ctx) => desk.bulk(ctx.data.caseIds, ctx.data.op, ctx.data.value, agentOf(ctx)),
    desk_apply_macro: async (ctx) => {
      const m = await desk.macroOf(ctx.data.macroId);
      const c = await desk.caseOf(ctx.data.caseId);
      const actor = agentOf(ctx);
      if (m.set_severity && m.set_severity !== c.severity) await desk.update(c.id, { severity: m.set_severity }, actor);
      const text = desk.fillMacro(m.body, c, actor).trim();
      if (text) await reply(ctx, c.id, LM.checkMessage(text), { then: m.set_status || "waiting_on_customer" });
      else if (m.set_status && m.set_status !== c.status) await desk.transition(c.id, m.set_status, { actor });
      return withThread(ctx, c.id);
    },
    desk_macros: () => desk.listMacros(),
    desk_macro_save: (ctx) => desk.saveMacro(ctx.data.macro || {}, agentOf(ctx)).then((macro) => ({ macro })),
    desk_macro_delete: (ctx) => desk.deleteMacro(ctx.data.macroId),
    desk_breach_reason: async (ctx) => {
      await desk.setBreachReason(ctx.data.caseId, { milestone: ctx.data.milestone, reason: ctx.data.reason, note: ctx.data.note }, agentOf(ctx));
      return withThread(ctx, ctx.data.caseId);
    },
    desk_reports: (ctx) => desk.reports({ from: ctx.data.from, to: ctx.data.to }),
    desk_settings: async () => ({ settings: await desk.settings({ fresh: true }), defaults: DM.defaultSettings(), inbox: desk.inbox.address || null }),
    desk_settings_save: async (ctx) => ({ settings: await desk.saveSettings(ctx.data.settings || {}, agentOf(ctx)) }),
    desk_entitlements: (ctx) => desk.listEntitlements({ search: ctx.data.search, cursor: ctx.data.cursor }),
    desk_entitlement_save: async (ctx) => ({ entitlement: await desk.setEntitlement(ctx.data.agencyId, ctx.data.entitlement || {}, agentOf(ctx)) }),
    desk_agents: () => desk.listAgents(),
    desk_agent_save: async (ctx) => ({ agent: await desk.saveAgent(ctx.data.agent || {}, agentOf(ctx)) }),
    desk_presence: (ctx) => desk.setPresence(ctx.viewer.uid, ctx.data.presence),
  };
  return { USER, TEAM };
}

/* ---- public: web form + satisfaction survey ---------------------------------------------------------------------- */

async function perDay(pool, bucket, key, limit) {
  const { rows } = await pool.query(
    `INSERT INTO support_daily_limits AS l (bucket, key, day, count) VALUES ($1, $2, current_date, 1)
     ON CONFLICT (bucket, key, day) DO UPDATE SET count = l.count + 1 WHERE l.count + 1 <= $3 RETURNING count`,
    [bucket, String(key), limit],
  );
  return Boolean(rows[0]);
}

/**
 * POST /v1/public/support/web-form  { name, email, subject, message, module, severity, environment, website (honeypot) }
 *   -> { ok: true, number } | { ok: false, upgrade: true } (the address has no plan with cases) | 400 / 429
 *   The case is created for the login with that address (its agency's plan decides) and marked "unverified sender":
 *   whoever typed the address gets nothing back but the acknowledgement e-mail to that address.
 * GET  /v1/public/support/feedback?t=<token>   -> { number, subject, rated, score }
 * POST /v1/public/support/feedback { t, score, comment } -> { ok: true }
 *   Survey links: 30 calls a minute per address, and an address that sent 10 invalid links in an hour is refused
 *   (429) until the hour is over, valid links included.
 */
export function supportPublicRoutes(app, { pool, config = {}, env = process.env }) {
  const desk = () => getDesk(pool, { config, env });
  const fail = (reply, code, message) => reply.code(code).send({ error: { code: code === 429 ? "resource-exhausted" : "invalid-argument", message } });
  /** The case of a survey link, or a reply already sent (429 / 404). Invalid links count towards the lockout. */
  async function surveyCase(req, reply, token) {
    const ip = ipHash(clientIp(req) || "unknown");
    if (!(await hit(pool, "support_feedback_ip", ip, 30)).ok) { fail(reply, 429, "Too many requests. Try again in a minute."); return null; }
    if ((await failures(pool, "support_feedback_bad", ip, { windowMs: HOUR })) >= 10) { fail(reply, 429, "Too many invalid survey links from here. Try again in an hour."); return null; }
    const d = desk();
    const caseId = readCsatToken(d.secret, token);
    const c = caseId ? await d.findCase(caseId) : null;
    if (!c) {
      await hit(pool, "support_feedback_bad", ip, 10, { windowMs: HOUR });
      fail(reply, 404, "This survey link is not valid any more.");
      return null;
    }
    return { d, c };
  }

  app.post("/v1/public/support/web-form", { bodyLimit: 64 * 1024 }, async (req, reply) => {
    const b = req.body && typeof req.body === "object" ? req.body : {};
    if (b.website) return reply.send({ ok: true }); // a bot filled the hidden field
    const ip = ipHash(clientIp(req) || "unknown");
    if (!(await perDay(pool, "support_webform_ip", ip, 20))) return fail(reply, 429, "Too many requests from here today. Try again tomorrow, or e-mail us.");
    const email = LM.cleanEmail(b.email);
    if (!email) return fail(reply, 400, "Enter the e-mail address of your Inasuitcase login.");
    let subject;
    let message;
    try {
      subject = LM.checkText(b.subject, "Subject", { min: LM.LIMITS.subjectMin, max: LM.LIMITS.subjectMax });
      message = LM.checkMessage(b.message);
    } catch (err) {
      return fail(reply, 400, err.message);
    }
    const environment = SM.plainText(b.environment).slice(0, 300);
    if (!(await perDay(pool, "support_webform_email", email.toLowerCase(), 5))) return fail(reply, 429, "You can send 5 requests a day with this form. Reply to one of your cases instead.");
    const d = desk();
    const { rows } = await pool.query("SELECT id FROM users WHERE email = $1 AND COALESCE(status, 'active') = 'active' ORDER BY id LIMIT 1", [email]);
    const uid = rows[0]?.id || null;
    const profile = uid ? await getUserDoc(pool, uid) : null;
    const ent = profile ? await d.entitlementForProfile(profile, uid, null) : null;
    if (!ent?.capabilities?.open_case) return reply.send({ ok: false, upgrade: true });
    const agency = profile.agency_id ? (await pool.query("SELECT name FROM agencies WHERE id = $1", [profile.agency_id])).rows[0] : null;
    const name = SM.plainText(b.name).slice(0, 120) || SM.profileName(profile) || email.split("@")[0];
    const requestId = await d.createRequestDoc({
      subject, message: environment ? `${message}\n\nEnvironment: ${environment}` : message,
      requester: { uid, name, email, role: profile.role || "" }, agencyId: profile.agency_id || null, agencyName: agency?.name || "",
      topic: b.module === "billing" ? "billing" : "other",
    });
    const c = await d.openCase(requestId, {
      channel: "web_form", actor: { type: "customer", uid, name }, profile, verified: false,
      severity: DM.SEVERITIES.includes(b.severity) ? b.severity : null, module: DM.cleanModule(b.module),
    });
    return reply.send({ ok: true, number: Number(c.number) });
  });

  app.get("/v1/public/support/feedback", async (req, reply) => {
    const found = await surveyCase(req, reply, req.query?.t);
    if (!found) return reply;
    const { c } = found;
    return reply.send({ number: Number(c.number), subject: c.subject, rated: Boolean(c.csat_score), score: c.csat_score ?? null });
  });

  app.post("/v1/public/support/feedback", { bodyLimit: 16 * 1024 }, async (req, reply) => {
    const b = req.body && typeof req.body === "object" ? req.body : {};
    const found = await surveyCase(req, reply, b.t);
    if (!found) return reply;
    const { d, c } = found;
    try {
      await d.csat(c.id, { score: b.score, comment: b.comment }, { type: "customer", uid: c.requester_uid || null, name: c.requester_name || null });
    } catch (err) {
      if (err instanceof DM.DeskError) return reply.code(err.code === "already-exists" ? 409 : 400).send({ error: { code: err.code, message: err.message } });
      throw err;
    }
    return reply.send({ ok: true });
  });
}

/* ---- email-to-case / worker -------------------------------------------------------------------------------------- */

export function receiveDeskEmail(pool, inbox, email, { config = {}, env = process.env } = {}) {
  const desk = getDesk(pool, { config, env });
  return receiveSupportEmail(pool, { desk, inbox: inbox || desk.inbox, getUserDoc }, email);
}

/** Worker: the desk's minute (SUPPORT_DESK_WORKER=off disables it). */
export function startSupportDeskWorker(pool, { config = {}, env = process.env, log = () => {} } = {}) {
  if (env.SUPPORT_DESK_WORKER === "off") return { tick: async () => null, stop() {} };
  const desk = getDesk(pool, { config, env, log });
  let busy = false;
  const tick = async () => {
    if (busy) return null;
    busy = true;
    try {
      const out = await desk.tick();
      if (out.assigned || out.warnings || out.breaches || out.escalated || out.closed) log(`[support-desk] ${JSON.stringify(out)}`);
      return out;
    } catch (err) {
      log(`[support-desk] tick failed: ${err.message}`);
      return null;
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, 60000);
  timer.unref?.();
  return { tick, stop() { clearInterval(timer); } };
}
