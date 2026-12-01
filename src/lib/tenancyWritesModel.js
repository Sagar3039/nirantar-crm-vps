/**
 * Where tenancy edits (SubAccount settings, the signed-in person's profile, Agency settings) are written and read, and
 * how a Firestore update becomes the body of the VPS settings routes. Pure: no Firebase, no "@/" imports (Node tests).
 *
 * Routes (docs/vps/FIRESTORE_LEFTOVERS.md, "SubAccount settings"):
 *   "vps"           VITE_TENANCY_BACKEND=postgres: tenancy lives on the VPS only.
 *   "vps+firestore" the VPS is the master (a VPS sub-account; for profiles / agencies: the app runs against the VPS),
 *                   written FIRST; then the same update goes to the Firestore document so the Firebase side (login,
 *                   agency pages, the sub-account switcher, Cloud Functions of other sub-accounts) stays the same. A
 *                   failed mirror is reported (the edit counts: it is on the master) and found by
 *                   migration/importer/reconcile-tenancy.mjs.
 *   "firestore"     a sub-account still on Firebase: Firestore only, exactly as before.
 */
import { accountBackend, platformOnVps } from "./backendFlagsModel.js";
import { tenancyOnPostgres } from "./tenancyApiModel.js";

export const REMOVE_KEY = "__remove";

export function subAccountRoute(accountId, env = {}) {
  if (tenancyOnPostgres(env)) return "vps";
  if (accountId && accountBackend(accountId, env) === "postgres" && env.VITE_CRM_API_URL) return "vps+firestore";
  return "firestore";
}

/** The signed-in person's profile and agency documents are platform-wide: mirrored once the app runs on the VPS. */
export function platformRoute(env = {}) {
  if (tenancyOnPostgres(env)) return "vps";
  if (platformOnVps(env)) return "vps+firestore";
  return "firestore";
}

const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const SEG_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,127}$/;

/**
 * A Firestore updateDoc() argument -> the PATCH body of /v1/accounts/:a/settings, /v1/me/profile, /v1/agencies/:id/settings
 * (server/src/admin/settingsPatch.js): dotted paths kept, deleteField() -> `__remove`, serverTimestamp() -> now.
 * `kind(v)` names a Firestore sentinel ("deleteField", "serverTimestamp", "arrayUnion", ...) or null.
 * Any other sentinel (arrayUnion / increment ...) throws: the caller must send the whole value.
 */
export function toSettingsBody(update = {}, { kind = () => null, now = () => new Date().toISOString() } = {}) {
  const body = {};
  const remove = [];
  for (const [k, v] of Object.entries(update || {})) {
    if (k === "id" || v === undefined) continue;
    const s = kind(v);
    if (s === "deleteField") remove.push(k);
    else if (s === "serverTimestamp") body[k] = now();
    else if (s === "timestamp") body[k] = v.toDate().toISOString();
    else if (s) throw Object.assign(new Error(`${s}() can't be saved to the new servers; send the whole value.`), { code: "unimplemented" });
    else body[k] = v;
  }
  if (remove.length) body[REMOVE_KEY] = remove;
  return body;
}

/**
 * setDoc(ref, data, { merge: true }) deep-merges maps; the VPS routes replace a top-level field. -> the same write as
 * dotted paths (maps flattened down to their leaves; a key that is not a plain field name keeps its map whole).
 */
export function mergeToPaths(data = {}, prefix = "", depth = 0) {
  const out = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (v === undefined) continue;
    const path = prefix ? `${prefix}.${k}` : k;
    if (isMap(v) && Object.keys(v).length && depth < 6 && Object.keys(v).every((x) => SEG_RE.test(x))) {
      Object.assign(out, mergeToPaths(v, path, depth + 1));
    } else {
      out[path] = v;
    }
  }
  return out;
}

/** SubAccount `settings` keys of the call-recording policy (only the recording settings screen changes them). */
export const RECORDING_SETTING_KEYS = Object.freeze([
  "call_recording_mode", "call_recording_notice", "call_recording_notice_text", "call_recording_retention_days",
]);
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/**
 * `nextSettings` with the call-recording keys exactly as they are in `currentSettings` (the stored doc): copied when
 * present there, removed when not. Writing the result as the whole `settings` map leaves the recording policy as is.
 */
export function keepRecordingSettings(nextSettings, currentSettings) {
  const current = currentSettings !== null && typeof currentSettings === "object" && !Array.isArray(currentSettings) ? currentSettings : {};
  const stored = RECORDING_SETTING_KEYS.filter((key) => hasOwn(current, key));
  const nextIsMap = nextSettings !== null && typeof nextSettings === "object" && !Array.isArray(nextSettings);
  if (!nextIsMap && stored.length === 0) return nextSettings;
  const next = nextIsMap ? { ...nextSettings } : {};
  for (const key of RECORDING_SETTING_KEYS) {
    if (hasOwn(current, key)) next[key] = current[key];
    else delete next[key];
  }
  return next;
}

/** An update that writes the whole `settings` map, with the recording keys of `currentSettings` (each side its own). */
export function withRecordingKept(update, currentSettings) {
  if (!update || !hasOwn(update, "settings")) return update;
  return { ...update, settings: keepRecordingSettings(update.settings, currentSettings) };
}
export const writesWholeSettings = (update) => Boolean(update) && hasOwn(update, "settings");

/** The message shown when the master (VPS) took the edit but the Firestore copy could not be updated. */
export function mirrorWarning(what, err) {
  const why = err?.code === "permission-denied" || /permission/i.test(err?.message || "") ? "Firebase refused the copy" : "the Firebase copy could not be updated";
  return `${what} saved. Note: ${why}, so screens that still read Firebase may show the old value until it is fixed.`;
}

/** Fields of a sub-account / profile document that are not compared (they change on every write, or differ by design). */
export const RECONCILE_IGNORED = Object.freeze(["id", "updated_at", "updated_date", "_updated_by", "updated_by", "updated_by_source"]);

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
/** Comparable form of a value: ISO timestamps to one format, map keys sorted, e-mail fields lower-cased by the caller. */
export function normalizeValue(v) {
  if (typeof v === "string" && ISO_RE.test(v)) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? v : d.toISOString();
  }
  if (Array.isArray(v)) return v.map(normalizeValue);
  if (v && typeof v === "object") {
    if (typeof v.seconds === "number" || typeof v._seconds === "number") {
      const s = v.seconds ?? v._seconds;
      return new Date(s * 1000 + Math.floor((v.nanoseconds ?? v._nanoseconds ?? 0) / 1e6)).toISOString();
    }
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = normalizeValue(v[k]);
    return o;
  }
  return v;
}

const LOWER_FIELDS = new Set(["email", "owner_email"]);
// the VPS stores absent list / map columns as [] / {} (assigned_subaccounts), so those count as absent too
const blank = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length) || (isMap(v) && !Object.keys(v).length);

/**
 * Field-by-field differences of two documents (Firestore export vs VPS row): [{ field, firestore, vps }].
 * Absent / null / "" / [] / {} count as the same (the VPS stores "" columns as null, absent lists as []). `ignore` adds fields to skip.
 */
export function diffDocs(firestoreDoc = {}, vpsDoc = {}, { ignore = [] } = {}) {
  const skip = new Set([...RECONCILE_IGNORED, ...ignore]);
  const keys = new Set([...Object.keys(firestoreDoc || {}), ...Object.keys(vpsDoc || {})]);
  const out = [];
  for (const k of [...keys].sort()) {
    if (skip.has(k)) continue;
    let a = firestoreDoc?.[k];
    let b = vpsDoc?.[k];
    if (blank(a) && blank(b)) continue;
    if (LOWER_FIELDS.has(k)) {
      a = typeof a === "string" ? a.trim().toLowerCase() : a;
      b = typeof b === "string" ? b.trim().toLowerCase() : b;
    }
    if (JSON.stringify(normalizeValue(a)) !== JSON.stringify(normalizeValue(b))) out.push({ field: k, firestore: a ?? null, vps: b ?? null });
  }
  return out;
}

/** Which side is newer by `updated_at` ("firestore" | "vps" | "same" | "unknown"). */
export function newerSide(firestoreDoc, vpsDoc) {
  const t = (d) => { const x = Date.parse(normalizeValue(d?.updated_at) || ""); return Number.isNaN(x) ? null : x; };
  const a = t(firestoreDoc);
  const b = t(vpsDoc);
  if (a === null || b === null) return "unknown";
  return a === b ? "same" : a > b ? "firestore" : "vps";
}

/**
 * The top-level fields of `update` that differ from `original` (the row a form was opened with). Forms that hold a
 * whole SubAccount row send only these to a VPS sub-account, so a stale Firebase copy shown in an agency list never
 * overwrites newer values on the VPS (the master).
 */
export function changedFields(original = {}, update = {}) {
  const out = {};
  for (const [k, v] of Object.entries(update || {})) {
    if (k === "id" || v === undefined) continue;
    if (JSON.stringify(normalizeValue(v) ?? null) !== JSON.stringify(normalizeValue(original?.[k]) ?? null)) out[k] = v;
  }
  return out;
}
