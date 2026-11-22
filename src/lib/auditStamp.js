/**
 * "Who made this write" stamp for browser writes to audited records (Settings > Audit Logs). The audit triggers
 * (functions/src/audit/attribution.js) already know the signed-in uid from Firestore's auth context; the stamp adds
 * whether the change came from the web app or the installed mobile app, and is the fallback where there is no auth
 * context (emulators). firestore.rules (actorStampValid) only accept a stamp that names the caller from web / mobile.
 *
 *   await updateDoc(ref, withActorStamp("Contact", patch, auth.currentUser?.uid));
 *
 * Pure apart from reading the display mode (no Firebase import: callers pass the uid); stripActorStamp is used on
 * copies (restores, duplicates) so an old stamp naming someone else is never written back.
 */
export const ACTOR_STAMP_KEYS = Object.freeze(["updated_by", "updated_by_source", "updated_by_at", "updated_by_ref", "updated_by_name"]);

/**
 * Collections whose browser writes are stamped (functions/src/audit/records.js COLLECTIONS, browser-writable ones whose
 * firestore.rules check the stamp). Not Automation: its rules are at the expression limit, so workflows are never stamped.
 */
export const STAMPED_COLLECTIONS = new Set(["Contact", "Deal", "Appointment", "Campaign", "Form", "CustomField", "CustomValue", "Pipeline", "BookingCalendar", "Tag", "MediaFile"]);

/** The installed app (home-screen PWA) counts as "mobile". */
export function isInstalledApp(win = typeof window !== "undefined" ? window : null) {
  try {
    return Boolean(win && ((win.matchMedia && win.matchMedia("(display-mode: standalone)").matches) || win.navigator?.standalone === true));
  } catch {
    return false;
  }
}

/** Stamp fields for `uid` ({} without one). */
export function actorStampFor(uid, { mobile = false, now = new Date() } = {}) {
  if (!uid) return {};
  return { updated_by: uid, updated_by_source: mobile ? "mobile" : "web", updated_by_at: now.toISOString(), updated_by_ref: null, updated_by_name: null };
}

/** A copy of `data` without stamp fields (copies of other records must not carry someone else's stamp). */
export function stripActorStamp(data) {
  if (!data || typeof data !== "object") return data;
  const out = { ...data };
  for (const k of ACTOR_STAMP_KEYS) delete out[k];
  return out;
}

/** Stamp for `uid` (the signed-in user: auth.currentUser.uid) from this device. */
export function actorStamp(uid) {
  return actorStampFor(uid, { mobile: isInstalledApp() });
}

/** `data` with a fresh stamp for `uid` when `coll` is audited (any stale stamp dropped first). */
export function withActorStamp(coll, data, uid) {
  if (!STAMPED_COLLECTIONS.has(coll) || !data || typeof data !== "object") return data;
  const stamp = actorStamp(uid);
  return Object.keys(stamp).length ? { ...stripActorStamp(data), ...stamp } : stripActorStamp(data);
}
