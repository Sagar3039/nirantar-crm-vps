/**
 * Runs an opportunity import planned by importModel.planImport() ON THE SERVER (functions/src/opportunities/
 * importJob.js): this tab sends the planned rows (which contact, which existing opportunity a duplicate updates, rows
 * of the file folded together) and the server creates the missing contacts and writes the opportunities in batches,
 * through the same deal rules. Closing the tab, going offline or switching sub-accounts no longer stops it; while the
 * tab stays open it shows the progress and, at the end, the per-row report.
 *
 * Deals (and contacts) the import CREATES carry `import_batch_id` and `skip_automation` (true when the person ticked
 * "Don't trigger workflows"); workflow triggers ignore creates with skip_automation true. Updates never change those
 * two fields, so updates made by an import run their workflows as usual.
 */
import { fetchDeals } from "@/lib/pipelineOps";
import { followBulkAction } from "@/lib/bulkActions";
import { sendImportToServer } from "@/lib/serverImport";
import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { usesPgOpportunities, pgGetAccountJob } from "@/lib/opportunitiesApi";
import { importResultsFromJob } from "@/lib/opportunitiesApiModel";
import { findContactsByKeys, forgetContactCount } from "@/lib/contactsData";
import { chunk as parts, duplicatePhoneForms } from "@/lib/accountStatsModel";
import { createPatch, emailKey, importContactKeys, updatePatch, mergeRows, withoutUndefined } from "./importModel";

/** Fields of a deal patch the server sets itself (it ignores them from the browser anyway). */
const SERVER_KEYS = ["sub_account_id", "agency_id", "created_by", "import_batch_id", "skip_automation"];
const forServer = (patch) => {
  const out = withoutUndefined(patch);
  for (const k of SERVER_KEYS) delete out[k];
  return out;
};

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
 * What the server is sent for a plan: one item per row that writes something, rows folded into an earlier row's new
 * opportunity listed with it (`merged`), and the rows the plan already settled (`decided`).
 */
export function importItems(plan, meta = {}) {
  const live = [];
  const folded = new Map(); // pending create entry -> [folded entries]
  for (const e of plan.entries) {
    if (e.action === "update" && e.target?.pending) {
      e.target.pending.row = mergeRows(e.target.pending.row, e.row);
      folded.set(e.target.pending, [...(folded.get(e.target.pending) || []), e]);
    } else if (e.action === "create" || e.action === "update") live.push(e);
  }
  const m = { ...meta, now: new Date().toISOString() };
  const items = live.map((e) => {
    const existing = e.contactRef?.existing || null;
    const pending = e.contactRef?.pending || null;
    const contact = existing ? { id: existing.id } : pending ? { key: pending.tempId, data: { ...pending.data } } : null;
    const base = { _row: e.row.line, title: e.row.title || "", contact, merged: (folded.get(e) || []).map((f) => f.row.line), warnings: e.row.warnings || [] };
    if (e.action === "create") return { ...base, kind: "create", patch: forServer(createPatch(e.row, existing, m)) };
    return { ...base, kind: "update", deal_id: e.target.existing.id, patch: forServer(updatePatch(e.row, e.target.existing, existing)) };
  });
  const decided = plan.entries.filter((e) => e.action === "skip" || e.action === "fail");
  return {
    items,
    lines: items.reduce((n, i) => n + 1 + i.merged.length, 0),
    decided: {
      skipped: decided.filter((e) => e.action === "skip").length,
      failed: decided.filter((e) => e.action === "fail").length,
      sample: decided.slice(0, 100).map((e) => ({ row: e.row.line, label: e.row.title || "", reason: e.reason || "", outcome: e.action === "skip" ? "skipped" : "failed" })),
    },
    newContacts: new Set(items.filter((i) => i.contact?.key).map((i) => i.contact.key)).size,
  };
}

/**
 * plan: { entries, newContacts } from planImport().
 * meta: { accountId, uid, fileName, batchId, skipAutomation, duplicateMode }
 * onProgress(done, total, phase) - phase "sending" while the rows go up, then "saving" (the server's progress).
 * opts.onStarted(actionId) once the server has the job (from then on closing the tab doesn't stop it);
 * opts.watchRef.current = the watch (watch.stop() stops following it; the import carries on).
 * Resolves { results: [{ line, outcome, reason, title, cells }], counts: { created, updated, skipped, failed,
 * contactsCreated }, cancelled, bulkActionId, bulkActionStatus } once the server finished - or { bulkActionId,
 * running: true } when this tab stopped following it.
 */
export async function runOpportunityImport(plan, meta, onProgress, { onStarted = null, watchRef = null } = {}) {
  const { items, lines, decided, newContacts } = importItems(plan, meta);
  onProgress?.(0, Math.max(lines, 1), "sending");
  const sent = await sendImportToServer({
    accountId: meta.accountId,
    kind: "opp_import",
    start: {
      fileName: meta.fileName || "opportunities.csv",
      rows: lines,
      decided,
      params: { duplicate_mode: meta.duplicateMode || "skip", skip_automation: Boolean(meta.skipAutomation), create_contacts: newContacts > 0, import_batch_id: meta.batchId || null },
    },
    rows: items,
    onSent: (n, all, actionId) => {
      if (n === 0) onStarted?.(actionId);
      onProgress?.(n, Math.max(all, 1), "sending");
    },
  });
  const actionId = sent.actionId;
  onProgress?.(0, Math.max(lines, 1), "saving");
  const watch = followBulkAction(actionId, (a) => {
    const done = Math.max(0, (Number(a.stats?.processed) || 0) - decided.skipped - decided.failed);
    onProgress?.(Math.min(done, lines), Math.max(lines, 1), "saving");
  }, { accountId: meta.accountId });
  if (watchRef) watchRef.current = watch;
  const final = await watch;
  if (!final) return { bulkActionId: actionId, running: true, results: [], counts: { created: 0, updated: 0, skipped: 0, failed: 0, contactsCreated: 0 } };
  if (newContacts) forgetContactCount(meta.accountId);

  // The per-row report: the server's result for every row it was sent, the plan's for the rows it settled.
  let serverRows = [];
  try {
    serverRows = usesPgOpportunities(meta.accountId)
      // PostgreSQL: the job keeps the failed rows; the rest were written (importResultsFromJob).
      ? importResultsFromJob(await pgGetAccountJob(meta.accountId, actionId).catch(() => final), items)
      : (await httpsCallable(functions, "bulkJobs")({ action: "opp_import_results", accountId: meta.accountId, actionId })).data?.results || [];
  } catch (err) {
    console.warn("Import report not loaded:", err?.message || err);
  }
  const byLine = new Map(serverRows.map((r) => [r.line, r]));
  const cancelled = final.status === "cancelled";
  const results = plan.entries.map((e) => {
    const s = byLine.get(e.row.line);
    const o = s ? { outcome: s.outcome, reason: s.reason || null }
      : e.action === "skip" ? { outcome: "skipped", reason: e.reason }
        : e.action === "fail" ? { outcome: "failed", reason: e.reason }
          : cancelled ? { outcome: "skipped", reason: "Cancelled before this row was imported" } : { outcome: "failed", reason: final.last_error || "Not saved" };
    const warnings = o.outcome === "created" || o.outcome === "updated" ? e.row.warnings || [] : [];
    return { line: e.row.line, outcome: o.outcome, reason: o.reason || null, title: e.row.title, cells: e.row.cells, warnings };
  });
  const counts = { created: 0, updated: 0, skipped: 0, failed: 0, contactsCreated: Number(final.stats?.contacts_created) || 0 };
  for (const r of results) counts[r.outcome] += 1;
  return { results, counts, cancelled, bulkActionId: actionId, bulkActionStatus: final.status };
}
