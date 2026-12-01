/**
 * The VPS half of the agency-wide reads (src/lib/tenantScope.js listScoped, src/lib/scopedContacts.js): a collection's
 * documents of several sub-accounts that run on the VPS, one request per sub-account, so one refused or failed
 * sub-account never hides the others. Collections the VPS does not serve are read with `fallback(ids)` (Firestore
 * stays their source for every sub-account).
 */
import { vpsList, vpsRequest } from "@/lib/vpsRecords";
import { vpsReadable } from "@/lib/vpsRecordsModel";
import { pgFetchDeals } from "@/lib/opportunitiesApi";
import { latestActivities, loadAccountContacts } from "@/lib/contactsData";
import { pgListCompanies } from "@/lib/contactsApi";

/** Contact / Activity are never read whole (tenantScope HUGE_COLLECTIONS): at most this many per sub-account. */
const HUGE_READ_MAX = 2000;

const readers = {
  Deal: (id) => pgFetchDeals(id),
  Contact: async (id) => (await loadAccountContacts(id, { max: HUGE_READ_MAX, preview: HUGE_READ_MAX })).contacts,
  Activity: (id) => latestActivities(id, { max: HUGE_READ_MAX }),
  // the agency Companies tab lists every company (the generic list route answers the first 200 by name)
  Company: (id) => pgListCompanies(id, { max: HUGE_READ_MAX }),
};

/** One sub-account's documents of `coll` on the VPS, or null when the VPS does not serve that collection. */
function readerFor(coll) {
  if (readers[coll]) return readers[coll];
  if (vpsReadable(coll)) return (id) => vpsList(id, coll, {});
  return null;
}

/** Does the VPS hold this collection's documents of its sub-accounts? */
export const vpsServes = (coll) => Boolean(readerFor(coll));

/** `coll` documents of these VPS sub-accounts (each stamped with its sub_account_id). */
export async function vpsAgencyList(coll, ids, fallback = async () => []) {
  const list = [...new Set((ids || []).filter(Boolean))];
  if (!list.length) return [];
  const read = readerFor(coll);
  if (!read) return fallback(list);
  const parts = await Promise.all(list.map((id) => Promise.resolve()
    .then(() => read(id))
    .then((rows) => (rows || []).map((d) => (d && !d.sub_account_id ? { ...d, sub_account_id: id } : d)))
    .catch((err) => {
      console.warn(`${coll} of ${id} could not be read from the VPS:`, err?.code || err?.message);
      return [];
    })));
  return parts.flat();
}

/**
 * The agency Dashboard's numbers of these VPS sub-accounts, summed by the server (GET /v1/agencies/:id/dashboard,
 * server/src/admin/reports.js agencyDashboard): { accounts, totals, skipped } or null when there are none.
 * `agencyId`: the agency being viewed ("all" for a platform admin viewing every agency).
 */
export async function loadVpsAgencyDashboard(agencyId, ids) {
  const list = [...new Set((ids || []).filter(Boolean))];
  if (!list.length) return null;
  return vpsRequest("GET", `/v1/agencies/${encodeURIComponent(agencyId || "all")}/dashboard`, { query: { accounts: list.join(",") } });
}
