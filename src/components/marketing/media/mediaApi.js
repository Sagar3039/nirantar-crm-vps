/**
 * Media Storage data layer (shared by the Media Storage page and <MediaPicker>).
 *
 *   Storage object : accounts/{accountId}/media/{folderId|root}/{timestamp}_{safeName}
 *   Firestore doc  : MediaFile  { sub_account_id, agency_id, name, folder, storage_path, url, content_type, size,
 *                                 width?, height?, duration?, uploaded_by, created_at }
 *   Folders        : MediaFolder { sub_account_id, agency_id, name, created_at }
 *
 * Rename and move only change the MediaFile doc (display name / folder). The Storage object stays where it was
 * uploaded, so its download URL never changes and every email, page or funnel that already uses it keeps working.
 */
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { auth, db, getStorageInstance } from "@/lib/firebase";

export const MAX_FILE_BYTES = 50 * 1024 * 1024; // keep in sync with the storage.rules proposal
export const ROOT_FOLDER = "root";

const agencyCache = new Map();
async function agencyIdFor(accountId) {
  if (agencyCache.has(accountId)) return agencyCache.get(accountId);
  const snap = await getDoc(doc(db, "SubAccount", accountId));
  const agencyId = snap.exists() ? snap.data().agency_id || null : null;
  agencyCache.set(accountId, agencyId);
  return agencyId;
}

export function kindOf(contentType = "") {
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("audio/")) return "audio";
  return "document";
}

export function matchesAccept(file, accept = "any") {
  if (!accept || accept === "any") return true;
  return kindOf(file.content_type || "") === accept;
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function safeName(name) {
  const cleaned = String(name || "file").normalize("NFKD").replace(/[^\w.-]+/g, "_").replace(/_+/g, "_").slice(-120);
  return cleaned || "file";
}

/** Older docs used size_bytes; new ones use size. */
export const sizeOf = (f) => Number(f.size ?? f.size_bytes) || 0;

export async function listMediaFiles(accountId) {
  const snap = await getDocs(query(collection(db, "MediaFile"), where("sub_account_id", "==", accountId)));
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
}

export async function listMediaFolders(accountId) {
  const snap = await getDocs(query(collection(db, "MediaFolder"), where("sub_account_id", "==", accountId)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

export async function createMediaFolder(accountId, name) {
  const clean = String(name || "").trim().slice(0, 80);
  if (!clean) throw new Error("Enter a folder name.");
  const data = { sub_account_id: accountId, agency_id: await agencyIdFor(accountId), name: clean, created_at: new Date().toISOString() };
  const ref = await addDoc(collection(db, "MediaFolder"), data);
  return { id: ref.id, ...data };
}

export async function renameMediaFolder(folderId, name) {
  const clean = String(name || "").trim().slice(0, 80);
  if (!clean) throw new Error("Enter a folder name.");
  await updateDoc(doc(db, "MediaFolder", folderId), { name: clean });
}

/** Reads width/height (images) or width/height/duration (videos) in the browser before upload. Never throws. */
function readDimensions(file) {
  const kind = kindOf(file.type);
  if (kind !== "image" && kind !== "video") return Promise.resolve({});
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const done = (v) => { URL.revokeObjectURL(url); resolve(v); };
    const timer = setTimeout(() => done({}), 5000);
    if (kind === "image") {
      const img = new Image();
      img.onload = () => { clearTimeout(timer); done({ width: img.naturalWidth, height: img.naturalHeight }); };
      img.onerror = () => { clearTimeout(timer); done({}); };
      img.src = url;
    } else {
      const v = document.createElement("video");
      v.preload = "metadata";
      v.onloadedmetadata = () => { clearTimeout(timer); done({ width: v.videoWidth, height: v.videoHeight, duration: Math.round(v.duration || 0) }); };
      v.onerror = () => { clearTimeout(timer); done({}); };
      v.src = url;
    }
  });
}

/**
 * Upload one browser File to Storage and record it as a MediaFile.
 * onProgress(0..100). Resolves with the created MediaFile ({ id, url, name, content_type, size, ... }).
 */
export async function uploadMediaFile({ accountId, file, folder = ROOT_FOLDER, onProgress }) {
  if (!accountId) throw new Error("No sub-account selected.");
  if (!file) throw new Error("No file selected.");
  if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is ${formatBytes(file.size)}. Files can be at most ${formatBytes(MAX_FILE_BYTES)}.`);
  if (file.size === 0) throw new Error(`${file.name} is empty.`);

  const folderKey = folder || ROOT_FOLDER;
  const storagePath = `accounts/${accountId}/media/${folderKey}/${Date.now()}_${safeName(file.name)}`;
  const contentType = file.type || "application/octet-stream";
  const [{ ref, uploadBytesResumable, getDownloadURL }, storage, dims, agencyId] = await Promise.all([
    import("firebase/storage"),
    getStorageInstance(),
    readDimensions(file),
    agencyIdFor(accountId),
  ]);
  const storageRef = ref(storage, storagePath);
  await new Promise((resolve, reject) => {
    const task = uploadBytesResumable(storageRef, file, { contentType });
    task.on(
      "state_changed",
      (s) => onProgress?.(s.totalBytes ? Math.round((s.bytesTransferred / s.totalBytes) * 100) : 0),
      (err) => reject(new Error(err?.code === "storage/unauthorized" ? "You don't have permission to upload to this account's media storage." : err?.message || "Upload failed.")),
      resolve
    );
  });
  const url = await getDownloadURL(storageRef);
  const data = {
    sub_account_id: accountId,
    agency_id: agencyId,
    name: String(file.name || "file").slice(0, 200),
    folder: folderKey,
    storage_path: storagePath,
    url,
    content_type: contentType,
    size: file.size,
    ...dims,
    uploaded_by: auth.currentUser?.uid || null,
    created_at: new Date().toISOString(),
  };
  try {
    const docRef = await addDoc(collection(db, "MediaFile"), data);
    onProgress?.(100);
    return { id: docRef.id, ...data };
  } catch (err) {
    // Don't leave an orphaned object behind if the record could not be saved.
    const { deleteObject } = await import("firebase/storage");
    await deleteObject(storageRef).catch(() => null);
    throw err;
  }
}

export async function renameMediaFile(fileId, name) {
  const clean = String(name || "").trim().slice(0, 200);
  if (!clean) throw new Error("Enter a file name.");
  await updateDoc(doc(db, "MediaFile", fileId), { name: clean, updated_at: new Date().toISOString() });
}

export async function moveMediaFile(fileId, folder) {
  await updateDoc(doc(db, "MediaFile", fileId), { folder: folder || ROOT_FOLDER, updated_at: new Date().toISOString() });
}

/** Deletes the Storage object (if any) and then the MediaFile doc. A missing object is not an error. */
export async function deleteMediaFile(file) {
  if (file.storage_path) {
    const [{ ref, deleteObject }, storage] = await Promise.all([import("firebase/storage"), getStorageInstance()]);
    try {
      await deleteObject(ref(storage, file.storage_path));
    } catch (err) {
      if (err?.code !== "storage/object-not-found") throw err;
    }
  }
  await deleteDoc(doc(db, "MediaFile", file.id));
}

export async function deleteMediaFolder(folder, filesInFolder = []) {
  for (const f of filesInFolder) await deleteMediaFile(f);
  await deleteDoc(doc(db, "MediaFolder", folder.id));
}
