import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";

/**
 * Report figures from the server (functions/src/reporting, callable reportSummary): the browser no longer downloads
 * every contact and activity. The range is sent as the instants the page resolved in the browser's time zone (start of
 * the first day, end of the last day), with that zone, so days and months are the ones the person sees.
 *
 * Results are kept for the page's lifetime per (scope, range), so switching back to a range shows it at once.
 */
let callable = null;
const call = (data) => {
  if (!callable) callable = httpsCallable(functions, "reportSummary", { timeout: 300000 });
  return callable(data);
};
const cache = new Map();
const MAX_CACHED = 20;

export function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

const ms = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.getTime() : null);

/**
 * scope "account": { accountId }; scope "agency": { accountIds, perAccount } (perAccount = the "By Sub-account" table).
 * range: { from: Date|null, to: Date|null } from reportData.resolveRange. `viewer` (who is asking and their access)
 * only keys the cache, so someone else signing in on this tab never sees the previous person's figures.
 */
export async function loadReport({ scope, accountId = null, accountIds = [], perAccount = false, range, viewer = "" }) {
  const payload = {
    scope,
    ...(scope === "agency" ? { accountIds, perAccount } : { accountId }),
    range: { from: ms(range?.from), to: ms(range?.to) },
    tz: browserTimeZone(),
  };
  const key = JSON.stringify([viewer, payload]);
  if (cache.has(key)) return cache.get(key);
  const pending = call(payload).then((r) => r.data);
  cache.set(key, pending);
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
  pending.catch(() => cache.delete(key));
  return pending;
}

/** Forget cached reports (after the person's access changes). */
export function clearReportCache() {
  cache.clear();
}

/** Plain words for a failed report load. */
export function reportErrorMessage(err) {
  const code = String(err?.code || "").replace(/^functions\//, "");
  if (code === "permission-denied") return "You do not have access to this report.";
  if (code === "unavailable" || code === "deadline-exceeded") return "The report took too long to load. Refresh to try again.";
  if (code === "resource-exhausted") return "Too many report requests in a short time. Wait a minute and try again.";
  if (code === "invalid-argument" && err?.message) return err.message;
  return "The report could not be loaded. Refresh to try again.";
}
