/**
 * Uploads a file to the VPS file store (server/src/files/routes.js; Firebase Storage is no longer used) and returns
 * { path, url }. Images and attachments are stored as files, never as base64 text inside records.
 *
 * Paths (the area decides who may read the file):
 *   accounts/{accountId}/branding/...            sub-account logo (public link)
 *   accounts/{accountId}/staff/...               staff photos (public link)
 *   accounts/{accountId}/sites/[folder/]...      site images (public link)
 *   accounts/{accountId}/conversations/...       message and snippet attachments (team only)
 *   accounts/{accountId}/documents/...           documents (team only)
 *   users/{uid}/...                              your own profile photo (public link)
 * The server picks the final object name; `path` in the answer is where it is.
 */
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

/** -> { path, url } of the stored file (the path the server chose). */
export async function uploadFile(path, file, { contentType } = {}) {
  const type = contentType || file.type || "application/octet-stream";
  const { pgUploadFile, pgUploadOwnFile, ensureFilesSession } = await import("@/lib/marketingApi");
  if (String(path || "").startsWith("users/")) {
    const up = await pgUploadOwnFile(file, { name: file.name || String(path).split("/").pop(), contentType: type });
    return { path: up.path, url: up.url };
  }
  const target = vpsUploadTarget(path, () => true);
  if (!target) throw new Error("This file can't be stored here.");
  const up = await pgUploadFile(target.accountId, target.area, file, undefined, { name: file.name || target.name, contentType: type });
  ensureFilesSession().catch(() => {}); // private areas (conversations, documents) show in <img> with the cookie
  return { path: up.path, url: up.url };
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
