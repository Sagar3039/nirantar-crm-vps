/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/media/model.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Media Storage, server side: names, types and limits. The browser has the same rules in
 * src/components/marketing/media/mediaModel.js (and storage.rules has the upload limits); keep the three in step.
 */
const ROOT_FOLDER = "root";
const MB = 1024 * 1024;

/** What the server will fetch and keep in memory at once (link import, Google Drive, Canva, stock, AI). */
const SERVER_IMPORT_MAX_BYTES = 100 * MB;
/** Download-all zips: at most this much and this many files (the zip has no Zip64 records). */
const ZIP_MAX_BYTES = 2 * 1024 * MB;
const ZIP_MAX_FILES = 2000;

const DOCUMENT_TYPES = [
  "application/pdf", "text/plain", "text/csv", "text/markdown", "application/rtf",
  "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text", "application/vnd.oasis.opendocument.spreadsheet", "application/vnd.oasis.opendocument.presentation",
];
const OTHER_TYPES = ["application/zip", "application/x-zip-compressed"];

const EXT_TYPES = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg",
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv", md: "text/markdown", rtf: "application/rtf",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
};
const TYPE_EXT = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "application/pdf": "pdf", "video/mp4": "mp4" };

const extOf = (name) => {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || ""));
  return m ? m[1].toLowerCase() : "";
};

function normalizeContentType(ct, name = "") {
  const t = String(ct || "").toLowerCase().split(";")[0].trim();
  if (t && t !== "application/octet-stream" && t !== "binary/octet-stream") return t;
  return EXT_TYPES[extOf(name)] || t || "application/octet-stream";
}

function isAllowedContentType(ct) {
  const t = String(ct || "").toLowerCase();
  return /^(image|video|audio)\/[a-z0-9.+-]+$/.test(t) || DOCUMENT_TYPES.includes(t) || OTHER_TYPES.includes(t);
}

/** "image" | "gif" | "video" | "audio" | "document" | "other" */
function fileType(ct) {
  const t = String(ct || "").toLowerCase();
  if (t === "image/gif") return "gif";
  if (t.startsWith("image/")) return "image";
  if (t.startsWith("video/")) return "video";
  if (t.startsWith("audio/")) return "audio";
  if (DOCUMENT_TYPES.includes(t) || t.startsWith("text/")) return "document";
  return "other";
}

function cleanName(name, max = 200, fallback = "file") {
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

function splitName(name) {
  const s = String(name || "");
  const i = s.lastIndexOf(".");
  if (i <= 0 || i === s.length - 1 || s.length - i > 9) return { base: s, ext: "" };
  return { base: s.slice(0, i), ext: s.slice(i) };
}

function uniqueName(name, taken = []) {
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

/** A name with the right extension for its content type ("Sunset" + image/png -> "Sunset.png"). */
function withExtension(name, contentType) {
  const clean = cleanName(name);
  const want = TYPE_EXT[String(contentType || "").toLowerCase()];
  if (!want || extOf(clean)) return clean;
  return `${clean}.${want}`;
}

/** Storage object name part: ASCII only, no spaces (the display name lives on the MediaFile doc). */
function safeObjectName(name) {
  const cleaned = String(name || "file").normalize("NFKD").replace(/[^\w.-]+/g, "_").replace(/_+/g, "_").slice(-120);
  return cleaned || "file";
}

const sizeOf = (f) => Number(f?.size ?? f?.size_bytes) || 0;

/** Width and height from the first bytes of a PNG, GIF, JPEG or WebP image, or null. */
function imageSize(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  // PNG: IHDR right after the signature
  if (buf.readUInt32BE(0) === 0x89504e47 && buf.toString("ascii", 12, 16) === "IHDR") {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // GIF87a / GIF89a: logical screen size
  if (buf.toString("ascii", 0, 3) === "GIF") return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  // WebP: RIFF....WEBP + VP8 / VP8L / VP8X
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP" && buf.length >= 30) {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8X") return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (chunk === "VP8L") {
      const b = buf.readUInt32LE(21);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8 ") return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  // JPEG: walk the markers to the first start-of-frame
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = buf.readUInt16BE(i + 2);
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}

module.exports = {
  ROOT_FOLDER, MB, SERVER_IMPORT_MAX_BYTES, ZIP_MAX_BYTES, ZIP_MAX_FILES, DOCUMENT_TYPES, OTHER_TYPES,
  extOf, normalizeContentType, isAllowedContentType, fileType, cleanName, splitName, uniqueName, withExtension,
  safeObjectName, sizeOf, imageSize,
};
