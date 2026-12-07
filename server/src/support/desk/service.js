/**
 * Support desk service (Phase 3, docs/vps/SUPPORT_DESK.md): the case layer over the support requests of the vendored
 * service (vendor/service.cjs). The request keeps the thread (messages, screenshots, notes) and the old open / answered
 * / solved status; the case row (support_cases) carries the lifecycle, severity, tier, routing and SLA clocks, and every
 * change writes the immutable timeline (case_events).
 *
 *   createDesk({ pool, store, emit, alerts, now, log }) ->
 *     settings / saveSettings                         platform_settings "support_desk" over the model.js defaults
 *     entitlementForAgency / entitlementForProfile    Free / Gold / Platinum, grace, override (model.resolveEntitlement)
 *     openCase / transition / onAgentReply / onCustomerMessage / assign / update / escalate / merge / csat / bulk
 *     route(caseId)                                   queue + load-balanced agent (routing.js), sticky on reopen
 *     queue / detail / reports                        the agent console
 *     tick()                                          the worker minute: auto-assign, SLA alerts, L1 -> L2 timers, auto-close
 *
 * The old request follows the case: its status is legacyStatusOf(case status) (with the thread's status line), its
 * priority / assignee mirror severity / agent, so the customer pages and the old inbox keep working unchanged.
 */
import { createRequire } from "node:module";
import * as M from "./model.js";
import * as SLA from "./sla.js";
import { waitingPlan, closeDateLabel } from "./waiting.js";
import { buildDigest, digestDue } from "./digest.js";
import { pickAgent, pickQueue, escalationAfter } from "./routing.js";
import { businessMinutesBetween, describeCalendar, describeMinutes } from "./clock.js";
import { getAgencyDoc, getPlatformSetting, getSubAccountDoc, getUserDoc, upsertPlatformSetting } from "../../repo/tenancy.js";

const require = createRequire(import.meta.url);
const guard = require("../guardShim.cjs");
const LM = require("../vendor/model.cjs");
const SM = require("../vendor/suggestionModel.cjs");

const DAY = 86400000;
const SETTINGS_ID = "support_desk";
const PAGE = 50;
const TICK_LOCK = 727_301;
const OPEN_SQL = "('new','triage','assigned','in_progress','waiting_on_customer','escalated','reopened')";
const idOk = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const iso = (t) => new Date(t).toISOString();
const clip = (v, n) => SM.plainText(v, { multiline: true }).slice(0, n);
const SYSTEM = Object.freeze({ type: "system", uid: null, name: "Support desk" });

export function createDesk({ pool, store, emit = async () => null, alerts = async () => null, mailer = () => null, now = () => Date.now(), log = () => {}, csatPath = () => null, replyTo = () => null }) {
  let cached = null;
  const requests = () => store.collection("SupportRequest");
  const messages = () => store.collection("SupportMessage");

  async function tx(fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const event = (db, caseId, actor, type, { from = null, to = null, payload = {}, at = null } = {}) => db.query(
    `INSERT INTO case_events (case_id, at, actor_type, actor_uid, actor_name, type, from_status, to_status, payload)
     VALUES ($1, COALESCE($2::timestamptz, clock_timestamp()), $3, $4, $5, $6, $7, $8, $9)`,
    [caseId, at, actor?.type || "system", actor?.uid || null, actor?.name || null, type, from, to, JSON.stringify(payload || {})],
  );

  // ------------------------------------------------------------------ settings ----

  async function settings({ fresh = false } = {}) {
    if (!fresh && cached && cached.at > now() - 15000) return cached.value;
    let value;
    try {
      value = M.cleanSettings((await getPlatformSetting(pool, SETTINGS_ID)) || {});
    } catch (err) {
      log(`[support-desk] stored settings are invalid, defaults used: ${err.message}`);
      value = M.defaultSettings();
    }
    cached = { at: now(), value };
    return value;
  }
  async function saveSettings(raw, actor) {
    const clean = M.cleanSettings(raw);
    await upsertPlatformSetting(pool, SETTINGS_ID, { ...clean, updated_at: iso(now()), updated_by: actor?.uid || null });
    cached = null;
    return clean;
  }

  // ------------------------------------------------------------------ entitlement ----

  /** The agency's subscription (billing_accounts, scope agency): { status, plan_id, past_due_since } or null. */
  async function billingOf(agencyId) {
    if (!agencyId) return null;
    const { rows } = await pool.query(
      "SELECT status, plan_id, doc->'past_due_since' AS past_due_since FROM billing_accounts WHERE scope = 'agency' AND owner_id = $1 LIMIT 1", [agencyId]);
    return rows[0] || null;
  }

  async function entitlementForAgency(agencyId, s = null) {
    const st = s || (await settings());
    const [row, billing] = agencyId
      ? await Promise.all([pool.query("SELECT * FROM support_entitlements WHERE agency_id = $1", [agencyId]).then((r) => r.rows[0]), billingOf(agencyId)])
      : [null, null];
    return { agency_id: agencyId || null, ...M.resolveEntitlement(row, st, now(), billing) };
  }

  /** The agency a person asks for: the sub-account they write from (one they can open), else their own agency. */
  async function agencyOf(profile, uid, accountId) {
    if (idOk(accountId)) {
      const sub = await getSubAccountDoc(pool, accountId);
      if (sub && guard.canReachSubAccount(profile, { ...sub, id: accountId }, uid)) return sub.agency_id || profile?.agency_id || null;
    }
    return profile?.agency_id || null;
  }

  async function entitlementForProfile(profile, uid, accountId) {
    const s = await settings();
    if (guard.isPlatformAdmin(profile)) return { agency_id: null, ...M.resolveEntitlement({ plan: "platinum", override_tier: "platinum" }, s, now()), staff: true };
    const e = await entitlementForAgency(await agencyOf(profile, uid, accountId), s);
    const hours = describeCalendar(M.calendarOf(s, s.sla.gold?.calendar));
    return { ...e, chat_hours: e.capabilities.live_chat === "business_hours" ? hours : e.capabilities.live_chat === "24x7" ? "24x7" : null };
  }

  async function assertCanOpen(profile, uid, accountId) {
    const e = await entitlementForProfile(profile, uid, accountId);
    if (!e.capabilities.open_case) {
      throw new M.DeskError("failed-precondition", e.status === "downgraded"
        ? "Your plan's payment is overdue, so support cases are paused. Help articles and the assistant are still available."
        : "Your plan includes help articles and the assistant. Upgrade to Gold or Platinum to open support cases.", { upgrade: true, tier: e.tier });
    }
    return e;
  }

  async function listEntitlements({ search = "", cursor = 0 } = {}) {
    const s = await settings();
    const q = String(search || "").trim().slice(0, 80);
    const off = Math.max(0, Math.floor(Number(cursor)) || 0);
    const { rows } = await pool.query(
      `SELECT a.id, a.name, a.status, e.plan, e.override_tier, e.past_due_since, e.grace_days, e.note, e.updated_at,
              b.status AS billing_status, b.plan_id AS billing_plan_id, b.doc->'past_due_since' AS billing_past_due_since
         FROM agencies a LEFT JOIN support_entitlements e ON e.agency_id = a.id
         LEFT JOIN billing_accounts b ON b.scope = 'agency' AND b.owner_id = a.id
        WHERE ($1 = '' OR a.name ILIKE '%' || $1 || '%' OR a.id = $1)
        ORDER BY lower(coalesce(a.name, a.id)), a.id LIMIT ${PAGE + 1} OFFSET $2`,
      [q, off],
    );
    return {
      items: rows.slice(0, PAGE).map((r) => ({
        agency_id: r.id, agency_name: r.name || r.id, agency_status: r.status || "active", stored: Boolean(r.plan),
        plan: r.plan || null, override_tier: r.override_tier || null, past_due_since: r.past_due_since ? iso(r.past_due_since) : null,
        grace_days: r.grace_days ?? null, note: r.note || "",
        ...M.resolveEntitlement(r.plan ? r : null, s, now(), r.billing_status ? { status: r.billing_status, plan_id: r.billing_plan_id, past_due_since: r.billing_past_due_since } : null),
        manual_plan: r.plan || null, manual_past_due_since: r.past_due_since ? iso(r.past_due_since) : null,
      })),
      nextCursor: rows.length > PAGE ? off + PAGE : null,
      default_tier: s.default_tier,
    };
  }

  async function setEntitlement(agencyId, data, actor) {
    if (!idOk(agencyId) || !(await getAgencyDoc(pool, agencyId))) throw M.bad("Choose an agency.");
    const plan = M.TIERS.includes(data.plan) ? data.plan : null;
    if (!plan) throw M.bad("Choose a plan: Free, Gold or Platinum.");
    const override = data.override_tier ? (M.TIERS.includes(data.override_tier) ? data.override_tier : null) : null;
    if (data.override_tier && !override) throw M.bad("The override must be Free, Gold or Platinum.");
    const pastDue = data.past_due_since ? Date.parse(data.past_due_since) : null;
    if (data.past_due_since && !Number.isFinite(pastDue)) throw M.bad("Past due since must be a date.");
    const grace = data.grace_days === null || data.grace_days === undefined || data.grace_days === "" ? null : Number(data.grace_days);
    if (grace !== null && (!Number.isInteger(grace) || grace < 0 || grace > 90)) throw M.bad("Grace days must be 0-90.");
    await pool.query(
      `INSERT INTO support_entitlements (agency_id, plan, override_tier, past_due_since, grace_days, note, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (agency_id) DO UPDATE SET plan = EXCLUDED.plan, override_tier = EXCLUDED.override_tier, past_due_since = EXCLUDED.past_due_since,
         grace_days = EXCLUDED.grace_days, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [agencyId, plan, override, pastDue ? iso(pastDue) : null, grace, clip(data.note, 300) || null, actor?.uid || null],
    );
    return entitlementForAgency(agencyId);
  }

  // ------------------------------------------------------------------ reading a case ----

  async function load(db, caseId, { lock = false } = {}) {
    if (!idOk(caseId)) throw M.bad("Choose a case.");
    const { rows } = await db.query(`SELECT * FROM support_cases WHERE id = $1${lock ? " FOR UPDATE" : ""}`, [caseId]);
    if (!rows[0]) throw new M.DeskError("not-found", "This case no longer exists.");
    return rows[0];
  }
  const caseOf = (caseId) => load(pool, caseId);
  const findCase = async (caseId) => (idOk(caseId) ? (await pool.query("SELECT * FROM support_cases WHERE id = $1", [caseId])).rows[0] || null : null);

  async function milestonesOf(db, caseId) {
    return (await db.query("SELECT * FROM support_sla_milestones WHERE case_id = $1 ORDER BY kind DESC", [caseId])).rows;
  }

  function slaView(s, m, t = now()) {
    const cal = M.calendarOf(s, m.calendar_id);
    return {
      kind: m.kind, target_minutes: m.target_minutes, target: describeMinutes(cal, m.target_minutes), calendar: describeCalendar(cal),
      started_at: iso(m.started_at), met_at: m.met_at ? iso(m.met_at) : null, warned_at: m.warned_at ? iso(m.warned_at) : null,
      breached_at: m.breached_at ? iso(m.breached_at) : null,
      breach_reason: m.breach_reason || null, breach_reason_label: M.breachReasonLabel(s, m.breach_reason), breach_note: m.breach_note || "",
      ...SLA.milestoneState(cal, m, t, { capDays: s.pause_cap_days, warnPct: s.warn_pct }),
    };
  }

  /** What the console shows of a case row. */
  function present(c) {
    const t = (v) => (v ? iso(v) : null);
    return {
      id: c.id, number: Number(c.number), ref: LM.refOf(c.id), status: c.status, severity: c.severity, tier: c.tier, product_module: c.product_module,
      channel: c.channel, language: c.language, level: c.level, queue_id: c.queue_id, assignee_uid: c.assignee_uid, assignee_name: c.assignee_name || "",
      requester_uid: c.requester_uid, requester_email: c.requester_email || "", requester_name: c.requester_name || "", agency_id: c.agency_id,
      sub_account_id: c.sub_account_id, subject: c.subject, verified: c.verified, war_room: c.war_room, manager_escalated: c.manager_escalated,
      merged_into: c.merged_into, migrated: c.migrated, reopen_count: c.reopen_count, agent_replies: c.agent_replies,
      first_response_at: t(c.first_response_at), waiting_since: t(c.waiting_since), escalated_at: t(c.escalated_at), resolved_at: t(c.resolved_at),
      closed_at: t(c.closed_at), reopened_at: t(c.reopened_at), resolution_summary: c.resolution_summary || "", close_reason: c.close_reason || null,
      csat_score: c.csat_score ?? null, csat_comment: c.csat_comment || "", csat_at: t(c.csat_at), sla_state: c.sla_state, next_due_at: t(c.next_due_at),
      created_at: t(c.created_at), updated_at: t(c.updated_at),
    };
  }

  // ------------------------------------------------------------------ the old request follows the case ----

  async function syncLegacy(c, { by = "team", fields = {} } = {}) {
    try {
      const ref = requests().doc(c.id);
      const snap = await ref.get();
      if (!snap.exists) return;
      const doc = snap.data();
      const legacy = M.legacyStatusOf(c.status);
      const t = iso(now());
      const changes = { ...fields };
      if (doc.status !== legacy) {
        Object.assign(changes, { status: legacy, solved_at: legacy === "solved" ? t : null, updated_at: t, ...(by === "team" ? { user_unread: true } : { team_unread: true }) });
        await messages().doc().set({
          request_id: c.id, sub_account_id: doc.sub_account_id || null, kind: "status", internal: false, status: legacy, by, body: "", files: [],
          created_by: null, created_by_name: null, created_at: t,
        });
      }
      if (Object.keys(changes).length) await ref.update(changes);
    } catch (err) {
      log(`[support-desk] request ${c.id} not brought in step: ${err.message}`);
    }
  }

  // ------------------------------------------------------------------ e-mails / events ----

  async function slaQuote(s, c) {
    const p = M.policyFor(s, c.tier, c.severity);
    if (!p) return null;
    return { first_response: describeMinutes(p.calendar, p.first_response), resolution: describeMinutes(p.calendar, p.resolution), hours: describeCalendar(p.calendar) };
  }
  /** The platform's support address (Platform Settings > Customer support): Reply-To when there is no case inbox. */
  async function supportAddress() {
    try {
      return LM.cleanContact((await getPlatformSetting(pool, "platform_config"))?.support_contact)?.email || null;
    } catch {
      return null;
    }
  }
  /** Opened from the in-app Support page: its old request row's triggers already raise the platform events. */
  async function hasLegacyThread(id) {
    try {
      return Boolean((await pool.query("SELECT 1 FROM app_support_requests WHERE parent_id = '' AND id = $1 LIMIT 1", [id])).rows[0]);
    } catch {
      return false;
    }
  }
  async function tell(type, c, extra = {}) {
    const s = await settings();
    const payload = {
      case: present(c), reply_to: replyTo(c) || (await supportAddress()), reopen_days: s.reopen_days,
      ...(type === "ticket.created" ? { sla: await slaQuote(s, c) } : {}),
      ...(type === "ticket.resolved" ? { csat_path: csatPath(c) } : {}),
      ...extra,
    };
    payload.case.resolution_summary = c.resolution_summary || "";
    payload.legacy_thread = await hasLegacyThread(c.id);
    return emit(pool, type, payload);
  }

  // ------------------------------------------------------------------ opening a case ----

  async function startClocks(db, s, c, at) {
    const p = M.policyFor(s, c.tier, c.severity);
    if (!p || c.migrated) return null;
    for (const kind of ["first_response", "resolution"]) {
      await db.query(
        `INSERT INTO support_sla_milestones (case_id, kind, tier, severity, calendar_id, target_minutes, base_target_minutes, started_at)
         VALUES ($1, $2, $3, $4, $5, $6, $6, $7) ON CONFLICT (case_id, kind) DO NOTHING`,
        [c.id, kind, c.tier, c.severity, p.calendar.id, p[kind], iso(at)],
      );
    }
    return p;
  }

  /**
   * The case of a request just created (widget, email, web form). opts: { channel, actor, profile, accountId, severity,
   * module, language, verified, tier }. Auto-triage (severity from the topic, module from the page), SLA clocks,
   * routing, the acknowledgement. Safe to repeat (one case per request).
   */
  async function openCase(requestId, { channel = "widget", actor = SYSTEM, profile = null, severity = null, module = null, language = null, verified = true, tier = null } = {}) {
    const existing = await findCase(requestId);
    if (existing) return existing;
    const snap = await requests().doc(requestId).get();
    if (!snap.exists) throw new M.DeskError("not-found", "This request no longer exists.");
    const d = snap.data();
    const s = await settings();
    const ent = tier ? { tier } : profile && guard.isPlatformAdmin(profile) ? { tier: "platinum" } : await entitlementForAgency(d.agency_id, s);
    const sev = M.SEVERITIES.includes(severity) ? severity : M.severityFromPriority(d.priority) || M.severityForTopic(d.topic);
    const fromPage = M.moduleFromPath(d.page_path);
    const mod = M.cleanModule(module) || (fromPage === "other" && d.topic === "billing" ? "billing" : fromPage);
    const lang = /^[a-z]{2}$/.test(language || "") ? language : /^[a-z]{2}/.test(String(profile?.language || "")) ? String(profile.language).slice(0, 2) : "en";
    const at = Date.parse(d.created_at) || now();
    const c = await tx(async (db) => {
      const { rows } = await db.query(
        `INSERT INTO support_cases (id, status, severity, tier, product_module, channel, language, requester_uid, requester_email, requester_name,
                                    agency_id, sub_account_id, subject, verified, war_room, created_at, updated_at)
         VALUES ($1, 'new', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15)
         ON CONFLICT (id) DO NOTHING RETURNING *`,
        [requestId, sev, ent.tier, mod, M.CHANNELS.includes(channel) ? channel : "widget", lang, d.created_by || null, d.requester?.email || null,
          d.requester?.name || null, d.agency_id || null, d.sub_account_id || null, String(d.subject || "").slice(0, 300), verified !== false, sev === "P1", iso(at)],
      );
      if (!rows[0]) return null;
      const row = rows[0];
      await event(db, row.id, actor, "created", { to: "new", payload: { channel: row.channel, severity: sev, tier: row.tier, module: mod, verified: row.verified } });
      await startClocks(db, s, row, at);
      const triaged = (await db.query("UPDATE support_cases SET status = 'triage', updated_at = now() WHERE id = $1 RETURNING *", [row.id])).rows[0];
      await event(db, row.id, SYSTEM, "status", { from: "new", to: "triage", payload: { reason: "auto_triage", severity: sev, module: mod } });
      if (sev === "P1") await event(db, row.id, SYSTEM, "war_room", { payload: { on: true, reason: "P1 opened" } });
      return triaged;
    });
    if (!c) return findCase(requestId);
    await refreshSla(c.id);
    const routed = (await route(c.id)) || c;
    await tell("ticket.created", routed);
    if (sev === "P1") await alerts({ kind: "war_room", case: present(routed), title: `P1 war room: case #${routed.number}`, body: routed.subject });
    else if (routed.tier === "platinum" && sev === "P2") await alerts({ kind: "vip", case: present(routed), title: `Platinum P2: case #${routed.number}`, body: routed.subject });
    return routed;
  }

  // ------------------------------------------------------------------ routing ----

  async function agentsWithLoad(db) {
    const { rows } = await db.query(
      `SELECT a.*, (SELECT count(*) FROM support_cases c WHERE c.assignee_uid = a.uid AND c.status IN ${OPEN_SQL})::int AS open_count
         FROM support_agents a WHERE a.active ORDER BY a.uid`,
    );
    return rows.map((a) => ({ ...a, last_assigned_at: a.last_assigned_at ? iso(a.last_assigned_at) : null }));
  }

  /** Queue + agent for a case without one. sticky: the last agent who worked it. -> the case after routing */
  async function route(caseId, { sticky = null, actor = SYSTEM } = {}) {
    const s = await settings();
    const out = await tx(async (db) => {
      const c = await load(db, caseId, { lock: true });
      if (!M.isOpenState(c.status) || c.assignee_uid) return null;
      const q = pickQueue(c, s.queues);
      let row = c;
      if (q && q.id !== c.queue_id) {
        row = (await db.query("UPDATE support_cases SET queue_id = $2, updated_at = now() WHERE id = $1 RETURNING *", [c.id, q.id])).rows[0];
        await event(db, c.id, actor, "queued", { payload: { queue: q.id, queue_name: q.name } });
      }
      const agent = pickAgent(row, await agentsWithLoad(db), { sticky });
      if (!agent) return { row, assigned: false };
      const toStatus = ["new", "triage", "reopened"].includes(row.status) ? "assigned" : row.status;
      row = (await db.query(
        `UPDATE support_cases SET assignee_uid = $2, assignee_name = $3, assigned_at = now(), status = $4, updated_at = now() WHERE id = $1 RETURNING *`,
        [c.id, agent.uid, agent.name || null, toStatus],
      )).rows[0];
      await db.query("UPDATE support_agents SET last_assigned_at = now() WHERE uid = $1", [agent.uid]);
      await event(db, c.id, actor, "assigned", { from: c.status, to: toStatus, payload: { assignee: agent.uid, assignee_name: agent.name || null, reason: sticky && sticky === agent.uid ? "sticky" : "load_balanced", queue: row.queue_id } });
      return { row, assigned: true };
    });
    if (out?.assigned) await syncLegacy(out.row, { fields: { assignee: out.row.assignee_uid, assignee_name: out.row.assignee_name || null } });
    return out?.row || null;
  }

  // ------------------------------------------------------------------ moving a case ----

  async function pauseClocks(db, caseId, on, at) {
    const s = await settings();
    for (const m of await milestonesOf(db, caseId)) {
      if (m.met_at) continue;
      const next = on ? SLA.pause(m, at) : SLA.resume(M.calendarOf(s, m.calendar_id), m, at);
      if (next !== m) await db.query("UPDATE support_sla_milestones SET paused_minutes = $3, pause_started_at = $4 WHERE case_id = $1 AND kind = $2", [caseId, m.kind, next.paused_minutes, next.pause_started_at]);
    }
  }
  const meet = (db, caseId, kinds, at) => db.query("UPDATE support_sla_milestones SET met_at = $3, pause_started_at = NULL WHERE case_id = $1 AND kind = ANY($2) AND met_at IS NULL", [caseId, kinds, iso(at)]);

  /**
   * One move of the lifecycle. opts: { actor, reason (close reason / why), summary (resolution summary), silent,
   * skipLegacy (the old request already shows it), at }. -> the case
   */
  async function transition(caseId, to, { actor = SYSTEM, reason = "", summary = "", silent = false, skipLegacy = false } = {}) {
    const s = await settings();
    const t = now();
    const { before, after } = await tx(async (db) => {
      const c = await load(db, caseId, { lock: true });
      M.checkTransition(c, to, { now: t, reopenDays: s.reopen_days, reason });
      const set = { status: to };
      if (c.status === "waiting_on_customer") { await pauseClocks(db, c.id, false, t); set.waiting_since = null; }
      if (to === "waiting_on_customer") { await pauseClocks(db, c.id, true, t); set.waiting_since = iso(t); }
      if (to === "escalated") set.escalated_at = iso(t);
      if (to === "resolved") {
        set.resolved_at = iso(t);
        set.resolution_summary = clip(summary, 4000) || c.resolution_summary || null;
        await meet(db, c.id, ["first_response", "resolution"], t);
      }
      if (to === "closed") {
        set.closed_at = iso(t);
        set.close_reason = reason || "confirmed";
        if (!c.resolved_at) await meet(db, c.id, ["first_response", "resolution"], t);
      }
      if (to === "reopened") {
        Object.assign(set, { reopened_at: iso(t), resolved_at: null, closed_at: null, close_reason: null, reopen_count: c.reopen_count + 1, assignee_uid: null, assignee_name: null });
        const res = (await milestonesOf(db, c.id)).find((m) => m.kind === "resolution");
        if (res) {
          const m = SLA.rebaseline(res, t);
          await db.query("UPDATE support_sla_milestones SET started_at = $2, target_minutes = $3, paused_minutes = 0, pause_started_at = NULL, met_at = NULL, warned_at = NULL, breached_at = NULL WHERE case_id = $1 AND kind = 'resolution'", [c.id, m.started_at, m.target_minutes]);
        }
      }
      const keys = Object.keys(set);
      const row = (await db.query(
        `UPDATE support_cases SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1 RETURNING *`,
        [c.id, ...keys.map((k) => set[k])],
      )).rows[0];
      await event(db, c.id, actor, "status", { from: c.status, to, payload: { ...(reason ? { reason } : {}), ...(set.resolution_summary && to === "resolved" ? { summary: set.resolution_summary } : {}) } });
      return { before: c, after: row };
    });
    await refreshSla(caseId);
    if (!skipLegacy) await syncLegacy(after, { by: actor.type === "customer" ? "user" : "team", ...(to === "reopened" ? { fields: { assignee: null, assignee_name: null } } : {}) });
    const quiet = silent || after.migrated;
    if (to === "resolved") await tell("ticket.resolved", after, { silent: quiet, actor_type: actor.type });
    else if (to === "closed") {
      // the customer hears about a merge and an auto-close; not about their own confirmation, spam or a duplicate
      await tell("ticket.closed", after, { silent: quiet || ["spam", "duplicate", "confirmed"].includes(after.close_reason), actor_type: actor.type, ...(after.close_reason === "merged" && after.merged_into ? { into_number: await numberOf(after.merged_into) } : {}) });
    }
    else if (to === "reopened") {
      await tell("ticket.reopened", after, { silent: quiet, actor_type: actor.type });
      return (await route(caseId, { sticky: before.last_agent_uid || before.assignee_uid })) || caseOf(caseId);
    } else await tell("ticket.updated", after, { silent: true, change: "status", from: before.status, to });
    return after;
  }
  const numberOf = async (id) => (await findCase(id))?.number ?? null;

  /** An agent answered the customer (old inbox or console): first response met, the case is theirs if nobody's. */
  async function onAgentReply(caseId, actor, { then = "waiting_on_customer", summary = "", text = "", skipLegacy = false } = {}) {
    const t = now();
    const c = await tx(async (db) => {
      const cur = await load(db, caseId, { lock: true });
      const takeIt = !cur.assignee_uid && actor.uid;
      const row = (await db.query(
        `UPDATE support_cases SET agent_replies = agent_replies + 1, last_agent_uid = $2, first_response_at = COALESCE(first_response_at, $3),
           assignee_uid = COALESCE(assignee_uid, $4), assignee_name = CASE WHEN assignee_uid IS NULL THEN $5 ELSE assignee_name END,
           assigned_at = COALESCE(assigned_at, CASE WHEN $4::text IS NOT NULL THEN $3::timestamptz END), updated_at = now()
         WHERE id = $1 RETURNING *`,
        [caseId, actor.uid || null, iso(t), takeIt ? actor.uid : null, takeIt ? actor.name || null : null],
      )).rows[0];
      await meet(db, caseId, ["first_response"], t);
      await event(db, caseId, actor, "agent_reply", { payload: { first: !cur.first_response_at } });
      if (takeIt) await event(db, caseId, actor, "assigned", { payload: { assignee: actor.uid, assignee_name: actor.name || null, reason: "replied" } });
      return row;
    });
    await refreshSla(caseId);
    if (text) await tell("ticket.updated", c, { change: "agent_reply", text });
    if (then && then !== c.status && M.STATES.includes(then)) {
      try {
        // a reply to a resolved case that stays resolved, or a move the table does not allow, leaves the status
        return await transition(caseId, then, { actor, summary, skipLegacy });
      } catch (err) {
        if (!(err instanceof M.DeskError)) throw err;
      }
    }
    return c;
  }

  /** The customer wrote (widget reply, email). Waiting -> In Progress; Resolved / Closed -> Reopened (window checked). */
  async function onCustomerMessage(caseId, actor, { skipLegacy = true, channel = "widget" } = {}) {
    const c = await caseOf(caseId);
    await event(pool, caseId, actor, "customer_reply", { payload: { channel } });
    if (!M.DONE_STATES.includes(c.status)) await tell("ticket.updated", c, { silent: true, change: "customer_reply" });
    if (c.status === "waiting_on_customer") return transition(caseId, "in_progress", { actor, skipLegacy });
    if (M.DONE_STATES.includes(c.status)) return transition(caseId, "reopened", { actor, skipLegacy });
    await pool.query("UPDATE support_cases SET updated_at = now() WHERE id = $1", [caseId]);
    return c;
  }

  /** Before the customer's reply is stored: a case closed beyond the reopen window takes no more replies. */
  async function assertCanReply(caseId) {
    const c = await findCase(caseId);
    if (!c || !M.DONE_STATES.includes(c.status)) return;
    const s = await settings();
    if (!M.canReopen(c, now(), s.reopen_days)) {
      throw new M.DeskError("failed-precondition", c.merged_into
        ? "This request was merged into another one. Reply there, or send a new request."
        : `This request was closed more than ${s.reopen_days} days ago. Send a new request instead.`);
    }
  }

  async function agentName(uid) {
    if (!uid) return null;
    const a = (await pool.query("SELECT name FROM support_agents WHERE uid = $1", [uid])).rows[0];
    if (a?.name) return a.name;
    const u = await getUserDoc(pool, uid);
    return u ? SM.profileName(u) || u.email || uid : null;
  }
  async function isTeamMember(uid) {
    if (!idOk(uid)) return false;
    if ((await pool.query("SELECT 1 FROM support_agents WHERE uid = $1 AND active", [uid])).rows[0]) return true;
    const u = (await pool.query("SELECT role, status FROM users WHERE id = $1", [uid])).rows[0];
    return Boolean(u && ["platform_admin", "platformAdmin"].includes(u.role) && (u.status || "active") === "active");
  }

  async function assign(caseId, uid, actor) {
    if (uid && !(await isTeamMember(uid))) throw M.bad("Choose somebody from the support team.");
    const name = uid ? await agentName(uid) : null;
    const row = await tx(async (db) => {
      const c = await load(db, caseId, { lock: true });
      if ((c.assignee_uid || null) === (uid || null)) return c;
      const toStatus = uid && ["new", "triage", "reopened"].includes(c.status) ? "assigned" : c.status;
      const r = (await db.query(
        "UPDATE support_cases SET assignee_uid = $2, assignee_name = $3, assigned_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END, status = $4, updated_at = now() WHERE id = $1 RETURNING *",
        [c.id, uid || null, name, toStatus],
      )).rows[0];
      await event(db, c.id, actor, uid ? "assigned" : "unassigned", { from: c.status, to: toStatus, payload: { assignee: uid || null, assignee_name: name, previous: c.assignee_uid || null, reason: "manual" } });
      return r;
    });
    await syncLegacy(row, { fields: { assignee: row.assignee_uid || null, assignee_name: row.assignee_name || null } });
    return row;
  }

  /** severity, product_module, language, queue_id, level, war_room. A new severity re-targets the SLA clocks. */
  async function update(caseId, changes = {}, actor) {
    const s = await settings();
    const set = {};
    if (changes.severity !== undefined) { if (!M.SEVERITIES.includes(changes.severity)) throw M.bad("Severity must be P1, P2, P3 or P4."); set.severity = changes.severity; }
    if (changes.product_module !== undefined) { if (!M.cleanModule(changes.product_module)) throw M.bad("Choose a product module."); set.product_module = changes.product_module; }
    if (changes.language !== undefined) { if (!/^[a-z]{2}$/.test(changes.language || "")) throw M.bad("Language must be a two-letter code."); set.language = changes.language; }
    if (changes.queue_id !== undefined) { if (changes.queue_id && !s.queues.some((q) => q.id === changes.queue_id)) throw M.bad("Choose a queue."); set.queue_id = changes.queue_id || null; }
    if (changes.level !== undefined) { if (!M.LEVELS.includes(changes.level)) throw M.bad("Level must be L1, L2 or L3."); set.level = changes.level; }
    if (changes.war_room !== undefined) set.war_room = changes.war_room === true;
    if (!Object.keys(set).length) throw M.bad("There is nothing to change.");
    const row = await tx(async (db) => {
      const c = await load(db, caseId, { lock: true });
      const diff = Object.keys(set).filter((k) => c[k] !== set[k]);
      if (!diff.length) return c;
      if (set.severity === "P1" && c.severity !== "P1") { set.war_room = true; diff.push("war_room"); }
      const keys = [...new Set(diff)];
      const r = (await db.query(`UPDATE support_cases SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1 RETURNING *`, [c.id, ...keys.map((k) => set[k])])).rows[0];
      if (set.severity && set.severity !== c.severity) {
        const p = M.policyFor(s, r.tier, r.severity);
        if (p) {
          for (const kind of ["first_response", "resolution"]) {
            await db.query("UPDATE support_sla_milestones SET severity = $3, target_minutes = $4, base_target_minutes = $4, warned_at = NULL, breached_at = CASE WHEN met_at IS NULL THEN NULL ELSE breached_at END WHERE case_id = $1 AND kind = $2 AND met_at IS NULL", [c.id, kind, r.severity, p[kind]]);
          }
        }
      }
      await event(db, c.id, actor, keys.includes("war_room") && keys.length === 1 ? "war_room" : "updated", {
        payload: Object.fromEntries(keys.map((k) => [k, { before: c[k], after: r[k] }])),
      });
      return r;
    });
    await refreshSla(caseId);
    if (set.severity) await syncLegacy(row, { fields: { priority: M.priorityFromSeverity(row.severity) } });
    if (set.war_room === true) await alerts({ kind: "war_room", case: present(row), title: `War room: case #${row.number}`, body: row.subject });
    return row;
  }

  /**
   * Escalation (blueprint section 10). to: L2 | L3 | manager; summary: the mandatory handoff (problem, what was tried,
   * logs, sentiment). trigger: manual | timer | customer.
   */
  async function escalate(caseId, { to, summary, war_room = false, trigger = "manual" } = {}, actor) {
    if (!["L2", "L3", "manager"].includes(to)) throw M.bad("Escalate to L2, L3 or a manager.");
    const handoff = clip(summary, 4000);
    if (handoff.length < 10) throw M.bad("Write the handoff summary: the problem, what was tried, logs, how the customer feels.");
    const t = now();
    let manager = null;
    if (to === "manager") {
      const { rows } = await pool.query(
        `SELECT a.uid, a.name FROM support_agents a WHERE a.active AND a.is_manager AND a.presence <> 'offline'
          ORDER BY (SELECT count(*) FROM support_cases c WHERE c.assignee_uid = a.uid AND c.status IN ${OPEN_SQL}), a.uid LIMIT 1`,
      );
      manager = rows[0] || null;
    }
    const { before, after } = await tx(async (db) => {
      const c = await load(db, caseId, { lock: true });
      if (!M.isOpenState(c.status)) throw new M.DeskError("failed-precondition", "Only open cases can be escalated. Reopen it first.");
      const level = to === "manager" ? c.level : to;
      if (to !== "manager" && M.LEVELS.indexOf(to) <= M.LEVELS.indexOf(c.level)) throw M.bad(`The case is already at ${c.level}.`);
      const set = {
        status: "escalated", level, escalated_at: iso(t), war_room: c.war_room || war_room === true, manager_escalated: c.manager_escalated || to === "manager",
        assignee_uid: to === "manager" ? manager?.uid || null : null, assignee_name: to === "manager" ? manager?.name || null : null,
        last_agent_uid: c.assignee_uid || c.last_agent_uid,
      };
      if (c.status === "waiting_on_customer") { await pauseClocks(db, c.id, false, t); set.waiting_since = null; }
      const keys = Object.keys(set);
      const row = (await db.query(`UPDATE support_cases SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1 RETURNING *`, [c.id, ...keys.map((k) => set[k])])).rows[0];
      await event(db, c.id, actor, "escalated", { from: c.status, to: "escalated", payload: { from_level: c.level, to_level: to, trigger, summary: handoff, war_room: row.war_room, manager: manager?.uid || null } });
      if (row.war_room && !c.war_room) await event(db, c.id, actor, "war_room", { payload: { on: true, reason: "escalation" } });
      return { before: c, after: row };
    });
    await refreshSla(caseId);
    await syncLegacy(after, { fields: { assignee: after.assignee_uid || null, assignee_name: after.assignee_name || null } });
    const routed = to === "manager" ? after : (await route(caseId)) || after;
    if (to === "manager" || ["P1", "P2"].includes(after.severity) || after.war_room) {
      await alerts({ kind: "escalation", case: present(routed), title: `Escalated to ${to === "manager" ? "a manager" : to}: case #${routed.number}`, body: handoff.slice(0, 200) });
    }
    if (before.level !== routed.level || to === "manager") await tell("ticket.updated", routed, { change: "escalated", to_level: to });
    return routed;
  }

  /** source -> target: the source closes (reason merged) and points at the target; both timelines say so. */
  async function merge(sourceId, targetId, actor) {
    if (sourceId === targetId) throw M.bad("Choose another case to merge into.");
    const target = await caseOf(targetId);
    if (target.merged_into) throw M.bad(`Case #${target.number} was itself merged; merge into case #${await numberOf(target.merged_into)} instead.`);
    const source = await caseOf(sourceId);
    if (source.merged_into) throw M.bad(`Case #${source.number} is already merged.`);
    await tx(async (db) => {
      await db.query("UPDATE support_cases SET merged_into = $2, updated_at = now() WHERE id = $1", [sourceId, targetId]);
      await event(db, sourceId, actor, "merged", { payload: { into: targetId, into_number: Number(target.number) } });
      await event(db, targetId, actor, "merge_received", { payload: { from: sourceId, from_number: Number(source.number), subject: source.subject, requester_email: source.requester_email || null } });
    });
    if (source.status !== "closed") await transition(sourceId, "closed", { actor, reason: "merged" });
    return { source: await caseOf(sourceId), target: await caseOf(targetId) };
  }

  /** CSAT 1-5 after resolution, once per case. */
  async function csat(caseId, { score, comment = "" }, actor) {
    const n = Number(score);
    if (!Number.isInteger(n) || n < 1 || n > 5) throw M.bad("Choose a rating from 1 to 5.");
    const row = await tx(async (db) => {
      const c = await load(db, caseId, { lock: true });
      if (!M.DONE_STATES.includes(c.status) && !c.resolved_at) throw new M.DeskError("failed-precondition", "You can rate the support once the case is resolved.");
      if (c.csat_score) throw new M.DeskError("already-exists", "Thanks, this case was already rated.");
      const r = (await db.query("UPDATE support_cases SET csat_score = $2, csat_comment = $3, csat_at = now(), updated_at = now() WHERE id = $1 RETURNING *", [c.id, n, clip(comment, 1000) || null])).rows[0];
      await event(db, c.id, actor, "csat", { payload: { score: n, comment: r.csat_comment || "" } });
      return r;
    });
    return row;
  }

  /** The same change on many cases (at most 100); every case is checked on its own. -> { done, failed: [{ id, message }] } */
  async function bulk(ids, op, value, actor) {
    const list = [...new Set((Array.isArray(ids) ? ids : []).filter(idOk))].slice(0, 100);
    if (!list.length) throw M.bad("Select at least one case.");
    const run = {
      assign: (id) => assign(id, value || null, actor),
      status: (id) => transition(id, value, { actor, reason: value === "closed" ? "duplicate" : "" }),
      severity: (id) => update(id, { severity: value }, actor),
      queue: (id) => update(id, { queue_id: value }, actor),
      close: (id) => transition(id, "closed", { actor, reason: M.CLOSE_REASONS.includes(value) ? value : "duplicate" }),
    }[op];
    if (!run) throw M.bad("Choose what to change.");
    let done = 0;
    const failed = [];
    for (const id of list) {
      try { await run(id); done += 1; } catch (err) { if (!(err instanceof M.DeskError)) throw err; failed.push({ id, message: err.message }); }
    }
    return { done, failed };
  }

  // ------------------------------------------------------------------ SLA state on the row ----

  /** sla_state / next_due_at of the case row from its clocks (lists sort and colour by them). */
  async function refreshSla(caseId) {
    const s = await settings();
    const c = await findCase(caseId);
    if (!c) return;
    const ms = await milestonesOf(pool, caseId);
    let state = "none";
    let due = null;
    if (ms.length) {
      const views = ms.map((m) => slaView(s, m));
      state = views.some((v) => v.status === "breached" || v.status === "met_late" || v.breached_at) ? "breached" : views.some((v) => v.status === "warning") ? "warning" : "ok";
      const next = SLA.nextMilestone(ms);
      due = next ? slaView(s, next).due_at : null;
    }
    if (!M.isOpenState(c.status)) due = null;
    await pool.query("UPDATE support_cases SET sla_state = $2, next_due_at = $3 WHERE id = $1 AND (sla_state IS DISTINCT FROM $2 OR next_due_at IS DISTINCT FROM $3::timestamptz)", [caseId, state, due]);
  }

  // ------------------------------------------------------------------ the console ----

  const VIEWS = {
    mine: (uid) => [`c.assignee_uid = $UID AND c.status IN ${OPEN_SQL}`, uid],
    unassigned: () => [`c.assignee_uid IS NULL AND c.status IN ${OPEN_SQL}`],
    open: () => [`c.status IN ${OPEN_SQL}`],
    breaching: () => [`c.status IN ${OPEN_SQL} AND c.sla_state IN ('warning','breached')`],
    escalated: () => [`c.status IN ${OPEN_SQL} AND (c.status = 'escalated' OR c.manager_escalated OR c.level <> 'L1')`],
    waiting: () => ["c.status = 'waiting_on_customer'"],
    war_room: () => [`c.status IN ${OPEN_SQL} AND c.war_room`],
    resolved: () => ["c.status IN ('resolved','closed')"],
    all: () => ["true"],
  };
  const ORDER_OPEN = `(CASE c.severity WHEN 'P1' THEN 0 WHEN 'P2' THEN 1 WHEN 'P3' THEN 2 ELSE 3 END) - (CASE WHEN c.tier = 'platinum' THEN 1.5 ELSE 0 END), c.next_due_at NULLS LAST, c.created_at, c.id`;

  async function queue({ view = "open", uid, status, severity, tier, queue_id, module, assignee, search, cursor } = {}) {
    const v = VIEWS[view] ? view : "open";
    const [cond, viewUid] = VIEWS[v](uid);
    const where = [];
    const args = [];
    const arg = (x) => { args.push(x); return `$${args.length}`; };
    where.push(viewUid !== undefined ? cond.replace("$UID", arg(viewUid)) : cond);
    if (M.STATES.includes(status)) where.push(`c.status = ${arg(status)}`);
    if (M.SEVERITIES.includes(severity)) where.push(`c.severity = ${arg(severity)}`);
    if (M.TIERS.includes(tier)) where.push(`c.tier = ${arg(tier)}`);
    if (typeof queue_id === "string" && /^[a-z0-9_-]{1,40}$/.test(queue_id)) where.push(`c.queue_id = ${arg(queue_id)}`);
    if (M.cleanModule(module)) where.push(`c.product_module = ${arg(module)}`);
    if (assignee === "none") where.push("c.assignee_uid IS NULL");
    else if (idOk(assignee)) where.push(`c.assignee_uid = ${arg(assignee)}`);
    const q = String(search || "").trim().slice(0, 120);
    if (q) {
      const num = /^#?(\d{1,12})$/.exec(q);
      if (num) where.push(`c.number = ${arg(Number(num[1]))}`);
      else {
        const like = arg(`%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
        where.push(`(c.subject ILIKE ${like} OR c.requester_email::text ILIKE ${like} OR c.requester_name ILIKE ${like} OR upper(left(c.id, 6)) = ${arg(q.toUpperCase())})`);
      }
    }
    const off = Math.max(0, Math.floor(Number(cursor)) || 0);
    const order = ["resolved", "all"].includes(v) ? "c.updated_at DESC, c.id" : ORDER_OPEN;
    const { rows } = await pool.query(
      `SELECT c.*, a.name AS agency_name, s.name AS sub_account_name FROM support_cases c
         LEFT JOIN agencies a ON a.id = c.agency_id LEFT JOIN sub_accounts s ON s.id = c.sub_account_id
        WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ${PAGE + 1} OFFSET ${off}`,
      args,
    );
    const page = rows.slice(0, PAGE);
    const ids = page.map((r) => r.id);
    const st = await settings();
    const ms = ids.length ? (await pool.query("SELECT * FROM support_sla_milestones WHERE case_id = ANY($1)", [ids])).rows : [];
    const t = now();
    return {
      items: page.map((r) => {
        const mine = ms.filter((m) => m.case_id === r.id);
        const next = SLA.nextMilestone(mine);
        return { ...present(r), agency_name: r.agency_name || "", sub_account_name: r.sub_account_name || "", sla: next && M.isOpenState(r.status) ? slaView(st, next, t) : null };
      }),
      nextCursor: rows.length > PAGE ? off + PAGE : null,
    };
  }

  async function counts(uid) {
    const { rows } = await pool.query(
      `SELECT count(*) FILTER (WHERE assignee_uid = $1 AND status IN ${OPEN_SQL})::int AS mine,
              count(*) FILTER (WHERE assignee_uid IS NULL AND status IN ${OPEN_SQL})::int AS unassigned,
              count(*) FILTER (WHERE status IN ${OPEN_SQL})::int AS open,
              count(*) FILTER (WHERE status IN ${OPEN_SQL} AND sla_state IN ('warning','breached'))::int AS breaching,
              count(*) FILTER (WHERE status IN ${OPEN_SQL} AND (status = 'escalated' OR manager_escalated OR level <> 'L1'))::int AS escalated,
              count(*) FILTER (WHERE status = 'waiting_on_customer')::int AS waiting,
              count(*) FILTER (WHERE status IN ${OPEN_SQL} AND war_room)::int AS war_room
         FROM support_cases`,
      [uid || ""],
    );
    return rows[0];
  }

  /** Customer context: agency, sub-account, plan, entitlement, the person, recent failed sends, their other cases. */
  async function context(c) {
    const [agency, sub, user, ent, others, errors] = await Promise.all([
      c.agency_id ? getAgencyDoc(pool, c.agency_id) : null,
      c.sub_account_id ? getSubAccountDoc(pool, c.sub_account_id) : null,
      c.requester_uid ? getUserDoc(pool, c.requester_uid) : null,
      entitlementForAgency(c.agency_id),
      pool.query(
        `SELECT id, number, subject, status, severity, created_at FROM support_cases
          WHERE id <> $1 AND ((requester_uid IS NOT NULL AND requester_uid = $2) OR (requester_email IS NOT NULL AND requester_email = $3) OR (agency_id IS NOT NULL AND agency_id = $4))
          ORDER BY created_at DESC LIMIT 8`,
        [c.id, c.requester_uid, c.requester_email, c.agency_id],
      ),
      c.sub_account_id ? pool.query(
        // the newest 500 messages only (large sub-accounts: never a scan of the whole history)
        `SELECT type, title, created_at, data->>'error_message' AS error, data->>'error' AS error2 FROM (
           SELECT type, title, status, created_at, data FROM activities WHERE sub_account_id = $1 AND type = ANY (crm_inbox_types())
            ORDER BY created_at DESC LIMIT 500) a
          WHERE status = 'failed' AND created_at > now() - interval '7 days' ORDER BY created_at DESC LIMIT 5`,
        [c.sub_account_id],
      ).catch(() => ({ rows: [] })) : { rows: [] },
    ]);
    return {
      agency: agency ? { id: c.agency_id, name: agency.name || c.agency_id, status: agency.status || "active" } : null,
      sub_account: sub ? { id: c.sub_account_id, name: sub.name || c.sub_account_id, plan: sub.plan || "", status: sub.status || "active" } : null,
      requester: user ? { uid: c.requester_uid, name: SM.profileName(user) || "", email: user.email || c.requester_email || "", role: user.role || "", status: user.status || "active" } : (c.requester_email ? { uid: null, name: c.requester_name || "", email: c.requester_email, role: "", status: c.requester_uid ? "deleted" : "no login" } : null),
      entitlement: ent,
      other_cases: others.rows.map((r) => ({ id: r.id, number: Number(r.number), subject: r.subject, status: r.status, severity: r.severity, created_at: iso(r.created_at) })),
      recent_errors: errors.rows.map((r) => ({ type: r.type, title: r.title || "", error: r.error || r.error2 || "", at: iso(r.created_at) })),
    };
  }

  async function detail(caseId) {
    const c = await caseOf(caseId);
    const s = await settings();
    const [ms, events, ctx] = await Promise.all([
      milestonesOf(pool, caseId),
      pool.query("SELECT * FROM case_events WHERE case_id = $1 ORDER BY at DESC, id DESC LIMIT 200", [caseId]),
      context(c),
    ]);
    return {
      case: present(c),
      sla: ms.map((m) => slaView(s, m)),
      timeline: events.rows.map((e) => ({ id: String(e.id), at: iso(e.at), actor_type: e.actor_type, actor_uid: e.actor_uid, actor_name: e.actor_name || "", type: e.type, from: e.from_status, to: e.to_status, payload: e.payload })).reverse(),
      context: ctx,
      allowed: M.TRANSITIONS[c.status].filter((to) => to !== "reopened" || M.canReopen(c, now(), s.reopen_days)),
      breach_reasons: s.breach_reasons,
    };
  }

  /** An agent says why a breached SLA milestone was missed (a reason from Settings, an optional note). */
  async function setBreachReason(caseId, { milestone, reason, note = "" } = {}, actor) {
    const s = await settings();
    if (!["first_response", "resolution"].includes(milestone)) throw M.bad("Choose the SLA: first response or resolution.");
    if (!s.breach_reasons.some((r) => r.id === reason)) throw M.bad("Choose a reason from the list.");
    await caseOf(caseId);
    const row = (await pool.query(
      `UPDATE support_sla_milestones SET breach_reason = $3, breach_note = $4, breach_reason_by = $5, breach_reason_at = now()
        WHERE case_id = $1 AND kind = $2 AND breached_at IS NOT NULL RETURNING kind`,
      [caseId, milestone, reason, clip(note, 500) || null, actor?.uid || null],
    )).rows[0];
    if (!row) throw new M.DeskError("failed-precondition", "This SLA was not breached.");
    await event(pool, caseId, actor, "sla_breach_reason", { payload: { milestone, reason, label: M.breachReasonLabel(s, reason), note: clip(note, 500) || "" } });
    return { milestone, reason };
  }

  // ------------------------------------------------------------------ reports ----

  async function reports({ from, to } = {}) {
    const end = Number.isFinite(Date.parse(to)) ? Date.parse(to) : now();
    const start = Number.isFinite(Date.parse(from)) ? Date.parse(from) : end - 30 * DAY;
    if (end - start > 400 * DAY || end <= start) throw M.bad("Choose a period of at most 400 days.");
    const a = [iso(start), iso(end)];
    const EXCL = "COALESCE(c.close_reason, '') NOT IN ('merged','duplicate','spam')";
    const s = await settings();
    const [sla, res, created, backlog, byDay, reasons] = await Promise.all([
      pool.query(
        `SELECT m.kind, count(*)::int AS total,
                count(*) FILTER (WHERE m.breached_at IS NULL AND m.met_at IS NOT NULL)::int AS met
           FROM support_sla_milestones m JOIN support_cases c ON c.id = m.case_id
          WHERE ${EXCL} AND ((m.met_at >= $1 AND m.met_at < $2) OR (m.met_at IS NULL AND m.breached_at >= $1 AND m.breached_at < $2))
          GROUP BY m.kind`, a),
      pool.query(
        `SELECT count(*)::int AS resolved,
                count(*) FILTER (WHERE c.reopen_count = 0 AND c.agent_replies <= 1)::int AS fcr,
                count(*) FILTER (WHERE c.reopen_count > 0)::int AS reopened,
                count(c.csat_score)::int AS csat_count, round(avg(c.csat_score)::numeric, 2)::float AS csat_avg,
                count(*) FILTER (WHERE c.csat_score >= 4)::int AS csat_good,
                round(avg(extract(epoch FROM (c.resolved_at - c.created_at)) / 3600)::numeric, 1)::float AS mttr_hours
           FROM support_cases c
          WHERE ${EXCL} AND COALESCE(c.resolved_at, c.closed_at) >= $1 AND COALESCE(c.resolved_at, c.closed_at) < $2 AND NOT c.migrated`, a),
      pool.query(
        `SELECT count(*)::int AS created,
                count(*) FILTER (WHERE c.level <> 'L1' OR c.escalated_at IS NOT NULL OR c.manager_escalated)::int AS escalated
           FROM support_cases c WHERE c.created_at >= $1 AND c.created_at < $2 AND NOT c.migrated AND ${EXCL}`, a),
      pool.query(
        `SELECT severity, count(*)::int AS open, count(*) FILTER (WHERE sla_state = 'breached')::int AS breached,
                count(*) FILTER (WHERE assignee_uid IS NULL)::int AS unassigned
           FROM support_cases WHERE status IN ${OPEN_SQL} GROUP BY severity ORDER BY severity`),
      pool.query(
        `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, count(*)::int AS created
           FROM support_cases WHERE created_at >= $1 AND created_at < $2 GROUP BY 1 ORDER BY 1`, a),
      pool.query(
        `SELECT COALESCE(m.breach_reason, '') AS reason, m.kind, count(*)::int AS n
           FROM support_sla_milestones m JOIN support_cases c ON c.id = m.case_id
          WHERE ${EXCL} AND m.breached_at >= $1 AND m.breached_at < $2 GROUP BY 1, 2`, a),
    ]);
    const byReason = new Map();
    for (const row of reasons.rows) {
      const cur = byReason.get(row.reason) || { reason: row.reason || null, label: row.reason ? M.breachReasonLabel(s, row.reason) : "No reason given yet", first_response: 0, resolution: 0, total: 0 };
      cur[row.kind] += row.n;
      cur.total += row.n;
      byReason.set(row.reason, cur);
    }
    const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);
    const kind = (k) => sla.rows.find((r) => r.kind === k) || { total: 0, met: 0 };
    const r = res.rows[0];
    const cr = created.rows[0];
    return {
      from: iso(start), to: iso(end),
      first_response: { ...kind("first_response"), pct: pct(kind("first_response").met, kind("first_response").total) },
      resolution: { ...kind("resolution"), pct: pct(kind("resolution").met, kind("resolution").total) },
      csat: { count: r.csat_count, avg: r.csat_avg, satisfied_pct: pct(r.csat_good, r.csat_count) },
      fcr: { resolved: r.resolved, first_contact: r.fcr, pct: pct(r.fcr, r.resolved) },
      reopen: { resolved: r.resolved, reopened: r.reopened, pct: pct(r.reopened, r.resolved) },
      escalation: { created: cr.created, escalated: cr.escalated, pct: pct(cr.escalated, cr.created) },
      mttr_hours: r.mttr_hours,
      backlog: M.SEVERITIES.map((sev) => {
        const b = backlog.rows.find((x) => x.severity === sev) || { open: 0, breached: 0, unassigned: 0 };
        return { severity: sev, open: b.open, breached: b.breached, unassigned: b.unassigned };
      }),
      created_by_day: byDay.rows,
      breach_reasons: [...byReason.values()].sort((x, y) => (x.reason === null) - (y.reason === null) || y.total - x.total || x.label.localeCompare(y.label)),
    };
  }

  // ------------------------------------------------------------------ team, macros ----

  async function listAgents() {
    const rows = await agentsWithLoad(pool);
    const all = (await pool.query("SELECT * FROM support_agents ORDER BY uid")).rows;
    const load_ = new Map(rows.map((r) => [r.uid, r.open_count]));
    const admins = (await pool.query("SELECT id FROM users WHERE role IN ('platform_admin','platformAdmin') AND COALESCE(status, 'active') = 'active' ORDER BY id LIMIT 200")).rows;
    const people = [];
    for (const r of admins) people.push({ uid: r.id, name: (await agentName(r.id)) || r.id });
    return {
      agents: all.map((a) => ({
        uid: a.uid, name: a.name || "", active: a.active, presence: a.presence, levels: a.levels, modules: a.modules, languages: a.languages, tiers: a.tiers,
        capacity: a.capacity, is_manager: a.is_manager, open_count: load_.get(a.uid) || 0, last_assigned_at: a.last_assigned_at ? iso(a.last_assigned_at) : null,
      })),
      people,
    };
  }

  async function saveAgent(data, actor) {
    const uid = data?.uid;
    if (!idOk(uid)) throw M.bad("Choose a person.");
    const u = (await pool.query("SELECT role, status FROM users WHERE id = $1", [uid])).rows[0];
    if (!u || !["platform_admin", "platformAdmin"].includes(u.role)) throw M.bad("Support agents must be platform admins.");
    const s = await settings();
    const list = (v, ok) => (Array.isArray(v) ? [...new Set(v.filter(ok))] : []);
    const levels = list(data.levels, (l) => M.LEVELS.includes(l));
    const cap = data.capacity === undefined ? s.capacity_default : Number(data.capacity);
    if (!Number.isInteger(cap) || cap < 0 || cap > 500) throw M.bad("Capacity must be 0-500 open cases.");
    const name = clip(data.name, 80) || (await agentName(uid));
    await pool.query(
      `INSERT INTO support_agents (uid, name, active, presence, levels, modules, languages, tiers, capacity, is_manager, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
       ON CONFLICT (uid) DO UPDATE SET name = EXCLUDED.name, active = EXCLUDED.active, presence = EXCLUDED.presence, levels = EXCLUDED.levels,
         modules = EXCLUDED.modules, languages = EXCLUDED.languages, tiers = EXCLUDED.tiers, capacity = EXCLUDED.capacity, is_manager = EXCLUDED.is_manager, updated_at = now()`,
      [uid, name, data.active !== false, ["online", "away", "offline"].includes(data.presence) ? data.presence : "online", levels.length ? levels : ["L1"],
        list(data.modules, (m) => M.MODULES.includes(m)), list(data.languages, (l) => /^[a-z]{2}$/.test(l)), list(data.tiers, (t) => M.TIERS.includes(t)), cap, data.is_manager === true],
    );
    void actor;
    return (await listAgents()).agents.find((a) => a.uid === uid);
  }

  async function setPresence(uid, presence) {
    if (!["online", "away", "offline"].includes(presence)) throw M.bad("Presence must be online, away or offline.");
    const r = await pool.query("UPDATE support_agents SET presence = $2, updated_at = now() WHERE uid = $1", [uid, presence]);
    if (!r.rowCount) throw new M.DeskError("failed-precondition", "You are not on the support team yet: add yourself under Settings > Team.");
    return { presence };
  }

  /** The agent's presence, or null when they are not on the support team. */
  async function presenceOf(uid) {
    return (await pool.query("SELECT presence FROM support_agents WHERE uid = $1 AND active", [uid || ""])).rows[0]?.presence || null;
  }

  async function listMacros() {
    return { items: (await pool.query("SELECT * FROM support_macros ORDER BY lower(name), id")).rows.map((m) => ({ id: m.id, name: m.name, body: m.body, set_status: m.set_status, set_severity: m.set_severity })) };
  }
  async function saveMacro(data, actor) {
    const name = clip(data?.name, 80);
    const body = clip(data?.body, 5000);
    if (name.length < 2) throw M.bad("Give the macro a name.");
    if (!body && !data?.set_status && !data?.set_severity) throw M.bad("A macro needs a reply text, a status or a severity.");
    if (data.set_status && !M.STATES.includes(data.set_status)) throw M.bad("Choose a status.");
    if (data.set_severity && !M.SEVERITIES.includes(data.set_severity)) throw M.bad("Choose a severity.");
    const id = idOk(data.id) ? data.id : `mac_${Math.random().toString(36).slice(2, 12)}`;
    await pool.query(
      `INSERT INTO support_macros (id, name, body, set_status, set_severity, created_by, updated_at) VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, body = EXCLUDED.body, set_status = EXCLUDED.set_status, set_severity = EXCLUDED.set_severity, updated_at = now()`,
      [id, name, body, data.set_status || null, data.set_severity || null, actor?.uid || null],
    );
    return (await listMacros()).items.find((m) => m.id === id);
  }
  async function deleteMacro(id) {
    if (!idOk(id)) throw M.bad("Choose a macro.");
    await pool.query("DELETE FROM support_macros WHERE id = $1", [id]);
    return { ok: true, id };
  }
  /** {{name}}, {{case}}, {{agent}} in a macro's text. */
  function fillMacro(body, c, actor) {
    const first = String(c.requester_name || "").split(/\s+/)[0] || "there";
    return String(body || "").replace(/\{\{\s*(name|case|agent|subject)\s*\}\}/g, (_, k) => ({ name: first, case: `#${c.number}`, agent: actor?.name || "the support team", subject: c.subject })[k]);
  }
  async function macroOf(id) {
    if (!idOk(id)) throw M.bad("Choose a macro.");
    const m = (await pool.query("SELECT * FROM support_macros WHERE id = $1", [id])).rows[0];
    if (!m) throw new M.DeskError("not-found", "This macro no longer exists.");
    return m;
  }

  // ------------------------------------------------------------------ worker minute ----

  async function managers() {
    const { rows } = await pool.query("SELECT uid FROM support_agents WHERE active AND is_manager ORDER BY uid LIMIT 50");
    if (rows.length) return rows.map((r) => r.uid);
    return (await pool.query("SELECT id FROM users WHERE role IN ('platform_admin','platformAdmin') AND COALESCE(status, 'active') = 'active' ORDER BY id LIMIT 50")).rows.map((r) => r.id);
  }

  async function slaScan(s, t, out) {
    const { rows } = await pool.query(
      `SELECT m.*, c.number, c.subject, c.severity AS case_severity, c.tier AS case_tier, c.assignee_uid FROM support_sla_milestones m
         JOIN support_cases c ON c.id = m.case_id
        WHERE m.met_at IS NULL AND c.status IN ${OPEN_SQL} AND (m.warned_at IS NULL OR m.breached_at IS NULL)
        ORDER BY m.started_at LIMIT 2000`,
    );
    const touched = new Set();
    for (const m of rows) {
      const cal = M.calendarOf(s, m.calendar_id);
      for (const alert of SLA.dueAlerts(cal, m, t, { capDays: s.pause_cap_days, warnPct: s.warn_pct })) {
        const col = alert === "warning" ? "warned_at" : "breached_at";
        const r = await pool.query(`UPDATE support_sla_milestones SET ${col} = $3 WHERE case_id = $1 AND kind = $2 AND ${col} IS NULL`, [m.case_id, m.kind, iso(t)]);
        if (!r.rowCount) continue; // another worker got there first
        await event(pool, m.case_id, SYSTEM, alert === "warning" ? "sla_warning" : "sla_breach", { payload: { milestone: m.kind, target_minutes: m.target_minutes, pct: alert === "warning" ? s.warn_pct : 100 } });
        touched.add(m.case_id);
        out[alert === "warning" ? "warnings" : "breaches"] += 1;
        const what = m.kind === "first_response" ? "first response" : "resolution";
        if (alert === "breach") {
          await alerts({ kind: "breach", uids: await managers(), case: { id: m.case_id, number: Number(m.number), subject: m.subject, severity: m.case_severity, tier: m.case_tier }, title: `SLA breached: ${what} on case #${m.number}`, body: `${m.case_severity} · ${m.subject}`.slice(0, 200) });
          const bc = await findCase(m.case_id).catch(() => null);
          await emit(pool, "ticket.updated", { case: bc ? present(bc) : { id: m.case_id, number: Number(m.number), subject: m.subject }, change: "sla_breach", milestone: m.kind, silent: true });
        } else if (m.assignee_uid) {
          await alerts({ kind: "warning", uids: [m.assignee_uid], case: { id: m.case_id, number: Number(m.number), subject: m.subject }, title: `SLA ${s.warn_pct}%: ${what} on case #${m.number}`, body: m.subject.slice(0, 200) });
        }
      }
    }
    // keep the countdown columns of open cases fresh (paused / due times move with the clock)
    const { rows: open } = await pool.query(`SELECT DISTINCT case_id FROM support_sla_milestones m JOIN support_cases c ON c.id = m.case_id WHERE m.met_at IS NULL AND c.status IN ${OPEN_SQL} LIMIT 2000`);
    for (const r of open) touched.add(r.case_id);
    for (const id of touched) await refreshSla(id);
  }

  async function escalationScan(s, t, out) {
    const { rows } = await pool.query(
      `SELECT * FROM support_cases WHERE status IN ('triage','assigned','in_progress','reopened') AND level = 'L1' AND NOT migrated AND tier <> 'free'
        ORDER BY created_at LIMIT 500`,
    );
    for (const c of rows) {
      const after = escalationAfter(s, c.severity);
      if (!after) continue;
      const p = M.policyFor(s, c.tier, c.severity);
      const cal = p?.calendar || M.calendarOf(s, s.sla.gold.calendar);
      const since = new Date(c.reopened_at || c.created_at).getTime();
      const age = businessMinutesBetween(cal, since, t);
      if (age < after) continue;
      try {
        await escalate(c.id, { to: "L2", trigger: "timer", summary: `Timer escalation: ${c.severity} not resolved within ${describeMinutes(cal, after)} at L1.` }, SYSTEM);
        out.escalated += 1;
      } catch (err) {
        if (!(err instanceof M.DeskError)) throw err;
      }
    }
  }

  async function autoClose(s, t, out) {
    const { rows } = await pool.query("SELECT id FROM support_cases WHERE status = 'resolved' AND resolved_at < $1 ORDER BY resolved_at LIMIT 200", [iso(t - s.auto_close_days * DAY)]);
    for (const r of rows) {
      try { await transition(r.id, "closed", { reason: "auto" }); out.closed += 1; } catch (err) { if (!(err instanceof M.DeskError)) throw err; }
    }
  }

  /** Waiting on customer: the "pending closure" reminder, then closed as no_response (waiting.js). */
  async function waitingScan(s, t, out) {
    if (!(s.waiting_nudge_days > 0) && !(s.waiting_close_days > 0)) return;
    const { rows } = await pool.query("SELECT id, waiting_since, waiting_nudged_at FROM support_cases WHERE status = 'waiting_on_customer' AND waiting_since IS NOT NULL ORDER BY waiting_since LIMIT 500");
    for (const r of rows) {
      const plan = waitingPlan(s, Date.parse(iso(r.waiting_since)), r.waiting_nudged_at ? Date.parse(iso(r.waiting_nudged_at)) : null, t);
      if (plan.action === "close") {
        try {
          await transition(r.id, "closed", { reason: "no_response", summary: `No reply from the customer in ${s.waiting_close_days} business days.` });
          out.waiting_closed += 1;
        } catch (err) { if (!(err instanceof M.DeskError)) throw err; }
      } else if (plan.action === "nudge") {
        const row = (await pool.query(
          `UPDATE support_cases SET waiting_nudged_at = $2 WHERE id = $1 AND status = 'waiting_on_customer' AND (waiting_nudged_at IS NULL OR waiting_nudged_at < waiting_since) RETURNING *`,
          [r.id, iso(t)],
        )).rows[0];
        if (!row) continue; // another worker, or the customer answered meanwhile
        const closeOn = closeDateLabel(s, plan.close_at);
        await event(pool, r.id, SYSTEM, "waiting_nudge", { payload: { close_at: plan.close_at ? iso(plan.close_at) : null } });
        await tell("ticket.updated", row, { change: "waiting_nudge", close_on: closeOn, close_days: s.waiting_close_days });
        out.nudged += 1;
      }
    }
  }

  /** The numbers of the manager digest at `t`. */
  async function digestData(t, day) {
    const since = iso(t - DAY);
    const EXCL = "COALESCE(c.close_reason, '') NOT IN ('merged','duplicate','spam')";
    const [br, backlog, csat] = await Promise.all([
      pool.query(
        `SELECT c.number, c.subject, c.severity, m.kind FROM support_sla_milestones m JOIN support_cases c ON c.id = m.case_id
          WHERE ${EXCL} AND m.breached_at >= $1 AND m.breached_at < $2 ORDER BY c.severity, m.breached_at LIMIT 200`, [since, iso(t)]),
      pool.query(
        `SELECT severity, count(*)::int AS open, count(*) FILTER (WHERE sla_state = 'breached')::int AS breached,
                count(*) FILTER (WHERE assignee_uid IS NULL)::int AS unassigned
           FROM support_cases WHERE status IN ${OPEN_SQL} GROUP BY severity`),
      pool.query(
        `SELECT count(*) FILTER (WHERE csat_at >= $1)::int AS day_n, round(avg(csat_score) FILTER (WHERE csat_at >= $1)::numeric, 2)::float AS day_avg,
                count(*)::int AS week_n, round(avg(csat_score)::numeric, 2)::float AS week_avg
           FROM support_cases WHERE csat_score IS NOT NULL AND csat_at >= $2 AND csat_at < $3`, [since, iso(t - 7 * DAY), iso(t)]),
    ]);
    const cases = br.rows.map((r) => ({ number: Number(r.number), subject: r.subject, severity: r.severity, kind: r.kind }));
    const k = csat.rows[0];
    return {
      day,
      breaches: { first_response: cases.filter((c) => c.kind === "first_response").length, resolution: cases.filter((c) => c.kind === "resolution").length, cases },
      backlog: M.SEVERITIES.map((sev) => ({ severity: sev, open: 0, breached: 0, unassigned: 0, ...backlog.rows.find((x) => x.severity === sev) })),
      csat: { day: { count: k.day_n, avg: k.day_avg }, week: { count: k.week_n, avg: k.week_avg } },
    };
  }

  /** Once a day at Settings digest_hour: the digest to every support manager (support_digests keeps it to one). */
  async function managerDigest(s, t, out) {
    const day = digestDue(s, t);
    if (!day) return;
    const send = mailer();
    if (!send) return; // no e-mail on this server: try again next minute, nothing recorded
    if ((await pool.query("SELECT 1 FROM support_digests WHERE day = $1", [day])).rows[0]) return;
    const data = await digestData(t, day);
    const { rows } = await pool.query(
      "INSERT INTO support_digests (day, summary) VALUES ($1, $2) ON CONFLICT (day) DO NOTHING RETURNING day",
      [day, JSON.stringify({ breaches: data.breaches.first_response + data.breaches.resolution, backlog: data.backlog, csat: data.csat })],
    );
    if (!rows[0]) return; // another worker got there first
    const uids = await managers();
    const people = uids.length ? (await pool.query("SELECT id, email FROM users WHERE id = ANY($1::text[]) AND email IS NOT NULL AND email <> ''", [uids])).rows : [];
    const mail = buildDigest(data);
    let sent = 0;
    for (const p of people) {
      try { await send({ to: p.email, ...mail }); sent += 1; } catch (err) { log(`[support-desk] digest to ${p.id} not sent: ${err.message}`); }
    }
    await pool.query("UPDATE support_digests SET recipients = $2 WHERE day = $1", [day, sent]);
    out.digest = sent;
  }

  async function autoAssign(out) {
    const { rows } = await pool.query(`SELECT id FROM support_cases WHERE assignee_uid IS NULL AND status IN ('new','triage','reopened','escalated') AND NOT manager_escalated ORDER BY created_at LIMIT 200`);
    for (const r of rows) if ((await route(r.id))?.assignee_uid) out.assigned += 1;
  }

  /** The worker minute. One worker at a time (advisory lock). -> counts */
  async function tick() {
    const out = { assigned: 0, warnings: 0, breaches: 0, escalated: 0, closed: 0, nudged: 0, waiting_closed: 0, digest: 0, skipped: false };
    const client = await pool.connect();
    try {
      if (!(await client.query("SELECT pg_try_advisory_lock($1) AS ok", [TICK_LOCK])).rows[0].ok) return { ...out, skipped: true };
      try {
        const s = await settings({ fresh: true });
        const t = now();
        await autoAssign(out);
        await slaScan(s, t, out);
        await escalationScan(s, t, out);
        await waitingScan(s, t, out);
        await autoClose(s, t, out);
        await managerDigest(s, t, out);
      } finally {
        await client.query("SELECT pg_advisory_unlock($1)", [TICK_LOCK]).catch(() => {});
      }
    } finally {
      client.release();
    }
    return out;
  }

  // ------------------------------------------------------------------ new requests from outside the widget ----

  /** A SupportRequest + its first message for an email / web-form case. requester: { uid, name, email, role } */
  async function createRequestDoc({ subject, message, requester, agencyId = null, agencyName = "", subAccountId = null, subAccountName = "", topic = "other" }) {
    const t = iso(now());
    const ref = requests().doc();
    const doc = {
      schema: LM.SCHEMA, topic: LM.TOPICS.includes(topic) ? topic : "other", subject: String(subject || "(no subject)").slice(0, LM.LIMITS.subjectMax),
      status: "open", priority: null, assignee: null, assignee_name: null, created_by: requester.uid || null,
      requester: { name: String(requester.name || "").slice(0, 120), email: LM.cleanEmail(requester.email) || "", role: String(requester.role || "") },
      agency_id: agencyId, agency_name: String(agencyName || "").slice(0, 120), sub_account_id: subAccountId, sub_account_name: String(subAccountName || "").slice(0, 120),
      page_path: null, app_version: null, browser: null, dup_key: LM.dupKey({ topic, subject, message }), user_unread: false, team_unread: true,
      message_count: 1, last_from: "user", created_at: t, updated_at: t, solved_at: null,
    };
    doc.keywords = LM.keywordsFor({ id: ref.id, ...doc });
    await ref.set(doc);
    await messages().doc().set({
      request_id: ref.id, sub_account_id: subAccountId, kind: "user", internal: false, body: String(message || "").slice(0, LM.LIMITS.messageMax), files: [],
      created_by: requester.uid || null, created_by_name: requester.name || null, created_at: t,
    });
    return ref.id;
  }

  /** A customer message that came by e-mail on an existing case's request. */
  async function appendCustomerMessage(caseId, { text, uid = null, name = null }) {
    const ref = requests().doc(caseId);
    const snap = await ref.get();
    if (!snap.exists) throw new M.DeskError("not-found", "This request no longer exists.");
    const d = snap.data();
    const t = iso(now());
    await messages().doc().set({
      request_id: caseId, sub_account_id: d.sub_account_id || null, kind: "user", internal: false, body: String(text || "").slice(0, LM.LIMITS.messageMax), files: [],
      created_by: uid, created_by_name: name, created_at: t,
    });
    await ref.update({ team_unread: true, last_from: "user", message_count: (Number(d.message_count) || 0) + 1, updated_at: t, ...(d.status === "solved" ? { status: "open", solved_at: null } : {}) });
  }

  async function noteEvent(caseId, actor, noteId) {
    if (await findCase(caseId)) await event(pool, caseId, actor, "note", { payload: { note_id: noteId || null, internal: true } });
  }
  const caseByNumber = async (n) => (await pool.query("SELECT * FROM support_cases WHERE number = $1", [n])).rows[0] || null;

  return {
    noteEvent, caseByNumber, setBreachReason, settings, saveSettings, entitlementForAgency, entitlementForProfile, assertCanOpen, listEntitlements, setEntitlement,
    openCase, route, transition, onAgentReply, onCustomerMessage, assertCanReply, assign, update, escalate, merge, csat, bulk, refreshSla,
    queue, counts, detail, reports, listAgents, saveAgent, setPresence, presenceOf, listMacros, saveMacro, deleteMacro, fillMacro, macroOf,
    tick, createRequestDoc, appendCustomerMessage, findCase, caseOf, present, managers,
  };
}
