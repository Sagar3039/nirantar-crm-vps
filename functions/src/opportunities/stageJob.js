/**
 * Pipeline edits that rewrite opportunities, as server jobs (bulkJobs.js processJob: lease, time budget, resume, cancel).
 * The pipeline editor and the pipeline delete flow used to rewrite every deal of a stage / pipeline from the browser
 * (src/lib/pipelineOps.js moveStageDeals / movePipelineDeals / renameStageOnDeals, pipelineAdmin.relinkRenamedStages),
 * in chunks of 400 with no cap, so closing the tab left a pipeline half moved. Now:
 *
 *   bulkJobs({ action: "pipeline_job", accountId, op: "stage_changes", pipelineId, moves, renamed, savedIds })
 *     moves:   [{ from: { id, name }, to: { id, name } }]   deals of a deleted stage go to another stage
 *     renamed: [{ before: { id, name }, after: { id, name } }]  stages whose name changed (same id)
 *     savedIds: the pipeline's stage ids before the edit (older deals that carry only a stage NAME are linked to it)
 *   bulkJobs({ action: "pipeline_job", accountId, op: "move_pipeline", pipelineId, toPipelineId, toStageId,
 *              deletePipeline })
 *     every deal of the pipeline goes to another pipeline's stage; with deletePipeline the pipeline is deleted once
 *     every deal is out (a job that is cancelled or has failures keeps it), and the destination becomes the default
 *     when the deleted one was.
 *   -> { actionId, total, title }.
 *
 * Checks (what firestore.rules asked of each browser write): My Staff > Opportunities "edit" (and "delete", an explicit
 * grant, to delete the pipeline), the sub-account not locked, and the caller sees every opportunity (a person limited
 * to "only assigned data" could not even read the pipeline's deals; PipelineBoard refused the delete for them too).
 *
 * The deals are never read all at once: one sweep chunk { part, after } reads SWEEP_SIZE deals of the pipeline in
 * document order after `after`, writes their changes and the next sweep chunk in the same batch that marks it done, so
 * a retried chunk finds the deals already changed and changes nothing twice. Part 0 moves deals out of deleted stages
 * and links name-only deals of renamed stages to the stage id; part 1 (only when stages were renamed) writes the new
 * name. Two separate writes on purpose (pipelineAdmin.relinkRenamedStages): one write with a new id AND a new name
 * looked like a stage move to the workflow engine.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { FieldPath } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const dealModel = require("../lib/dealModel");
const { isRestricted } = require("./dealJobs");

const TYPE = "opportunities_stage_move";
const SWEEP_SIZE = 200;
const MAX_STAGES = 100;
const OPS = { stage_changes: "pipeline_stage_changes", move_pipeline: "pipeline_move" };
const JOB_OPS = new Set(Object.values(OPS));
const isStageJob = (job) => JOB_OPS.has(job?.params?.op);

const str = (v, max = 200) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));
const norm = (v) => String(v || "").trim().toLowerCase();
const plural = (n, one = "opportunity", many = "opportunities") => `${n} ${n === 1 ? one : many}`;
const dealName = (d) => str(d?.title || d?.name, 120) || "Untitled opportunity";

function cleanId(v, what) {
  const id = str(v, 128);
  if (!id || id.includes("/")) throw new HttpsError("invalid-argument", `${what} is missing.`);
  return id;
}

function cleanStage(s, what) {
  if (!s || typeof s !== "object") throw new HttpsError("invalid-argument", `${what} is missing.`);
  return { id: cleanId(s.id, what), name: str(s.name, 200) };
}

async function loadPipeline(id, accountId) {
  const pid = cleanId(id, "The pipeline");
  const snap = await db.collection("Pipeline").doc(pid).get();
  if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "That pipeline does not exist in this sub-account.");
  return { id: snap.id, ...snap.data() };
}

async function countOf(q) {
  try {
    return Number((await q.count().get()).data().count) || 0;
  } catch {
    return null;
  }
}
const dealsOf = (accountId, pipelineId) => db.collection("Deal").where("sub_account_id", "==", accountId).where("pipeline_id", "==", pipelineId);

/** deps: { guard, rateLimit, launchJob } (bulkJobs.js). */
async function startPipelineJob(request, data = {}, { guard, rateLimit, launchJob }) {
  const op = OPS[String(data.op || "")];
  if (!op) throw new HttpsError("invalid-argument", `op must be one of: ${Object.keys(OPS).join(", ")}.`);
  const accountId = await guard.requireAccountAccess(request, data.accountId);
  if (guard.isAgencyDefaultKey && guard.isAgencyDefaultKey(accountId)) throw new HttpsError("invalid-argument", "Choose a sub-account.");
  const deletePipeline = op === OPS.move_pipeline && data.deletePipeline === true;
  const caller = await guard.requirePermission(request, accountId, "opportunities", "edit");
  if (deletePipeline) await guard.requirePermission(request, accountId, "opportunities", "delete");
  const sub = await guard.loadSubAccount(accountId);
  if (isRestricted({ ...(caller.profile || {}), uid: caller.uid }, accountId, sub, guard)) {
    throw new HttpsError("permission-denied", "Only team members who can see every opportunity can move a stage's or pipeline's opportunities.");
  }
  await require("../billing/hooks").checkNotLocked(accountId);
  await rateLimit("bulk_jobs", caller.uid || request.auth?.uid || "anon", 30);
  const pipeline = await loadPipeline(data.pipelineId, accountId);
  const pipelineName = str(pipeline.name, 120) || "Pipeline";
  const base = { accountId, sub, caller, tokenEmail: request.auth?.token?.email || "", type: TYPE, module: "opportunities", extraStats: { moved: 0, relinked: 0, renamed: 0 } };

  if (op === OPS.move_pipeline) {
    const to = await loadPipeline(data.toPipelineId, accountId);
    if (to.id === pipeline.id) throw new HttpsError("invalid-argument", "Pick another pipeline to move the opportunities to.");
    const stage = dealModel.findStage({ stage_id: data.toStageId || null, stage: data.toStage || "" }, Array.isArray(to.stages) ? to.stages : []);
    if (!stage) throw new HttpsError("invalid-argument", `That stage is not in the "${to.name || "chosen"}" pipeline.`);
    const total = await countOf(dealsOf(accountId, pipeline.id));
    const toName = str(to.name, 80) || "pipeline";
    const title = `Move opportunities to "${toName}" › ${stage.name}${deletePipeline ? ` and delete "${pipelineName}"` : ""}`;
    return launchJob({
      ...base, title, total: total || 0,
      params: { op, pipeline_id: pipeline.id, pipeline_name: pipelineName, to_pipeline_id: to.id, to_pipeline_name: str(to.name, 120), to_stage_id: stage.id || null, to_stage: stage.name, delete_pipeline: deletePipeline },
      sweep: { part: 0, after: null },
    });
  }

  const moves = (Array.isArray(data.moves) ? data.moves : []).slice(0, MAX_STAGES + 1).map((m) => ({ from: cleanStage(m?.from, "The deleted stage"), to: cleanStage(m?.to, "The stage to move to") }));
  const renamed = (Array.isArray(data.renamed) ? data.renamed : []).slice(0, MAX_STAGES + 1).map((r) => ({ before: cleanStage(r?.before, "The renamed stage"), after: cleanStage(r?.after, "The renamed stage") }));
  if (moves.length > MAX_STAGES || renamed.length > MAX_STAGES) throw new HttpsError("invalid-argument", `At most ${MAX_STAGES} stages at a time.`);
  if (moves.some((m) => m.from.id === m.to.id)) throw new HttpsError("invalid-argument", "A stage's opportunities can't move to the same stage.");
  if (renamed.some((r) => !r.after.name)) throw new HttpsError("invalid-argument", "Every stage needs a name.");
  if (!moves.length && !renamed.length) throw new HttpsError("invalid-argument", "Nothing to change.");
  const savedIds = [...new Set((Array.isArray(data.savedIds) ? data.savedIds : []).map((x) => str(x, 128)).filter(Boolean))].slice(0, 500);
  // How many deals it covers: the deals that carry a moved / renamed stage's id (older name-only ones are found by the
  // sweep; the total becomes what it really did when it ends).
  const counts = await Promise.all([
    ...moves.map((m) => countOf(dealsOf(accountId, pipeline.id).where("stage_id", "==", m.from.id))),
    ...renamed.map((r) => countOf(dealsOf(accountId, pipeline.id).where("stage_id", "==", r.after.id))),
  ]);
  const total = counts.reduce((n, c) => n + (c || 0), 0);
  let title;
  if (moves.length === 1) title = `Move opportunities to "${moves[0].to.name || "stage"}" (${pipelineName})`;
  else if (moves.length) title = `Move opportunities out of ${moves.length} deleted stages (${pipelineName})`;
  else if (renamed.length === 1) title = `Rename stage "${renamed[0].before.name}" to "${renamed[0].after.name}" on opportunities`;
  else title = `Rename ${renamed.length} stages on opportunities (${pipelineName})`;
  if (moves.length && renamed.length) title += " and rename stages";
  return launchJob({
    ...base, title: title.slice(0, 200), total,
    params: { op, pipeline_id: pipeline.id, pipeline_name: pipelineName, moves, renamed, saved_ids: savedIds },
    sweep: { part: 0, after: null },
  });
}

/** What one deal gets in this part of the job: { patch, counter } or null (nothing to do). */
function planDeal(p, part, deal, now) {
  if (p.op === OPS.move_pipeline) {
    return { patch: { pipeline_id: p.to_pipeline_id, stage_id: p.to_stage_id, stage: p.to_stage, last_stage_change: now, updated_at: now }, counter: "moved" };
  }
  if (part === 0) {
    const move = (p.moves || []).find((m) => dealModel.findStage(deal, [m.from]) === m.from);
    if (move) return { patch: { stage_id: move.to.id, stage: move.to.name, last_stage_change: now, updated_at: now }, counter: "moved" };
    // An older deal with only the stage name of a renamed stage: linked by id under the old name (not a stage change).
    const known = new Set(p.saved_ids || []);
    if (deal.stage_id && known.has(String(deal.stage_id))) return null;
    const target = (p.renamed || []).find((r) => norm(r.before.name) === norm(deal.stage));
    return target && deal.stage_id !== target.after.id ? { patch: { stage_id: target.after.id }, counter: "relinked" } : null;
  }
  const r = (p.renamed || []).find((x) => x.after.id === deal.stage_id);
  return r && deal.stage !== r.after.name ? { patch: { stage: r.after.name }, counter: "renamed" } : null;
}

/** One sweep chunk. kit (bulkJobs.js): { stampOf, finishChunk(batch, outcomes, { next }) }. */
async function runStageChunk(job, chunkSnap, ctx, kit) {
  const chunk = chunkSnap.data();
  const p = job.params || {};
  const part = Number(chunk.sweep?.part) || 0;
  const after = chunk.sweep?.after || null;
  let q = dealsOf(job.sub_account_id, p.pipeline_id).orderBy(FieldPath.documentId());
  if (after) q = q.startAfter(after);
  const snap = await q.limit(SWEEP_SIZE).get();
  const now = new Date().toISOString();
  const stamp = kit.stampOf(job);
  const batch = db.batch();
  const outcomes = [];
  for (const d of snap.docs) {
    const deal = { id: d.id, ...d.data() };
    if (deal.sub_account_id !== job.sub_account_id || deal.pipeline_id !== p.pipeline_id) continue;
    const plan = planDeal(p, part, deal, now);
    if (!plan) continue;
    batch.update(db.collection("Deal").doc(deal.id), { ...plan.patch, ...stamp });
    outcomes.push({ id: deal.id, label: dealName(deal), outcome: "succeeded", counter: plan.counter });
  }
  let next = null;
  if (snap.docs.length === SWEEP_SIZE) next = { part, after: snap.docs[snap.docs.length - 1].id };
  else if (part === 0 && p.op === OPS.stage_changes && (p.renamed || []).length) next = { part: 1, after: null };
  const result = kit.finishChunk(batch, outcomes, { next });
  await batch.commit();
  return result;
}

/**
 * After the job (bulkJobs.finalize): a "move and delete" job that moved every deal deletes the pipeline, and makes the
 * destination the default when the deleted one was. Writes pipeline_deleted / pipeline_kept on the record.
 */
async function afterStageJob(job, { status }) {
  const p = job.params || {};
  if (p.op !== OPS.move_pipeline || !p.delete_pipeline) return null;
  const ref = db.collection("BulkAction").doc(job.id);
  const keep = async (why) => {
    await ref.update({ pipeline_kept: why, updated_at: new Date().toISOString() });
    return { deleted: false, reason: why };
  };
  if (status !== "completed") return keep(`"${p.pipeline_name}" was not deleted because not every opportunity was moved. Delete it again to finish.`);
  const left = await countOf(dealsOf(job.sub_account_id, p.pipeline_id).limit(1));
  if (left !== 0) return keep(`"${p.pipeline_name}" was not deleted: it still has opportunities. Delete it again to move them.`);
  const pipeSnap = await db.collection("Pipeline").doc(p.pipeline_id).get();
  if (!pipeSnap.exists) {
    await ref.update({ pipeline_deleted: true, updated_at: new Date().toISOString() });
    return { deleted: true };
  }
  const pipe = pipeSnap.data();
  if (pipe.sub_account_id !== job.sub_account_id) return keep("The pipeline is not in this sub-account.");
  const now = new Date().toISOString();
  const batch = db.batch();
  if (pipe.is_default) {
    const dest = await db.collection("Pipeline").doc(p.to_pipeline_id).get();
    if (dest.exists && dest.data().sub_account_id === job.sub_account_id) batch.update(dest.ref, { is_default: true, updated_at: now });
  }
  batch.delete(pipeSnap.ref);
  batch.update(ref, { pipeline_deleted: true, updated_at: now });
  await batch.commit();
  return { deleted: true };
}

module.exports = { TYPE, OPS, JOB_OPS, SWEEP_SIZE, isStageJob, startPipelineJob, runStageChunk, afterStageJob, planDeal };
