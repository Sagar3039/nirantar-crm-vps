/**
 * Media Storage model: pure functions shared by the Media Storage page, the <MediaPicker> and tests/media-library.test.js
 * (which imports this file directly, so: no Firebase, no React, no "@/" imports).
 *
 *   MediaFile   { sub_account_id, agency_id, name, folder, storage_path, url, content_type, size, width?, height?,
 *                 duration?, poster_url?, poster_path?, tags?, source?, attribution?, uploaded_by, uploaded_by_name?,
 *                 created_at, updated_at? }
 *   MediaFolder { sub_account_id, agency_id, name, parent ("root" or a MediaFolder id), created_at, updated_at? }
 *
 * The library is a tree: folders point at their parent, files at their folder. "root" is the top ("Folders" in the
 * breadcrumb). A file or folder whose parent no longer exists is shown at the top rather than lost.
 */

export const ROOT_FOLDER = "root";
const MB = 1024 * 1024;

/** Per-type upload limits. Keep in sync with storage.rules (match /accounts/{accountId}/media/...). */
export const SIZE_LIMITS = Object.freeze({ image: 50 * MB, gif: 50 * MB, video: 500 * MB, audio: 100 * MB, document: 50 * MB, other: 50 * MB });
/** Files the server fetches (link import, Google Drive, Canva, stock): kept in memory once, so smaller. */
export const SERVER_IMPORT_MAX_BYTES = 100 * MB;

/** Non-media types storage.rules accepts (images, videos and audio of every kind are accepted too). */
export const DOCUMENT_TYPES = Object.freeze([
  "application/pdf", "text/plain", "text/csv", "text/markdown", "application/rtf",
  "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text", "application/vnd.oasis.opendocument.spreadsheet", "application/vnd.oasis.opendocument.presentation",
]);
export const OTHER_TYPES = Object.freeze(["application/zip", "application/x-zip-compressed"]);

const EXT_TYPES = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  avif: "image/avif", heic: "image/heic", bmp: "image/bmp", ico: "image/x-icon",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", m4v: "video/x-m4v", avi: "video/x-msvideo", mkv: "video/x-matroska",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", aac: "audio/aac", flac: "audio/flac",
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv", md: "text/markdown", rtf: "application/rtf",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet", odp: "application/vnd.oasis.opendocument.presentation",
  zip: "application/zip",
};

export const TYPE_FILTERS = Object.freeze([
  { key: "all", label: "All" }, // i18n-ignore: English fallback; shown through marketing:media
  { key: "image", label: "Images" }, // i18n-ignore: English fallback; shown through marketing:media
  { key: "video", label: "Videos" }, // i18n-ignore: English fallback; shown through marketing:media
  { key: "audio", label: "Audio" }, // i18n-ignore: English fallback; shown through marketing:media
  { key: "document", label: "Documents" }, // i18n-ignore: English fallback; shown through marketing:media
  { key: "gif", label: "GIFs" }, // i18n-ignore: English fallback; shown through marketing:media
  { key: "other", label: "Others" }, // i18n-ignore: English fallback; shown through marketing:media
]);

export const TYPE_LABEL = Object.freeze({ image: "Image", gif: "GIF", video: "Video", audio: "Audio", document: "Document", other: "File" }); // i18n-ignore: English fallback; shown through marketing:media.typeLabels

export const SORT_OPTIONS = Object.freeze([
  { key: "modified_desc", label: "Modified: Newest First" }, // i18n-ignore: English fallback; shown through marketing:media
  { key: "modified_asc", label: "Modified: Oldest First" }, // i18n-ignore: English fallback; shown through marketing:media
  { key: "created_desc", label: "Created: Newest First" }, // i18n-ignore: English fallback; shown through marketing:media
  { key: "created_asc", label: "Created: Oldest First" }, // i18n-ignore: English fallback; shown through marketing:media
  { key: "name_asc", label: "Name: A to Z" }, // i18n-ignore: English fallback; shown through marketing:media
  { key: "name_desc", label: "Name: Z to A" }, // i18n-ignore: English fallback; shown through marketing:media
  { key: "size_desc", label: "Size: Largest First" }, // i18n-ignore: English fallback; shown through marketing:media
  { key: "size_asc", label: "Size: Smallest First" }, // i18n-ignore: English fallback; shown through marketing:media
]);
export const DEFAULT_SORT = "modified_desc";

// ------------------------------------------------------------------------------------------------- types --

export function extOf(name) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || ""));
  return m ? m[1].toLowerCase() : "";
}

/** Content type from the file name, for files the browser reports without one. */
export function guessContentType(name) {
  return EXT_TYPES[extOf(name)] || "";
}

/** The content type an upload is stored with: the browser's, else from the extension, else a generic binary. */
export function contentTypeOf(file) {
  const t = String(file?.type || file?.content_type || "").toLowerCase().split(";")[0].trim();
  if (t && t !== "application/octet-stream") return t;
  return guessContentType(file?.name) || t || "application/octet-stream";
}

export function isAllowedContentType(ct) {
  const t = String(ct || "").toLowerCase();
  return /^(image|video|audio)\//.test(t) || DOCUMENT_TYPES.includes(t) || OTHER_TYPES.includes(t);
}

/** "image" | "gif" | "video" | "audio" | "document" | "other" (the type filter's buckets). */
export function fileType(file) {
  const ct = String(file?.content_type ?? file?.type ?? "").toLowerCase();
  if (ct === "image/gif") return "gif";
  if (ct.startsWith("image/")) return "image";
  if (ct.startsWith("video/")) return "video";
  if (ct.startsWith("audio/")) return "audio";
  if (DOCUMENT_TYPES.includes(ct) || ct.startsWith("text/")) return "document";
  return "other";
}

export function matchesType(file, filter = "all") {
  return !filter || filter === "all" || fileType(file) === filter;
}

/** Picker modes: "image" takes GIFs too; "document" takes everything that is not a picture, video or sound. */
export function matchesAccept(file, accept = "any") {
  if (!accept || accept === "any") return true;
  const t = fileType(file);
  if (accept === "image") return t === "image" || t === "gif";
  if (accept === "document") return t === "document" || t === "other";
  return t === accept;
}

export const sizeOf = (f) => Number(f?.size ?? f?.size_bytes) || 0;
const timeOf = (v) => {
  const t = Date.parse(v || "");
  return Number.isFinite(t) ? t : 0;
};
export const createdAt = (f) => timeOf(f?.created_at);
export const modifiedAt = (f) => timeOf(f?.updated_at) || timeOf(f?.created_at);

// --------------------------------------------------------------------------------------------- formatting --

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < MB) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * MB) return `${(n / MB).toFixed(1)} MB`;
  return `${(n / (1024 * MB)).toFixed(2)} GB`;
}

export function formatDimensions(f) {
  const w = Number(f?.width) || 0;
  const h = Number(f?.height) || 0;
  return w && h ? `${w} × ${h}` : "";
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (!s) return "";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

export function typeLabel(file) {
  return TYPE_LABEL[fileType(file)] || "File";
}

/** "Photo by Jane on Pexels" for stock imports, else "". */
export function attributionText(a) {
  if (!a || !a.provider) return "";
  const who = a.author ? `by ${a.author} ` : "";
  return `Photo ${who}on ${a.provider === "pexels" ? "Pexels" : a.provider}`.replace(/\s+/g, " ").trim();
}

/** Storage bar: { unlimited, percent, tone: "ok" | "warn" | "full", label }. limitBytes null/<=0 = no limit. */
export function usageView(usedBytes, limitBytes) {
  const used = Math.max(0, Number(usedBytes) || 0);
  const limit = Number(limitBytes) || 0;
  if (!(limit > 0)) return { unlimited: true, percent: 0, tone: "ok", label: `${formatBytes(used)} used` };
  const percent = Math.min(100, Math.round((used / limit) * 1000) / 10);
  return { unlimited: false, percent, tone: percent >= 100 ? "full" : percent >= 85 ? "warn" : "ok", label: `${formatBytes(used)} of ${formatBytes(limit)} used` }; // i18n-ignore: English fallback; UsageMeter shows marketing:media.meter
}

// ------------------------------------------------------------------------------------------------- names --

/** A display name that is safe everywhere: no slashes or control characters, single spaces, at most `max` long. */
export function cleanName(name, max = 200, fallback = "file") {
  const s = String(name ?? "")
    .split("")
    .map((ch) => (ch === "\t" || ch === "\n" || ch === "\r" ? " " : ch))
    .filter((ch) => ch.charCodeAt(0) > 31 && ch.charCodeAt(0) !== 127)
    .join("")
    .replace(/[\\/]+/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return fallback;
  if (s.length <= max) return s;
  const { base, ext } = splitName(s);
  return ext && ext.length < 12 ? `${base.slice(0, max - ext.length)}${ext}` : s.slice(0, max);
}

export function splitName(name) {
  const s = String(name || "");
  const i = s.lastIndexOf(".");
  if (i <= 0 || i === s.length - 1 || s.length - i > 9) return { base: s, ext: "" };
  return { base: s.slice(0, i), ext: s.slice(i) };
}

/** `name`, or "name (1).ext", "name (2).ext", ... - the first that is not taken (case-insensitive). */
export function uniqueName(name, taken = []) {
  const set = new Set(Array.from(taken, (n) => String(n || "").toLowerCase()));
  const clean = cleanName(name);
  if (!set.has(clean.toLowerCase())) return clean;
  const { base, ext } = splitName(clean);
  const stem = base.replace(/\s\(\d+\)$/, "");
  for (let i = 1; i < 10000; i += 1) {
    const candidate = `${stem} (${i})${ext}`;
    if (!set.has(candidate.toLowerCase())) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

/** Unique names for several new items at once (unique against `taken` and among themselves), in order. */
export function assignUniqueNames(names, taken = []) {
  const used = Array.from(taken, (n) => String(n || ""));
  return names.map((n) => {
    const u = uniqueName(n, used);
    used.push(u);
    return u;
  });
}

export function sameName(a, b) {
  return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
}

// ------------------------------------------------------------------------------------------------- tree --

export function parentOf(folder) {
  const p = folder?.parent;
  return p && p !== folder.id ? p : ROOT_FOLDER;
}

/** The folder a file is shown in: its own, or the top when that folder is gone. */
export function folderOf(file, knownFolderIds = null) {
  const f = file?.folder || ROOT_FOLDER;
  if (f === ROOT_FOLDER || !knownFolderIds) return f;
  return knownFolderIds.has(f) ? f : ROOT_FOLDER;
}

function parentIn(folder, byId) {
  const p = parentOf(folder);
  return p === ROOT_FOLDER || byId.has(p) ? p : ROOT_FOLDER;
}

/** Folders from the top down to `folderId` (not including the top): [{ id, name }]. Survives cycles. */
export function folderPath(folders, folderId) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const path = [];
  const seen = new Set();
  let cur = folderId;
  while (cur && cur !== ROOT_FOLDER && byId.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    const f = byId.get(cur);
    path.unshift({ id: f.id, name: f.name });
    cur = parentIn(f, byId);
  }
  return path;
}

/** Breadcrumb trail: "Folders" (the top) then each folder down to `folderId`. */
export function breadcrumbs(folders, folderId, rootLabel = "Folders") {
  return [{ id: ROOT_FOLDER, name: rootLabel }, ...folderPath(folders, folderId)];
}

export function childFolders(folders, parentId = ROOT_FOLDER) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  return folders.filter((f) => parentIn(f, byId) === parentId);
}

/** `folderId` and every folder inside it, at any depth. */
export function descendantIds(folders, folderId) {
  const kids = new Map();
  for (const f of folders) {
    const p = parentOf(f);
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(f.id);
  }
  const out = new Set([folderId]);
  const queue = [folderId];
  while (queue.length) {
    const cur = queue.shift();
    for (const k of kids.get(cur) || []) {
      if (!out.has(k)) {
        out.add(k);
        queue.push(k);
      }
    }
  }
  return out;
}

/** A folder can't go into itself or into a folder inside it. */
export function canMoveFolderTo(folders, folderId, targetId) {
  if (!folderId) return false;
  const target = targetId || ROOT_FOLDER;
  return target === ROOT_FOLDER || !descendantIds(folders, folderId).has(target);
}

/** Depth-first list for "Move to" pickers: [{ id, name, depth }], the top first. `exclude` hides a folder and its insides. */
export function folderTree(folders, { exclude = null } = {}) {
  const hidden = exclude ? descendantIds(folders, exclude) : new Set();
  const out = [{ id: ROOT_FOLDER, name: "Folders (top level)", depth: 0 }];
  const byId = new Map(folders.map((f) => [f.id, f]));
  const kids = new Map();
  for (const f of folders) {
    const p = parentIn(f, byId);
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(f);
  }
  const seen = new Set();
  const walk = (parent, depth) => {
    const list = [...(kids.get(parent) || [])].sort((a, b) => collator.compare(a.name || "", b.name || ""));
    for (const f of list) {
      if (seen.has(f.id) || hidden.has(f.id)) continue;
      seen.add(f.id);
      out.push({ id: f.id, name: f.name, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(ROOT_FOLDER, 1);
  return out;
}

/** Map folderId -> { files, bytes } counting everything inside it at any depth. */
export function folderStats(folders, files) {
  const ids = new Set(folders.map((f) => f.id));
  const own = new Map();
  for (const f of files) {
    const k = folderOf(f, ids);
    const cur = own.get(k) || { files: 0, bytes: 0 };
    cur.files += 1;
    cur.bytes += sizeOf(f);
    own.set(k, cur);
  }
  const out = new Map();
  for (const folder of folders) {
    let filesCount = 0;
    let bytes = 0;
    for (const id of descendantIds(folders, folder.id)) {
      const s = own.get(id);
      if (s) {
        filesCount += s.files;
        bytes += s.bytes;
      }
    }
    out.set(folder.id, { files: filesCount, bytes, folders: descendantIds(folders, folder.id).size - 1 });
  }
  return out;
}

// ------------------------------------------------------------------------------------------ search / sort --

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const COMBINING_MARK = /\p{M}/u;

export function normalizeText(s) {
  return Array.from(String(s || "").normalize("NFKD")).filter((ch) => !COMBINING_MARK.test(ch)).join("").toLowerCase();
}

/** Every word of the query must appear in the name, a tag, or the stock photographer's name. */
export function matchesSearch(item, query) {
  const terms = normalizeText(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const tags = Array.isArray(item?.tags) ? item.tags : [];
  const hay = normalizeText([item?.name, ...tags, item?.attribution?.author].filter(Boolean).join(" "));
  return terms.every((t) => hay.includes(t));
}

export function parseSort(key) {
  const [field, dir] = String(key || DEFAULT_SORT).split("_");
  const okField = ["modified", "created", "name", "size"].includes(field) ? field : "modified";
  return { field: okField, dir: dir === "asc" ? "asc" : "desc" };
}

/** Sorted copy. Ties fall back to name A-Z, then id, so the order never jumps between renders. */
export function sortItems(items, sortKey = DEFAULT_SORT, { sizeOfItem = sizeOf } = {}) {
  const { field, dir } = parseSort(sortKey);
  const sign = dir === "asc" ? 1 : -1;
  const value = (x) => (field === "size" ? sizeOfItem(x) : field === "created" ? createdAt(x) : modifiedAt(x));
  return [...items].sort((a, b) => {
    const primary = field === "name" ? collator.compare(a?.name || "", b?.name || "") : value(a) - value(b);
    if (primary) return primary * sign;
    return collator.compare(a?.name || "", b?.name || "") || String(a?.id || "").localeCompare(String(b?.id || ""));
  });
}

/**
 * Files to show: with a search, matches from EVERY folder; without, the files of `folder`. Then the type filter, the
 * picker's accept mode and the sort.
 */
export function visibleFiles(files, { folder = ROOT_FOLDER, search = "", type = "all", accept = "any", sort = DEFAULT_SORT, folders = null } = {}) {
  const q = String(search || "").trim();
  const ids = folders ? new Set(folders.map((f) => f.id)) : null;
  const list = files.filter((f) => (q ? matchesSearch(f, q) : folderOf(f, ids) === folder) && matchesType(f, type) && matchesAccept(f, accept));
  return sortItems(list, sort);
}

/**
 * Folders to show: the children of `folder`, or (searching) every folder whose name matches. A type filter hides
 * folders only while searching (browsing still needs them to get around). Size sorting uses what is inside.
 */
export function visibleFolders(folders, { folder = ROOT_FOLDER, search = "", type = "all", sort = DEFAULT_SORT, stats = null } = {}) {
  const q = String(search || "").trim();
  if (q && type !== "all") return [];
  const list = q ? folders.filter((f) => matchesSearch(f, q)) : childFolders(folders, folder);
  return sortItems(list, sort, { sizeOfItem: (f) => stats?.get(f.id)?.bytes || 0 });
}

// ------------------------------------------------------------------------------------------------ upload --

/** { ok: true, contentType, type } or { ok: false, error } for one file about to be uploaded. */
export function validateUpload(file, { accept = "any", limits = SIZE_LIMITS } = {}) {
  const name = String(file?.name || "file");
  const size = Number(file?.size) || 0;
  const contentType = contentTypeOf(file);
  if (!size) return { ok: false, error: `${name} is empty.` };
  if (!isAllowedContentType(contentType)) {
    const ext = extOf(name);
    return { ok: false, error: `${name}: ${ext ? `.${ext} files` : "this file type"} can't be stored in Media Storage. Upload images, videos, audio, PDFs, Office documents, text or zip files.` };
  }
  const type = fileType({ content_type: contentType });
  if (!matchesAccept({ content_type: contentType }, accept)) return { ok: false, error: `${name} is not ${accept === "image" ? "an image" : `a ${accept} file`}.` };
  const max = limits[type] || limits.other;
  if (size > max) return { ok: false, error: `${name} is ${formatBytes(size)}. ${TYPE_LABEL[type]} files can be at most ${formatBytes(max)}.` };
  return { ok: true, contentType, type };
}

/** Would `addBytes` more fit? limitBytes null/<=0 = no limit. */
export function checkQuota(usedBytes, addBytes, limitBytes) {
  const limit = Number(limitBytes) || 0;
  if (!(limit > 0)) return { ok: true, remaining: Infinity };
  const remaining = Math.max(0, limit - (Number(usedBytes) || 0));
  return { ok: (Number(addBytes) || 0) <= remaining, remaining };
}

/** "Trip/Day 1/a.jpg" -> ["Trip", "Day 1"]: the folders a file of an uploaded folder sits in. */
export function folderChain(relativePath) {
  const parts = String(relativePath || "").split(/[\\/]+/).filter(Boolean);
  parts.pop();
  return parts.map((p) => cleanName(p, 80, "")).filter((p) => p && p !== "." && p !== "..");
}

/** Every folder path an uploaded folder needs, parents first: ["Trip", "Trip/Day 1", "Trip/Day 2"]. */
export function folderPlan(relativePaths) {
  const set = new Set();
  for (const rp of relativePaths) {
    const chain = folderChain(rp);
    for (let i = 0; i < chain.length; i += 1) set.add(chain.slice(0, i + 1).join("/"));
  }
  const depth = (p) => p.split("/").length;
  return [...set].sort((a, b) => depth(a) - depth(b) || collator.compare(a, b));
}

/**
 * Which folders of an uploaded folder already exist under `parentId` (same name, any case: the upload goes into them)
 * and which must be created. -> { existing: Map(path -> id), create: [{ path, name, parentPath }] }
 */
export function planFolderUpload(relativePaths, folders, parentId = ROOT_FOLDER) {
  const existing = new Map();
  const create = [];
  for (const path of folderPlan(relativePaths)) {
    const parts = path.split("/");
    const name = parts[parts.length - 1];
    const parentPath = parts.slice(0, -1).join("/");
    const parentFolderId = parentPath ? existing.get(parentPath) : parentId;
    if (parentFolderId) {
      const hit = childFolders(folders, parentFolderId).find((f) => sameName(f.name, name));
      if (hit) {
        existing.set(path, hit.id);
        continue;
      }
    }
    create.push({ path, name, parentPath });
  }
  return { existing, create };
}

// --------------------------------------------------------------------------------------- bulk actions --

export const selectionKey = (kind, id) => `${kind}:${id}`;
export function parseSelectionKey(key) {
  const i = String(key).indexOf(":");
  return { kind: key.slice(0, i), id: key.slice(i + 1) };
}

/** Shift-click: every key between the anchor and the clicked one (in display order) added to the selection. */
export function rangeSelect(orderedKeys, anchorKey, key, selected = new Set()) {
  const a = orderedKeys.indexOf(anchorKey);
  const b = orderedKeys.indexOf(key);
  const next = new Set(selected);
  if (a < 0 || b < 0) {
    next.add(key);
    return next;
  }
  for (let i = Math.min(a, b); i <= Math.max(a, b); i += 1) next.add(orderedKeys[i]);
  return next;
}

/**
 * Moving files and folders into `target`: what changes, with new names where the target already has that name.
 * -> { files: [{ id, name, renamed }], folders: [{ id, name, renamed }], skipped: [{ kind, id, reason }] }
 */
export function planMove({ fileIds = [], folderIds = [], target = ROOT_FOLDER, files = [], folders = [] }) {
  const out = { files: [], folders: [], skipped: [] };
  const ids = new Set(folders.map((f) => f.id));
  if (target !== ROOT_FOLDER && !ids.has(target)) {
    for (const id of fileIds) out.skipped.push({ kind: "file", id, reason: "The destination folder no longer exists." });
    for (const id of folderIds) out.skipped.push({ kind: "folder", id, reason: "The destination folder no longer exists." });
    return out;
  }
  const takenFolders = childFolders(folders, target).filter((f) => !folderIds.includes(f.id)).map((f) => f.name);
  for (const id of folderIds) {
    const f = folders.find((x) => x.id === id);
    if (!f) continue;
    if (!canMoveFolderTo(folders, id, target)) {
      out.skipped.push({ kind: "folder", id, reason: `"${f.name}" can't go inside itself.` });
      continue;
    }
    if (parentOf(f) === target) {
      out.skipped.push({ kind: "folder", id, reason: `"${f.name}" is already there.` });
      takenFolders.push(f.name);
      continue;
    }
    const name = uniqueName(f.name, takenFolders);
    takenFolders.push(name);
    out.folders.push({ id, name, renamed: name !== f.name });
  }
  const takenFiles = files.filter((f) => folderOf(f, ids) === target && !fileIds.includes(f.id)).map((f) => f.name);
  for (const id of fileIds) {
    const f = files.find((x) => x.id === id);
    if (!f) continue;
    if (folderOf(f, ids) === target) {
      out.skipped.push({ kind: "file", id, reason: `"${f.name}" is already there.` });
      takenFiles.push(f.name);
      continue;
    }
    const name = uniqueName(f.name, takenFiles);
    takenFiles.push(name);
    out.files.push({ id, name, renamed: name !== f.name });
  }
  return out;
}

/** Everything a delete removes: the chosen files plus every file and folder inside the chosen folders (deepest first). */
export function planDelete({ fileIds = [], folderIds = [], files = [], folders = [] }) {
  const allFolderIds = new Set();
  for (const id of folderIds) for (const d of descendantIds(folders, id)) allFolderIds.add(d);
  const fileSet = new Set(fileIds);
  const outFiles = files.filter((f) => fileSet.has(f.id) || allFolderIds.has(f.folder));
  const depth = (id) => folderPath(folders, id).length;
  const outFolders = [...allFolderIds].filter((id) => folders.some((f) => f.id === id)).sort((a, b) => depth(b) - depth(a));
  return { files: outFiles, folders: outFolders, bytes: outFiles.reduce((s, f) => s + sizeOf(f), 0) };
}

/** What a picker hands back: the same shape everywhere the library is used. */
export function pickedFile(f) {
  return {
    id: f.id, url: f.url, name: f.name, content_type: f.content_type || "", size: sizeOf(f),
    ...(f.width ? { width: f.width } : {}), ...(f.height ? { height: f.height } : {}),
    ...(f.poster_url ? { poster_url: f.poster_url } : {}), ...(f.storage_path ? { storage_path: f.storage_path } : {}),
  };
}
