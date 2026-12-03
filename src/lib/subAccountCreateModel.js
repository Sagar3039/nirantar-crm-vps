/**
 * Rules of "new sub-accounts are born on the VPS" (src/lib/subAccountCreate.js). Pure: no Firebase, no "@/" imports
 * (Node tests load it).
 *
 *   createSteps({ vps, isPlatformAdmin })  the order of the steps for one create:
 *     no VPS (or backend_config.default_backend = "firestore")  ["firebase"]                    the old callable
 *     platform admin                                            ["check", "vps", "mirror_write"] VPS id; the admin may
 *                                                                                                create the Firestore
 *                                                                                                copy (firestore.rules)
 *     agency owner                                              ["check", "firebase_mirror", "vps"]
 *                                                               agency owners cannot create SubAccount documents, so the
 *                                                               Firebase callable makes the Firestore copy and the VPS
 *                                                               takes its id (it checks the copy with the caller's token)
 *   isFirestoreDefault(err)               the VPS refused because new sub-accounts are on Firebase (rollback switch)
 *   mirrorDocOf(created)                  the Firestore copy of a sub-account the VPS created (no VPS-only answer keys)
 *   adoptCandidates(fsAccounts, cfg)      Firestore sub-accounts created on Firebase after the switch that are not on
 *                                         the VPS (the browser safety net asks the VPS to adopt them)
 *   mergeBorn(fsAccounts, vpsAccounts, bornIds, onVps)  the Firestore list + VPS-born sub-accounts it does not have (no
 *                                         copy); the VPS summary fields win for sub-accounts on the VPS (their master)
 */
export const FIRESTORE_DEFAULT_MESSAGE = /created on Firebase right now/i;

export function createSteps({ vps = false, isPlatformAdmin = false } = {}) {
  if (!vps) return ["firebase"];
  return isPlatformAdmin ? ["check", "vps", "mirror_write"] : ["check", "firebase_mirror", "vps"];
}

export const isFirestoreDefault = (err) => err?.code === "failed-precondition" && FIRESTORE_DEFAULT_MESSAGE.test(String(err?.message || ""));

const ANSWER_KEYS = new Set(["id", "onVps", "mirrored", "owner", "check", "ok"]);
export function mirrorDocOf(created = {}) {
  const out = {};
  for (const [k, v] of Object.entries(created || {})) if (!ANSWER_KEYS.has(k) && v !== undefined) out[k] = v;
  return out;
}

const time = (v) => {
  if (!v) return NaN;
  if (typeof v === "string") return Date.parse(v);
  if (typeof v?.toDate === "function") return v.toDate().getTime();
  if (typeof v?.seconds === "number") return v.seconds * 1000;
  return NaN;
};

/** cfg = { pgAccounts, defaultBackend, defaultBackendSince } (the served backend switch). -> ids to adopt */
export function adoptCandidates(fsAccounts = [], cfg = null) {
  if (!cfg || cfg.defaultBackend === "firestore" || !cfg.defaultBackendSince) return [];
  const on = new Set(cfg.pgAccounts || []);
  if (on.has("*")) return [];
  const since = Date.parse(cfg.defaultBackendSince);
  if (!Number.isFinite(since)) return [];
  return (fsAccounts || [])
    .filter((a) => a?.id && !on.has(a.id) && a.lifecycle_status !== "pending_deletion")
    .filter((a) => time(a.created_date || a.created_at) >= since)
    .map((a) => a.id);
}

export function mergeBorn(fsAccounts = [], vpsAccounts = [], bornIds = [], onVps = () => false) {
  const born = new Set(bornIds || []);
  const byId = new Map((vpsAccounts || []).filter((a) => a?.id).map((a) => [a.id, a]));
  const have = new Set((fsAccounts || []).map((a) => a.id));
  const merged = (fsAccounts || []).map((a) => (onVps(a.id) && byId.has(a.id) ? { ...a, ...byId.get(a.id) } : a));
  const extra = (vpsAccounts || []).filter((a) => a?.id && born.has(a.id) && !have.has(a.id));
  return [...merged, ...extra];
}
