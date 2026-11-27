/**
 * Opportunity bulk jobs on the server (bulkJobs.js OPS deals_update / deals_delete / create_opportunities): the board's
 * bulk status / stage / pipeline / owner / tags / delete and Contacts > "Create opportunities" used to loop in the
 * browser, so closing the tab stopped them half-way. Now the browser sends the selected ids and bulkJobs.processJob
 * runs them like the contact jobs (lease, chunks of bulkJobs.CHUNK_SIZE, time budget, resumable, cancellable).
 *
 * The checks firestore.rules made on each browser write are made here:
 *   - My Staff > Opportunities "edit" (updates), "delete" (an explicit grant), "create" (new opportunities), checked
 *     by bulkJobs.handleBulkJobs before the job starts, and the sub-account must not be locked (TenantLock);
 *   - "only assigned data" (Users.restrict_assigned_data, not an admin of the sub-account): such a person changes or
 *     deletes only the opportunities they own or follow (canSeeDeal), and the ones they create are theirs (owner_id);
 *   - every write goes through dealModel.dealWriteFields (stage id + name, status timestamps, numeric value), and
 *     never touches created_by / migrated_from / skip_automation / import_batch_id on an update (dealUpdateOk).
 * One chunk: its writes, the chunk's "done" mark and the counters in ONE write batch, so a worker that dies mid-way
 * never applies a chunk twice nor loses a count. New opportunities get ids made from the job and the contact, so a
 * retried chunk writes the same documents again.
 */
const crypto = require("node:crypto");
const { HttpsError } = require("firebase-functions/v2/https");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const rec = require("../lib/bulkActionRecord");
const { addAuditToBatch } = require("../lib/audit");
const { stampFields } = require("../audit/model");
const dealModel = require("../lib/dealModel");

const OPERATIONS = ["status", "stage", "pipeline", "owner", "tags"];
const GONE = "Opportunity no longer exists (deleted, or not in this sub-account)";
const NOT_YOURS = "You can only change opportunities you own or follow";
const lower = (t) => String(t ?? "").trim().toLowerCase();
const plural = (n, one = "opportunity", many = "opportunities") => `${n} ${n === 1 ? one : many}`;
const str = (v, max = 200) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));
const dealName = (d) => str(d?.title || d?.name, 120) || "Untitled opportunity";
const contactName = (c) => `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.company || c.email || "Contact";

/** The id a new opportunity made by job `jobId` from `key` gets (a retried chunk writes the same one). */
function dealIdFor(jobId, key) {
  return `bj${crypto.createHash("sha1").update(`${jobId}:${key}`).digest("base64url").replace(/[^A-Za-z0-9]/g, "x").slice(0, 22)}`;
}

/** True when the caller is limited to the opportunities they own or follow (firestore.rules seesOnlyAssigned). */
function isRestricted(profile, accountId, subAccount, guard) {
  return profile?.restrict_assigned_data === true && !guard.isAdminOf(profile, accountId, subAccount);
}

/** canSeeDeal in firestore.rules, for a job that runs for a restricted person (restrictedUid) or not (null). */
function canSee(deal, restrictedUid) {
  if (!restrictedUid) return true;
  return deal.owner_id === restrictedUid || (Array.isArray(deal.follower_ids) && deal.follower_ids.includes(restrictedUid));
}

async function loadPipeline(pipelineId, accountId) {
  const id = str(pipelineId, 128);
  if (!id || id.includes("/")) throw new HttpsError("invalid-argument", "Pick a pipeline.");
  const snap = await db.collection("Pipeline").doc(id).get();
  if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "That pipeline does not exist in this sub-account.");
  return { id: snap.id, ...snap.data() };
}

function stageOf(pipeline, stageId, stageName) {
  const stages = Array.isArray(pipeline.stages) ? pipeline.stages : [];
  const stage = dealModel.findStage({ stage_id: stageId || null, stage: stageName || "" }, stages);
  if (!stage) throw new HttpsError("invalid-argument", `That stage is not in the "${pipeline.name || "chosen"}" pipeline.`);
  return stage;
}

function cleanTagList(input) {
  const out = [];
  for (const t of Array.isArray(input) ? input : []) {
    const s = str(t, 100);
    if (s && !out.some((x) => lower(x) === lower(s))) out.push(s);
  }
  if (out.length > 50) throw new HttpsError("invalid-argument", "At most 50 tags at a time.");
  return out;
}

/**
 * Checks and normalises what an opportunity job was asked to do. Returns { params, title }.
 * deals_update: { operation: status | stage | pipeline | owner | tags, ... } - see planDeal.
 * create_opportunities: { pipeline_id, stage_id?, stage?, value? }.
 */
async function prepareParams(op, raw, accountId, count, { restrictedUid = null, subAccount = null } = {}) {
  const p = raw || {};
  const who = plural(count);
  const label = str(p.label, 120);
  const base = { restricted_uid: restrictedUid || null, currency: dealModel.currencyFor(subAccount || {}) };
  if (op === "deals_delete") return { params: base, title: `Delete ${who}` };
  if (op === "create_opportunities") {
    const pipeline = await loadPipeline(p.pipeline_id, accountId);
    const stage = stageOf(pipeline, p.stage_id, p.stage);
    const value = Number(p.value) || 0;
    return {
      params: { ...base, pipeline_id: pipeline.id, pipeline_name: str(pipeline.name, 120), stage_id: stage.id, stage: stage.name, value },
      title: `Create opportunities in ${str(pipeline.name, 80) || "pipeline"} › ${stage.name} (${plural(count, "contact", "contacts")})`,
    };
  }
  if (op !== "deals_update") throw new HttpsError("invalid-argument", "Unknown opportunity operation.");
  const operation = OPERATIONS.includes(p.operation) ? p.operation : null;
  if (!operation) throw new HttpsError("invalid-argument", `operation must be one of: ${OPERATIONS.join(", ")}.`);
  const out = { ...base, operation };
  let title;
  if (operation === "status") {
    const status = lower(p.status);
    if (!dealModel.DEAL_STATUSES.includes(status)) throw new HttpsError("invalid-argument", `status must be one of: ${dealModel.DEAL_STATUSES.join(", ")}.`);
    out.status = status;
    if (status === "lost") {
      out.lost_reason = str(p.lost_reason ?? p.reason, 120) || null;
      out.lost_note = str(p.lost_note ?? p.note, 1000) || null;
    }
    title = { open: "Reopened", won: "Marked won", lost: "Marked lost", abandoned: "Marked abandoned" }[status];
  } else if (operation === "stage" || operation === "pipeline") {
    const pipeline = await loadPipeline(p.pipeline_id, accountId);
    const stage = stageOf(pipeline, p.stage_id, p.stage);
    Object.assign(out, { pipeline_id: pipeline.id, pipeline_name: str(pipeline.name, 120), stage_id: stage.id, stage: stage.name });
    title = operation === "stage" ? `Moved to "${stage.name}"` : `Moved to ${str(pipeline.name, 80)}`;
  } else if (operation === "owner") {
    out.owner_id = p.owner_id ? str(p.owner_id, 128) : null;
    out.owner_name = out.owner_id ? str(p.owner_name, 120) || null : null;
    title = out.owner_id ? `Assigned to ${out.owner_name || "team member"}` : "Owner removed";
  } else {
    out.add = cleanTagList(p.add);
    out.remove = cleanTagList(p.remove);
    if (!out.add.length && !out.remove.length) throw new HttpsError("invalid-argument", "Pick at least one tag to add or remove.");
    title = "Tags updated";
  }
  return { params: out, title: `${label || title} (${who})` };
}

/**
 * The patch one deal gets (null: it already matches), as the board's makePatch did, or { skip: reason }.
 */
function planDeal(params, deal) {
  const p = params || {};
  switch (p.operation) {
    case "status": {
      const cur = lower(deal.status || "open");
      if (cur === p.status && p.status !== "lost") return null;
      const patch = { status: p.status };
      if (p.status === "lost") { patch.lost_reason = p.lost_reason || null; patch.lost_note = p.lost_note || null; }
      if (p.status === "open" && (deal.probability === 0 || deal.probability === 100)) patch.probability = null;
      return patch;
    }
    case "stage": {
      // The stage belongs to one pipeline: a deal moved to another pipeline since it was selected is left alone.
      if (deal.pipeline_id && deal.pipeline_id !== p.pipeline_id) return { skip: `Not in the "${p.pipeline_name || "chosen"}" pipeline any more` };
      if (deal.pipeline_id && (deal.stage_id === p.stage_id || (!deal.stage_id && lower(deal.stage) === lower(p.stage)))) return null;
      return { stage_id: p.stage_id, stage: p.stage, ...(deal.pipeline_id ? {} : { pipeline_id: p.pipeline_id }) };
    }
    case "pipeline":
      if (deal.pipeline_id === p.pipeline_id && deal.stage_id === p.stage_id) return null;
      return { pipeline_id: p.pipeline_id, stage_id: p.stage_id, stage: p.stage };
    case "owner":
      return (deal.owner_id || null) === (p.owner_id || null) ? null : { owner_id: p.owner_id || null, owner_name: p.owner_id ? p.owner_name || null : null };
    case "tags": {
      const cur = Array.isArray(deal.tags) ? deal.tags : [];
      const rm = new Set((p.remove || []).map(lower));
      const next = cur.filter((t) => !rm.has(lower(t)));
      for (const t of p.add || []) if (!next.some((x) => lower(x) === lower(t))) next.push(t);
      const same = next.length === cur.length && next.every((t, i) => t === cur[i]);
      return same ? null : { tags: next };
    }
    default:
      return { skip: "Unknown operation" };
  }
}

/** Fields an update may never carry (tenant keys, and what firestore.rules dealUpdateOk refuses to change). */
const UPDATE_FORBIDDEN = ["id", "_legacy", "sub_account_id", "agency_id", "created_by", "migrated_from", "created_by_automation_id", "automation_meta", "skip_automation", "import_batch_id"];
function updatable(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) if (!UPDATE_FORBIDDEN.includes(k) && v !== undefined) out[k] = v;
  return out;
}

/** The person the job acts for (the audit trigger names them, "Bulk Action"). */
function jobActor(job) {
  const by = job.created_by || {};
  return job.created_by_uid
    ? { type: "user", id: job.created_by_uid, name: by.name || "Team member", email: by.email || null, source: "bulk_action", ref: job.id }
    : { type: "system", id: "system", name: "Bulk action", source: "bulk_action", ref: job.id };
}

/** The sub-account's pipelines this run needs, read once (ctx.pipelines). */
async function pipelineFor(ctx, id, accountId) {
  if (!ctx.pipelines) ctx.pipelines = new Map();
  if (!id) return null;
  if (!ctx.pipelines.has(id)) {
    const snap = await db.collection("Pipeline").doc(String(id)).get().catch(() => null);
    ctx.pipelines.set(id, snap && snap.exists && snap.data().sub_account_id === accountId ? { id: snap.id, ...snap.data() } : null);
  }
  return ctx.pipelines.get(id);
}

/** Deals by id, a legacy Opportunity doc where there is no Deal (marked _legacy), only this sub-account's. */
async function loadDeals(ids, accountId) {
  const snaps = await Promise.all(ids.map((id) => (id && !String(id).includes("/") ? db.collection("Deal").doc(String(id)).get() : null)));
  const found = new Map();
  const legacyIds = [];
  snaps.forEach((s, i) => {
    if (s && s.exists && s.data().sub_account_id === accountId) found.set(ids[i], { id: s.id, ...s.data() });
    else if (s && !s.exists) legacyIds.push(ids[i]);
  });
  const legacy = await Promise.all(legacyIds.map((id) => db.collection("Opportunity").doc(String(id)).get()));
  legacy.forEach((s) => {
    if (s.exists && s.data().sub_account_id === accountId) found.set(s.id, { id: s.id, ...s.data(), _legacy: true });
  });
  return { found, missing: ids.filter((id) => !found.has(id)) };
}

/**
 * Runs one chunk of an opportunity job. Everything it writes, the chunk's mark and the counters go in one batch.
 * Returns { counts }.
 */
async function runChunk(job, chunkSnap, ctx) {
  const chunk = chunkSnap.data();
  const ids = Array.isArray(chunk.ids) ? chunk.ids : [];
  const op = job.params?.op;
  const p = job.params || {};
  const now = new Date().toISOString();
  const actor = jobActor(job);
  const stamp = stampFields(actor);
  const batch = db.batch();
  const outcomes = [];

  if (op === "create_opportunities") {
    const snaps = await Promise.all(ids.map((id) => (id && !String(id).includes("/") ? db.collection("Contact").doc(String(id)).get() : null)));
    const pipeline = await pipelineFor(ctx, p.pipeline_id, job.sub_account_id);
    snaps.forEach((s, i) => {
      const id = ids[i];
      if (!s || !s.exists || s.data().sub_account_id !== job.sub_account_id) {
        outcomes.push({ id, outcome: "skipped", reason: "Contact no longer exists (deleted, or not in this sub-account)" });
        return;
      }
      const c = { id: s.id, ...s.data() };
      const name = contactName(c);
      if (!pipeline) {
        outcomes.push({ id, label: name, outcome: "failed", reason: "The pipeline was deleted while this ran" });
        return;
      }
      const patch = {
        title: `${name} Opportunity`, stage_id: p.stage_id, stage: p.stage, value: Number(p.value) || 0, pipeline_id: pipeline.id,
        status: "open", probability: null, tags: [], contact_id: c.id, contact_name: name, contact_email: c.email || null,
        contact_phone: c.phone || null, contact_company: c.company || null, sub_account_id: job.sub_account_id,
        agency_id: job.agency_id || null, created_by: job.created_by_uid || null,
        // "Only assigned data": the opportunities such a person creates are theirs (firestore.rules dealCreateOk).
        ...(p.restricted_uid ? { owner_id: p.restricted_uid, owner_name: job.created_by?.name || null } : {}),
      };
      const data = dealModel.dealWriteFields(null, patch, pipeline, { now, currency: p.currency || "INR" });
      batch.set(db.collection("Deal").doc(dealIdFor(job.id, c.id)), { ...data, created_bulk_action_id: job.id, ...stamp });
      outcomes.push({ id, outcome: "succeeded", counter: "created" });
    });
  } else {
    const { found, missing } = await loadDeals(ids, job.sub_account_id);
    for (const id of missing) outcomes.push({ id, outcome: "skipped", reason: GONE });
    for (const deal of found.values()) {
      const label = dealName(deal);
      if (!canSee(deal, p.restricted_uid)) {
        outcomes.push({ id: deal.id, label, outcome: "skipped", reason: NOT_YOURS });
        continue;
      }
      if (op === "deals_delete") {
        batch.delete(db.collection(deal._legacy ? "Opportunity" : "Deal").doc(deal.id));
        // A deleted document carries no stamp: the audit entry naming who did it is written here.
        addAuditToBatch(batch, db, {
          agencyId: job.agency_id || null, subAccountId: job.sub_account_id, actor, action: "opportunity.deleted", module: "opportunities",
          targetType: "Deal", documentId: deal.id, documentName: label, summary: `Deleted by bulk action "${job.title}"`,
          links: { bulk_action_id: job.id },
        }, { id: `bulk_${job.id}_${deal.id}_deleted` });
        outcomes.push({ id: deal.id, outcome: "succeeded", counter: "deleted" });
        continue;
      }
      const patch = planDeal(p, deal);
      if (!patch) {
        outcomes.push({ id: deal.id, outcome: "succeeded", counter: "unchanged" });
        continue;
      }
      if (patch.skip) {
        outcomes.push({ id: deal.id, label, outcome: "skipped", reason: patch.skip });
        continue;
      }
      const pipeline = await pipelineFor(ctx, patch.pipeline_id || deal.pipeline_id, job.sub_account_id);
      const fields = dealModel.dealWriteFields(deal, patch, pipeline, { now, currency: p.currency || null });
      if (deal._legacy) {
        // Migrate on edit, as the board did: the Deal twin with the same id, then the old copy goes.
        // eslint-disable-next-line no-unused-vars
        const { _legacy, id, name, stage_name, pipeline_name, monetary_value, ...rest } = { ...deal, ...fields };
        batch.set(db.collection("Deal").doc(deal.id), { ...rest, sub_account_id: job.sub_account_id, agency_id: deal.agency_id || job.agency_id || null, migrated_from: "Opportunity", ...stamp });
        batch.delete(db.collection("Opportunity").doc(deal.id));
      } else {
        batch.update(db.collection("Deal").doc(deal.id), { ...updatable(fields), ...stamp });
      }
      outcomes.push({ id: deal.id, outcome: "succeeded", counter: "changed" });
    }
  }

  const counts = { processed: outcomes.length, succeeded: 0, failed: 0, skipped: 0 };
  const extra = {};
  const problems = [];
  for (const o of outcomes) {
    counts[o.outcome] += 1;
    if (o.counter) extra[o.counter] = (extra[o.counter] || 0) + 1;
    if (o.outcome !== "succeeded") problems.push({ ...(op === "create_opportunities" ? { contact_id: o.id } : {}), label: o.label || o.id, reason: o.reason, outcome: o.outcome });
  }
  if (problems.length) ctx.errors = rec.capErrors(ctx.errors, problems);
  const inc = (n) => FieldValue.increment(n);
  batch.update(chunkSnap.ref, { status: "done", done_at: now, counts: { ...counts, ...extra } });
  batch.update(db.collection("BulkAction").doc(job.id), {
    ...Object.fromEntries(Object.entries({ ...counts, ...extra }).filter(([, v]) => v).map(([k, v]) => [`stats.${k}`, inc(v)])),
    ...(problems.length ? { errors: ctx.errors, error_count: inc(problems.length) } : {}),
    updated_at: now,
  });
  await batch.commit();
  return { counts, extra };
}

module.exports = { prepareParams, planDeal, runChunk, loadDeals, canSee, isRestricted, dealIdFor, updatable, OPERATIONS, GONE, NOT_YOURS };
