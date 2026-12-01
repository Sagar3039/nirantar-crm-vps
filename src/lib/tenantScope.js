import { collection, query, where, orderBy, limit, getDocs, doc, getDoc, getCountFromServer } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { accountOnVps, vpsAccountFor, vpsList } from "@/lib/vpsRecords";
import { platformOnVps } from "@/lib/backendFlagsModel";
import { backendEnv } from "@/lib/backendEnv";
import { splitAccounts, withoutAccounts } from "@/lib/agencyScopeModel";
import { vpsAgencyList, vpsServes } from "@/lib/agencyVps";

/**
 * Tenant-scoped reads.
 *
 * Firestore security rules are NOT filters: a query that could return a
 * document the caller may not read is rejected as a whole. Reading a whole
 * collection and filtering in the browser therefore fails for everyone except
 * platform admins. Instead we query per sub-account, which the rules can
 * prove is allowed:
 *   platform admin  -> everything (or the agency they are "viewing as")
 *   agency owner    -> sub-accounts of their own agency
 *   everyone else   -> only the sub-accounts assigned to them
 * On a /account/:id/... route the scope is always that single sub-account.
 *
 * Sub-accounts on the VPS (backend_config pg_accounts, src/lib/vpsRecords.js accountOnVps): their Firestore copy is
 * stale, so the Firestore queries here never cover them (scopeConditions / countScoped / newestScoped / listScopedUpTo
 * leave them out). listScoped reads their documents from the VPS (src/lib/agencyVps.js) and adds them; the other
 * readers' callers add the VPS half themselves with scopeAccounts().vps (src/lib/scopedContacts.js, pages/Dashboard.jsx).
 */
let ctx = { user: null };
export function setTenantContext(user) {
  ctx = { user: user || null };
}

const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

async function subAccountIdsInScope(user) {
  const ids = new Set(Array.isArray(user.assigned_subaccounts) ? user.assigned_subaccounts : []);
  if (user.isPlatformAdmin) {
    const agencyId = user.activeAgencyId || null;
    const snap = await getDocs(
      agencyId ? query(collection(db, "SubAccount"), where("agency_id", "==", agencyId)) : collection(db, "SubAccount")
    );
    return snap.docs.map((d) => d.id);
  }
  if (user.isAgencyOwner && user.agency_id) {
    try {
      const snap = await getDocs(query(collection(db, "SubAccount"), where("agency_id", "==", user.agency_id)));
      snap.docs.forEach((d) => ids.add(d.id));
    } catch (err) {
      console.warn("tenantScope: failed to query SubAccount by agency_id:", err);
    }
  }
  return Array.from(ids);
}

/**
 * Collections that can hold 100,000+ documents per sub-account. Screens read them with countScoped / newestScoped (or
 * contactsData.js, accountStats.js, scopedContacts.js), never with listScoped; should one slip through, the read is cut
 * off here instead of freezing the browser (tests/no-unbounded-contact-reads.test.js keeps it from happening).
 */
const HUGE_COLLECTIONS = new Set(["Contact", "Activity"]);
const HUGE_READ_MAX = 2000;
const bounded = (coll) => {
  if (!HUGE_COLLECTIONS.has(coll)) return [];
  console.warn(`listScoped("${coll}") reads at most ${HUGE_READ_MAX} documents: use newestScoped / countScoped instead.`);
  return [limit(HUGE_READ_MAX)];
};

const chunksOf = (ids, size = 30) => {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
};

async function bySubAccountIds(coll, ids) {
  if (!ids || ids.length === 0) return [];
  const parts = await Promise.all(
    chunksOf(ids).map((chunk) =>
      getDocs(query(collection(db, coll), where("sub_account_id", "in", chunk), ...bounded(coll)))
        .then(docsOf)
        .catch((err) => {
          console.warn(`Scoped read of ${coll} failed:`, err?.code || err?.message);
          return [];
        })
    )
  );
  return parts.flat();
}

/** Drop-in replacement for "getDocs(collection(db, coll))" on tenant data. */
export async function listScoped(coll) {
  const user = ctx.user;
  if (!user) return [];

  if (coll === "SubAccount") {
    if (user.isPlatformAdmin && !user.activeAgencyId) return docsOf(await getDocs(collection(db, "SubAccount")));
    const map = new Map();
    if (user.isPlatformAdmin || (user.isAgencyOwner && user.agency_id)) {
      const agencyId = user.isPlatformAdmin ? user.activeAgencyId : user.agency_id;
      try {
        const snap = await getDocs(query(collection(db, "SubAccount"), where("agency_id", "==", agencyId)));
        snap.docs.forEach((d) => map.set(d.id, { id: d.id, ...d.data() }));
      } catch (err) {
        console.warn("tenantScope: failed to list SubAccount by agencyId:", err);
      }
    }
    const assigned = Array.isArray(user.assigned_subaccounts) ? user.assigned_subaccounts : [];
    if (assigned.length > 0) {
      const snaps = await Promise.all(
        assigned.map((id) => getDoc(doc(db, "SubAccount", id)).catch(() => null))
      );
      snaps.filter((s) => s && s.exists()).forEach((s) => map.set(s.id, { id: s.id, ...s.data() }));
    }
    return Array.from(map.values());
  }

  const routeMatch = typeof window !== "undefined" ? window.location.pathname.match(/^\/account\/([^/]+)/) : null;
  if (routeMatch) {
    // a sub-account on the VPS: the collections it serves are read there (src/lib/vpsRecords.js), never Firestore
    const vps = vpsAccountFor(coll, routeMatch[1], { filters: {} });
    if (vps) return vpsList(vps, coll, {});
    return bySubAccountIds(coll, [routeMatch[1]]);
  }

  if (user.isPlatformAdmin && !user.activeAgencyId) {
    const all = docsOf(await getDocs(query(collection(db, coll), ...bounded(coll))));
    if (!anyOnVps() || !vpsServes(coll)) return all;
    const { vps } = await scopeAccounts();
    return [...withoutAccounts(all, accountOnVps), ...(await vpsAgencyList(coll, vps, firestoreFallback(coll)))];
  }
  const { firestore, vps } = splitAccounts(await subAccountIdsInScope(user), accountOnVps);
  const [fs, onVps] = await Promise.all([bySubAccountIds(coll, firestore), vpsAgencyList(coll, vps, firestoreFallback(coll))]);
  return [...fs, ...onVps];
}

/** Collections the VPS does not serve stay on Firestore for every sub-account (their Firestore copy is the live one). */
const firestoreFallback = (coll) => (ids) => bySubAccountIds(coll, ids);
const anyOnVps = () => platformOnVps(backendEnv);
let allIds = null; // every sub-account id (platform admins, nothing selected), re-read after a minute

/**
 * The sub-accounts this person reaches (same scope as listScoped), split by the backend that holds their data:
 * { firestore: ids | null (= every sub-account: a platform admin with nothing on the VPS), vps: ids }.
 * `accountId`: only that sub-account.
 */
export async function scopeAccounts(accountId = null) {
  const user = ctx.user;
  if (!user) return { firestore: [], vps: [] };
  const routeMatch = typeof window !== "undefined" ? window.location.pathname.match(/^\/account\/([^/]+)/) : null;
  const only = accountId || routeMatch?.[1] || null;
  if (only) return splitAccounts([only], accountOnVps);
  if (user.isPlatformAdmin && !user.activeAgencyId) {
    if (!anyOnVps()) return { firestore: null, vps: [] };
    if (!allIds || Date.now() - allIds.at > 60000) {
      const ids = getDocs(collection(db, "SubAccount")).then((snap) => snap.docs.map((d) => d.id));
      allIds = { at: Date.now(), ids };
      ids.catch(() => { allIds = null; });
    }
    return splitAccounts(await allIds.ids, accountOnVps);
  }
  return splitAccounts(await subAccountIdsInScope(user), accountOnVps);
}

/**
 * The Firestore queries that together cover everything this person can reach on Firestore (same scope as listScoped,
 * sub-accounts on the VPS left out), as lists of where(...) clauses: [[]] = no restriction (platform admin, nothing on
 * the VPS), [] = nothing at all. `accountId`: only that sub-account ([] when it is on the VPS).
 */
export async function scopeConditions(accountId = null) {
  const { firestore } = await scopeAccounts(accountId);
  if (firestore === null) return [[]];
  if (firestore.length === 1) return [[where("sub_account_id", "==", firestore[0])]];
  return chunksOf(firestore).map((ids) => [where("sub_account_id", "in", ids)]);
}

/** How many documents match in this person's scope (aggregation: nothing is downloaded). Throws when it can't count. */
export async function countScoped(coll, conds = [], { accountId = null } = {}) {
  const counts = await Promise.all(
    (await scopeConditions(accountId)).map((scope) =>
      getCountFromServer(query(collection(db, coll), ...scope, ...conds)).then((s) => Number(s.data().count) || 0))
  );
  return counts.reduce((a, b) => a + b, 0);
}

/**
 * The newest `max` documents in this person's scope, newest first (by created_date). `conds`: extra where(...) clauses
 * that have an index with sub_account_id and created_date. One part that can't be read never hides the others.
 */
export async function newestScoped(coll, max, conds = [], { accountId = null } = {}) {
  const read = async (scope) => {
    const base = [...scope, ...conds];
    try {
      return docsOf(await getDocs(query(collection(db, coll), ...base, orderBy("created_date", "desc"), limit(max))));
    } catch (err) {
      if (!String(err?.code || "").includes("failed-precondition")) throw err;
      return docsOf(await getDocs(query(collection(db, coll), ...base, limit(max)))); // index still being built
    }
  };
  const parts = await Promise.all(
    (await scopeConditions(accountId)).map((scope) =>
      read(scope).catch((err) => {
        console.warn(`Scoped read of ${coll} failed:`, err?.code || err?.message);
        return [];
      })
    )
  );
  return parts.flat().sort((a, b) => String(b.created_date || "").localeCompare(String(a.created_date || ""))).slice(0, max);
}

/** At most `max` documents per query of this person's scope, in no particular order (equality filters need no index). */
export async function listScopedUpTo(coll, max, conds = [], { accountId = null } = {}) {
  const parts = await Promise.all(
    (await scopeConditions(accountId)).map((scope) =>
      getDocs(query(collection(db, coll), ...scope, ...conds, limit(max)))
        .then(docsOf)
        .catch((err) => {
          console.warn(`Scoped read of ${coll} failed:`, err?.code || err?.message);
          return [];
        })
    )
  );
  return parts.flat();
}

/** Same as listScoped but shaped like a Firestore snapshot ({ docs: [{ id, data() }] }). */
export async function listScopedAsSnap(coll) {
  try {
    const rows = await listScoped(coll);
    return { docs: rows.map(({ id, ...rest }) => ({ id, data: () => rest })) };
  } catch {
    return { docs: [] };
  }
}
