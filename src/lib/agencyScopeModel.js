/**
 * Agency pages (Dashboard, Contacts, Tasks, the header's running bulk actions) read across every sub-account a person
 * can reach, and those sub-accounts are split between Firestore and the VPS (backend_config pg_accounts). The rules
 * for putting the two halves back together live here. Pure: no Firebase, no "@/" imports (Node tests load it).
 *
 *   splitAccounts(ids, onVps)        -> { firestore, vps } (order kept, duplicates dropped)
 *   newestFirst / mergeNewest        one newest-first list from several (by created_date / created_at), unique ids
 *   combineLoads(parts, opts)        { contacts | tasks, total, complete } of several sources -> one answer of that shape
 *   withoutAccounts(docs, onVps)     a whole-collection Firestore read minus the stale copies of VPS sub-accounts
 *   dashboardTotals(fs, vps)         the agency Dashboard's headline totals: Firestore aggregation + VPS agency endpoint
 *   addPeriods(a, b)                 { current, previous } new-contact totals added up (null when either is unknown)
 */

/** -> { firestore: [...], vps: [...] }: each sub-account on the backend that holds its data. */
export function splitAccounts(ids, onVps) {
  const firestore = [];
  const vps = [];
  for (const id of new Set((ids || []).filter(Boolean))) (onVps(id) ? vps : firestore).push(id);
  return { firestore, vps };
}

const stamp = (x) => {
  const v = x?.created_date ?? x?.created_at ?? x?.date ?? "";
  if (v && typeof v === "object" && typeof v.toDate === "function") return v.toDate().toISOString();
  if (v && typeof v === "object" && typeof v.seconds === "number") return new Date(v.seconds * 1000).toISOString();
  return String(v || "");
};

/** Sort comparator: newest first (ISO strings / Firestore timestamps), undated last. */
export const newestFirst = (a, b) => stamp(b).localeCompare(stamp(a));

/** Several lists -> one, newest first, each document once (same sub-account + id), at most `max` (null = all). */
export function mergeNewest(lists, max = null) {
  const seen = new Map();
  for (const list of lists || []) {
    for (const d of list || []) {
      if (!d) continue;
      const key = `${d.sub_account_id || ""}/${d.id}`;
      if (!seen.has(key)) seen.set(key, d);
    }
  }
  const all = [...seen.values()].sort(newestFirst);
  return max === null || max === undefined ? all : all.slice(0, max);
}

/**
 * Loads of several sources (Firestore part, one per VPS sub-account), each { [key]: [...], total, complete } ->
 * the same shape for all of them. Complete only when every part is complete and together they are at most `max`;
 * otherwise the newest `preview` of what was loaded. total: the sum, null when any part could not be counted.
 */
export function combineLoads(parts, { key = "contacts", max, preview }) {
  const list = (parts || []).filter(Boolean);
  const total = list.some((p) => p.total === null || p.total === undefined) ? null : list.reduce((n, p) => n + Number(p.total || 0), 0);
  const rows = list.map((p) => p[key] || []);
  const count = rows.reduce((n, r) => n + r.length, 0);
  if (list.every((p) => p.complete) && count <= max) return { [key]: mergeNewest(rows), total: count, complete: true };
  return { [key]: mergeNewest(rows, preview), total: total ?? null, complete: false };
}

/** A whole-collection Firestore read (platform admins) without the documents of sub-accounts that moved to the VPS. */
export const withoutAccounts = (docs, onVps) => (docs || []).filter((d) => !d?.sub_account_id || !onVps(d.sub_account_id));

const ZERO_DEALS = { dealCount: 0, dealValue: 0, wonCount: 0, wonValue: 0, lostCount: 0, lostValue: 0, abandonedCount: 0, abandonedValue: 0 };

/**
 * The agency Dashboard's server totals ({ contactCount, deals }) of the Firestore aggregation `fs` plus the VPS agency
 * endpoint's `totals` (server/src/admin/reports.js agencyDashboard). `fs.deals` null = deal totals not wanted; either
 * side may be null (nothing there).
 */
export function dashboardTotals(fs, vps) {
  const out = { contactCount: Number(fs?.contactCount || 0), deals: fs ? (fs.deals ? { ...fs.deals } : null) : { ...ZERO_DEALS } };
  if (!vps) return out;
  out.contactCount += Number(vps.contacts?.total || 0);
  if (!out.deals) return out;
  for (const [status, d] of Object.entries(vps.deals || {})) {
    const n = Number(d?.count || 0);
    const v = Number(d?.value || 0);
    out.deals.dealCount += n;
    out.deals.dealValue += v;
    if (status === "won" || status === "lost" || status === "abandoned") {
      out.deals[`${status}Count`] += n;
      out.deals[`${status}Value`] += v;
    }
  }
  return out;
}

/** { current, previous } + { current, previous } (null when either side is unknown). */
export function addPeriods(a, b) {
  if (!a || !b) return null;
  return { current: Number(a.current || 0) + Number(b.current || 0), previous: Number(a.previous || 0) + Number(b.previous || 0) };
}
