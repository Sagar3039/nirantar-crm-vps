/**
 * Upload files from the computer straight into the sub-account's Media Storage, outside the Media Storage page (the bulk
 * email dialog's "Upload from computer"), with the library's own rules: allowed types and per-type sizes, the plan's
 * storage limit, and names made unique in the folder ("price list (1).pdf").
 *
 *   const { created, errors } = await uploadToMediaStorage(accountId, fileList)
 *   created: the new MediaFile docs ({ id, url, name, content_type, size, storage_path, ... }); errors: one line per refused file.
 */
import { ROOT_FOLDER, listMediaFiles, listMediaFolders, mediaStatus, uploadMediaFile } from "./mediaApi";
import { assignUniqueNames, checkQuota, folderOf, formatBytes, sizeOf, validateUpload } from "./mediaModel";

export async function uploadToMediaStorage(accountId, input, { folder = ROOT_FOLDER } = {}) {
  const files = Array.from(input || []).filter(Boolean);
  if (!accountId) return { created: [], errors: ["Open a sub-account to use its Media Storage."] };
  if (!files.length) return { created: [], errors: [] };
  const errors = [];
  const ok = [];
  for (const f of files) {
    const v = validateUpload(f);
    if (v.ok) ok.push(f);
    else errors.push(v.error);
  }
  if (!ok.length) return { created: [], errors };

  const [library, folders, status] = await Promise.all([
    listMediaFiles(accountId),
    listMediaFolders(accountId),
    mediaStatus(accountId).catch(() => null), // no answer: the storage rules still refuse what is too big
  ]);
  const adding = ok.reduce((n, f) => n + f.size, 0);
  const used = library.reduce((n, f) => n + sizeOf(f), 0);
  const quota = checkQuota(used, adding, status?.limitBytes);
  if (!quota.ok) return { created: [], errors: [...errors, `Not enough Media Storage: ${formatBytes(adding)} to upload, ${formatBytes(quota.remaining)} left on this plan.`] };

  const known = new Set(folders.map((f) => f.id));
  const taken = library.filter((f) => folderOf(f, known) === folder).map((f) => f.name);
  const names = assignUniqueNames(ok.map((f) => f.name), taken);
  const created = [];
  for (let i = 0; i < ok.length; i++) {
    try {
      created.push(await uploadMediaFile({ accountId, file: ok[i], folder, name: names[i] }));
    } catch (err) {
      errors.push(`${ok[i].name}: ${err?.message || "Upload failed."}`);
    }
  }
  return { created, errors };
}
