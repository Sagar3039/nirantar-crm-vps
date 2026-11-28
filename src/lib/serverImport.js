/**
 * Sends the rows of a file import to the server job that runs it (functions/src/lib/rowUpload.js: opportunity and
 * company imports; contact imports have their own flow in backgroundImport.js). The browser only sends the rows -
 * parts of PART_ROWS, a few at a time, retried when the connection drops - then the server does the work: closing
 * the tab, going offline or switching sub-accounts no longer stops it. Only while the rows are being sent does the
 * browser ask before the tab is closed (nothing is saved until every part arrived).
 *
 *   const { actionId } = await sendImportToServer({ accountId, kind: "opp_import", start: {...}, rows, onSent });
 *   const final = await followBulkAction(actionId, onUpdate);   // src/lib/bulkActions.js
 */
import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { runPool, withRetry } from "@/lib/importRun";

const PART_ROWS = 1000;
const PART_BYTES = 900 * 1000;
const UPLOADS_IN_FLIGHT = 3;

const call = async (data) => (await httpsCallable(functions, "bulkJobs")(data)).data;

/** The rows in parts of at most PART_ROWS rows and PART_BYTES of JSON. */
export function partsOf(rows) {
  const parts = [];
  let cur = [];
  let size = 2;
  for (const r of rows) {
    const n = JSON.stringify(r).length + 1;
    if (cur.length && (cur.length >= PART_ROWS || size + n > PART_BYTES)) {
      parts.push(cur);
      cur = [];
      size = 2;
    }
    cur.push(r);
    size += n;
  }
  if (cur.length) parts.push(cur);
  return parts;
}

let holding = 0;
const warnBeforeUnload = (e) => {
  e.preventDefault();
  e.returnValue = "";
  return "";
};
function holdTab() {
  if (typeof window === "undefined") return () => {};
  if (holding++ === 0) window.addEventListener("beforeunload", warnBeforeUnload);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--holding === 0) window.removeEventListener("beforeunload", warnBeforeUnload);
  };
}

/**
 * kind: "opp_import" | "company_import" | "members_import" (bulkJobs actions <kind>_start / _rows / _commit).
 * start: what the start call carries besides accountId (fileName, rows, decided, params).
 * onSent(sent, total) while the rows go up; shouldStop() cancels before the job goes live (then nothing is imported).
 * Resolves { actionId, total, cancelled }. Throws when the job can't start or the rows can't be sent (the half-sent
 * job is cancelled: nothing of it was imported).
 */
export async function sendImportToServer({ accountId, kind, start, rows, onSent = null, shouldStop = null }) {
  const release = holdTab();
  let actionId = null;
  try {
    const started = await call({ action: `${kind}_start`, accountId, ...start });
    actionId = started.actionId;
    const parts = partsOf(rows);
    let sent = 0;
    onSent?.(0, rows.length, actionId);
    await runPool(parts.map((p, i) => [p, i]), UPLOADS_IN_FLIGHT, async ([part, i]) => {
      await withRetry(() => call({ action: `${kind}_rows`, accountId, actionId, part: i, rows: part }), { shouldStop });
      sent += part.length;
      onSent?.(sent, rows.length, actionId);
    }, { shouldStop });
    if (shouldStop?.()) {
      await httpsCallable(functions, "controlBulkAction")({ accountId, actionId, op: "cancel" }).catch(() => null);
      return { actionId, total: started.total, cancelled: true };
    }
    const done = await call({ action: `${kind}_commit`, accountId, actionId, parts: parts.length });
    return { actionId, total: done.total, cancelled: false };
  } catch (err) {
    if (actionId) httpsCallable(functions, "controlBulkAction")({ accountId, actionId, op: "cancel" }).catch(() => null);
    throw err;
  } finally {
    release();
  }
}
