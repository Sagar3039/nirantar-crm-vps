/**
 * Media Storage data layer (shared by the Media Storage page and <MediaPicker>). Pure rules live in mediaModel.js.
 *
 *   Storage object : accounts/{accountId}/media/{folderId|root}/{timestamp}_{safeName}
 *                    video still frames in media/_posters/, a replacement waiting for the server in media/_replace/
 *   Firestore doc  : MediaFile   (see mediaModel.js)          Folders: MediaFolder { name, parent }
 *   Server         : mediaLibrary / mediaZip callables (functions/src/media): stock images, link import, Google Drive,
 *                    Canva, AI images, replace (same link), download links and zips, "used in".
 *
 * Rename and move only change the MediaFile doc (display name / folder). The Storage object stays where it was
 * uploaded, so its download URL never changes and every email, page or funnel that already uses it keeps working.
 */
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { auth, db, functions, getStorageInstance } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import {
  usesPgMarketing, pgOwnerOf, pgMediaLibrary, pgMediaStatus, pgCreateFolder, pgUpdateFolder, pgDeleteFolder, pgUpdateFile, pgDeleteFile, pgDownloadLink,
  pgUploadMediaFile, pgReplaceMediaFile, pgStorageUsage,
} from "@/lib/marketingApi";
import {
  ROOT_FOLDER, SIZE_LIMITS, cleanName, contentTypeOf, fileType, formatBytes, matchesAccept as modelMatchesAccept, sizeOf,
  validateUpload, sameName, childFolders, folderOf,
} from "./mediaModel";

export { ROOT_FOLDER, formatBytes, sizeOf };
export const MAX_FILE_BYTES = SIZE_LIMITS.video;

const agencyCache = new Map();
async function agencyIdFor(accountId) {
  if (agencyCache.has(accountId)) return agencyCache.get(accountId);
  const snap = await getDoc(doc(db, "SubAccount", accountId));
  const agencyId = snap.exists() ? snap.data().agency_id || null : null;
  agencyCache.set(accountId, agencyId);
  return agencyId;
}

/** Older code paths: "image" | "video" | "audio" | "document". */
export function kindOf(contentType = "") {
  const t = fileType({ content_type: contentType });
  return t === "gif" ? "image" : t === "other" ? "document" : t;
}

export const matchesAccept = (file, accept = "any") => modelMatchesAccept(file, accept);

function safeName(name) {
  const cleaned = String(name || "file").normalize("NFKD").replace(/[^\w.-]+/g, "_").replace(/_+/g, "_").slice(-120);
  return cleaned || "file";
}

const nowIso = () => new Date().toISOString();
const me = () => ({ uid: auth.currentUser?.uid || null, name: auth.currentUser?.displayName || auth.currentUser?.email || null });

// --------------------------------------------------------------------------------------------- reads --

// Sub-accounts on the VPS (VITE_MARKETING_BACKEND=postgres, src/lib/marketingApi.js): rows and files live there; ids
// read from it are remembered (pgOwnerOf), so the by-id helpers below know where to send a change.
const onPg = (id, doc = null) => doc?.backend === "postgres" || Boolean(pgOwnerOf(id));
const notOnVps = () => { throw new Error("This Media Storage option isn't available on the new server yet."); };

export async function listMediaFiles(accountId) {
  if (usesPgMarketing(accountId)) return (await pgMediaLibrary(accountId)).files;
  const snap = await getDocs(query(collection(db, "MediaFile"), where("sub_account_id", "==", accountId)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function listMediaFolders(accountId) {
  if (usesPgMarketing(accountId)) return (await pgMediaLibrary(accountId)).folders;
  const snap = await getDocs(query(collection(db, "MediaFolder"), where("sub_account_id", "==", accountId)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

// ------------------------------------------------------------------------------------------- folders --

/** Creates a folder inside `parent`. `siblings` (the folders already there) must not have the same name. */
export async function createMediaFolder(accountId, name, parent = ROOT_FOLDER, allFolders = []) {
  const clean = cleanName(name, 80, "");
  if (!clean) throw new Error("Enter a folder name.");
  if (childFolders(allFolders, parent).some((f) => sameName(f.name, clean))) throw new Error(`There is already a folder called "${clean}" here.`);
  if (usesPgMarketing(accountId)) return pgCreateFolder(accountId, clean, parent || ROOT_FOLDER);
  const stamp = nowIso();
  const data = { sub_account_id: accountId, agency_id: await agencyIdFor(accountId), name: clean, parent: parent || ROOT_FOLDER, created_by: me().uid, created_at: stamp, updated_at: stamp };
  const ref = await addDoc(collection(db, "MediaFolder"), data);
  return { id: ref.id, ...data };
}

export async function renameMediaFolder(folderId, name, allFolders = []) {
  const clean = cleanName(name, 80, "");
  if (!clean) throw new Error("Enter a folder name.");
  const self = allFolders.find((f) => f.id === folderId);
  if (self && childFolders(allFolders, self.parent || ROOT_FOLDER).some((f) => f.id !== folderId && sameName(f.name, clean))) {
    throw new Error(`There is already a folder called "${clean}" here.`);
  }
  if (onPg(folderId)) return (await pgUpdateFolder(folderId, { name: clean })).name;
  await updateDoc(doc(db, "MediaFolder", folderId), { name: clean, updated_at: nowIso() });
  return clean;
}

export async function moveMediaFolder(folderId, parent, name = null) {
  if (onPg(folderId)) { await pgUpdateFolder(folderId, { parent: parent || ROOT_FOLDER, ...(name ? { name } : {}) }); return; }
  await updateDoc(doc(db, "MediaFolder", folderId), { parent: parent || ROOT_FOLDER, ...(name ? { name } : {}), updated_at: nowIso() });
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
  if (onPg(fileId, self)) return (await pgUpdateFile(fileId, { name: clean })).name;
  await updateDoc(doc(db, "MediaFile", fileId), { name: clean, updated_at: nowIso() });
  return clean;
}

export async function moveMediaFile(fileId, folder, name = null) {
  if (onPg(fileId)) { await pgUpdateFile(fileId, { folder: folder || ROOT_FOLDER, ...(name ? { name } : {}) }); return; }
  await updateDoc(doc(db, "MediaFile", fileId), { folder: folder || ROOT_FOLDER, ...(name ? { name } : {}), updated_at: nowIso() });
}

export async function setMediaTags(fileId, tags) {
  const clean = [...new Set((tags || []).map((t) => cleanName(t, 40, "").toLowerCase()).filter(Boolean))].slice(0, 20);
  if (onPg(fileId)) return (await pgUpdateFile(fileId, { tags: clean })).tags;
  await updateDoc(doc(db, "MediaFile", fileId), { tags: clean, updated_at: nowIso() });
  return clean;
}

async function deleteObjectIfAny(path) {
  if (!path) return;
  const [{ ref, deleteObject }, storage] = await Promise.all([import("firebase/storage"), getStorageInstance()]);
  try {
    await deleteObject(ref(storage, path));
  } catch (err) {
    if (err?.code !== "storage/object-not-found") throw err;
  }
}

/** Deletes the Storage object (and its video still), then the MediaFile doc. A missing object is not an error. */
export async function deleteMediaFile(file) {
  if (onPg(file.id, file)) { await pgDeleteFile(file); return; }
  await deleteObjectIfAny(file.storage_path);
  await deleteObjectIfAny(file.poster_path).catch(() => null);
  await deleteDoc(doc(db, "MediaFile", file.id));
}

export async function deleteMediaFolderDoc(folderId) {
  if (onPg(folderId)) { await pgDeleteFolder(folderId); return; }
  await deleteDoc(doc(db, "MediaFolder", folderId));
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

function putObject(path, blob, contentType, onProgress) {
  return Promise.all([import("firebase/storage"), getStorageInstance()]).then(([{ ref, uploadBytesResumable, getDownloadURL }, storage]) => {
    const storageRef = ref(storage, path);
    return new Promise((resolve, reject) => {
      const task = uploadBytesResumable(storageRef, blob, { contentType });
      task.on(
        "state_changed",
        (s) => onProgress?.(s.totalBytes ? Math.round((s.bytesTransferred / s.totalBytes) * 100) : 0),
        (err) => reject(new Error(err?.code === "storage/unauthorized" ? "You don't have permission to upload this file to Media Storage (or it is too large or of a type that isn't allowed)." : err?.message || "Upload failed.")),
        resolve
      );
    }).then(() => getDownloadURL(storageRef));
  });
}

async function uploadPoster(accountId, blob, baseName) {
  if (!blob) return {};
  try {
    const path = `accounts/${accountId}/media/_posters/${Date.now()}_${safeName(baseName)}.jpg`;
    const url = await putObject(path, blob, "image/jpeg");
    return { poster_path: path, poster_url: url };
  } catch {
    return {}; // a missing still frame never fails the upload
  }
}

/**
 * Upload one browser File to Storage and record it as a MediaFile.
 *   name: the display name (already made unique by the caller); onProgress(0..100).
 * Resolves with the created MediaFile ({ id, url, name, content_type, size, ... }).
 */
export async function uploadMediaFile({ accountId, file, folder = ROOT_FOLDER, name = null, onProgress, source = "upload" }) {
  if (!accountId) throw new Error("No sub-account selected.");
  if (!file) throw new Error("No file selected.");
  const check = validateUpload(file);
  if (!check.ok) throw new Error(check.error);
  const display = cleanName(name || file.name);
  const folderKey = folder || ROOT_FOLDER;
  if (usesPgMarketing(accountId)) {
    const { posterBlob, ...dims } = await readMediaInfo(file);
    const created = await pgUploadMediaFile({ accountId, file, folder: folderKey, name: display, contentType: check.contentType, dims, posterBlob: check.type === "video" ? posterBlob : null, onProgress, source });
    onProgress?.(100);
    return created;
  }
  const storagePath = `accounts/${accountId}/media/${folderKey}/${Date.now()}_${safeName(display)}`;
  const [info, agencyId] = await Promise.all([readMediaInfo(file), agencyIdFor(accountId)]);
  const url = await putObject(storagePath, file, check.contentType, onProgress);
  const { posterBlob, ...dims } = info;
  const poster = check.type === "video" ? await uploadPoster(accountId, posterBlob, display) : {};
  const who = me();
  const stamp = nowIso();
  const data = {
    sub_account_id: accountId,
    agency_id: agencyId,
    name: display,
    folder: folderKey,
    storage_path: storagePath,
    url,
    content_type: check.contentType,
    size: file.size,
    ...dims,
    ...poster,
    tags: [],
    source,
    uploaded_by: who.uid,
    uploaded_by_name: who.name,
    created_at: stamp,
    updated_at: stamp,
  };
  try {
    const docRef = await addDoc(collection(db, "MediaFile"), data);
    onProgress?.(100);
    return { id: docRef.id, ...data };
  } catch (err) {
    // Don't leave orphaned objects behind if the record could not be saved.
    await deleteObjectIfAny(storagePath).catch(() => null);
    await deleteObjectIfAny(poster.poster_path).catch(() => null);
    throw err;
  }
}

// ------------------------------------------------------------------------------------------- server --

const call = async (name, data) => (await httpsCallable(functions, name)(data)).data;
export const mediaCall = (accountId, action, data = {}) => {
  if (accountId && usesPgMarketing(accountId)) {
    if (action === "status") return pgMediaStatus(accountId);
    if (action === "download_link") return pgDownloadLink(accountId, data.fileId);
    // Settings > Media Storage Usage: every stored file of the sub-account (server/src/files/usage.js) + the plan limit.
    if (action === "usage") {
      return Promise.all([pgStorageUsage(accountId), pgMediaStatus(accountId).catch(() => null)])
        .then(([usage, status]) => ({ ...usage, limitBytes: usage?.limitBytes ?? status?.limitBytes ?? null }));
    }
    return Promise.reject(new Error("This Media Storage option isn't available on the new server yet."));
  }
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
export const zipMedia = (accountId, { fileIds = [], folderIds = [] }) => (usesPgMarketing(accountId) ? Promise.resolve().then(notOnVps) : call("mediaZip", { accountId, fileIds, folderIds }));

/**
 * Replace: the new file is uploaded to media/_replace/, then the server copies it over the original object, keeping
 * the original's download token, so every email, page and funnel that uses the file shows the new one.
 */
export async function replaceMediaFile({ accountId, target, file, onProgress }) {
  const check = validateUpload(file);
  if (!check.ok) throw new Error(check.error);
  if (usesPgMarketing(accountId)) {
    const { posterBlob: _p, ...dims } = await readMediaInfo(file, { poster: false });
    return pgReplaceMediaFile({ accountId, target, file, contentType: check.contentType, dims, onProgress });
  }
  const tempPath = `accounts/${accountId}/media/_replace/${Date.now()}_${safeName(file.name)}`;
  const info = await readMediaInfo(file);
  await putObject(tempPath, file, check.contentType, onProgress);
  const { posterBlob, ...dims } = info;
  const poster = check.type === "video" ? await uploadPoster(accountId, posterBlob, target.name) : {};
  try {
    const res = await mediaCall(accountId, "replace", { fileId: target.id, tempPath, name: file.name, ...dims, posterPath: poster.poster_path, posterUrl: poster.poster_url });
    return res.file;
  } catch (err) {
    await deleteObjectIfAny(tempPath).catch(() => null);
    await deleteObjectIfAny(poster.poster_path).catch(() => null);
    throw err;
  }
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
