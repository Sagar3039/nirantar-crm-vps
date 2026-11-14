import { collection, query, where, getDocs, doc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";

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

async function bySubAccountIds(coll, ids) {
  if (!ids || ids.length === 0) return [];
  const chunks = [];
  for (let i = 0; i < ids.length; i += 30) {
    chunks.push(ids.slice(i, i + 30));
  }
  const parts = await Promise.all(
    chunks.map((chunk) =>
      getDocs(query(collection(db, coll), where("sub_account_id", "in", chunk)))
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
  if (routeMatch) return bySubAccountIds(coll, [routeMatch[1]]);

  if (user.isPlatformAdmin && !user.activeAgencyId) {
    return docsOf(await getDocs(collection(db, coll)));
  }
  return bySubAccountIds(coll, await subAccountIdsInScope(user));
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
