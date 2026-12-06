/**
 * Workflow API (registered in src/app.js). Everything the builder, the Workflows list and the Enrollment history
 * read or write in Firestore today (Automation, AutomationVersion, AutomationRun) and the callables testWorkflow,
 * retryWorkflowRun, stopWorkflowEnrollment, enrollContactsInWorkflow, transferWorkflowOwner, getWorkflowWebhookUrl.
 *
 *   GET    /accounts/:a/workflows                         { workflows }            (?deleted=1: the deleted ones)
 *   POST   /accounts/:a/workflows                         { workflow }             create (body = the Automation document)
 *   POST   /accounts/:a/workflows/batch                   { workflows }            imported / copied workflows, all or none
 *   POST   /accounts/:a/workflows/:id/purge               Delete Forever (only from the Deleted tab)
 *   GET    /accounts/:a/workflows/:id                     { workflow }
 *   PATCH  /accounts/:a/workflows/:id                     { workflow } | 409 { error, remote }   body { patch, expected_updated_at, force }
 *   POST   /accounts/:a/workflows/:id/publish             { workflow }             body { content?, expected_updated_at?, force? }
 *   POST   /accounts/:a/workflows/:id/unpublish           { workflow }             body { content?, ... }
 *   DELETE /accounts/:a/workflows/:id                     soft delete; POST .../restore
 *   GET    /accounts/:a/workflows/:id/versions            { versions };  POST (save { label });  DELETE .../versions/:vid
 *   POST   /accounts/:a/workflows/:id/owner               { newOwnerUid }          (sub-account admins)
 *   POST   /accounts/:a/workflows/:id/webhook-url         { url, rotated }         body { rotate }
 *   POST   /accounts/:a/workflows/:id/test                { status, steps, runId } | { dry_run: true, plan }   body { contactId, dry_run }
 *   POST   /accounts/:a/workflows/:id/enroll              counts                    body { contactIds, source }
 *   GET    /accounts/:a/workflow-runs                     { runs, nextCursor }     ?automation_id, contact_id, status, since, until, include_test, limit, cursor
 *   GET    /accounts/:a/workflow-runs/stats               { enrolled, active, completed, failed }   ?automation_id (test runs left out)
 *   GET    /accounts/:a/workflow-runs/:runId              { run }
 *   POST   /accounts/:a/workflow-runs/:runId/retry        retryWorkflowRun
 *   POST   /accounts/:a/workflow-runs/:runId/stop         stopWorkflowEnrollment
 *   POST   /hooks/workflows/:automationId/:secret         inbound webhook (public, see workflowHookRoutes)
 * Permissions follow firestore.rules (`match /Automation`) and the callables' assertStaffCan("automation", "edit_workflows").
 */
import { withTx } from "../db/tx.js";
import { contactDoc } from "../lib/contactModel.js";
import { isId, newId } from "../lib/ids.js";
import { engine } from "./engine.js";
import { automationDoc, runDoc, versionDoc } from "./model.js";
import * as repo from "./repo.js";
import { loadContact, loadUser, userCanAccessSubAccount, loadSubAccount } from "./context.js";
import { manualEnroll, stopRun, bumpStats } from "./enroll.js";
import { createRunner } from "./runner.js";
import { workflowServices } from "./services.js";
import { handleInboundWebhook } from "./webhook.js";

const VIEW = { module: "automation", action: "view" };
const CREATE = { module: "automation", action: "create" };
const EDIT = { module: "automation", action: "edit" };
const PUBLISH = { module: "automation", action: "publish" };
const box = (what) => ["automation", "edit_workflows", what];
const MAX_BULK_ENROLL = 500;
const MAX_BATCH_CREATE = 50; // src/components/automation/list/workflowTransfer.js MAX_IMPORT_WORKFLOWS
const ENROLL_SOURCES = new Set(["contacts", "pipeline", "import", "conversations", "builder", "api"]);

const callerName = (ctx) => ctx.profile?.display_name || `${ctx.profile?.first_name || ""} ${ctx.profile?.last_name || ""}`.trim() || ctx.profile?.email || ctx.token?.email || "a team member";

/** A person's name as the workflow pages show it. */
const ownerLabel = (profile) => profile.display_name || `${profile.first_name || ""} ${profile.last_name || ""}`.trim() || profile.full_name || profile.email || "Team member";

export function workflowRoutes(api, { pool, guard, HttpError, services: given = null, publicApiUrl = process.env.PUBLIC_API_URL || "" }) {
  const services = given || workflowServices();
  const runner = createRunner({ pool, services, log: (m) => api.log?.warn?.(`[workflows] ${m}`) });

  const fail = (status, code, message) => { throw new HttpError(status, code, message); };
  const asHttp = (err) => {
    if (err?.statusCode && err?.code && !(err instanceof HttpError)) throw new HttpError(err.statusCode, err.code, err.message);
    throw err;
  };

  async function workflowCtx(req, need) {
    const ctx = await guard(req, req.params.accountId, need);
    if (!isId(req.params.id)) fail(404, "not-found", "Workflow not found.");
    return ctx;
  }

  async function lockedRow(tx, ctx, id) {
    const row = await repo.getAutomationRow(tx, ctx.accountId, id, { forUpdate: true });
    if (!row || row.deleted_at) fail(404, "not-found", "Workflow not found.");
    return row;
  }

  api.get("/accounts/:accountId/workflows", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const workflows = await repo.listAutomations(pool, ctx.accountId, { deleted: req.query?.deleted === "1" });
    // "Created By": the list page names owners from the sub-account team. An agency or platform admin who made the
    // workflow is not on that team, so the page said "Former team member". Name every owner here (one read per person).
    const missing = [...new Set(workflows.filter((w) => w.owner_uid && !w.owner_name).map((w) => w.owner_uid))].filter(isId).slice(0, 50);
    const names = new Map();
    for (const uid of missing) {
      const p = await loadUser(pool, uid);
      if (p) names.set(uid, ownerLabel(p));
    }
    for (const w of workflows) if (!w.owner_name && names.has(w.owner_uid)) w.owner_name = names.get(w.owner_uid);
    return { workflows };
  });

  api.post("/accounts/:accountId/workflows", async (req, reply) => {
    const body = req.body?.workflow || req.body || {};
    const ctx = await guard(req, req.params.accountId, CREATE);
    const id = body.id && isId(String(body.id)) ? String(body.id) : newId();
    const wantsActive = body.status === "active";
    if (wantsActive) await guard(req, req.params.accountId, PUBLISH);
    const row = await withTx(pool, ctx.actor, (tx) => repo.createAutomation(tx, ctx.accountId, ctx.uid, body, { id, status: wantsActive ? "active" : ["draft", "inactive"].includes(body.status) ? body.status : "draft" })).catch(asHttp);
    reply.code(201);
    return { workflow: automationDoc(row) };
  });

  // Imported / copied workflows created together (the Firestore writeBatch of the Workflows list): all or none.
  api.post("/accounts/:accountId/workflows/batch", async (req, reply) => {
    const list = Array.isArray(req.body?.workflows) ? req.body.workflows : null;
    if (!list || !list.length) fail(400, "invalid-argument", "workflows must be a non-empty list.");
    if (list.length > MAX_BATCH_CREATE) fail(400, "invalid-argument", `At most ${MAX_BATCH_CREATE} workflows at a time.`);
    const ctx = await guard(req, req.params.accountId, CREATE);
    if (list.some((w) => w?.status === "active")) await guard(req, req.params.accountId, PUBLISH);
    const rows = await withTx(pool, ctx.actor, async (tx) => {
      const out = [];
      for (const body of list) {
        const id = body?.id && isId(String(body.id)) ? String(body.id) : newId();
        const status = body?.status === "active" ? "active" : ["draft", "inactive"].includes(body?.status) ? body.status : "draft";
        out.push(await repo.createAutomation(tx, ctx.accountId, ctx.uid, body || {}, { id, status }));
      }
      return out;
    }).catch(asHttp);
    reply.code(201);
    return { workflows: rows.map(automationDoc) };
  });

  api.get("/accounts/:accountId/workflows/:id", async (req) => {
    const ctx = await workflowCtx(req, VIEW);
    const row = await repo.getAutomationRow(pool, ctx.accountId, req.params.id);
    if (!row) fail(404, "not-found", "Workflow not found.");
    return { workflow: automationDoc(row) };
  });

  api.patch("/accounts/:accountId/workflows/:id", async (req, reply) => {
    const ctx = await workflowCtx(req, EDIT);
    const { patch = {}, expected_updated_at: expected = null, force = false } = req.body || {};
    try {
      const row = await withTx(pool, ctx.actor, async (tx) => {
        const cur = await lockedRow(tx, ctx, req.params.id);
        if (repo.changesLive(cur, patch)) await guard(req, ctx.accountId, PUBLISH);
        const status = patch.status === "draft" || patch.status === "inactive" ? patch.status : null;
        if (patch.status === "active" && cur.status !== "active") fail(400, "invalid-argument", "Use publish to publish a workflow.");
        return repo.patchAutomation(tx, cur, ctx.uid, patch, { expectedUpdatedAt: expected, force: force === true, status });
      });
      return { workflow: automationDoc(row) };
    } catch (err) {
      if (err instanceof repo.ConflictError) return reply.code(409).send({ error: { code: "conflict", message: err.message }, remote: err.remote });
      return asHttp(err);
    }
  });

  const statusRoute = (path, fn) => api.post(`/accounts/:accountId/workflows/:id/${path}`, async (req, reply) => {
    const ctx = await workflowCtx(req, PUBLISH);
    const { content = null, expected_updated_at: expected = null, force = false } = req.body || {};
    try {
      const row = await withTx(pool, ctx.actor, async (tx) => fn(tx, await lockedRow(tx, ctx, req.params.id), ctx, { content, expectedUpdatedAt: expected, force: force === true, by: ctx.profile?.email || ctx.token?.email || "" }));
      return { workflow: automationDoc(row) };
    } catch (err) {
      if (err instanceof repo.ConflictError) return reply.code(409).send({ error: { code: "conflict", message: err.message }, remote: err.remote });
      return asHttp(err);
    }
  });
  statusRoute("publish", (tx, row, ctx, o) => repo.publishAutomation(tx, row, ctx.uid, o));
  statusRoute("unpublish", (tx, row, ctx, o) => repo.unpublishAutomation(tx, row, ctx.uid, o));

  api.delete("/accounts/:accountId/workflows/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, { ...EDIT, boxes: [["automation", "delete_workflows", "delete workflows"]] });
    const row = await withTx(pool, ctx.actor, async (tx) => repo.setDeleted(tx, await lockedRow(tx, ctx, req.params.id), ctx.uid, true));
    return { workflow: automationDoc(row) };
  });

  // "Delete Forever" in the Deleted tab (firestore.rules: automation delete). Only a workflow already in the Deleted
  // tab; its runs, versions and secrets go with it.
  api.post("/accounts/:accountId/workflows/:id/purge", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "automation", action: "delete", boxes: [["automation", "delete_workflows", "delete workflows"]] });
    if (!isId(req.params.id)) fail(404, "not-found", "Workflow not found.");
    await withTx(pool, ctx.actor, async (tx) => {
      const cur = await repo.getAutomationRow(tx, ctx.accountId, req.params.id, { forUpdate: true });
      if (!cur) fail(404, "not-found", "Workflow not found.");
      if (!cur.deleted_at) fail(400, "failed-precondition", "Move the workflow to Deleted first.");
      await tx.query("DELETE FROM automation_runs WHERE sub_account_id = $1 AND automation_id = $2", [ctx.accountId, cur.id]);
      await tx.query("DELETE FROM automations WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, cur.id]);
    });
    return { deleted: true };
  });

  api.post("/accounts/:accountId/workflows/:id/restore", async (req) => {
    const ctx = await guard(req, req.params.accountId, { ...EDIT, boxes: [["automation", "delete_workflows", "restore workflows"]] });
    const row = await withTx(pool, ctx.actor, async (tx) => {
      const cur = await repo.getAutomationRow(tx, ctx.accountId, req.params.id, { forUpdate: true });
      if (!cur) fail(404, "not-found", "Workflow not found.");
      return repo.setDeleted(tx, cur, ctx.uid, false);
    });
    return { workflow: automationDoc(row) };
  });

  /* versions */
  api.get("/accounts/:accountId/workflows/:id/versions", async (req) => {
    const ctx = await workflowCtx(req, VIEW);
    const { rows } = await pool.query("SELECT * FROM automation_versions WHERE sub_account_id = $1 AND automation_id = $2 ORDER BY created_at DESC LIMIT 200", [ctx.accountId, req.params.id]);
    return { versions: rows.map(versionDoc) };
  });
  api.post("/accounts/:accountId/workflows/:id/versions", async (req, reply) => {
    const ctx = await workflowCtx(req, EDIT);
    const v = await withTx(pool, ctx.actor, async (tx) => repo.saveVersion(tx, await lockedRow(tx, ctx, req.params.id), String(req.body?.label || "Manual save"), { by: ctx.profile?.email || "", byUid: ctx.uid }));
    reply.code(201);
    return { version: versionDoc(v) };
  });
  api.delete("/accounts/:accountId/workflows/:id/versions/:versionId", async (req) => {
    const ctx = await workflowCtx(req, { module: "automation", action: "delete" });
    const { rowCount } = await pool.query("DELETE FROM automation_versions WHERE sub_account_id = $1 AND automation_id = $2 AND id = $3", [ctx.accountId, req.params.id, String(req.params.versionId)]);
    if (!rowCount) fail(404, "not-found", "Version not found.");
    return { success: true };
  });

  /* owner, webhook URL */
  api.post("/accounts/:accountId/workflows/:id/owner", async (req) => {
    const ctx = await workflowCtx(req, { ...EDIT, admin: true });
    const uid = String(req.body?.newOwnerUid || "");
    const profile = isId(uid) ? await loadUser(pool, uid) : null;
    const sub = await loadSubAccount(pool, ctx.accountId);
    const role = profile?.subaccount_access?.[ctx.accountId]?.role || profile?.role;
    if (!profile || role === "viewer" || !userCanAccessSubAccount(profile, sub)) fail(400, "failed-precondition", "Choose an active member of this sub-account's team (viewers can't own workflows).");
    const name = ownerLabel(profile);
    const row = await withTx(pool, ctx.actor, async (tx) => {
      const cur = await lockedRow(tx, ctx, req.params.id);
      if (cur.owner_uid === uid) return cur;
      const { rows } = await tx.query(
        `UPDATE automations SET owner_uid = $2, doc = doc || $3::jsonb, updated_at = now(), updated_by = $4, version = version + 1 WHERE id = $1 RETURNING *`,
        [cur.id, uid, { owner_name: name, owner_email: profile.email || "", owner_changed_at: new Date().toISOString(), owner_changed_by: ctx.uid }, ctx.uid]);
      return rows[0];
    });
    return { success: true, owner_uid: uid, owner_name: name, workflow: automationDoc(row) };
  });

  api.post("/accounts/:accountId/workflows/:id/webhook-url", async (req) => {
    const ctx = await guard(req, req.params.accountId, { ...VIEW, boxes: [box("see or change workflow webhook URLs")] });
    const out = await withTx(pool, ctx.actor, async (tx) => repo.webhookSecret(tx, await lockedRow(tx, ctx, req.params.id), { rotate: req.body?.rotate === true }));
    const base = String(publicApiUrl || "").replace(/\/+$/, "");
    return { success: true, url: `${base}/v1/hooks/workflows/${encodeURIComponent(req.params.id)}/${out.secret}`, rotated: out.rotated, created_at: out.created_at };
  });

  /* test run */
  api.post("/accounts/:accountId/workflows/:id/test", async (req) => {
    const ctx = await guard(req, req.params.accountId, { ...VIEW, boxes: [box("test workflows")] });
    const row = await repo.getAutomationRow(pool, ctx.accountId, req.params.id);
    if (!row) fail(404, "not-found", "Automation workflow not found.");
    const contactId = String(req.body?.contactId || "");
    const contact = isId(contactId) ? await loadContact(pool, ctx.accountId, contactId) : null;
    if (!contact) fail(404, "not-found", "Contact not found.");
    const automation = automationDoc(row);
    const dryRun = req.body?.dry_run === true || req.body?.dryRun === true;
    try {
      if (dryRun) return { success: true, dry_run: true, plan: await runner.previewWorkflow(automation, contact) };
      return { success: true, ...(await runner.runTest(automation, contact)) };
    } catch (err) {
      if (err instanceof HttpError) throw err;
      return fail(400, "failed-precondition", err.message || "This workflow cannot be tested.");
    }
  });

  /* bulk enroll (enrollContactsInWorkflow) */
  api.post("/accounts/:accountId/workflows/:id/enroll", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit", boxes: [box("add contacts to workflows")] });
    const ids = Array.from(new Set((Array.isArray(req.body?.contactIds) ? req.body.contactIds : []).map(String).filter(isId)));
    if (!ids.length) fail(400, "invalid-argument", "Select at least one contact.");
    if (ids.length > MAX_BULK_ENROLL) fail(400, "invalid-argument", `You can add at most ${MAX_BULK_ENROLL} contacts to a workflow at once.`);
    const rawSource = String(req.body?.source || "").trim().toLowerCase();
    const source = ENROLL_SOURCES.has(rawSource) ? rawSource : "api";
    const row = await repo.getAutomationRow(pool, ctx.accountId, String(req.params.id));
    if (!row) fail(404, "not-found", "Workflow not found.");
    const automation = automationDoc(row);
    if (automation.deleted_at || automation.status !== "active") fail(400, "failed-precondition", "Publish the workflow before adding contacts to it.");
    try {
      if (!engine.compileProgram(engine.getSteps(automation)).startId) throw new Error("It has no steps yet.");
    } catch (err) {
      fail(400, "failed-precondition", `This workflow can't run: ${err.message} Open it in the builder and fix the steps first.`);
    }
    const batchId = `bulk_${Date.now()}_${newId(8)}`;
    const result = { enrolled: 0, queued: 0, skipped: 0, notFound: 0, failed: 0, batchId, source, workflowName: automation.name || "" };
    await withTx(pool, ctx.actor, async (tx) => {
      const { rows } = await tx.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NULL", [ctx.accountId, ids]);
      const found = new Map(rows.map((r) => [r.id, contactDoc(r)]));
      for (const id of ids) {
        const contact = found.get(id);
        if (!contact) { result.notFound++; continue; }
        await tx.query("SAVEPOINT enroll_one");
        try {
          const status = await manualEnroll(tx, automation, contact, { batchId, by: ctx.uid, source, stats: false });
          await tx.query("RELEASE SAVEPOINT enroll_one");
          if (status) result.enrolled++; else result.skipped++;
        } catch (err) {
          await tx.query("ROLLBACK TO SAVEPOINT enroll_one");
          req.log.warn(`[workflows] bulk enroll ${id} -> ${automation.id} failed: ${err.message}`);
          result.failed++;
        }
      }
      if (result.enrolled) await bumpStats(tx, automation.id, { enrolled_total: result.enrolled, enrolled_active: result.enrolled });
    });
    result.queued = result.enrolled;
    return { success: true, ...result };
  });

  /* enrollments */
  api.get("/accounts/:accountId/workflow-runs", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const q = req.query || {};
    const { rows, nextCursor } = await repo.listRuns(pool, ctx.accountId, {
      automationId: q.automation_id || null, contactId: q.contact_id || null, status: q.status || null, since: q.since || null, until: q.until || null,
      includeTest: q.include_test === "1", limit: q.limit, before: q.cursor || null,
    });
    return { runs: rows.map(runDoc), nextCursor };
  });

  // The builder's stats header (the Firestore page counted with getCountFromServer): test runs left out.
  api.get("/accounts/:accountId/workflow-runs/stats", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const id = String(req.query?.automation_id || "");
    if (!isId(id)) fail(400, "invalid-argument", "automation_id is required.");
    const { rows } = await pool.query(
      `SELECT count(*)::int AS enrolled,
              count(*) FILTER (WHERE status IN ('waiting', 'running'))::int AS active,
              count(*) FILTER (WHERE status IN ('success', 'partial'))::int AS completed,
              count(*) FILTER (WHERE status IN ('failed', 'partial'))::int AS failed
         FROM automation_runs WHERE sub_account_id = $1 AND automation_id = $2 AND NOT is_test`, [ctx.accountId, id]);
    return rows[0];
  });

  api.get("/accounts/:accountId/workflow-runs/:runId", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const { rows } = await pool.query("SELECT * FROM automation_runs WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, String(req.params.runId)]);
    if (!rows[0]) fail(404, "not-found", "Enrollment not found.");
    return { run: runDoc(rows[0]) };
  });

  api.post("/accounts/:accountId/workflow-runs/:runId/retry", async (req) => {
    const ctx = await guard(req, req.params.accountId, { ...VIEW, boxes: [box("retry workflow enrollments")] });
    return withTx(pool, ctx.actor, (tx) => repo.retryRun(tx, ctx.accountId, String(req.params.runId), { by: callerName(ctx) })).catch(asHttp);
  });

  api.post("/accounts/:accountId/workflow-runs/:runId/stop", async (req) => {
    const ctx = await guard(req, req.params.accountId, { ...VIEW, boxes: [box("manage workflow enrollments")] });
    const runId = String(req.params.runId);
    const stopped = await withTx(pool, ctx.actor, async (tx) => {
      const { rows } = await tx.query("SELECT sub_account_id FROM automation_runs WHERE id = $1", [runId]);
      if (!rows[0]) fail(404, "not-found", "Enrollment not found.");
      if (rows[0].sub_account_id !== ctx.accountId) fail(403, "permission-denied", "Enrollment does not belong to this sub-account.");
      return stopRun(tx, runId, `Removed from the workflow manually by ${callerName(ctx)}.`);
    });
    if (!stopped) fail(400, "failed-precondition", "Only contacts waiting in the workflow can be removed (this one just moved on or already finished).");
    return { success: true };
  });
}

/** Public endpoints (no sign-in): registered outside the authenticated /v1 scope. */
export function workflowHookRoutes(app, { pool }) {
  app.post("/v1/hooks/workflows/:automationId/:secret", { bodyLimit: 512 * 1024 }, async (req, reply) => {
    const out = await handleInboundWebhook(pool, { automationId: req.params.automationId, secret: req.params.secret, body: req.body });
    return reply.code(out.status).send(out.body);
  });
}
