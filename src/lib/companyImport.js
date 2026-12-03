/**
 * Company CSV imports run on the server (functions/src/contacts/companyImport.js): this tab sends the parsed companies
 * (csvHelper.parseCompaniesCsv) and follows the job while it stays open. Closing the tab, going offline or switching
 * sub-accounts no longer stops it; it is listed under Contacts > Bulk Actions and the bell says when it is done.
 * The server decides duplicates the way the browser import did: same name in any case -> skipped ("skip"), empty
 * fields filled ("update"), or added anyway ("create_all").
 */
import { sendImportToServer } from "@/lib/serverImport";
import { followBulkAction } from "@/lib/bulkActions";

const lower = (v) => String(v || "").trim().toLowerCase();

/**
 * companies: parsed rows. existing: the page's company list - names it knows only from contacts (no Company document)
 * count as duplicates in "skip" mode, as before. onProgress(done, total); onStarted(actionId) once the server has it.
 * Resolves { imported, updated, errors, skippedDuplicates, bulkActionId, status } when the server finished, or with
 * running: true when this tab stopped following it (watchRef.current.stop()).
 */
export async function importCompaniesOnServer({ accountId, companies = [], existing = [], strategy = "skip", fileName = "companies.csv", onProgress = null, onStarted = null, watchRef = null }) {
  const fromContactsOnly = new Set((existing || []).filter((b) => !b?.id).map((b) => lower(b.name || b.company || b.business_name)).filter(Boolean));
  const rows = [];
  let preSkipped = 0;
  companies.forEach((c, i) => {
    if (strategy === "skip" && fromContactsOnly.has(lower(c.name))) { preSkipped++; return; }
    const { sub_account_id: _s, id: _id, ...rest } = c || {};
    rows.push({ ...rest, _row: i + 2 });
  });
  if (!rows.length) return { imported: 0, updated: 0, errors: 0, skippedDuplicates: preSkipped, bulkActionId: null, status: "completed" };
  const sent = await sendImportToServer({
    accountId,
    kind: "company_import",
    start: { fileName, rows: rows.length, decided: { skipped: preSkipped }, params: { duplicate_strategy: strategy } },
    rows,
    onSent: (n, total, actionId) => { if (n === 0) onStarted?.(actionId); },
  });
  const watch = followBulkAction(sent.actionId, (a) => onProgress?.(Number(a.stats?.processed) || 0, Number(a.total) || rows.length), { accountId });
  if (watchRef) watchRef.current = watch;
  const final = await watch;
  if (!final) return { running: true, bulkActionId: sent.actionId, imported: 0, updated: 0, errors: 0, skippedDuplicates: 0 };
  const s = final.stats || {};
  return {
    imported: Number(s.created) || 0, updated: Number(s.updated) || 0, errors: Number(s.failed) || 0, skippedDuplicates: Number(s.skipped) || 0,
    bulkActionId: sent.actionId, status: final.status, lastError: final.last_error || null,
  };
}
