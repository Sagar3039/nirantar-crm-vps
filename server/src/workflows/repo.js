/**
 * Workflow definitions, versions, secrets and enrollments for the API (src/workflows/routes.js). The builder writes
 * whole Automation documents (toSavePayload); here they are split into columns + `doc`, and server-kept fields
 * (owner, counters, trigger_types, published_at, status) are never taken from a browser write.
 */
import { randomBytes } from "node:crypto";
import { newId } from "../lib/ids.js";
import { engine } from "./engine.js";
import { AUTOMATION_SERVER_KEYS, automationDoc, logStep, trimSteps, finishCounters } from "./model.js";
import { bumpStats, wakeScheduler } from "./enroll.js";
import { unavailableSteps } from "./actions.js";

export const DRAFT_FIELDS = ["triggers", "steps", "settings", "notes"];
/** The fields that decide what a published workflow does (firestore.rules changesLiveWorkflow). */
export const LIVE_FIELDS = ["steps", "triggers", "trigger", "actions", "settings", "conditions", "condition_match"];
const MAX_DOC_BYTES = 900 * 1024;

export class ConflictError extends Error {
  constructor(remote) {
    super("Someone else changed this workflow.");
    this.remote = remote;
  }
}

const triggerTypesOf = (doc) => engine.getTriggers(doc).map((t) => t.type);

/** Body -> { columns, doc, removed } (top-level keys; null removes a doc key, like deleteField()). */
function splitBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw Object.assign(new Error("The workflow must be an object."), { statusCode: 400, code: "invalid-argument" });
  const columns = {};
  const doc = {};
  const removed = [];
  for (const [k, v] of Object.entries(body)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k)) throw Object.assign(new Error(`${k} is not a valid field name.`), { statusCode: 400, code: "invalid-argument" });
    if (AUTOMATION_SERVER_KEYS.has(k)) continue;
    if (k === "name") columns.name = String(v ?? "").slice(0, 300);
    else if (k === "folder_id") columns.folder_id = v ? String(v).slice(0, 128) : null;
    else if (v === null || v === undefined) removed.push(k);
    else doc[k] = v;
  }
  return { columns, doc, removed };
}

export async function listAutomations(db, accountId, { deleted = false } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM automations WHERE sub_account_id = $1 AND deleted_at IS ${deleted ? "NOT " : ""}NULL ORDER BY updated_at DESC, id LIMIT 2000`, [accountId]);
  return rows.map(automationDoc);
}

export async function getAutomationRow(db, accountId, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM automations WHERE sub_account_id = $1 AND id = $2${forUpdate ? " FOR UPDATE" : ""}`, [accountId, id]);
  return rows[0] || null;
}

/** Create. The creator owns it (namesCallerAsOwner); status starts as draft unless `publish` (checked by the route). */
export async function createAutomation(db, accountId, uid, body, { id = null, status = "draft" } = {}) {
  const { columns, doc } = splitBody(body || {});
  const full = { ...doc };
  if (Buffer.byteLength(JSON.stringify(full)) > MAX_DOC_BYTES) throw Object.assign(new Error("This workflow is too large."), { statusCode: 400, code: "invalid-argument" });
  const { rows } = await db.query(
    `INSERT INTO automations (id, sub_account_id, name, status, folder_id, owner_uid, trigger_types, doc, created_by, updated_by, published_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, CASE WHEN $4 = 'active' THEN now() END) RETURNING *`,
    [id || newId(), accountId, columns.name ?? String(body?.name || ""), status, columns.folder_id ?? null, uid, triggerTypesOf(full), full, uid],
  );
  return rows[0];
}

const stamp = (row) => (row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at || ""));

/** The builder's conflict rule: refuse when the stored updated_at is not the one the page last saw, unless it was this user. */
function checkConflict(row, uid, expectedUpdatedAt, force) {
  if (force || !expectedUpdatedAt) return;
  if (Date.parse(stamp(row)) !== Date.parse(expectedUpdatedAt) && row.updated_by !== uid) throw new ConflictError(automationDoc(row));
}

/**
 * Patch (autosave, rename, move to folder, draft, unpublish's live payload). `status` may become draft / inactive here;
 * publishing is publishAutomation(). -> the new row.
 */
export async function patchAutomation(db, row, uid, body, { expectedUpdatedAt = null, force = false, status = null } = {}) {
  checkConflict(row, uid, expectedUpdatedAt, force);
  const { columns, doc, removed } = splitBody(body || {});
  const next = { ...(row.doc || {}), ...doc };
  for (const k of removed) delete next[k];
  if (Buffer.byteLength(JSON.stringify(next)) > MAX_DOC_BYTES) throw Object.assign(new Error("This workflow is too large."), { statusCode: 400, code: "invalid-argument" });
  const { rows } = await db.query(
    `UPDATE automations SET doc = $2, name = coalesce($3, name), folder_id = CASE WHEN $4 THEN $5 ELSE folder_id END, trigger_types = $6,
            status = coalesce($7, status), updated_at = now(), updated_by = $8, version = version + 1
      WHERE id = $1 RETURNING *`,
    [row.id, next, columns.name ?? null, "folder_id" in columns, columns.folder_id ?? null, triggerTypesOf(next), status, uid],
  );
  return rows[0];
}

/** Does this patch change what a published workflow does? (needs the publish permission) */
export function changesLive(row, body) {
  if (row.status !== "active") return false;
  return Object.keys(body || {}).some((k) => LIVE_FIELDS.includes(k) && JSON.stringify(body[k]) !== JSON.stringify(row.doc?.[k]));
}

/** Content of a workflow with its draft applied (workflowModel.applyDraft). */
export function withDraft(doc) {
  const out = { ...doc };
  const draft = doc.draft && typeof doc.draft === "object" ? doc.draft : null;
  if (draft) for (const f of DRAFT_FIELDS) if (draft[f] !== undefined) out[f] = draft[f];
  delete out.draft;
  return out;
}

const stripSecrets = (triggers) => (Array.isArray(triggers) ? triggers.map((t) => {
  if (!t?.config || !("webhook_secret" in t.config)) return t;
  const { webhook_secret: _s, ...config } = t.config; // eslint-disable-line no-unused-vars
  return { ...t, config };
}) : []);

export async function saveVersion(db, row, label, { by = "", byUid = null } = {}) {
  const doc = row.doc || {};
  const { rows } = await db.query(
    `INSERT INTO automation_versions (id, sub_account_id, automation_id, label, name, triggers, steps, settings, notes, created_by, created_by_uid)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
    [newId(), row.sub_account_id, row.id, String(label || "").slice(0, 60), row.name || "", JSON.stringify(stripSecrets(doc.triggers)), JSON.stringify(doc.steps || []),
      doc.settings || {}, JSON.stringify(doc.notes || []), by, byUid],
  );
  return rows[0];
}

/**
 * Publish (status active). `content` (triggers / steps / settings / notes), when given, becomes the live workflow;
 * otherwise the stored draft is applied. The steps must compile. A version is kept ("Published" / "Published changes").
 */
export async function publishAutomation(db, row, uid, { content = null, expectedUpdatedAt = null, force = false, by = "" } = {}) {
  checkConflict(row, uid, expectedUpdatedAt, force);
  const wasActive = row.status === "active";
  let next = withDraft(row.doc || {});
  if (content && typeof content === "object") for (const f of DRAFT_FIELDS) if (content[f] !== undefined) next[f] = content[f];
  try {
    const program = engine.compileProgram(engine.getSteps(next));
    if (!program.startId) throw new Error("It has no steps yet.");
    const missing = unavailableSteps(program);
    if (missing.length) throw new Error(`${missing.map((s) => `"${s}"`).join(", ")} ${missing.length === 1 ? "isn't available yet. Remove that step" : "aren't available yet. Remove those steps"}, then publish again.`);
  } catch (err) {
    throw Object.assign(new Error(`This workflow can't be published: ${err.message}`), { statusCode: 400, code: "failed-precondition" });
  }
  if (!engine.getTriggers(next).length) throw Object.assign(new Error("Add a trigger before publishing."), { statusCode: 400, code: "failed-precondition" });
  const { rows } = await db.query(
    `UPDATE automations SET doc = $2, trigger_types = $3, status = 'active', published_at = now(), updated_at = now(), updated_by = $4, version = version + 1
      WHERE id = $1 RETURNING *`,
    [row.id, next, triggerTypesOf(next), uid],
  );
  await saveVersion(db, rows[0], wasActive ? "Published changes" : "Published", { by, byUid: uid });
  return rows[0];
}

/** Unpublish: the working copy (with any unpublished changes) becomes the workflow; waiting contacts stop when they would move on. */
export async function unpublishAutomation(db, row, uid, { content = null, expectedUpdatedAt = null, force = false } = {}) {
  checkConflict(row, uid, expectedUpdatedAt, force);
  let next = withDraft(row.doc || {});
  if (content && typeof content === "object") for (const f of DRAFT_FIELDS) if (content[f] !== undefined) next[f] = content[f];
  const { rows } = await db.query(
    "UPDATE automations SET doc = $2, trigger_types = $3, status = 'draft', updated_at = now(), updated_by = $4, version = version + 1 WHERE id = $1 RETURNING *",
    [row.id, next, triggerTypesOf(next), uid],
  );
  return rows[0];
}

export async function setDeleted(db, row, uid, deleted) {
  const { rows } = await db.query(
    `UPDATE automations SET deleted_at = ${deleted ? "now()" : "NULL"}, status = 'draft', updated_at = now(), updated_by = $2, version = version + 1 WHERE id = $1 RETURNING *`,
    [row.id, uid],
  );
  return rows[0];
}

/** workflowCallables.webhookUrlFor: the secret (created once, keeping a legacy trigger secret; rotate = new). */
export async function webhookSecret(db, row, { rotate = false } = {}) {
  const { rows } = await db.query("SELECT * FROM automation_secrets WHERE automation_id = $1 FOR UPDATE", [row.id]);
  const current = rows[0];
  if (current && !rotate) return { secret: current.secret, rotated: false, created_at: current.created_at };
  const legacy = engine.getTriggers(row.doc || {}).find((t) => t.type === engine.TRIGGER_TYPES.INBOUND_WEBHOOK && t.config?.webhook_secret)?.config.webhook_secret || null;
  const secret = rotate || !legacy ? randomBytes(24).toString("hex") : String(legacy);
  const { rows: saved } = await db.query(
    `INSERT INTO automation_secrets (automation_id, sub_account_id, secret, rotated_at) VALUES ($1, $2, $3, CASE WHEN $4 THEN now() END)
     ON CONFLICT (automation_id) DO UPDATE SET secret = EXCLUDED.secret, rotated_at = EXCLUDED.rotated_at RETURNING *`,
    [row.id, row.sub_account_id, secret, rotate],
  );
  // The secret never stays in the document (viewers can read it).
  const doc = row.doc || {};
  if (Array.isArray(doc.triggers) && doc.triggers.some((t) => t?.config && "webhook_secret" in t.config)) {
    await db.query("UPDATE automations SET doc = jsonb_set(doc, '{triggers}', $2::jsonb) WHERE id = $1", [row.id, JSON.stringify(stripSecrets(doc.triggers))]);
  }
  return { secret, rotated: rotate, created_at: saved[0].created_at };
}

/* ---- enrollments ------------------------------------------------------------------------------------------------ */

export async function listRuns(db, accountId, { automationId = null, contactId = null, status = null, since = null, until = null, includeTest = false, limit = 100, before = null } = {}) {
  const vals = [accountId];
  const where = ["sub_account_id = $1"];
  const add = (sql, v) => { vals.push(v); where.push(sql.replace("?", `$${vals.length}`)); };
  if (automationId) add("automation_id = ?", automationId);
  if (contactId) add("contact_id = ?", contactId);
  if (status) add("status = ANY (?::text[])", String(status).split(",").map((s) => s.trim()).filter(Boolean));
  if (since) add("created_at >= ?::timestamptz", since);
  if (until) add("created_at <= ?::timestamptz", until);
  if (before) {
    const [at, id] = String(before).split("|");
    vals.push(at, id || "");
    where.push(`(created_at, id) < ($${vals.length - 1}::timestamptz, $${vals.length})`);
  }
  if (!includeTest) where.push("NOT is_test");
  const n = Math.max(1, Math.min(Number(limit) || 100, 2000));
  const { rows } = await db.query(`SELECT *, created_at::text AS cursor_at FROM automation_runs WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ${n + 1}`, vals);
  const more = rows.length > n;
  const page = rows.slice(0, n);
  const last = page[page.length - 1];
  const nextCursor = more && last ? `${last.cursor_at}|${last.id}` : null;
  return { rows: page.map(({ cursor_at: _c, ...r }) => r), nextCursor }; // eslint-disable-line no-unused-vars
}

/**
 * workflowCallables.retryRun: a failed / partial enrollment is parked again at its failed step (that step runs once
 * more), an interrupted one continues from the step it was on.
 */
export async function retryRun(db, accountId, runId, { by = "a team member" } = {}) {
  const { rows } = await db.query("SELECT * FROM automation_runs WHERE id = $1 FOR UPDATE", [runId]);
  const run = rows[0];
  const fail = (code, message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode, code }); };
  if (!run) fail("not-found", "Enrollment not found.", 404);
  if (run.sub_account_id !== accountId) fail("permission-denied", "Enrollment does not belong to this sub-account.", 403);
  if (run.is_test) fail("failed-precondition", "Test runs can't be retried - run the test again.");
  if (run.status !== "failed" && run.status !== "partial") fail("failed-precondition", "Only enrollments with a failed step can be retried.");
  const a = await getAutomationRow(db, accountId, run.automation_id);
  if (!a || a.deleted_at) fail("not-found", "Workflow not found.", 404);
  if (a.status !== "active") fail("failed-precondition", "Publish the workflow again before retrying.");
  let program;
  try { program = engine.compileProgram(engine.getSteps(automationDoc(a))); } catch (err) { fail("failed-precondition", `This workflow can't run: ${err.message} Fix its steps first.`); }
  const steps = Array.isArray(run.steps) ? [...run.steps] : [];
  const last = steps[steps.length - 1];
  const interrupted = Boolean(last && last.kind === "error" && !last.node_id && run.current_node_id && program.nodes[run.current_node_id]);
  const failed = [...steps].reverse().find((s) => s.status === "failed" && !s.superseded && s.node_id && program.nodes[s.node_id]?.node.kind === engine.STEP_KINDS.ACTION);
  let restartAt;
  let single;
  if (interrupted) { restartAt = run.current_node_id; single = false; } else if (failed) { restartAt = failed.node_id; single = true; } else fail("failed-precondition", "There is no failed step to retry (it may have been removed from the workflow).");
  if (run.contact_id) {
    const { rows: other } = await db.query(
      "SELECT 1 FROM automation_runs WHERE automation_id = $1 AND contact_id = $2 AND lock_record = $3 AND status IN ('running', 'waiting') AND NOT is_test AND id <> $4 LIMIT 1",
      [run.automation_id, run.contact_id, run.lock_record, run.id]);
    if (other.length) fail("failed-precondition", "This contact is in this workflow again right now - retry after that enrollment finishes.");
  }
  const stepName = program.nodes[restartAt].node.name || program.nodes[restartAt].node.type || "step";
  logStep(steps, { kind: "info", status: "info", message: single ? `Retrying "${stepName}" (requested by ${by}).` : `Continuing from "${stepName}" (requested by ${by}).` });
  await db.query(
    `UPDATE automation_runs SET status = 'waiting', current_node_id = $2, wait_node_id = NULL, resume_at = now(), queued = true, retry = NULL, retry_mode = $3,
            claimed_at = NULL, finished_at = NULL, expires_at = NULL, wait_for_reply = false, wait_for_link = NULL, steps = $4, updated_at = now()
      WHERE id = $1`,
    [run.id, restartAt, single ? "single" : null, JSON.stringify(trimSteps(steps))],
  );
  // Active again; its finish counts once more, so the first finish is undone.
  await bumpStats(db, run.automation_id, { enrolled_active: 1, run_count: -1, ...finishCounters(run.status, -1) });
  await wakeScheduler(db);
  return { success: true, runId, restartAt, mode: single ? "step" : "continue" };
}
