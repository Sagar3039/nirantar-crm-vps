/**
 * Opportunity job types for the job runner (src/jobs/runner.js), the VPS port of
 * functions/src/opportunities/dealJobs.js (bulk update / delete / create from contacts), stageJob.js (stage deletes and
 * renames, moving a whole pipeline) and importJob.js (CSV import). Each run(tx, job, items) works inside the chunk's
 * transaction; every deal write goes through repo/deals.js so the outbox trigger emits deal.* events.
 */
import { assertContactRoom } from "../billing/contactLimit.js";
import { createHash } from "node:crypto";
import { parseContactInput } from "../lib/contactModel.js";
import { parseDealInput } from "../lib/dealModel.js";
import { cleanTags, tagKey } from "../lib/tags.js";
import { insertContact } from "../repo/contacts.js";
import * as deals from "../repo/deals.js";
import { recordRows } from "./importResults.js";

const GONE = "Opportunity no longer exists";
const NOT_YOURS = "Not assigned to you (only assigned data)";
const OTHER_PIPELINE = "Now in another pipeline";
const actorUid = (job) => job.created_by_uid || "system";
const hashId = (prefix, ...parts) => `${prefix}${createHash("sha1").update(parts.join(":")).digest("hex").slice(0, 26)}`;

async function savepoint(tx, fn) {
  await tx.query("SAVEPOINT opp_row");
  try {
    const out = await fn();
    await tx.query("RELEASE SAVEPOINT opp_row");
    return { ok: true, out };
  } catch (err) {
    await tx.query("ROLLBACK TO SAVEPOINT opp_row");
    return { ok: false, err };
  }
}

/** Deals of the chunk, locked; missing / not-yours ones become skips. */
async function loadDeals(tx, job, ids) {
  const { rows } = await tx.query("SELECT * FROM deals WHERE sub_account_id = $1 AND id = ANY ($2::text[]) FOR UPDATE", [job.sub_account_id, ids]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const only = job.params?.restricted_uid || null;
  const found = [];
  const problems = [];
  for (const id of ids) {
    const d = byId.get(id);
    if (!d) problems.push({ contact_id: id, label: id, reason: GONE, outcome: "skipped" });
    else if (only && d.owner_id !== only && !(d.follower_ids || []).includes(only)) problems.push({ contact_id: id, label: d.title, reason: NOT_YOURS, outcome: "skipped" });
    else found.push(d);
  }
  return { found, problems };
}

const pipelineCache = (tx, accountId) => {
  const m = new Map();
  return async (id) => {
    if (!id) return null;
    if (!m.has(id)) m.set(id, await deals.getPipeline(tx, accountId, id));
    return m.get(id);
  };
};

/** dealJobs.planDeal: the patch one bulk update makes on one deal, or null (nothing to change). */
export function planBulkUpdate(deal, params) {
  switch (params.kind) {
    case "status": {
      if (deal.status === params.status && (params.status !== "lost" || (deal.lost_reason || null) === (params.lost_reason || null))) return null;
      const patch = { status: params.status };
      if (params.status === "lost") Object.assign(patch, { lost_reason: params.lost_reason || null, lost_note: params.lost_note || null });
      if (params.status === "open" && (Number(deal.probability) === 0 || Number(deal.probability) === 100)) patch.probability = null;
      return patch;
    }
    case "stage": {
      if (deal.pipeline_id && deal.pipeline_id !== params.pipeline_id) return { skip: OTHER_PIPELINE };
      const patch = params.stage_id ? { stage_id: params.stage_id } : { stage: params.stage };
      if (!deal.pipeline_id) patch.pipeline_id = params.pipeline_id;
      else if (params.stage_id ? deal.stage_id === params.stage_id : String(deal.stage || "").toLowerCase() === String(params.stage || "").toLowerCase()) return null;
      return patch;
    }
    case "pipeline": {
      if (deal.pipeline_id === params.pipeline_id && (!params.stage_id || deal.stage_id === params.stage_id)) return null;
      return { pipeline_id: params.pipeline_id, ...(params.stage_id ? { stage_id: params.stage_id } : params.stage ? { stage: params.stage } : {}) };
    }
    case "stage_status": {
      // Contacts' "Manage opportunities" (update existing): a stage and / or a status in one pass.
      const patch = {};
      if (params.stage_id || params.stage) {
        const st = planBulkUpdate(deal, { ...params, kind: "stage" });
        if (st?.skip) return st;
        if (st) Object.assign(patch, st);
      }
      if (params.status) {
        const sp = planBulkUpdate(deal, { ...params, kind: "status" });
        if (sp) Object.assign(patch, sp);
      }
      return Object.keys(patch).length ? patch : null;
    }
    case "owner": {
      if ((deal.owner_id || null) === (params.owner_id || null)) return null;
      return { owner_id: params.owner_id || null, owner_name: params.owner_id ? params.owner_name || null : null };
    }
    case "tags": {
      const removeKeys = new Set(cleanTags(params.remove).map(tagKey));
      const kept = (deal.tags || []).filter((t) => !removeKeys.has(tagKey(t)));
      const have = new Set(kept.map(tagKey));
      const next = [...kept, ...cleanTags(params.add).filter((t) => !have.has(tagKey(t)) && !removeKeys.has(tagKey(t)))];
      if (next.length === (deal.tags || []).length && next.every((t, i) => t === deal.tags[i])) return null;
      return { tags: next };
    }
    default:
      throw new Error(`Unknown bulk update kind ${params.kind}`);
  }
}

async function bulkUpdate(tx, job, ids) {
  const { found, problems } = await loadDeals(tx, job, ids);
  const pipelineOf = pipelineCache(tx, job.sub_account_id);
  let changed = 0;
  let unchanged = 0;
  let skippedFound = 0;
  for (const d of found) {
    const patch = planBulkUpdate(d, job.params);
    if (patch?.skip) {
      skippedFound += 1;
      problems.push({ contact_id: d.id, label: d.title, reason: patch.skip, outcome: "skipped" });
      continue;
    }
    if (!patch) {
      unchanged += 1;
      continue;
    }
    const pipeline = await pipelineOf(patch.pipeline_id || d.pipeline_id);
    await deals.updateDeal(tx, { accountId: job.sub_account_id, prev: d, input: { patch, extra: {}, merges: {} }, pipeline, actorUid: actorUid(job), currency: job.params.currency });
    changed += 1;
  }
  return { counts: { processed: ids.length, succeeded: found.length - skippedFound, skipped: problems.length, changed, unchanged }, problems };
}

async function bulkDelete(tx, job, ids) {
  const { found, problems } = await loadDeals(tx, job, ids);
  const gone = found.length ? await deals.deleteDeals(tx, job.sub_account_id, found.map((d) => d.id)) : [];
  return { counts: { processed: ids.length, succeeded: found.length, skipped: problems.length, deleted: gone.length }, problems };
}

async function createFromContacts(tx, job, contactIds) {
  const p = job.params;
  const { rows } = await tx.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NULL", [job.sub_account_id, contactIds]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  let pipeline = p.pipeline_id ? await deals.getPipeline(tx, job.sub_account_id, p.pipeline_id) : null;
  if (!pipeline) {
    await deals.ensureDefaultPipelines(tx, job.sub_account_id, job.agency_id);
    pipeline = await deals.defaultPipeline(tx, job.sub_account_id);
  }
  const problems = [];
  let created = 0;
  for (const cid of contactIds) {
    const c = byId.get(cid);
    if (!c) {
      problems.push({ contact_id: cid, reason: "Contact no longer exists (deleted, or not in this sub-account)", outcome: "skipped" });
      continue;
    }
    const name = [c.first_name, c.last_name].filter(Boolean).join(" ").trim() || c.email || c.phone || "Contact";
    const owner = p.restricted_uid ? { owner_id: p.restricted_uid, owner_name: p.owner_name || null } : p.owner_id ? { owner_id: p.owner_id, owner_name: p.owner_name } : {};
    const row = await deals.insertDeal(tx, {
      accountId: job.sub_account_id, agencyId: job.agency_id, actorUid: actorUid(job), pipeline, currency: p.currency,
      input: { patch: { title: `${name} Opportunity`, value: Number(p.value) || 0, pipeline_id: pipeline.id, ...(stageIdOf(pipeline, p) ? { stage_id: stageIdOf(pipeline, p) } : {}), status: "open", source: p.source || null, ...owner,
        contact_id: c.id, contact_name: name, contact_email: c.email, contact_phone: c.phone, contact_company: c.company_name }, extra: {}, merges: {} },
      meta: { id: hashId("bj", job.id, c.id), createdBy: job.created_by_uid, createdVia: "bulk", bulkActionId: job.id },
    });
    if (row) created += 1;
  }
  return { counts: { processed: contactIds.length, succeeded: contactIds.length - problems.length, skipped: problems.length, created }, problems };
}

/**
 * stageJob.runStageChunk. pipeline_stage_changes: deals of removed stages move to their target (a stage move);
 * deals of renamed stages get the new name only (not a move); name-only deals of a renamed stage get its id first, then
 * the name (two writes, so the trigger never sees a move). pipeline_move: every deal goes to the other pipeline.
 */
async function stageMove(tx, job, ids) {
  const p = job.params;
  const { rows } = await tx.query("SELECT * FROM deals WHERE sub_account_id = $1 AND id = ANY ($2::text[]) FOR UPDATE", [job.sub_account_id, ids]);
  const counts = { processed: ids.length, succeeded: 0, skipped: 0, moved: 0, relinked: 0, renamed: 0 };
  const problems = [];
  const by = new Map(rows.map((r) => [r.id, r]));
  const upd = (id, sets, values) => tx.query(`UPDATE deals SET ${sets}, updated_at = now(), version = version + 1, updated_by = $3 WHERE sub_account_id = $1 AND id = $2`, [job.sub_account_id, id, actorUid(job), ...values]);
  for (const id of ids) {
    const d = by.get(id);
    if (!d || d.pipeline_id !== p.pipeline_id) {
      counts.skipped += 1;
      problems.push({ contact_id: id, reason: d ? OTHER_PIPELINE : GONE, outcome: "skipped" });
      continue;
    }
    counts.succeeded += 1;
    if (p.op === "pipeline_move") {
      await upd(id, "pipeline_id = $4, stage_id = $5, stage = $6, last_stage_change = now()", [p.to_pipeline_id, p.to_stage_id, p.to_stage]);
      counts.moved += 1;
      continue;
    }
    const lname = String(d.stage || "").trim().toLowerCase();
    const move = (p.moves || []).find((m) => (d.stage_id ? d.stage_id === m.from.id : lname === String(m.from.name || "").trim().toLowerCase()));
    if (move) {
      await upd(id, "stage_id = $4, stage = $5, last_stage_change = now()", [move.to.id, move.to.name]);
      counts.moved += 1;
      continue;
    }
    const ren = (p.renamed || []).find((r) => (d.stage_id ? d.stage_id === r.before.id : lname === String(r.before.name || "").trim().toLowerCase()));
    if (ren) {
      if (!d.stage_id) {
        await upd(id, "stage_id = $4", [ren.after.id]);
        counts.relinked += 1;
      }
      await upd(id, "stage = $4", [ren.after.name]);
      counts.renamed += 1;
    }
  }
  return { counts, problems };
}

/** stageJob.afterStageJob: delete the emptied pipeline (its default flag goes to the destination). */
async function afterStageMove(tx, job) {
  const p = job.params;
  if (p.op !== "pipeline_move" || !p.delete_pipeline) return;
  let note;
  if (Number(job.stats?.failed) > 0) note = { pipeline_kept: "Some opportunities could not be moved." };
  else {
    const r = await deals.deletePipeline(tx, job.sub_account_id, p.pipeline_id, { toDefaultId: p.to_pipeline_id });
    note = r.deleted ? { pipeline_deleted: true } : { pipeline_kept: r.reason === "not-found" ? "The pipeline was already deleted." : r.reason };
  }
  await tx.query("UPDATE jobs SET params = params || $2::jsonb WHERE id = $1", [job.id, JSON.stringify(note)]);
}

/** Deal fields an import row may set (importJob.js PATCH_KEYS). */
/** The stage a "create from contacts" job asks for: its id, else a stage of that name in the pipeline (API callers). */
function stageIdOf(pipeline, p) {
  if (p.stage_id) return p.stage_id;
  const name = String(p.stage || "").trim().toLowerCase();
  return name ? (pipeline?.stages || []).find((st) => String(st?.name || "").trim().toLowerCase() === name)?.id || null : null;
}

const IMPORT_KEYS = ["title", "value", "currency", "pipeline_id", "stage_id", "stage", "status", "probability", "close_date", "owner_id", "owner_name", "lost_reason", "lost_note", "source", "tags", "custom_fields", "contact_name", "contact_email", "contact_phone", "contact_company", "follower_ids", "follower_names"];
const pickKeys = (o, keys) => Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => keys.includes(k) && v !== undefined));

/** onSaved(item, dealId): the opportunity each row ended up as (src/hubspot/job.js keeps it with its HubSpot id). */
export async function importRows(tx, job, items, { onSaved = null } = {}) {
  const p = job.params;
  const counts = { processed: items.length, succeeded: 0, failed: 0, skipped: 0, created: 0, updated: 0, contacts_created: 0, warnings: 0 };
  const problems = [];
  const pipelineOf = pipelineCache(tx, job.sub_account_id);
  for (const item of items) {
    const line = Number(item?._row) || null;
    const label = String(item?.title || "").slice(0, 120);
    for (const w of Array.isArray(item?.warnings) ? item.warnings.slice(0, 5) : []) {
      problems.push({ row: line, label, reason: String(w), outcome: "warning" });
      counts.warnings += 1;
    }
    const r = await savepoint(tx, async () => {
      const raw = pickKeys(item?.patch, IMPORT_KEYS);
      // contact: { id } | { key, data: { name, email, phone, company } } | null
      let contactId = null;
      let copies = {};
      if (item?.contact?.id) {
        const { rows } = await tx.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL", [job.sub_account_id, String(item.contact.id)]);
        if (rows[0]) contactId = rows[0].id;
      } else if (item?.contact?.key && p.create_contacts) {
        const cid = hashId("ic", job.id, "contact", String(item.contact.key));
        const { rows } = await tx.query("SELECT id FROM contacts WHERE sub_account_id = $1 AND id = $2", [job.sub_account_id, cid]);
        if (rows[0]) contactId = cid;
        else {
          await assertContactRoom(tx, job.sub_account_id);
          const dta = item.contact.data || {};
          const [first, ...rest] = String(dta.name || "").trim().split(/\s+/);
          const input = parseContactInput({ first_name: first || null, last_name: rest.join(" ") || null, email: dta.email || null, phone: dta.phone || null, company: dta.company || null, status: "lead", source: "Opportunity import", created_source: "import", import_batch_id: p.import_batch_id, ...(p.skip_automation ? { skip_automation: true } : {}) });
          await insertContact(tx, { accountId: job.sub_account_id, agencyId: job.agency_id, actorUid: actorUid(job), source: "import", input, id: cid });
          contactId = cid;
          counts.contacts_created += 1;
        }
      }
      if (contactId) {
        const { rows } = await tx.query("SELECT first_name, last_name, email, phone, company_name FROM contacts WHERE id = $1", [contactId]);
        const c = rows[0];
        copies = { contact_name: [c.first_name, c.last_name].filter(Boolean).join(" ") || c.email || c.phone || null, contact_email: c.email, contact_phone: c.phone, contact_company: c.company_name };
      }
      if (p.restricted_uid) {
        if (raw.owner_id && raw.owner_id !== p.restricted_uid) problems.push({ row: line, label, reason: "Owner set to you (you can only see opportunities assigned to you)", outcome: "warning" });
        raw.owner_id = p.restricted_uid;
        raw.owner_name = p.restricted_name || raw.owner_name || null;
      }
      if (item?.kind === "update" && item.deal_id) {
        const cur = await deals.getDeal(tx, job.sub_account_id, String(item.deal_id), { forUpdate: true, restrictUid: p.restricted_uid || null });
        if (!cur) throw Object.assign(new Error("The opportunity to update no longer exists (or is not assigned to you)"), { expected: true });
        delete raw.pipeline_id; // an update never moves the pipeline
        const patch = {};
        for (const [k, v] of Object.entries(raw)) if (v !== null && v !== "") patch[k] = v;
        if (patch.tags) {
          const have = new Set((cur.tags || []).map(tagKey));
          patch.tags = [...(cur.tags || []), ...cleanTags(patch.tags).filter((t) => !have.has(tagKey(t)))];
        }
        const merges = patch.custom_fields && typeof patch.custom_fields === "object" ? patch.custom_fields : {};
        delete patch.custom_fields;
        for (const k of ["contact_name", "contact_email", "contact_phone", "contact_company"]) if (cur[k]) delete patch[k];
        if (!cur.contact_id && contactId) Object.assign(patch, { contact_id: contactId, ...Object.fromEntries(Object.entries(copies).filter(([k]) => !cur[k])) });
        const parsed = parseDealInput(patch);
        await deals.updateDeal(tx, { accountId: job.sub_account_id, prev: cur, input: { ...parsed, merges }, pipeline: await pipelineOf(cur.pipeline_id), actorUid: actorUid(job), currency: p.currency });
        onSaved?.(item, cur.id, "updated");
        return "updated";
      }
      const parsed = parseDealInput({ ...raw, ...(contactId ? { contact_id: contactId, ...copies, ...pickKeys(raw, ["contact_name", "contact_email", "contact_phone", "contact_company"]) } : {}), source: raw.source || "CSV import" });
      let pipeline = await pipelineOf(parsed.patch.pipeline_id);
      if (!pipeline) {
        await deals.ensureDefaultPipelines(tx, job.sub_account_id, job.agency_id);
        pipeline = await deals.defaultPipeline(tx, job.sub_account_id);
      }
      parsed.patch.pipeline_id = pipeline.id;
      const row = await deals.insertDeal(tx, {
        accountId: job.sub_account_id, agencyId: job.agency_id, actorUid: actorUid(job), pipeline, input: parsed, currency: p.currency,
        meta: { id: hashId("io", job.id, "row", String(line ?? item?.title ?? "")), createdBy: job.created_by_uid, createdVia: "import", importBatchId: p.import_batch_id, skipAutomation: p.skip_automation === true },
      });
      if (row) onSaved?.(item, row.id, "created");
      return row ? "created" : "already";
    });
    if (r.ok) {
      counts.succeeded += 1;
      if (r.out === "created") counts.created += 1;
      else if (r.out === "updated") counts.updated += 1;
    } else {
      counts.failed += 1;
      problems.push({ row: line, label, reason: r.err?.expected ? r.err.message : `Could not save this row: ${String(r.err?.message || r.err).slice(0, 200)}`, outcome: "failed" });
    }
  }
  return { counts, problems };
}

export const OPPORTUNITY_JOB_HANDLERS = {
  opportunities_update: { run: bulkUpdate, chunk: 200 },
  opportunities_delete: { run: bulkDelete, chunk: 200 },
  opportunities_create: { run: createFromContacts, chunk: 200 },
  opportunities_stage_move: { run: stageMove, chunk: 200, finish: afterStageMove },
  opportunities_import: { run: recordRows("opportunity", importRows), chunk: 100 },
};
