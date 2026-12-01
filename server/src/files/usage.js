/**
 * Storage usage on the VPS (the `getStorageUsage` callable, functions/src/agency/storage.js): the Firebase version
 * counts MediaFile documents; here every stored object of the sub-account counts (stored_files: Media Storage,
 * conversation attachments, contact files, documents, logos, staff photos, site images, ...).
 *
 *   GET /v1/accounts/:a/storage-usage        -> { totalBytes, fileCount, byType, byArea, backend }
 *   GET /v1/agencies/:agencyId/storage-usage -> { ...the same for all its sub-accounts, subAccounts: [{ id, name, bytes, files, byType }] }
 *
 * byType: image / video / audio / document ({ bytes, files }, the callable's shape); byArea: the top folder under
 * accounts/<a>/ (media, conversations, contacts, documents, branding, staff, sites, ...). Reads: access to the
 * sub-account; the agency total: that agency's owner / admin or a platform admin (as requireAgencyOwner).
 */
import { isId } from "../lib/ids.js";
import { getUserDoc } from "../repo/tenancy.js";
import { isAgencyOwner, isPlatformAdmin } from "../auth/permissions.js";

export const KINDS = ["image", "video", "audio", "document"];
const MAX_SUBACCOUNTS = 300;

export function kindOf(contentType = "") {
  const ct = String(contentType || "");
  if (ct.startsWith("image/")) return "image";
  if (ct.startsWith("video/")) return "video";
  if (ct.startsWith("audio/")) return "audio";
  return "document";
}

const emptyTypes = () => Object.fromEntries(KINDS.map((k) => [k, { bytes: 0, files: 0 }]));

/** Grouped rows [{ sub_account_id, area, content_type, files, bytes }] -> Map(sub -> summary). */
export function summarize(rows) {
  const out = new Map();
  for (const r of rows) {
    const id = r.sub_account_id;
    if (!out.has(id)) out.set(id, { totalBytes: 0, fileCount: 0, byType: emptyTypes(), byArea: {} });
    const s = out.get(id);
    const bytes = Number(r.bytes) || 0;
    const files = Number(r.files) || 0;
    const k = kindOf(r.content_type);
    s.byType[k].bytes += bytes;
    s.byType[k].files += files;
    const area = r.area || "other";
    s.byArea[area] ||= { bytes: 0, files: 0 };
    s.byArea[area].bytes += bytes;
    s.byArea[area].files += files;
    s.totalBytes += bytes;
    s.fileCount += files;
  }
  return out;
}

/** Sum of several summaries (the agency total). */
export function combine(list) {
  const t = { totalBytes: 0, fileCount: 0, byType: emptyTypes(), byArea: {} };
  for (const s of list) {
    t.totalBytes += s.totalBytes;
    t.fileCount += s.fileCount;
    for (const k of KINDS) { t.byType[k].bytes += s.byType[k].bytes; t.byType[k].files += s.byType[k].files; }
    for (const [a, v] of Object.entries(s.byArea)) {
      t.byArea[a] ||= { bytes: 0, files: 0 };
      t.byArea[a].bytes += v.bytes;
      t.byArea[a].files += v.files;
    }
  }
  return t;
}

const GROUPED = `SELECT sub_account_id, split_part(path, '/', 3) AS area, content_type, count(*)::bigint AS files, coalesce(sum(size), 0)::bigint AS bytes
                   FROM stored_files WHERE sub_account_id = ANY ($1::text[]) AND path LIKE 'accounts/%'
                  GROUP BY 1, 2, 3`;

export async function usageFor(pool, ids) {
  if (!ids.length) return new Map();
  return summarize((await pool.query(GROUPED, [ids])).rows);
}

const empty = () => ({ totalBytes: 0, fileCount: 0, byType: emptyTypes(), byArea: {} });

export function storageUsageRoutes(api, { pool, guard, HttpError }) {
  api.get("/accounts/:accountId/storage-usage", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const m = await usageFor(pool, [ctx.accountId]);
    return { ...(m.get(ctx.accountId) || empty()), backend: "postgres" };
  });

  api.get("/agencies/:agencyId/storage-usage", async (req) => {
    const agencyId = req.params.agencyId;
    if (!isId(agencyId)) throw new HttpError(400, "invalid-argument", "agencyId is required.");
    const p = await getUserDoc(pool, req.uid);
    if (!p || p.status !== "active") throw new HttpError(403, "permission-denied", "Your account has not been approved yet.");
    if (!isPlatformAdmin(p) && !(isAgencyOwner(p) && p.agency_id === agencyId)) throw new HttpError(403, "permission-denied", "Only the agency owner can see the agency's storage.");
    const { rows: subs } = await pool.query("SELECT id, name FROM sub_accounts WHERE agency_id = $1 ORDER BY id LIMIT $2", [agencyId, MAX_SUBACCOUNTS]);
    const m = await usageFor(pool, subs.map((s) => s.id));
    const subAccounts = subs.map((s) => {
      const u = m.get(s.id) || empty();
      return { id: s.id, name: s.name || s.id, bytes: u.totalBytes, files: u.fileCount, byType: u.byType };
    }).sort((a, b) => b.bytes - a.bytes);
    return { ...combine([...m.values()]), subAccounts, backend: "postgres" };
  });
}
