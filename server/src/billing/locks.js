/**
 * Billing locks, derived like functions/src/billing/lockMarkers.js + service.syncBillingLock:
 *
 *   agencies.billing_locked / sub_accounts.billing_locked   mirror of "this billing account is restricted"
 *                                                           (core.accessFor state "restricted"; set by syncBillingLock)
 *   tenant_locks {subAccountId}        the sub-account's own users are locked out (sub-account locked, paused,
 *                                      pending deletion, or the whole agency locked); the agency owner still gets in
 *   tenant_locks {subAccountId}__all   everyone but platform admins (the agency is locked or suspended)
 *   tenant_locks agency_{agencyId}     the same for agency-level documents
 *
 * The guards (auth/permissions.checkLocks via auth/firebase.loadAccess) read tenant_locks, so a lock written here is
 * enforced by every API route within the 30 s tenancy cache.
 */
import { core } from "./core.js";
import { getAccount, agencyKey } from "./accounts.js";

export const agencyIsLocked = (a) => Boolean(a && (a.billing_locked === true || a.status === "suspended"));
export const subIsLocked = (s) => Boolean(s && (s.billing_locked === true || s.lifecycle_status === "paused" || s.lifecycle_status === "pending_deletion"));

/** Pure: which markers should exist for one sub-account (lockMarkers.markersFor). */
export function markersFor(subAccountId, sub, agency) {
  const all = agencyIsLocked(agency);
  return { [subAccountId]: all || subIsLocked(sub), [`${subAccountId}__all`]: all };
}

async function setMarker(db, id, on, reason) {
  if (on) {
    await db.query(
      `INSERT INTO tenant_locks (id, reason, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (id) DO UPDATE SET reason = EXCLUDED.reason, updated_at = now() WHERE tenant_locks.reason IS DISTINCT FROM EXCLUDED.reason`,
      [id, reason],
    );
  } else await db.query("DELETE FROM tenant_locks WHERE id = $1", [id]);
}

/** Re-derives the markers of one sub-account. -> the wanted markers (or null when the sub-account is gone). */
export async function syncSubAccountLocks(db, subAccountId) {
  const { rows } = await db.query("SELECT id, agency_id, billing_locked, lifecycle_status FROM sub_accounts WHERE id = $1", [subAccountId]);
  const sub = rows[0];
  if (!sub) {
    for (const id of [subAccountId, `${subAccountId}__all`]) await setMarker(db, id, false);
    return null;
  }
  const agency = sub.agency_id ? (await db.query("SELECT billing_locked, status FROM agencies WHERE id = $1", [sub.agency_id])).rows[0] : null;
  const want = markersFor(subAccountId, sub, agency);
  for (const [id, on] of Object.entries(want)) await setMarker(db, id, on, agencyIsLocked(agency) ? "agency" : "sub_account");
  return want;
}

/** Re-derives the agency marker and the markers of every sub-account of the agency. -> number of sub-accounts. */
export async function syncAgencyLocks(db, agencyId) {
  const agency = (await db.query("SELECT billing_locked, status FROM agencies WHERE id = $1", [agencyId])).rows[0] || null;
  await setMarker(db, `agency_${agencyId}`, agencyIsLocked(agency), "agency");
  const { rows } = await db.query("SELECT id, billing_locked, lifecycle_status FROM sub_accounts WHERE agency_id = $1", [agencyId]);
  for (const s of rows) {
    const want = markersFor(s.id, s, agency);
    for (const [id, on] of Object.entries(want)) await setMarker(db, id, on, agencyIsLocked(agency) ? "agency" : "sub_account");
  }
  return rows.length;
}

/**
 * Mirrors "this billing account is restricted" onto agencies / sub_accounts.billing_locked (and Agency.data so the
 * document read by the browser says the same), then re-derives the markers when it changed. -> locked (bool) | null.
 */
export async function syncBillingLock(db, key, now = Date.now()) {
  const acc = await getAccount(db, key);
  if (!acc) return null;
  if (key.startsWith("agency_")) {
    const agencyId = acc.agency_id || key.slice("agency_".length);
    const { rows } = await db.query("SELECT status, billing_locked FROM agencies WHERE id = $1", [agencyId]);
    if (!rows[0]) return null;
    const locked = core.accessFor(acc, now, { platformSuspended: rows[0].status === "suspended" }).state === "restricted";
    if (Boolean(rows[0].billing_locked) !== locked) {
      await db.query("UPDATE agencies SET billing_locked = $2, billing_locked_at = CASE WHEN $2 THEN to_timestamp($3 / 1000.0) ELSE NULL END, updated_at = now() WHERE id = $1",
        [agencyId, locked, now]);
    }
    await syncAgencyLocks(db, agencyId);
    return locked;
  }
  if (key.startsWith("sub_")) {
    const accountId = key.slice("sub_".length);
    const { rows } = await db.query("SELECT agency_id, billing_locked FROM sub_accounts WHERE id = $1", [accountId]);
    if (!rows[0]?.agency_id) return null;
    let locked = false;
    if (acc.plan_kind === "saas") {
      const agency = await getAccount(db, agencyKey(rows[0].agency_id));
      const agencyAccess = core.accessFor(agency || {}, now);
      locked = core.subAccountAccess(agencyAccess, acc, { features: {} }, acc.saas_settings || core.DEFAULT_SAAS_SETTINGS).state === "restricted";
    }
    if (Boolean(rows[0].billing_locked) !== locked) await db.query("UPDATE sub_accounts SET billing_locked = $2, updated_at = now() WHERE id = $1", [accountId, locked]);
    await syncSubAccountLocks(db, accountId);
    return locked;
  }
  return null;
}
