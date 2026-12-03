/**
 * Media Storage data layer (shared by the Media Storage page and <MediaPicker>). Pure rules live in mediaModel.js.
 *
 *   Files, folders : the VPS API (src/lib/marketingApi.js, server/src/files): GET /v1/accounts/:a/media, uploads,
 *                    replace (same link), download links, storage usage. Firebase-zero: nothing here reads Firestore.
 *   Outside sources: stock images (Pexels), import by URL, Google Drive, Canva, AI images and "used in" are the VPS
 *                    mediaLibrary callable (server/src/files/mediaLibrary.js, POST /v1/callables/mediaLibrary); what is
 *                    set up comes from GET /media/status. "Download as zip" is the mediaZip callable (server/src/files/mediaZip.js).
 *
 * Rename and move only change the file's record (display name / folder). The stored object stays where it was
 * uploaded, so its download URL never changes and every email, page or funnel that already uses it keeps working.
 */
import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import {
  pgMediaLibrary, pgMediaStatus, pgCreateFolder, pgUpdateFolder, pgDeleteFolder, pgUpdateFile, pgDeleteFile, pgDownloadLink,
  pgUploadMediaFile, pgReplaceMediaFile, pgStorageUsage,
} from "@/lib/marketingApi";
import {
  ROOT_FOLDER, SIZE_LIMITS, cleanName, contentTypeOf, fileType, formatBytes, matchesAccept as modelMatchesAccept, sizeOf,
  validateUpload, sameName, childFolders, folderOf,
} from "./mediaModel";

export { ROOT_FOLDER, formatBytes, sizeOf };
export const MAX_FILE_BYTES = SIZE_LIMITS.video;

/** Older code paths: "image" | "video" | "audio" | "document". */
export function kindOf(contentType = "") {
  const t = fileType({ content_type: contentType });
  return t === "gif" ? "image" : t === "other" ? "document" : t;
}

export const matchesAccept = (file, accept = "any") => modelMatchesAccept(file, accept);

// --------------------------------------------------------------------------------------------- reads --

export async function listMediaFiles(accountId) {
  return (await pgMediaLibrary(accountId)).files;
}

export async function listMediaFolders(accountId) {
  return (await pgMediaLibrary(accountId)).folders;
}

// ------------------------------------------------------------------------------------------- folders --

/** Creates a folder inside `parent`. `siblings` (the folders already there) must not have the same name. */
export async function createMediaFolder(accountId, name, parent = ROOT_FOLDER, allFolders = []) {
  const clean = cleanName(name, 80, "");
  if (!clean) throw new Error("Enter a folder name.");
  if (childFolders(allFolders, parent).some((f) => sameName(f.name, clean))) throw new Error(`There is already a folder called "${clean}" here.`);
  return pgCreateFolder(accountId, clean, parent || ROOT_FOLDER);
}

export async function renameMediaFolder(folderId, name, allFolders = []) {
  const clean = cleanName(name, 80, "");
  if (!clean) throw new Error("Enter a folder name.");
  const self = allFolders.find((f) => f.id === folderId);
  if (self && childFolders(allFolders, self.parent || ROOT_FOLDER).some((f) => f.id !== folderId && sameName(f.name, clean))) {
    throw new Error(`There is already a folder called "${clean}" here.`);
  }
  return (await pgUpdateFolder(folderId, { name: clean })).name;
}

export async function moveMediaFolder(folderId, parent, name = null) {
  await pgUpdateFolder(folderId, { parent: parent || ROOT_FOLDER, ...(name ? { name } : {}) });
}

// --------------------------------------------------------------------------------------------- files --

export async function renameMediaFile(fileId, name, allFiles = [], knownFolderIds = null) {
  const clean = cleanName(name);
  if (!clean) throw new Error("Enter a file name.");
  const self = allFiles.find((f) => f.id === fileId);
  if (self) {
    const here = folderOf(self, knownFolderIds);
    if (allFiles.some((f) => f.id !== fileId && folderOf(f, knownFolderIds) === here && sameName(f.name, clean))) {
      throw new Error(`There is already a file called "${clean}" in this folder.`);
    }
  }
  return (await pgUpdateFile(fileId, { name: clean })).name;
}

export async function moveMediaFile(fileId, folder, name = null) {
  await pgUpdateFile(fileId, { folder: folder || ROOT_FOLDER, ...(name ? { name } : {}) });
}

export async function setMediaTags(fileId, tags) {
  const clean = [...new Set((tags || []).map((t) => cleanName(t, 40, "").toLowerCase()).filter(Boolean))].slice(0, 20);
  return (await pgUpdateFile(fileId, { tags: clean })).tags;
}

/** Deletes the stored object (and its video still) with its record. A missing object is not an error. */
export async function deleteMediaFile(file) {
  await pgDeleteFile(file);
}

export async function deleteMediaFolderDoc(folderId) {
  await pgDeleteFolder(folderId);
}

// -------------------------------------------------------------------------------------------- upload --

/** Width / height (images, videos), duration and a still frame (videos), read in the browser. Never throws. */
export function readMediaInfo(file, { poster = true } = {}) {
  const kind = fileType({ content_type: contentTypeOf(file) });
  if (!["image", "gif", "video"].includes(kind) || typeof document === "undefined") return Promise.resolve({});
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(v);
    };
    const timer = setTimeout(() => done({}), 8000);
    if (kind !== "video") {
      const img = new Image();
      img.onload = () => done({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => done({});
      img.src = url;
      return;
    }
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    v.playsInline = true;
    let info = {};
    v.onloadedmetadata = () => {
      info = { width: v.videoWidth, height: v.videoHeight, duration: Math.round(v.duration || 0) };
      if (!poster || !v.videoWidth) return done(info);
      try {
        v.currentTime = Math.min(1, (v.duration || 2) / 2);
      } catch {
        done(info);
      }
    };
    v.onseeked = () => {
      try {
        const scale = Math.min(1, 960 / Math.max(v.videoWidth, v.videoHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(v.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
        canvas.getContext("2d").drawImage(v, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => done({ ...info, posterBlob: blob || null }), "image/jpeg", 0.8);
      } catch {
        done(info);
      }
    };
    v.onerror = () => done(info);
    v.src = url;
  });
}

/**
 * Upload one browser File to the VPS file store and record it in Media Storage.
 *   name: the display name (already made unique by the caller); onProgress(0..100).
 * Resolves with the created file ({ id, url, name, content_type, size, ... }).
 */
export async function uploadMediaFile({ accountId, file, folder = ROOT_FOLDER, name = null, onProgress, source = "upload" }) {
  if (!accountId) throw new Error("No sub-account selected.");
  if (!file) throw new Error("No file selected.");
  const check = validateUpload(file);
  if (!check.ok) throw new Error(check.error);
  const display = cleanName(name || file.name);
  const { posterBlob, ...dims } = await readMediaInfo(file);
  const created = await pgUploadMediaFile({ accountId, file, folder: folder || ROOT_FOLDER, name: display, contentType: check.contentType, dims, posterBlob: check.type === "video" ? posterBlob : null, onProgress, source });
  onProgress?.(100);
  return created;
}

// ------------------------------------------------------------------------------------------- server --

const call = async (name, data) => (await httpsCallable(functions, name)(data)).data;
export const mediaCall = (accountId, action, data = {}) => {
  if (action === "status") return pgMediaStatus(accountId);
  if (action === "download_link") return pgDownloadLink(accountId, data.fileId);
  // Settings > Media Storage Usage: every stored file of the sub-account (server/src/files/usage.js) + the plan limit.
  if (action === "usage") {
    return Promise.all([pgStorageUsage(accountId), pgMediaStatus(accountId).catch(() => null)])
      .then(([usage, status]) => ({ ...usage, limitBytes: usage?.limitBytes ?? status?.limitBytes ?? null }));
  }
  // stock_search / stock_import / import_url / ai_generate / used_in / drive_* / canva_*: the server keeps every key
  return call("mediaLibrary", { accountId, action, ...data });
};

/** Integrations + the plan's storage limit: { limitBytes, stock, ai, drive, canva } each { configured, missing, connected? }. */
export const mediaStatus = (accountId) => mediaCall(accountId, "status");
export const searchStock = (accountId, { query, page = 1, orientation = "" } = {}) => mediaCall(accountId, "stock_search", { query, page, perPage: 30, orientation });
export const importStock = (accountId, ids, folder) => mediaCall(accountId, "stock_import", { ids, folder });
export const importFromUrl = (accountId, url, folder, name = "") => mediaCall(accountId, "import_url", { url, folder, name: name || undefined });
export const generateAiImage = (accountId, prompt, shape, folder) => mediaCall(accountId, "ai_generate", { prompt, shape, folder });
export const fileDownloadLink = (accountId, fileId) => mediaCall(accountId, "download_link", { fileId });
export const whereUsed = (accountId, fileId) => mediaCall(accountId, "used_in", { fileId });
export const driveToken = (accountId) => mediaCall(accountId, "drive_token");
export const importFromDrive = (accountId, fileIds, folder) => mediaCall(accountId, "drive_import", { fileIds, folder });
export const listCanvaDesigns = (accountId, { query = "", continuation = "" } = {}) => mediaCall(accountId, "canva_designs", { query, continuation });
export const importFromCanva = (accountId, designIds, format, folder) => mediaCall(accountId, "canva_import", { designIds, format, folder });
export const disconnectSource = (accountId, provider) => mediaCall(accountId, `${provider}_disconnect`);
/** Platform Settings > Media Storage apps (platform admin): "platform_apps" | "platform_apps_save". No sub-account. */
export const mediaPlatformApps = (action, data = {}) => call("mediaLibrary", { action, ...data });
/** "Download as zip": the VPS streams the chosen files (server/src/files/mediaZip.js) -> { url, file_name, size_bytes, files, missing }. */
export const zipMedia = (accountId, { fileIds = [], folderIds = [] }) => call("mediaZip", { accountId, fileIds, folderIds });

/** Replace: the new file is copied over the original on the server, keeping its link (emails, pages, funnels). */
export async function replaceMediaFile({ accountId, target, file, onProgress }) {
  const check = validateUpload(file);
  if (!check.ok) throw new Error(check.error);
  const { posterBlob: _p, ...dims } = await readMediaInfo(file, { poster: false });
  return pgReplaceMediaFile({ accountId, target, file, contentType: check.contentType, dims, onProgress });
}

/** Opens a download in the background (an attachment link), without leaving the page. */
export function startDownload(url, fileName = "") {
  const a = document.createElement("a");
  a.href = url;
  a.rel = "noopener";
  if (fileName) a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
