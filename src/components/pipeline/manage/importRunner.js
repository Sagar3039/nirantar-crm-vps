/**
 * Runs an opportunity import planned by importModel.planImport(): creates the missing contacts, then writes the
 * opportunities in batches (every Deal write through pipelineOps.dealWriteFields), then records the run in
 * BulkAction (the Bulk Actions tab). Rows of a batch that fails are reported as failed with the reason.
 *
 * Deals (and contacts) the import CREATES carry `import_batch_id` and `skip_automation` (true when the person ticked
 * "Don't trigger workflows"); workflow triggers ignore creates with skip_automation true. firestore.rules don't let
 * an update change those two fields, so updates made by an import run their workflows as usual.
 */
import { collection, doc, writeBatch, addDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dealWriteFields, fetchDeals } from "@/lib/pipelineOps";
import { contactDocFor, createPatch, updatePatch, mergeRows, withoutUndefined } from "./importModel";

const CHUNK = 400; // Firestore batches hold up to 500 writes

export function newImportBatchId() {
  return `imp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function errorReason(err) {
  const code = String(err?.code || "");
  if (code.includes("permission-denied")) return "You don't have permission to save this";
  if (code.includes("unavailable")) return "Connection lost while saving";
  return err?.message || "Could not be saved";
}

/**
 * The sub-account's deals for duplicate checks. Staff limited to "only assigned data" (pipelineOps.isRestrictedUser)
 * can only read deals they own or follow, so for them it is those (limited: true).
 * Returns { deals, limited }.
 */
export async function loadDealsForImport(accountId, uid, restricted = false) {
  const limited = Boolean(restricted && uid);
  const deals = await fetchDeals({ accountId, uid, restricted: limited });
  return { deals, limited };
}

/**
 * plan: { entries, newContacts } from planImport().
 * meta: { accountId, agencyId, uid, userEmail, fileName, batchId, skipAutomation, currency, pipelines, defaultPipeline }
 * onProgress(done, total)
 * Returns { results: [{ line, outcome, reason, title, cells }], counts: { created, updated, skipped, failed, contactsCreated } }.
 */
export async function runOpportunityImport(plan, meta, onProgress) {
  const now = new Date().toISOString();
  const m = { ...meta, now };
  const outcome = new Map(); // entry -> { outcome, reason }
  const setOutcome = (entry, value, reason = null) => outcome.set(entry, { outcome: value, reason });

  // Rows folded into an opportunity an earlier row of the file creates ("update that deal" for in-file repeats).
  const live = [];
  const folded = [];
  for (const e of plan.entries) {
    if (e.action === "update" && e.target?.pending) {
      e.target.pending.row = mergeRows(e.target.pending.row, e.row);
      folded.push(e);
    } else if (e.action === "create" || e.action === "update") live.push(e);
  }

  const contactsNeeded = new Set(live.map((e) => e.contactRef?.pending).filter(Boolean));
  const contacts = plan.newContacts.filter((c) => contactsNeeded.has(c));
  const total = contacts.length + live.length || 1;
  let done = 0;
  const tick = (n) => { done += n; onProgress?.(Math.min(done, total), total); };
  onProgress?.(0, total);

  // 1. Contacts
  let contactsCreated = 0;
  for (let i = 0; i < contacts.length; i += CHUNK) {
    const chunk = contacts.slice(i, i + CHUNK);
    const batch = writeBatch(db);
    const refs = chunk.map((c) => {
      const ref = doc(collection(db, "Contact"));
      c.doc = contactDocFor(c.data, m);
      batch.set(ref, withoutUndefined(c.doc));
      return ref;
    });
    try {
      await batch.commit();
      chunk.forEach((c, j) => { c.id = refs[j].id; });
      contactsCreated += chunk.length;
    } catch (err) {
      console.error("Import: contact batch failed", err);
      chunk.forEach((c) => { c.error = errorReason(err); });
    }
    tick(chunk.length);
  }

  // 2. Opportunities
  const pipelineById = new Map((meta.pipelines || []).map((p) => [p.id, p]));
  const ops = [];
  for (const e of live) {
    const pending = e.contactRef?.pending;
    if (pending?.error) {
      setOutcome(e, "failed", `Couldn't create the contact: ${pending.error}`);
      continue;
    }
    const contact = e.contactRef?.existing || (pending ? { id: pending.id, ...pending.doc } : null);
    try {
      if (e.action === "create") {
        const pipeline = pipelineById.get(e.row.pipeline.id) || e.row.pipeline;
        const data = dealWriteFields(null, createPatch(e.row, contact, m), pipeline, { now, currency: meta.currency });
        ops.push({ entry: e, kind: "set", ref: doc(collection(db, "Deal")), data: withoutUndefined(data) });
      } else {
        const existing = e.target.existing;
        const pipeline = pipelineById.get(existing.pipeline_id) || e.row.pipeline;
        const data = dealWriteFields(existing, updatePatch(e.row, existing, contact), pipeline, { now });
        ops.push({ entry: e, kind: "update", ref: doc(db, "Deal", existing.id), data: withoutUndefined(data) });
      }
    } catch (err) {
      setOutcome(e, "failed", errorReason(err));
    }
  }
  tick(live.length - ops.length);

  for (let i = 0; i < ops.length; i += CHUNK) {
    const chunk = ops.slice(i, i + CHUNK);
    const batch = writeBatch(db);
    for (const op of chunk) {
      if (op.kind === "set") batch.set(op.ref, op.data);
      else batch.update(op.ref, op.data);
    }
    try {
      await batch.commit();
      for (const op of chunk) setOutcome(op.entry, op.kind === "set" ? "created" : "updated");
    } catch (err) {
      console.error("Import: opportunity batch failed", err);
      const reason = errorReason(err);
      for (const op of chunk) setOutcome(op.entry, "failed", reason);
    }
    tick(chunk.length);
  }

  // Folded rows share the fate of the opportunity they were merged into.
  for (const e of folded) {
    const target = outcome.get(e.target.pending);
    if (target?.outcome === "created") setOutcome(e, "updated", `Merged into the opportunity from row ${e.target.pending.row.line}`);
    else setOutcome(e, "failed", target?.reason || "The opportunity from an earlier row wasn't created");
  }

  const results = plan.entries.map((e) => {
    const o = outcome.get(e) || (e.action === "skip" ? { outcome: "skipped", reason: e.reason } : e.action === "fail" ? { outcome: "failed", reason: e.reason } : { outcome: "failed", reason: "Not saved" });
    const warnings = o.outcome === "created" || o.outcome === "updated" ? e.row.warnings || [] : [];
    const reason = [o.reason, ...warnings].filter(Boolean).join("; ") || null;
    return { line: e.row.line, outcome: o.outcome, reason, title: e.row.title, cells: e.row.cells };
  });
  const counts = { created: 0, updated: 0, skipped: 0, failed: 0, contactsCreated };
  for (const r of results) counts[r.outcome] += 1;

  // 3. History row for the Bulk Actions tab.
  const processed = counts.created + counts.updated;
  await addDoc(collection(db, "BulkAction"), {
    action_name: `CSV Import: ${counts.created} created, ${counts.updated} updated`,
    name: "CSV Import: Opportunities",
    channel: "opportunity_import",
    type: "opportunity_import",
    status: processed === 0 && counts.failed > 0 ? "failed" : "completed",
    count: processed,
    created_count: counts.created,
    updated_count: counts.updated,
    skipped_count: counts.skipped,
    failed_count: counts.failed,
    contacts_created: contactsCreated,
    import_batch_id: meta.batchId,
    skip_automation: Boolean(meta.skipAutomation),
    file_name: meta.fileName || "",
    executed_at: now,
    created_at: now,
    completed_at: new Date().toISOString(),
    pipeline_name: meta.defaultPipeline?.name || "",
    pipeline_id: meta.defaultPipeline?.id || "",
    sub_account_id: meta.accountId,
    agency_id: meta.agencyId || null,
    user_email: meta.userEmail || null
  }).catch((err) => console.warn("Import history not saved:", err?.message || err));

  return { results, counts };
}
