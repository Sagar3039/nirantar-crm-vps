/**
 * Opportunities API (pipelines, deals, board, links, saved views, opportunity jobs). Registered inside the
 * authenticated /v1 scope of src/app.js; `guard` is app.js's permission check (module "opportunities").
 *
 *   GET    /accounts/:a/pipelines                    pipelines (+ ?summary=1: per-pipeline counts); seeds the 3 defaults
 *   POST   /accounts/:a/pipelines                    { name, stages, lost_reasons, is_default }          create
 *   PATCH  /accounts/:a/pipelines/:id                { name, stages, lost_reasons, moves }               edit; stage
 *          deletes / renames that touch deals start an `opportunities_stage_move` job (stageJob.js) -> { pipeline, job? }
 *   POST   /accounts/:a/pipelines/:id/default                                                            edit
 *   DELETE /accounts/:a/pipelines/:id                only when empty and not the last one                delete
 *   GET    /accounts/:a/pipelines/:id/board          per stage { count, total, weighted, deals, nextCursor }  read
 *   GET    /accounts/:a/deals                        list / one column's next page / a contact's deals    read
 *   POST   /accounts/:a/deals/lookup                 { ids }                                              read
 *   GET    /accounts/:a/deals/:id                                                                         read
 *   POST   /accounts/:a/deals                        create                                               create
 *   PATCH  /accounts/:a/deals/:id                    patch (If-Match: version); restore_times = the Undo  edit
 *   GET    /accounts/:a/deals/:id/activity           the deal's Activity entries (type opportunity)      read
 *   POST   /accounts/:a/deals/card-signals           { contact_ids } tasks / notes / messages / appointments / states for the cards
 *   POST   /accounts/:a/deals/:id/move               { stage_id, pipeline_id? } (drag on the board)       edit
 *   DELETE /accounts/:a/deals/:id                                                                         delete
 *   GET    /accounts/:a/deals/:id/contacts, POST .../contacts { contactIds, role }, POST .../contacts/unlink
 *   GET    /accounts/:a/contacts/:id/deals           deals of a contact (primary contact or linked)
 *   GET, POST /accounts/:a/opportunity-views, PATCH, DELETE /accounts/:a/opportunity-views/:id
 *   POST   /accounts/:a/jobs/opportunities           bulk { op: update | delete | create_from_contacts, ids | filters, params }
 *   POST   /accounts/:a/jobs/pipelines               { op: "move_pipeline", pipelineId, toPipelineId, toStageId, deletePipeline }
 *   POST   /accounts/:a/jobs/opportunity-imports     CSV import (rows / commit / cancel through the generic job routes)
 *
 * "Only assigned data" (DECISIONS.md #1): restricted people see and change only deals they own or follow, new deals
 * are theirs, and pipeline deletes / stage jobs are refused (functions/src/opportunities/stageJob.js).
 */
import { isAdminOf, seesOnlyAssigned } from "../auth/permissions.js";
import { withTx } from "../db/tx.js";
import { InputError } from "../lib/contactModel.js";
import { isId, newId } from "../lib/ids.js";
import { cleanTags } from "../lib/tags.js";
import { currencyFor, dealDoc, normalizeStages, parseDealInput, pipelineDoc, restoreTimesOf, validateStages } from "../lib/dealModel.js";
import { activityDoc } from "../conversations/model.js";
import { staffAppointmentDoc } from "../calendars/model.js";
import { stateDoc } from "../conversations/repo.js";
import * as deals from "../repo/deals.js";
import * as jobs from "../repo/jobs.js";

const MAX_IDS = 1000;
const MESSAGES_PER_CONTACT = 50;
const MAX_JOB_IDS = 200000;
const JOB_BODY_LIMIT = 4 * 1024 * 1024;
const arr = (v) => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : String(v).split(",")).map((s) => String(s).trim()).filter(Boolean);
const flag = (v) => v === "1" || v === "true" || v === true;

function idList(v, what = "ids", max = MAX_IDS) {
  if (!Array.isArray(v) || !v.length) throw new InputError(`${what} must be a non-empty list.`);
  if (v.length > max) throw new InputError(`At most ${max.toLocaleString("en-US")} ${what} per request.`);
  const out = [...new Set(v.map(String))];
  if (!out.every(isId)) throw new InputError(`${what} contains an invalid id.`);
  return out;
}

/** Query string (or a job's `filters` object) -> deal filters (board DEFAULT_FILTERS names). */
export function dealFiltersFromQuery(q = {}) {
  let custom = null;
  if (q.custom) {
    try { custom = typeof q.custom === "string" ? JSON.parse(q.custom) : q.custom; } catch { throw new InputError("custom must be a JSON object."); }
    if (!custom || typeof custom !== "object" || Array.isArray(custom)) throw new InputError("custom must be a JSON object.");
  }
  return {
    q: q.q ? String(q.q).slice(0, 200) : "",
    status: q.status || "open",
    owners: arr(q.owner ?? q.owners),
    followers: arr(q.follower ?? q.followers),
    tags: arr(q.tag ?? q.tags),
    sources: arr(q.source ?? q.sources),
    lostReasons: arr(q.lost_reason ?? q.lostReasons),
    valueMin: q.value_min ?? q.valueMin,
    valueMax: q.value_max ?? q.valueMax,
    createdFrom: q.created_from ?? q.createdFrom,
    createdTo: q.created_to ?? q.createdTo,
    stageChangedFrom: q.stage_changed_from ?? q.stageChangedFrom,
    stageChangedTo: q.stage_changed_to ?? q.stageChangedTo,
    closeFrom: q.close_from ?? q.expectedCloseFrom,
    closeTo: q.close_to ?? q.expectedCloseTo,
    staleOnly: flag(q.stale ?? q.staleOnly),
    contactId: q.contact_id || null,
    pipelineId: q.pipeline_id || null,
    orphansOnly: flag(q.orphans),
    stageId: q.stage_id || null,
    custom,
  };
}

const lostReasonsOf = (v) => (Array.isArray(v) ? [...new Set(v.map((s) => String(s || "").trim().slice(0, 120)).filter(Boolean))].slice(0, 100) : []);

/** Contact copies a deal carries (contact_name / email / phone / company), from PostgreSQL. */
export async function contactCopies(db, accountId, contactId) {
  if (!contactId) return null;
  const { rows } = await db.query("SELECT id, first_name, last_name, email, phone, company_name FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL", [accountId, contactId]);
  const c = rows[0];
  if (!c) return null;
  return {
    contact_name: [c.first_name, c.last_name].filter(Boolean).join(" ").trim() || c.email || c.phone || null,
    contact_email: c.email || null,
    contact_phone: c.phone || null,
    contact_company: c.company_name || null,
  };
}

export function opportunityRoutes(api, { pool, guard, HttpError }) {
  const tx = (ctx, fn) => withTx(pool, ctx.actor, fn);
  const need = (action) => ({ module: "opportunities", action });
  const restrictOf = (ctx) => (seesOnlyAssigned(ctx) ? ctx.uid : null);
  const expected = (req) => (req.headers["if-match"] ? Number(String(req.headers["if-match"]).replace(/\W/g, "")) : null);
  const creator = (ctx) => ({ uid: ctx.uid, name: String(ctx.actor.name || "Team member").slice(0, 120), email: String(ctx.token?.email || "").slice(0, 200) });
  const jobTx = (ctx, fn) => tx({ ...ctx, actor: { ...ctx.actor, source: "bulk" } }, fn);
  const created = (reply, job) => reply.code(201).send({ actionId: job.id, total: job.total, title: job.title, status: job.status, job: jobs.jobDoc(job) });
  const plural = (n, one, many) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
  const notFound = () => new HttpError(404, "not-found", "Opportunity not found.");

  async function pipelineOrDefault(db, ctx, pipelineId) {
    if (pipelineId) {
      const p = await deals.getPipeline(db, ctx.accountId, pipelineId);
      if (!p) throw new InputError("That pipeline is not in this sub-account.");
      return p;
    }
    await deals.ensureDefaultPipelines(db, ctx.accountId, ctx.subAccount?.agency_id || null);
    return deals.defaultPipeline(db, ctx.accountId);
  }

  /* ---- pipelines ---------------------------------------------------------------------------------------------- */

  api.get("/accounts/:accountId/pipelines", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("view"));
    let rows = await deals.listPipelines(pool, ctx.accountId);
    if (!rows.length) {
      await tx(ctx, (db) => deals.ensureDefaultPipelines(db, ctx.accountId, ctx.subAccount?.agency_id || null));
      rows = await deals.listPipelines(pool, ctx.accountId);
    }
    const out = { pipelines: rows.map(pipelineDoc) };
    if (flag(req.query?.summary)) out.summaries = await deals.pipelineSummaries(pool, ctx.accountId, { restrictUid: restrictOf(ctx) });
    return out;
  });

  api.post("/accounts/:accountId/pipelines", async (req, reply) => {
    const b = req.body || {};
    const ctx = await guard(req, req.params.accountId, need("create"));
    const name = String(b.name || "").trim().slice(0, 120);
    if (!name) throw new InputError("Give the pipeline a name.");
    const stages = normalizeStages(b.stages, { freshIds: b.fresh_ids === true });
    const bad = validateStages(stages);
    if (bad) throw new InputError(bad);
    const row = await tx(ctx, (db) => deals.insertPipeline(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, actorUid: ctx.uid, name, stages, lostReasons: lostReasonsOf(b.lost_reasons), isDefault: b.is_default === true }));
    return reply.code(201).send({ pipeline: pipelineDoc(row) });
  });

  api.patch("/accounts/:accountId/pipelines/:id", async (req) => {
    const b = req.body || {};
    const ctx = await guard(req, req.params.accountId, need("edit"));
    const result = await tx(ctx, async (db) => {
      const cur = await deals.getPipeline(db, ctx.accountId, req.params.id, { forUpdate: true });
      if (!cur) throw new HttpError(404, "not-found", "Pipeline not found.");
      const name = b.name === undefined ? undefined : String(b.name || "").trim().slice(0, 120);
      if (name === "") throw new InputError("Give the pipeline a name.");
      let stages;
      let moves = [];
      let renamed = [];
      if (b.stages !== undefined) {
        stages = normalizeStages(b.stages);
        const bad = validateStages(stages);
        if (bad) throw new InputError(bad);
        const after = new Map(stages.map((s) => [s.id, s]));
        const before = cur.stages || [];
        renamed = before.filter((s) => after.has(s.id) && String(after.get(s.id).name).trim() !== String(s.name || "").trim())
          .map((s) => ({ before: { id: s.id, name: s.name }, after: { id: s.id, name: after.get(s.id).name } }));
        const removed = before.filter((s) => !after.has(s.id));
        const given = new Map((Array.isArray(b.moves) ? b.moves : []).slice(0, 100).map((m) => [String(m?.from?.id || ""), String(m?.to?.id || "")]));
        for (const s of removed) {
          const to = given.get(s.id) || stages[0].id;
          if (!after.has(to)) throw new InputError(`The opportunities of "${s.name}" must move to a stage of this pipeline.`);
          moves.push({ from: { id: s.id, name: s.name }, to: { id: to, name: after.get(to).name } });
        }
      }
      const row = await deals.updatePipeline(db, { accountId: ctx.accountId, id: cur.id, actorUid: ctx.uid, name, stages, lostReasons: b.lost_reasons === undefined ? undefined : lostReasonsOf(b.lost_reasons), expectedVersion: expected(req) });
      if (!row) throw new HttpError(409, "conflict", "Someone else changed this pipeline. Reload it and try again.");
      let job = null;
      if (moves.length || renamed.length) {
        const n = await deals.countPipelineDeals(db, ctx.accountId, cur.id);
        if (n) {
          if (restrictOf(ctx)) throw new HttpError(403, "permission-denied", "You can only see opportunities assigned to you, so you cannot change stages that hold other people's opportunities.");
          job = await jobs.createJob(db, {
            accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type: "opportunities_stage_move", title: `Update stages of "${row.name}"`.slice(0, 200),
            params: { op: "pipeline_stage_changes", pipeline_id: cur.id, moves, renamed, old_stages: cur.stages || [] }, createdBy: creator(ctx),
            items: { sql: "SELECT d.id FROM deals d WHERE d.sub_account_id = $1 AND d.pipeline_id = $2", values: [ctx.accountId, cur.id] },
          });
        }
      }
      return { pipeline: pipelineDoc(row), ...(job ? { job: jobs.jobDoc(job), actionId: job.id } : {}) };
    });
    return result;
  });

  api.post("/accounts/:accountId/pipelines/:id/default", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("edit"));
    const row = await tx(ctx, async (db) => {
      if (!(await deals.getPipeline(db, ctx.accountId, req.params.id))) throw new HttpError(404, "not-found", "Pipeline not found.");
      return deals.setDefaultPipeline(db, ctx.accountId, req.params.id);
    });
    return { pipeline: pipelineDoc(row) };
  });

  api.delete("/accounts/:accountId/pipelines/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("delete"));
    if (restrictOf(ctx)) throw new HttpError(403, "permission-denied", "You can only see opportunities assigned to you, so you cannot delete pipelines.");
    const r = await tx(ctx, (db) => deals.deletePipeline(db, ctx.accountId, req.params.id));
    if (r.reason === "not-found") throw new HttpError(404, "not-found", "Pipeline not found.");
    if (!r.deleted) throw new HttpError(409, "failed-precondition", r.reason);
    return { deleted: true };
  });

  api.get("/accounts/:accountId/pipelines/:id/board", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("view"));
    const q = req.query || {};
    const p = await deals.getPipeline(pool, ctx.accountId, req.params.id);
    if (!p) throw new HttpError(404, "not-found", "Pipeline not found.");
    const r = await deals.board(pool, ctx.accountId, p, {
      filters: dealFiltersFromQuery(q), sort: q.sort || "created", direction: q.direction || "desc", perStage: q.per_stage,
      restrictUid: restrictOf(ctx), uid: ctx.uid, includeOrphans: p.is_default,
    });
    return { pipeline: pipelineDoc(p), ...r, stages: r.stages.map((s) => ({ ...s, deals: s.deals.map(dealDoc) })) };
  });

  /* ---- deals -------------------------------------------------------------------------------------------------- */

  api.get("/accounts/:accountId/deals", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("view"));
    const q = req.query || {};
    const filters = dealFiltersFromQuery(q);
    let stages = null;
    if (filters.pipelineId && (filters.stageId || filters.staleOnly)) {
      const p = await deals.getPipeline(pool, ctx.accountId, filters.pipelineId);
      if (!p) throw new HttpError(404, "not-found", "Pipeline not found.");
      stages = p.stages;
      if (p.is_default) filters.includeOrphans = true;
    }
    const r = await deals.listDeals(pool, ctx.accountId, { filters, sort: q.sort || "created", direction: q.direction || "desc", limit: q.limit, cursor: q.cursor || null, withTotal: flag(q.total), restrictUid: restrictOf(ctx), uid: ctx.uid, stages });
    return { deals: r.rows.map(dealDoc), nextCursor: r.nextCursor, ...(r.total !== undefined ? { total: r.total } : {}) };
  });

  api.post("/accounts/:accountId/deals/lookup", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("view"));
    const ids = idList(req.body?.ids);
    const r = await deals.listDeals(pool, ctx.accountId, { filters: { ids, status: "all" }, limit: 200, restrictUid: restrictOf(ctx) });
    let rows = r.rows;
    let cursor = r.nextCursor;
    while (cursor) {
      const more = await deals.listDeals(pool, ctx.accountId, { filters: { ids, status: "all" }, limit: 200, cursor, restrictUid: restrictOf(ctx) });
      rows = rows.concat(more.rows);
      cursor = more.nextCursor;
    }
    return { deals: rows.map(dealDoc) };
  });

  api.get("/accounts/:accountId/deals/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("view"));
    const row = await deals.getDeal(pool, ctx.accountId, req.params.id, { restrictUid: restrictOf(ctx) });
    if (!row) throw notFound();
    return { deal: dealDoc(row) };
  });

  api.post("/accounts/:accountId/deals", async (req, reply) => {
    const input = parseDealInput(req.body);
    const ctx = await guard(req, req.params.accountId, need("create"));
    const restrict = restrictOf(ctx);
    if (restrict) {
      input.patch.owner_id = ctx.uid;
      input.patch.owner_name = ctx.actor.name || input.patch.owner_name || null;
    }
    const row = await tx(ctx, async (db) => {
      const pipeline = await pipelineOrDefault(db, ctx, input.patch.pipeline_id);
      input.patch.pipeline_id = pipeline.id;
      if (input.patch.contact_id) Object.assign(input.patch, { ...(await contactCopies(db, ctx.accountId, input.patch.contact_id)), ...pick(input.patch, ["contact_name", "contact_email", "contact_phone", "contact_company"]) });
      return deals.insertDeal(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, actorUid: ctx.uid, pipeline, input, currency: currencyFor(ctx.subAccount), meta: { createdBy: ctx.uid } });
    });
    return reply.code(201).send({ deal: dealDoc(row) });
  });

  async function patchDeal(req, input, { exact = null } = {}) {
    const ctx = await guard(req, req.params.accountId, need("edit"));
    const restrict = restrictOf(ctx);
    // An undo names itself in the outbox actor, so the timeline says "Change Undone" (events/opportunityHandlers.js).
    const row = await tx(exact ? { ...ctx, actor: { ...ctx.actor, undo: true } } : ctx, async (db) => {
      const cur = await deals.getDeal(db, ctx.accountId, req.params.id, { forUpdate: true, restrictUid: restrict });
      if (!cur) throw notFound();
      if (restrict && "owner_id" in input.patch && input.patch.owner_id !== ctx.uid && cur.owner_id === ctx.uid && !(cur.follower_ids || []).includes(ctx.uid)) {
        throw new HttpError(403, "permission-denied", "You can only see opportunities assigned to you, so you cannot give this one to someone else.");
      }
      // a follower (not the owner) with "only assigned data" cannot take or hand over someone else's opportunity
      if (restrict && "owner_id" in input.patch && (input.patch.owner_id || null) !== (cur.owner_id || null) && cur.owner_id !== ctx.uid) {
        throw new HttpError(403, "permission-denied", "Only the owner of this opportunity (or an admin) can change who owns it.");
      }
      const pipelineId = "pipeline_id" in input.patch ? input.patch.pipeline_id : cur.pipeline_id;
      const pipeline = pipelineId ? await deals.getPipeline(db, ctx.accountId, pipelineId) : null;
      if (pipelineId && !pipeline && "pipeline_id" in input.patch) throw new InputError("That pipeline is not in this sub-account.");
      if (input.patch.contact_id && input.patch.contact_id !== cur.contact_id) Object.assign(input.patch, { ...(await contactCopies(db, ctx.accountId, input.patch.contact_id)), ...pick(input.patch, ["contact_name", "contact_email", "contact_phone", "contact_company"]) });
      const out = await deals.updateDeal(db, { accountId: ctx.accountId, prev: cur, input, pipeline, actorUid: ctx.uid, currency: currencyFor(ctx.subAccount), expectedVersion: expected(req), exact });
      if (!out) throw new HttpError(409, "conflict", "Someone else changed this opportunity. Reload it and try again.");
      return out;
    });
    return { deal: dealDoc(row) };
  }

  api.patch("/accounts/:accountId/deals/:id", async (req) => {
    const { restore_times: restore, ...body } = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    return patchDeal(req, parseDealInput(req.body && typeof req.body === "object" ? body : req.body), { exact: restoreTimesOf(restore) });
  });

  /** The opportunity window's Activity tab: Activity entries with this deal_id, newest first (ActivityTab.jsx). */
  api.get("/accounts/:accountId/deals/:id/activity", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("view"));
    if (!(await deals.getDeal(pool, ctx.accountId, req.params.id, { restrictUid: restrictOf(ctx) }))) throw notFound();
    const { rows } = await pool.query(
      "SELECT * FROM activities WHERE sub_account_id = $1 AND data ? 'deal_id' AND (data ->> 'deal_id') = $2 ORDER BY created_at DESC, id DESC LIMIT 500",
      [ctx.accountId, req.params.id],
    );
    return { activities: rows.map(activityDoc) };
  });

  /**
   * The board cards' signals (board/useCardSignals.js) for up to 300 contacts in one call: their tasks and notes, the
   * newest MESSAGES_PER_CONTACT messages (unread), upcoming appointments and ConversationState docs. A source the
   * caller may not read (no Conversations / Calendars permission) is null, as when the Firestore query was refused.
   */
  api.post("/accounts/:accountId/deals/card-signals", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("view"));
    const ids = idList(req.body?.contact_ids, "contact_ids", 300);
    const allowed = async (module) => {
      try { await guard(req, req.params.accountId, { module, action: "view" }); return true; } catch { return false; }
    };
    const [convOk, calOk] = [await allowed("conversations"), await allowed("calendars")];
    let activities = null;
    let states = null;
    let appointments = null;
    if (convOk) {
      const { rows } = await pool.query(
        `SELECT m.* FROM unnest($2::text[]) AS c(id) CROSS JOIN LATERAL (
           SELECT * FROM activities a WHERE a.sub_account_id = $1 AND a.contact_id = c.id AND a.type = ANY (crm_inbox_types()) AND a.type <> 'note'
            ORDER BY a.created_at DESC, a.id DESC LIMIT ${MESSAGES_PER_CONTACT}) m
         UNION ALL
         SELECT * FROM activities WHERE sub_account_id = $1 AND contact_id = ANY ($2::text[]) AND type IN ('task', 'note')`,
        [ctx.accountId, ids],
      );
      activities = rows.map(activityDoc);
      states = (await pool.query("SELECT * FROM conversation_states WHERE sub_account_id = $1 AND contact_id = ANY ($2::text[])", [ctx.accountId, ids])).rows.map(stateDoc);
    }
    if (calOk) {
      const { rows } = await pool.query(
        "SELECT * FROM appointments WHERE sub_account_id = $1 AND contact_id = ANY ($2::text[]) AND start_time >= now() AND status NOT ILIKE 'cancel%' ORDER BY start_time LIMIT 2000",
        [ctx.accountId, ids],
      );
      appointments = rows.map(staffAppointmentDoc);
    }
    return { activities, tasks: [], appointments, states };
  });

  api.post("/accounts/:accountId/deals/:id/move", async (req) => {
    const b = req.body || {};
    if (!b.stage_id && !b.stage) throw new InputError("stage_id is required.");
    const body = { ...(b.stage_id ? { stage_id: b.stage_id } : { stage: b.stage }), ...(b.pipeline_id ? { pipeline_id: b.pipeline_id } : {}) };
    return patchDeal(req, parseDealInput(body));
  });

  api.delete("/accounts/:accountId/deals/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("delete"));
    const ids = await tx(ctx, (db) => deals.deleteDeals(db, ctx.accountId, [req.params.id], { restrictUid: restrictOf(ctx) }));
    if (!ids.length) throw notFound();
    return { deleted: true };
  });

  /* ---- links to more contacts ---------------------------------------------------------------------------------- */

  api.get("/accounts/:accountId/deals/:id/contacts", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("view"));
    if (!(await deals.getDeal(pool, ctx.accountId, req.params.id, { restrictUid: restrictOf(ctx) }))) throw notFound();
    const { rows } = await pool.query(
      `SELECT l.contact_id, l.role, l.created_at, c.first_name, c.last_name, c.email, c.phone FROM deal_contacts l JOIN contacts c ON c.id = l.contact_id
        WHERE l.sub_account_id = $1 AND l.deal_id = $2 AND c.deleted_at IS NULL ORDER BY l.created_at, l.contact_id LIMIT 500`,
      [ctx.accountId, req.params.id],
    );
    return { contacts: rows.map((r) => ({ contact_id: r.contact_id, role: r.role, first_name: r.first_name, last_name: r.last_name, email: r.email, phone: r.phone, linked_at: r.created_at.toISOString() })) };
  });

  api.post("/accounts/:accountId/deals/:id/contacts", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("edit"));
    const ids = idList(req.body?.contactIds, "contactIds", 100);
    const role = req.body?.role ? String(req.body.role).trim().slice(0, 60) : null;
    const linked = await tx(ctx, async (db) => {
      if (!(await deals.getDeal(db, ctx.accountId, req.params.id, { forUpdate: true, restrictUid: restrictOf(ctx) }))) throw notFound();
      const { rows: found } = await db.query("SELECT id FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NULL", [ctx.accountId, ids]);
      if (found.length !== ids.length) throw new InputError("Some of those contacts are not in this sub-account.");
      let n = 0;
      for (const cid of ids) {
        const r = await db.query(
          "INSERT INTO deal_contacts (id, sub_account_id, deal_id, contact_id, role, created_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (deal_id, contact_id) DO NOTHING",
          [newId(), ctx.accountId, req.params.id, cid, role, ctx.uid],
        );
        n += r.rowCount;
      }
      return n;
    });
    return { linked };
  });

  api.post("/accounts/:accountId/deals/:id/contacts/unlink", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("edit"));
    const ids = idList(req.body?.contactIds, "contactIds", 100);
    const n = await tx(ctx, async (db) => {
      if (!(await deals.getDeal(db, ctx.accountId, req.params.id, { restrictUid: restrictOf(ctx) }))) throw notFound();
      return (await db.query("DELETE FROM deal_contacts WHERE sub_account_id = $1 AND deal_id = $2 AND contact_id = ANY ($3::text[])", [ctx.accountId, req.params.id, ids])).rowCount;
    });
    return { unlinked: n };
  });

  api.get("/accounts/:accountId/contacts/:id/deals", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("view"));
    const restrict = restrictOf(ctx);
    const values = [ctx.accountId, req.params.id];
    let extra = "";
    if (restrict) extra = ` AND (d.owner_id = $${values.push(restrict)} OR $${values.length} = ANY (d.follower_ids))`;
    const { rows } = await pool.query(
      `SELECT d.* FROM deals d WHERE d.sub_account_id = $1 AND (d.contact_id = $2 OR EXISTS (SELECT 1 FROM deal_contacts l WHERE l.deal_id = d.id AND l.contact_id = $2))${extra}
        ORDER BY d.created_at DESC, d.id DESC LIMIT 500`,
      values,
    );
    return { deals: rows.map(dealDoc) };
  });

  /* ---- saved views (OpportunityView) --------------------------------------------------------------------------- */

  const viewDoc = (r) => ({ id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id, owner_uid: r.owner_uid, name: r.name, shared: r.shared, filters: r.filters, sort: r.sort, created_at: r.created_at.toISOString(), updated_at: r.updated_at.toISOString() });
  const viewBody = (b = {}) => {
    const out = {};
    if (b.name !== undefined) {
      out.name = String(b.name || "").trim().slice(0, 60);
      if (!out.name) throw new InputError("Give the view a name.");
    }
    if (b.shared !== undefined) out.shared = b.shared === true;
    for (const k of ["filters", "sort"]) {
      if (b[k] === undefined) continue;
      if (!b[k] || typeof b[k] !== "object" || Array.isArray(b[k]) || JSON.stringify(b[k]).length > 16000) throw new InputError(`${k} must be a small object.`);
      out[k] = b[k];
    }
    return out;
  };

  api.get("/accounts/:accountId/opportunity-views", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("view"));
    const { rows } = await pool.query("SELECT * FROM opportunity_views WHERE sub_account_id = $1 AND (owner_uid = $2 OR shared) ORDER BY lower(name), id LIMIT 500", [ctx.accountId, ctx.uid]);
    return { views: rows.map(viewDoc) };
  });

  api.post("/accounts/:accountId/opportunity-views", async (req, reply) => {
    // firestore.rules OpportunityView create: any reader of the sub-account (viewers too) for themselves.
    const ctx = await guard(req, req.params.accountId, need("view"));
    const v = viewBody(req.body);
    if (!v.name) throw new InputError("Give the view a name.");
    const row = await tx(ctx, async (db) => {
      const { rows: dup } = await db.query("SELECT 1 FROM opportunity_views WHERE sub_account_id = $1 AND owner_uid = $2 AND lower(name) = lower($3)", [ctx.accountId, ctx.uid, v.name]);
      if (dup.length) throw new HttpError(409, "already-exists", "You already have a view with that name.");
      const { rows } = await db.query(
        "INSERT INTO opportunity_views (id, sub_account_id, agency_id, owner_uid, name, shared, filters, sort) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *",
        [newId(), ctx.accountId, ctx.subAccount?.agency_id || null, ctx.uid, v.name, v.shared === true, v.filters || {}, v.sort || {}],
      );
      return rows[0];
    });
    return reply.code(201).send({ view: viewDoc(row) });
  });

  /** Owner, or (shared and a sub-account admin) - firestore.rules OpportunityView update / delete. */
  async function ownView(db, ctx, id) {
    const { rows } = await db.query("SELECT * FROM opportunity_views WHERE sub_account_id = $1 AND id = $2 FOR UPDATE", [ctx.accountId, id]);
    const v = rows[0];
    if (!v || (v.owner_uid !== ctx.uid && !v.shared)) throw new HttpError(404, "not-found", "View not found.");
    if (v.owner_uid !== ctx.uid && !isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount)) throw new HttpError(403, "permission-denied", "Only the person who saved this view or a sub-account admin can change it.");
    return v;
  }

  api.patch("/accounts/:accountId/opportunity-views/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("view"));
    const v = viewBody(req.body);
    const row = await tx(ctx, async (db) => {
      await ownView(db, ctx, req.params.id);
      const sets = [];
      const values = [ctx.accountId, req.params.id];
      for (const [k, val] of Object.entries(v)) sets.push(`${k} = $${values.push(val)}`);
      if (!sets.length) return (await db.query("SELECT * FROM opportunity_views WHERE id = $1", [req.params.id])).rows[0];
      const { rows } = await db.query(`UPDATE opportunity_views SET ${sets.join(", ")}, updated_at = now() WHERE sub_account_id = $1 AND id = $2 RETURNING *`, values);
      return rows[0];
    });
    return { view: viewDoc(row) };
  });

  api.delete("/accounts/:accountId/opportunity-views/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("view"));
    await tx(ctx, async (db) => {
      await ownView(db, ctx, req.params.id);
      await db.query("DELETE FROM opportunity_views WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, req.params.id]);
    });
    return { deleted: true };
  });

  /* ---- jobs --------------------------------------------------------------------------------------------------- */

  /**
   * Contacts' bulk "Manage opportunities" (GoHighLevel): in one pipeline, the selected contacts' opportunities
   *   mode "update"  existing ones (their own, or where they are an extra contact) get the stage and / or status
   *   mode "upsert"  the same, and a new opportunity for each contact that has none in that pipeline
   * (mode "create" is op create_from_contacts above). One job each; the response lists them.
   */
  api.post("/accounts/:accountId/jobs/opportunities/manage", { bodyLimit: JOB_BODY_LIMIT }, async (req, reply) => {
    const b = req.body || {};
    const mode = b.mode === "upsert" ? "upsert" : b.mode === "update" ? "update" : null;
    if (!mode) throw new InputError('mode must be "update" or "upsert".');
    const ctx = await guard(req, req.params.accountId, need("edit"));
    if (mode === "upsert") await guard(req, req.params.accountId, need("create"));
    const ids = idList(b.contactIds || b.ids, "contactIds", MAX_JOB_IDS);
    const p = b.params || {};
    if (!isId(p.pipeline_id)) throw new InputError("Choose a pipeline.");
    const pipe = await deals.getPipeline(pool, ctx.accountId, p.pipeline_id);
    if (!pipe) throw new InputError("That pipeline is not in this sub-account.");
    const stage = (pipe.stages || []).find((st) => (p.stage_id && st.id === p.stage_id) || (p.stage && String(st.name).toLowerCase() === String(p.stage).toLowerCase())) || null;
    if ((p.stage_id || p.stage) && !stage) throw new InputError("That stage is not in the pipeline.");
    const status = p.status ? String(p.status).toLowerCase() : null;
    if (status && !["open", "won", "lost", "abandoned"].includes(status)) throw new InputError("Choose a status.");
    if (!stage && !status) throw new InputError("Choose a stage or a status.");
    const restrict = restrictOf(ctx);
    const currency = currencyFor(ctx.subAccount);
    const dealsOf = `FROM deals d WHERE d.sub_account_id = $1 AND d.pipeline_id = $2
      AND (d.contact_id = ANY ($3::text[]) OR d.id IN (SELECT dc.deal_id FROM deal_contacts dc WHERE dc.sub_account_id = $1 AND dc.contact_id = ANY ($3::text[])))`;
    const made = await jobTx(ctx, async (db) => {
      const out = [];
      const update = {
        op: "update", kind: "stage_status", pipeline_id: pipe.id, stage_id: stage?.id || null, stage: stage?.name || null, status,
        lost_reason: status === "lost" ? p.lost_reason ?? null : null, lost_note: status === "lost" ? p.lost_note ?? null : null, currency,
        ...(restrict ? { restricted_uid: restrict } : {}),
      };
      out.push(await jobs.createJob(db, {
        accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type: "opportunities_update", createdBy: creator(ctx), params: update,
        title: `Update opportunities of ${plural(ids.length, "contact", "contacts")} in "${pipe.name}"`.slice(0, 200),
        items: { sql: `SELECT d.id ${dealsOf}`, values: [ctx.accountId, pipe.id, ids] },
      }));
      if (mode === "upsert") {
        const { rows } = await db.query(`SELECT x.id FROM unnest($3::text[]) AS x(id) WHERE NOT EXISTS (SELECT 1 FROM deals d WHERE d.sub_account_id = $1 AND d.pipeline_id = $2
          AND (d.contact_id = x.id OR d.id IN (SELECT dc.deal_id FROM deal_contacts dc WHERE dc.sub_account_id = $1 AND dc.contact_id = x.id)))`, [ctx.accountId, pipe.id, ids]);
        const rest = rows.map((r) => r.id);
        if (rest.length) {
          const first = stage || (pipe.stages || [])[0] || null;
          out.push(await jobs.createJob(db, {
            accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type: "opportunities_create", createdBy: creator(ctx),
            title: `Create opportunities for ${plural(rest.length, "contact", "contacts")}`,
            params: { op: "create_from_contacts", pipeline_id: pipe.id, stage_id: first?.id || null, stage: first?.name || null, value: Number(p.value) || 0, owner_id: null, owner_name: null, source: null, currency, ...(restrict ? { restricted_uid: restrict } : {}) },
            items: { ids: rest },
          }));
        }
      }
      return out;
    });
    return reply.code(201).send({ jobs: made.map((j) => ({ actionId: j.id, total: j.total, title: j.title, status: j.status })), actionId: made[0].id, total: made.reduce((n, j) => n + j.total, 0) });
  });

  /** Bulk actions (bulkJobs "start" ops deals_update / deals_delete / create_opportunities). */
  api.post("/accounts/:accountId/jobs/opportunities", { bodyLimit: JOB_BODY_LIMIT }, async (req, reply) => {
    const b = req.body || {};
    const OPS = { update: ["opportunities_update", "edit"], delete: ["opportunities_delete", "delete"], create_from_contacts: ["opportunities_create", "create"] };
    const def = OPS[b.op];
    if (!def) throw new InputError(`op must be one of: ${Object.keys(OPS).join(", ")}.`);
    const ctx = await guard(req, req.params.accountId, need(def[1]));
    const restrict = restrictOf(ctx);
    const p = b.params || {};
    let params = { op: b.op };
    let title;
    let items;
    if (b.op === "create_from_contacts") {
      const ids = idList(b.contactIds || b.ids, "contactIds", MAX_JOB_IDS);
      items = { ids };
      params = { ...params, pipeline_id: p.pipeline_id ? String(p.pipeline_id) : null, stage_id: p.stage_id ? String(p.stage_id) : null, stage: p.stage ? String(p.stage).slice(0, 200) : null, value: Number(p.value) || 0, owner_id: p.owner_id ? String(p.owner_id) : null, owner_name: p.owner_name ? String(p.owner_name).slice(0, 200) : null, source: p.source ? String(p.source).slice(0, 200) : null };
      title = `Create opportunities for ${plural(ids.length, "contact", "contacts")}`;
    } else {
      if (b.ids) items = { ids: idList(b.ids, "ids", MAX_JOB_IDS) };
      else if (b.filters) {
        const { sql, p: pp } = deals.whereForDeals(ctx.accountId, dealFiltersFromQuery(b.filters), undefined, { restrictUid: restrict, uid: ctx.uid });
        items = { sql: `SELECT d.id FROM deals d WHERE ${sql}`, values: pp.values };
      } else throw new InputError("Give ids or filters.");
      const who = items.ids ? plural(items.ids.length, "opportunity", "opportunities") : "opportunities";
      if (b.op === "delete") title = `Delete ${who}`;
      else {
        const KINDS = ["status", "stage", "pipeline", "owner", "tags"];
        if (!KINDS.includes(p.kind)) throw new InputError(`params.kind must be one of: ${KINDS.join(", ")}.`);
        params.kind = p.kind;
        if (p.kind === "status") {
          const status = String(p.status || "").toLowerCase();
          if (!["open", "won", "lost", "abandoned"].includes(status)) throw new InputError("Choose a status.");
          Object.assign(params, { status, lost_reason: p.lost_reason ?? p.reason ?? null, lost_note: p.lost_note ?? p.note ?? null });
          title = `Mark ${status} (${who})`;
        } else if (p.kind === "stage" || p.kind === "pipeline") {
          if (!isId(p.pipeline_id)) throw new InputError("Choose a pipeline.");
          const pipe = await deals.getPipeline(pool, ctx.accountId, p.pipeline_id);
          if (!pipe) throw new InputError("That pipeline is not in this sub-account.");
          Object.assign(params, { pipeline_id: pipe.id, stage_id: p.stage_id || null, stage: p.stage || null });
          title = p.kind === "stage" ? `Move to a stage (${who})` : `Move to pipeline "${pipe.name}" (${who})`;
        } else if (p.kind === "owner") {
          Object.assign(params, { owner_id: p.owner_id ? String(p.owner_id).slice(0, 128) : null, owner_name: p.owner_name ? String(p.owner_name).slice(0, 200) : null });
          title = params.owner_id ? `Assign to ${params.owner_name || "a team member"} (${who})` : `Remove owner (${who})`;
        } else {
          const add = cleanTags(p.add).slice(0, 50);
          const remove = cleanTags(p.remove).slice(0, 50);
          if (!add.length && !remove.length) throw new InputError("Pick at least one tag.");
          Object.assign(params, { add, remove });
          title = `Change tags (${who})`;
        }
        if (p.label) title = String(p.label).slice(0, 200);
      }
    }
    if (restrict) params.restricted_uid = restrict;
    params.currency = currencyFor(ctx.subAccount);
    const job = await jobTx(ctx, (db) => jobs.createJob(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type: def[0], title, params, createdBy: creator(ctx), items }));
    return created(reply, job);
  });

  /** Move every deal of a pipeline to another one, optionally deleting the emptied pipeline (bulkJobs pipeline_job). */
  api.post("/accounts/:accountId/jobs/pipelines", async (req, reply) => {
    const b = req.body || {};
    if (b.op !== "move_pipeline") throw new InputError('op must be "move_pipeline".');
    const ctx = await guard(req, req.params.accountId, need("edit"));
    if (b.deletePipeline === true) {
      const r = await guard(req, req.params.accountId, need("delete"));
      void r;
    }
    if (restrictOf(ctx)) throw new HttpError(403, "permission-denied", "You can only see opportunities assigned to you, so you cannot move whole pipelines.");
    if (!isId(b.pipelineId) || !isId(b.toPipelineId)) throw new InputError("pipelineId and toPipelineId are required.");
    if (b.pipelineId === b.toPipelineId) throw new InputError("Choose a different pipeline.");
    const job = await jobTx(ctx, async (db) => {
      const from = await deals.getPipeline(db, ctx.accountId, b.pipelineId);
      const to = await deals.getPipeline(db, ctx.accountId, b.toPipelineId);
      if (!from || !to) throw new HttpError(404, "not-found", "Pipeline not found.");
      const stage = (to.stages || []).find((s) => s.id === b.toStageId) || (to.stages || []).find((s) => String(s.name).toLowerCase() === String(b.toStage || "").toLowerCase()) || (to.stages || [])[0];
      if (!stage) throw new InputError("The destination pipeline has no stages.");
      const j = await jobs.createJob(db, {
        accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type: "opportunities_stage_move", title: `Move opportunities from "${from.name}" to "${to.name}"`.slice(0, 200),
        params: { op: "pipeline_move", pipeline_id: from.id, to_pipeline_id: to.id, to_stage_id: stage.id, to_stage: stage.name, delete_pipeline: b.deletePipeline === true }, createdBy: creator(ctx),
        items: { sql: "SELECT d.id FROM deals d WHERE d.sub_account_id = $1 AND d.pipeline_id = $2", values: [ctx.accountId, from.id] },
      });
      // Nothing to move: delete now (afterStageJob).
      if (j.total === 0 && b.deletePipeline === true) {
        const r = await deals.deletePipeline(db, ctx.accountId, from.id, { toDefaultId: to.id });
        await db.query("UPDATE jobs SET params = params || $2::jsonb WHERE id = $1", [j.id, JSON.stringify(r.deleted ? { pipeline_deleted: true } : { pipeline_kept: r.reason })]);
        return (await db.query("SELECT * FROM jobs WHERE id = $1", [j.id])).rows[0];
      }
      return j;
    });
    return created(reply, job);
  });

  /** CSV import of opportunities (bulkJobs opp_import_start): rows (planned in the browser) through .../jobs/:id/rows. */
  api.post("/accounts/:accountId/jobs/opportunity-imports", async (req, reply) => {
    const b = req.body || {};
    const p = b.params || {};
    const mode = ["skip", "update", "create"].includes(p.duplicate_mode) ? p.duplicate_mode : "skip";
    const createContacts = p.create_contacts !== false;
    const ctx = await guard(req, req.params.accountId, need("create"));
    if (mode === "update") await guard(req, req.params.accountId, need("edit"));
    if (createContacts) await guard(req, req.params.accountId, { module: "contacts", action: "create", extra: ["import"] });
    const fileName = String(b.fileName || "opportunities.csv").slice(0, 200);
    const skipped = Math.max(0, Number(b.decided?.skipped) || 0);
    const failed = Math.max(0, Number(b.decided?.failed) || 0);
    const sample = (Array.isArray(b.decided?.sample) ? b.decided.sample : []).slice(0, 100);
    const job = await jobTx(ctx, (db) => jobs.createJob(db, {
      accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type: "opportunities_import", title: `Import opportunities: ${fileName}`, fileName, items: null, createdBy: creator(ctx),
      params: { op: "opp_import", duplicate_mode: mode, create_contacts: createContacts, skip_automation: p.skip_automation === true, import_batch_id: isId(p.import_batch_id) ? p.import_batch_id : `ob_${newId()}`, currency: currencyFor(ctx.subAccount), ...(restrictOf(ctx) ? { restricted_uid: ctx.uid, restricted_name: ctx.actor.name || null } : {}) },
      totalExtra: skipped + failed, stats: { processed: skipped + failed, skipped, failed, created: 0, updated: 0, contacts_created: 0, warnings: 0 },
      errors: sample, errorCount: failed,
    }));
    return reply.code(201).send({ actionId: job.id, partMaxRows: jobs.PART_MAX_ROWS, total: job.total, status: job.status, job: jobs.jobDoc(job) });
  });
}

function pick(o, keys) {
  const out = {};
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) out[k] = o[k];
  return out;
}
