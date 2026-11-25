/**
 * Runs an opportunity import planned by importModel.planImport(): creates the missing contacts, then writes the
 * opportunities in batches (every Deal write through pipelineOps.dealWriteFields). The run is a Bulk Action
 * (src/lib/bulkActions.js): its record is written before anything else, its counters as each batch lands, and every
 * row that failed or was skipped is listed with its line and reason. Rows of a batch that fails are reported as failed.
 *
 * Deals (and contacts) the import CREATES carry `import_batch_id` and `skip_automation` (true when the person ticked
 * "Don't trigger workflows"); workflow triggers ignore creates with skip_automation true. firestore.rules don't let
 * an update change those two fields, so updates made by an import run their workflows as usual.
 */
import { collection, doc, writeBatch } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dealWriteFields, fetchDeals } from "@/lib/pipelineOps";
import { startBrowserBulkAction } from "@/lib/bulkActions";
import { findContactsByKeys, forgetContactCount } from "@/lib/contactsData";
import { chunk as parts, duplicatePhoneForms } from "@/lib/accountStatsModel";
import { contactDocFor, createPatch, emailKey, importContactKeys, updatePatch, mergeRows, withoutUndefined, importErrorReason as errorReason } from "./importModel";

const CHUNK = 400; // Firestore batches hold up to 500 writes

export function newImportBatchId() {
  return `imp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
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
 * The existing contacts the rows of a file refer to, looked up by email and then by phone (a large sub-account's contact
 * list is never downloaded). onProgress(done, total) counts emails and phones looked up.
 */
export async function findImportContacts(accountId, rows, onProgress) {
  const found = new Map();
  const { emails, phones: allPhones } = importContactKeys(rows);
  let done = 0;
  let total = emails.length + allPhones.length;
  const look = async (list, size, keysOf) => {
    for (const part of parts(list, size)) {
      (await findContactsByKeys(accountId, keysOf(part))).forEach((c) => found.set(c.id, c));
      done += part.length;
      onProgress?.(done, total);
    }
  };
  await look(emails, 300, (part) => ({ emails: part }));
  const { phones } = importContactKeys(rows, new Set([...found.values()].map((c) => emailKey(c.email)).filter(Boolean)));
  total = emails.length + phones.length;
  await look(phones, 100, (part) => ({ phones: part.flatMap(duplicatePhoneForms) }));
  return [...found.values()];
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

  // Bulk Actions record, before anything is written. Rows the plan already skips / rejects are decided from the start.
  const tracker = await startBrowserBulkAction({
    accountId: meta.accountId,
    agencyId: meta.agencyId,
    type: "opportunities_import",
    title: `Import ${meta.fileName || "opportunities"}`,
    total: plan.entries.length,
    fileName: meta.fileName || null,
    pipeline: meta.defaultPipeline || null,
    user: meta.uid ? { uid: meta.uid, email: meta.userEmail || "" } : null,
    extraStats: { created: 0, updated: 0, contacts_created: 0 },
    params: { file_name: meta.fileName || "", import_batch_id: meta.batchId || null, skip_automation: Boolean(meta.skipAutomation) }
  });
  const preSkipped = plan.entries.filter((e) => e.action === "skip").length;
  const preFailed = plan.entries.filter((e) => e.action === "fail").length;
  let contactsSoFar = 0;
  const liveStats = () => {
    let created = 0; let updated = 0; let failed = preFailed;
    for (const o of outcome.values()) {
      if (o.outcome === "created") created++;
      else if (o.outcome === "updated") updated++;
      else if (o.outcome === "failed") failed++;
    }
    return { processed: preSkipped + preFailed + outcome.size, succeeded: created + updated, failed, skipped: preSkipped, created, updated, contacts_created: contactsSoFar };
  };

  let done = 0;
  const tick = (n) => {
    done += n;
    onProgress?.(Math.min(done, total), total);
    tracker.progress(liveStats());
  };
  onProgress?.(0, total);
  tracker.progress(liveStats());

  // 1. Contacts
  let contactsCreated = 0;
  for (let i = 0; i < contacts.length && !tracker.cancelRequested; i += CHUNK) {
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
      contactsSoFar = contactsCreated;
    } catch (err) {
      console.error("Import: contact batch failed", err);
      chunk.forEach((c) => { c.error = errorReason(err); });
    }
    tick(chunk.length);
  }

  if (contactsCreated) forgetContactCount(meta.accountId);

  // 2. Opportunities
  const pipelineById = new Map((meta.pipelines || []).map((p) => [p.id, p]));
  const ops = [];
  for (const e of live) {
    const pending = e.contactRef?.pending;
    if (pending && !pending.id && !pending.error) continue; // cancelled before its contact was created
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

  for (let i = 0; i < ops.length && !tracker.cancelRequested; i += CHUNK) {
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

  // Cancel was pressed: what is saved stays, the rest is listed as not imported.
  const cancelled = Boolean(tracker.cancelRequested) && live.some((e) => !outcome.has(e));
  if (cancelled) for (const e of live) if (!outcome.has(e)) setOutcome(e, "skipped", "Cancelled before this row was imported");

  // Folded rows share the fate of the opportunity they were merged into.
  for (const e of folded) {
    const target = outcome.get(e.target.pending);
    if (cancelled && target?.outcome === "skipped") setOutcome(e, "skipped", target.reason);
    else if (target?.outcome === "created") setOutcome(e, "updated", `Merged into the opportunity from row ${e.target.pending.row.line}`);
    else setOutcome(e, "failed", target?.reason || "The opportunity from an earlier row wasn't created");
  }

  const results = plan.entries.map((e) => {
    const o = outcome.get(e) || (e.action === "skip" ? { outcome: "skipped", reason: e.reason } : e.action === "fail" ? { outcome: "failed", reason: e.reason } : { outcome: "failed", reason: "Not saved" });
    const warnings = o.outcome === "created" || o.outcome === "updated" ? e.row.warnings || [] : [];
    const reason = [o.reason, ...warnings].filter(Boolean).join("; ") || null;
    return { line: e.row.line, outcome: o.outcome, reason, title: e.row.title, cells: e.row.cells, warnings };
  });
  const counts = { created: 0, updated: 0, skipped: 0, failed: 0, contactsCreated };
  for (const r of results) counts[r.outcome] += 1;
  const warned = results.filter((r) => r.warnings.length);

  // 3. Final counters, the rows that did not make it and the notes on saved rows (a custom value left out, an owner
  //    who isn't a team member, ...). The server writes the audit-log entry.
  tracker.addErrors([
    ...results
      .filter((r) => r.outcome === "failed" || r.outcome === "skipped")
      .map((r) => ({ row: r.line, label: r.title || "", reason: r.reason || (r.outcome === "skipped" ? "Skipped" : "Not saved"), outcome: r.outcome })),
    ...warned.flatMap((r) => r.warnings.map((w) => ({ row: r.line, label: r.title || "", reason: w, outcome: "warning" }))),
  ]);
  const bulkActionStatus = await tracker.finish({
    cancelled,
    stats: {
      processed: results.length, succeeded: counts.created + counts.updated, failed: counts.failed, skipped: counts.skipped,
      created: counts.created, updated: counts.updated, contacts_created: contactsCreated,
      ...(warned.length ? { warnings: warned.length } : {})
    }
  });

  return { results, counts, cancelled, bulkActionId: tracker.id, bulkActionStatus };
}
