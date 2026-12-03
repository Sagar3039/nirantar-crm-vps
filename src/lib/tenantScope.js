import { vpsList } from "@/lib/vpsRecords";
import { vpsReadable } from "@/lib/vpsRecordsModel";
import { listSubAccountDocs } from "@/lib/tenancyApi";
import { vpsAgencyList } from "@/lib/agencyVps";
import { contactsPage } from "@/lib/contactsData";

/**
 * Tenant-scoped reads (Firebase-zero: every sub-account is on the VPS, nothing here reads Firestore).
 *
 * The sub-accounts a person reaches come from the tenancy API (GET /v1/tenancy/sub-accounts, same read rules as the
 * old firestore.rules):
 *   platform admin  -> everything (or the agency they are "viewing as")
 *   agency owner    -> sub-accounts of their own agency
 *   everyone else   -> only the sub-accounts assigned to them
 * On a /account/:id/... route the scope is always that single sub-account. A collection's documents are read per
 * sub-account from the VPS (src/lib/agencyVps.js), so one refused sub-account never hides the others.
 */
let ctx = { user: null };
export function setTenantContext(user) {
  ctx = { user: user || null };
}

const routeAccount = () => (typeof window !== "undefined" ? window.location.pathname.match(/^\/account\/([^/]+)/)?.[1] || null : null);
const assignedOf = (user) => (Array.isArray(user.assigned_subaccounts) ? user.assigned_subaccounts.filter(Boolean) : []);
let allIds = null; // every sub-account id (platform admins, nothing selected), re-read after a minute

/** The sub-account documents in this person's reach (agency / platform pages). */
async function subAccountsInScope(user) {
  const map = new Map();
  const add = (list) => (list || []).forEach((d) => d?.id && map.set(d.id, d));
  if (user.isPlatformAdmin && !user.activeAgencyId) {
    add(await listSubAccountDocs());
    return [...map.values()];
  }
  const agencyId = user.isPlatformAdmin ? user.activeAgencyId : user.isAgencyOwner ? user.agency_id : null;
  if (agencyId) {
    try {
      add(await listSubAccountDocs({ agencyId }));
    } catch (err) {
      console.warn("tenantScope: failed to list the agency's sub-accounts:", err?.code || err?.message);
    }
  }
  const assigned = assignedOf(user).filter((id) => !map.has(id));
  if (assigned.length) add(await listSubAccountDocs({ ids: assigned }).catch(() => []));
  return [...map.values()];
}

async function subAccountIdsInScope(user) {
  if (user.isPlatformAdmin && !user.activeAgencyId) {
    if (!allIds || Date.now() - allIds.at > 60000) {
      const ids = listSubAccountDocs().then((list) => list.map((d) => d.id));
      allIds = { at: Date.now(), ids };
      ids.catch(() => { allIds = null; });
    }
    return allIds.ids;
  }
  const ids = new Set(assignedOf(user));
  if (user.isPlatformAdmin || (user.isAgencyOwner && user.agency_id)) (await subAccountsInScope(user)).forEach((d) => ids.add(d.id));
  return [...ids];
}

/**
 * Collections that can hold 100,000+ documents per sub-account. Screens read them with scopedContacts.js /
 * contactsData.js / accountStats.js, never with listScoped; should one slip through, src/lib/agencyVps.js cuts each
 * sub-account's read off (tests/no-unbounded-contact-reads.test.js keeps it from happening).
 */
export const HUGE_COLLECTIONS = new Set(["Contact", "Activity"]);

/** Every document of `coll` in this person's scope (from the VPS). */
export async function listScoped(coll) {
  const user = ctx.user;
  if (!user) return [];
  if (coll === "SubAccount") return subAccountsInScope(user);
  const route = routeAccount();
  if (route) {
    if (HUGE_COLLECTIONS.has(coll)) return vpsAgencyList(coll, [route]);
    return vpsReadable(coll) ? vpsList(route, coll, {}) : [];
  }
  const { vps } = await scopeAccounts();
  return vpsAgencyList(coll, vps, async () => {
    console.warn(`listScoped("${coll}"): the VPS does not serve this collection.`);
    return [];
  });
}

/** The sub-accounts this person reaches (same scope as listScoped): { vps: ids }. `accountId`: only that sub-account. */
export async function scopeAccounts(accountId = null) {
  const user = ctx.user;
  if (!user) return { vps: [] };
  const only = accountId || routeAccount();
  if (only) return { vps: [only] };
  return { vps: [...new Set((await subAccountIdsInScope(user)).filter(Boolean))] };
}

/** At most `max` documents of `coll` per sub-account in scope (one sub-account: `accountId`). */
export async function listScopedUpTo(coll, max, { accountId = null } = {}) {
  const { vps } = await scopeAccounts(accountId);
  if (coll === "Contact") {
    const pages = await Promise.all(vps.map((id) => contactsPage(id, { pageSize: max }).then((p) => p.contacts.map((c) => ({ sub_account_id: id, ...c }))).catch(() => [])));
    return pages.flat();
  }
  const rows = await vpsAgencyList(coll, vps);
  const per = new Map();
  return rows.filter((d) => {
    const n = (per.get(d.sub_account_id) || 0) + 1;
    per.set(d.sub_account_id, n);
    return n <= max;
  });
}

/** Same as listScoped but shaped like a query snapshot ({ docs: [{ id, data() }] }). */
export async function listScopedAsSnap(coll) {
  try {
    const rows = await listScoped(coll);
    return { docs: rows.map(({ id, ...rest }) => ({ id, data: () => rest })) };
  } catch {
    return { docs: [] };
  }
}
