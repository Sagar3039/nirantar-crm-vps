/**
 * Uploads a file to Firebase Storage (a sub-account on the VPS: the VPS file store) and returns { path, url }. Images and attachments are stored as files, never
 * as base64 text inside Firestore documents: base64 bloats documents toward the 1 MB limit, slows every read of the
 * record, and most email clients refuse data: URLs.
 *
 * Paths must match storage.rules:
 *   accounts/{accountId}/branding/...            sub-account logo (public read)
 *   accounts/{accountId}/staff/...               staff photos (public read)
 *   accounts/{accountId}/conversations/...       message and snippet attachments (team read)
 *   users/{uid}/...                              your own profile photo (public read)
 */
import { getStorageInstance } from "@/lib/firebase";
import { vpsUploadTarget } from "@/lib/storageUsageModel";

export { vpsUploadTarget };

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** A file name that is safe inside a Storage path. */
export function safeFileName(name, fallback = "file") {
  const cleaned = String(name || "").replace(/[^\w.-]+/g, "_").replace(/^_+/, "").slice(-120);
  return cleaned || fallback;
}

/** The extension for an image MIME type (png, jpg, webp, gif, svg). */
export function imageExtension(contentType, fallback = "png") {
  const m = /^image\/(png|jpe?g|webp|gif|svg\+xml)$/i.exec(String(contentType || ""));
  if (!m) return fallback;
  const t = m[1].toLowerCase();
  return t === "jpeg" ? "jpg" : t === "svg+xml" ? "svg" : t;
}

/** -> { path, url }. A sub-account on the VPS stores the file there; `path` is then the path the server chose. */
export async function uploadFile(path, file, { contentType, cacheControl = "public, max-age=31536000" } = {}) {
  const { accountOnVps } = await import("@/lib/vpsRecords");
  const target = vpsUploadTarget(path, accountOnVps);
  if (target) {
    const { pgUploadFile, ensureFilesSession } = await import("@/lib/marketingApi");
    const up = await pgUploadFile(target.accountId, target.area, file, undefined, { name: file.name || target.name, contentType: contentType || file.type || "application/octet-stream" });
    ensureFilesSession().catch(() => {}); // private areas (conversations, documents) show in <img> with the cookie
    return { path: up.path, url: up.url };
  }
  const [{ ref, uploadBytes, getDownloadURL }, storage] = await Promise.all([import("firebase/storage"), getStorageInstance()]);
  const storageRef = ref(storage, path);
  await uploadBytes(storageRef, file, { contentType: contentType || file.type || "application/octet-stream", cacheControl });
  const url = await getDownloadURL(storageRef);
  return { path, url };
}

/** Crops a picked photo to a centred square and scales it down to a small JPEG (avatars). */
export function resizeImageToBlob(file, { size = 256, quality = 0.85 } = {}) {
  return new Promise((resolve, reject) => {
    const src = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.width, img.height);
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      canvas.getContext("2d").drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
      URL.revokeObjectURL(src);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not process that image."))), "image/jpeg", quality);
    };
    img.onerror = () => { URL.revokeObjectURL(src); reject(new Error("That file isn't an image we can read.")); };
    img.src = src;
  });
}

/** True for a value saved by older builds as base64 text instead of a file URL. */
export const isDataUrl = (v) => typeof v === "string" && v.startsWith("data:");
