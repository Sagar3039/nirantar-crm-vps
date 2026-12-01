/**
 * Pure helpers of the file storage on the VPS (no imports: shared by the app and the tests).
 *
 *   vpsUploadTarget(path, onVps) -> { accountId, area, name } | null   (src/lib/storageUpload.js uploadFile)
 *
 * Storage usage when sub-accounts are split between Firebase and the VPS (agency Settings > Media Storage usage).
 *
 *   mergeAgencyUsage(firebase, vps, onVps) -> { totalBytes, fileCount, byType, subAccounts }
 *     firebase: the getStorageUsage callable's answer (MediaFile documents) or null when it failed
 *     vps:      GET /v1/agencies/:id/storage-usage (stored files, with byType per sub-account)
 *     onVps(id): is this sub-account served by the VPS?
 * A sub-account on the VPS takes the VPS numbers, the others the Firebase ones. byType: the VPS part per sub-account
 * plus the Firebase total when no moved sub-account is still counted in it (else the Firebase part is left out of
 * byType: those numbers would count moved files twice; the totals and the per-sub-account list stay exact).
 */
const KINDS = ["image", "video", "audio", "document"];
const emptyTypes = () => Object.fromEntries(KINDS.map((k) => [k, { bytes: 0, files: 0 }]));
const typeOf = (v) => (typeof v === "object" && v ? { bytes: Number(v.bytes) || 0, files: Number(v.files ?? v.count) || 0 } : { bytes: Number(v) || 0, files: 0 });

export function mergeAgencyUsage(firebase, vps, onVps) {
  const fbSubs = Array.isArray(firebase?.subAccounts) ? firebase.subAccounts : [];
  const vpsSubs = new Map((vps?.subAccounts || []).map((s) => [s.id, s]));
  const ids = [...new Set([...fbSubs.map((s) => s.id), ...vpsSubs.keys()])];
  const fbById = new Map(fbSubs.map((s) => [s.id, s]));
  const byType = emptyTypes();
  let movedInFirebase = false;
  const subAccounts = ids.map((id) => {
    const fb = fbById.get(id);
    if (onVps(id) && vpsSubs.has(id)) {
      const v = vpsSubs.get(id);
      if ((fb?.files || 0) > 0) movedInFirebase = true;
      for (const k of KINDS) { const t = typeOf(v.byType?.[k]); byType[k].bytes += t.bytes; byType[k].files += t.files; }
      return { id, name: v.name || fb?.name || id, bytes: Number(v.bytes) || 0, files: Number(v.files) || 0, backend: "postgres" };
    }
    return fb ? { id, name: fb.name || id, bytes: Number(fb.bytes) || 0, files: Number(fb.files) || 0 } : { id, name: vpsSubs.get(id)?.name || id, bytes: 0, files: 0 };
  }).sort((a, b) => b.bytes - a.bytes);
  if (firebase && !movedInFirebase) {
    for (const k of KINDS) { const t = typeOf(firebase.byType?.[k]); byType[k].bytes += t.bytes; byType[k].files += t.files; }
  }
  return {
    totalBytes: subAccounts.reduce((n, s) => n + s.bytes, 0),
    fileCount: subAccounts.reduce((n, s) => n + s.files, 0),
    byType,
    subAccounts,
  };
}

/** Areas the VPS upload endpoint takes (server/src/files/routes.js AREAS) and whether they keep one sub-folder. */
const VPS_AREAS = { branding: false, staff: false, documents: false, conversations: true, sites: true };

/**
 * accounts/<a>/<area>/[<folder>/]<name> of a sub-account on the VPS -> { accountId, area, name } for
 * POST /v1/accounts/:a/uploads, else null (Firebase Storage). users/<uid>/... (profile photos) stays on Firebase
 * Storage with the user profile.
 */
export function vpsUploadTarget(path, onVps) {
  const parts = String(path || "").split("/");
  if (parts[0] !== "accounts" || parts.length < 4 || !Object.hasOwn(VPS_AREAS, parts[2]) || !onVps(parts[1])) return null;
  const keepsFolder = VPS_AREAS[parts[2]] && parts.length >= 5 && /^[A-Za-z0-9_-]{1,64}$/.test(parts[3]);
  return { accountId: parts[1], area: keepsFolder ? `${parts[2]}/${parts[3]}` : parts[2], name: parts[parts.length - 1] };
}
