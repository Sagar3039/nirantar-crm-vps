/**
 * The file store on the VPS disk (DECISIONS.md #7): objects keep their Firebase Storage paths under one root
 * (FILES_DIR, /srv/files in the containers = /srv/nirantar/files/<production|staging> on the host). Pure helpers
 * (paths, who may read what, signatures, content types) plus the few disk operations.
 *
 *   classify(path)          -> { kind: "public" | "link" | "private" | "platform", accountId, uid } | null (bad path)
 *   signPath / verifySig    short-lived signed links: /v1/files/<path>?exp=<unix s>&sig=<HMAC-SHA256 base64url>
 *   sessionCookie / readSession   the browser's file session (img / video tags cannot send a Bearer token)
 *   writeStream(path, stream, { maxBytes })  atomic (temp file + rename), size-limited, sha256
 *
 * Who may read (the Storage rules + what the Firebase token URLs allowed):
 *   public    accounts/<a>/branding|staff|sites/**, users/<uid>/**       anyone (published pages, avatars, logos)
 *   link      accounts/<a>/media/** (not _replace)                         anyone with the link: Firebase stored these as
 *                                                                          token URLs that emails / pages embed
 *   private   accounts/<a>/** otherwise (conversations, contacts, documents, config), exports/<a>/**
 *                                                                          a signed link, or a member of <a>
 *   platform  support/**, suggestions/**, audit-exports/**, anything else    a signed link, or a platform admin
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";

export const MB = 1024 * 1024;

/** Settings from the environment (tests pass their own object). */
export function filesConfig(env = process.env, base = {}) {
  const apiUrl = String(base.publicApiUrl || env.PUBLIC_API_URL || "").replace(/\/+$/, "");
  let cookiePath = env.FILES_COOKIE_PATH || "";
  if (!cookiePath) {
    try { cookiePath = `${apiUrl ? new URL(apiUrl).pathname.replace(/\/+$/, "") : "/api"}/v1/files`; } catch { cookiePath = "/api/v1/files"; }
  }
  const secret = env.FILES_SIGNING_SECRET || (base.streamSecret ? createHmac("sha256", String(base.streamSecret)).update("nirantar-files-v1").digest("hex") : "");
  return {
    dir: env.FILES_DIR || "/srv/files",
    secret,
    publicApiUrl: apiUrl,
    cookiePath,
    signTtlS: Number(env.FILES_SIGN_TTL_S) || 15 * 60,
    sessionTtlS: Number(env.FILES_SESSION_TTL_S) || 60 * 60,
    secureCookie: env.FILES_COOKIE_INSECURE !== "true",
  };
}

const SEGMENT = /^[^\0/\\]{1,255}$/;

/** A clean object path ("accounts/S1/media/root/a.png"), or null when it is not one (absolute, "..", empty part). */
export function cleanPath(raw) {
  if (typeof raw !== "string") return null;
  const p = raw.replace(/^\/+/, "");
  if (!p || p.length > 1024) return null;
  const parts = p.split("/");
  for (const s of parts) if (!SEGMENT.test(s) || s === "." || s === ".." || s.trim() !== s && s.trim() === "") return null;
  return parts.join("/");
}

const PUBLIC_ACCOUNT_PARTS = new Set(["branding", "staff", "sites"]);

export function classify(raw) {
  const p = cleanPath(raw);
  if (!p) return null;
  const [top, id, area, sub] = p.split("/");
  if (top === "accounts" && id) {
    if (!area) return null;
    if (PUBLIC_ACCOUNT_PARTS.has(area)) return { path: p, kind: "public", accountId: id };
    if (area === "media" && sub !== "_replace") return { path: p, kind: "link", accountId: id };
    return { path: p, kind: "private", accountId: id };
  }
  if (top === "users" && id) return { path: p, kind: "public", uid: id };
  if (top === "exports" && id) return { path: p, kind: "private", accountId: id };
  return { path: p, kind: "platform" };
}

/** Absolute disk path of an object (inside the root, whatever the input). */
export function diskPath(cfg, objectPath) {
  const p = cleanPath(objectPath);
  if (!p) throw new Error("bad object path");
  const root = path.resolve(cfg.dir);
  const full = path.resolve(root, ...p.split("/"));
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error("bad object path");
  return full;
}

/* ---- signatures ------------------------------------------------------------------------------------------------- */

const b64 = (buf) => Buffer.from(buf).toString("base64url");
const mac = (secret, text) => createHmac("sha256", secret).update(text).digest();

/** Encoded URL path of an object ("accounts/S1/media/root/a%20b.png"). */
export const encodePath = (p) => String(p).split("/").map(encodeURIComponent).join("/");

/** The stable link stored in rows: /api/v1/files/<path> (relative, like the importer writes) or absolute. */
export function stableUrl(cfg, objectPath, { absolute = false } = {}) {
  const rel = `/v1/files/${encodePath(objectPath)}`;
  if (cfg.publicApiUrl && absolute) return `${cfg.publicApiUrl}${rel}`;
  return cfg.publicApiUrl ? `${new URL(cfg.publicApiUrl).pathname.replace(/\/+$/, "")}${rel}` : `/api${rel}`;
}

export function signPath(cfg, objectPath, { ttlS = cfg.signTtlS, now = Date.now(), absolute = true } = {}) {
  if (!cfg.secret) throw new Error("FILES_SIGNING_SECRET (or STREAM_SECRET) is not set.");
  const exp = Math.floor(now / 1000) + Math.max(1, Math.floor(ttlS));
  const sig = b64(mac(cfg.secret, `${objectPath}\n${exp}`));
  return { url: `${stableUrl(cfg, objectPath, { absolute })}?exp=${exp}&sig=${sig}`, exp };
}

export function verifySig(cfg, objectPath, exp, sig, now = Date.now()) {
  if (!cfg.secret || !exp || !sig) return false;
  const e = Number(exp);
  if (!Number.isInteger(e) || e * 1000 < now) return false;
  const want = mac(cfg.secret, `${objectPath}\n${e}`);
  let got;
  try { got = Buffer.from(String(sig), "base64url"); } catch { return false; }
  return got.length === want.length && timingSafeEqual(got, want);
}

export const SESSION_COOKIE = "nf_files";

export function sessionCookie(cfg, uid, now = Date.now()) {
  const exp = Math.floor(now / 1000) + cfg.sessionTtlS;
  const payload = b64(JSON.stringify({ uid, exp }));
  const value = `${payload}.${b64(mac(cfg.secret, `session\n${payload}`))}`;
  return {
    value,
    exp,
    header: `${SESSION_COOKIE}=${value}; Path=${cfg.cookiePath}; Max-Age=${cfg.sessionTtlS}; HttpOnly; SameSite=Lax${cfg.secureCookie ? "; Secure" : ""}`,
  };
}

export function readSession(cfg, cookieHeader, now = Date.now()) {
  if (!cfg.secret || !cookieHeader) return null;
  const m = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`).exec(String(cookieHeader));
  if (!m) return null;
  const [payload, sig] = m[1].split(".");
  if (!payload || !sig) return null;
  const want = mac(cfg.secret, `session\n${payload}`);
  let got;
  try { got = Buffer.from(sig, "base64url"); } catch { return null; }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return s.exp * 1000 > now && typeof s.uid === "string" ? s : null;
  } catch {
    return null;
  }
}

/* ---- content types (functions/src/media/model.js) ---------------------------------------------------------------- */

export const DOCUMENT_TYPES = [
  "application/pdf", "text/plain", "text/csv", "text/markdown", "application/rtf",
  "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text", "application/vnd.oasis.opendocument.spreadsheet", "application/vnd.oasis.opendocument.presentation",
];
const OTHER_TYPES = ["application/zip", "application/x-zip-compressed"];
const EXT_TYPES = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif", ico: "image/x-icon",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg",
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv", md: "text/markdown", rtf: "application/rtf",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip", json: "application/json",
};
export const extOf = (name) => (/\.([A-Za-z0-9]{1,8})$/.exec(String(name || "")) || [])[1]?.toLowerCase() || "";

export function normalizeContentType(ct, name = "") {
  const t = String(ct || "").toLowerCase().split(";")[0].trim();
  if (t && t !== "application/octet-stream" && t !== "binary/octet-stream") return t;
  return EXT_TYPES[extOf(name)] || t || "application/octet-stream";
}

export function isMediaType(ct) {
  const t = String(ct || "").toLowerCase();
  return /^(image|video|audio)\/[a-z0-9.+-]+$/.test(t) || DOCUMENT_TYPES.includes(t) || OTHER_TYPES.includes(t);
}

/** Per-type upload limits (storage.rules mediaSizeOk): videos 500 MB, audio 100 MB, everything else 50 MB. */
export function mediaLimit(ct) {
  const t = String(ct || "").toLowerCase();
  if (t.startsWith("video/")) return 500 * MB;
  if (t.startsWith("audio/")) return 100 * MB;
  return 50 * MB;
}

/** Shown in the page (inline); anything else is a download, so nothing a user uploaded can run on this origin. */
const INLINE = /^(image\/(?!svg)[a-z0-9.+-]+|video\/[a-z0-9.+-]+|audio\/[a-z0-9.+-]+|application\/pdf|text\/plain|text\/csv)$/;
export const isInline = (ct) => INLINE.test(String(ct || "").toLowerCase());

/** ASCII object name part (the display name lives in the row). */
export function safeObjectName(name) {
  const cleaned = String(name || "file").normalize("NFKD").replace(/[^\w.-]+/g, "_").replace(/_+/g, "_").slice(-120);
  return cleaned || "file";
}

/** `<ms>_<random>_<name>`: unguessable (media is "anyone with the link", like the Firebase token URLs). */
export const uniqueObjectName = (name, now = Date.now()) => `${now}_${randomBytes(6).toString("hex")}_${safeObjectName(name)}`;

/* ---- disk ------------------------------------------------------------------------------------------------------- */

export class TooLarge extends Error {
  constructor(max) {
    super(`The file is too large (the limit is ${Math.round(max / MB)} MB).`);
    this.statusCode = 413;
    this.code = "too-large";
  }
}

/** Streams `input` to the object (temp file, then rename). -> { size, sha256, head } (head: first 64 kB for sniffing). */
export async function writeStream(cfg, objectPath, input, { maxBytes = 50 * MB } = {}) {
  const full = diskPath(cfg, objectPath);
  await mkdir(path.dirname(full), { recursive: true });
  const tmp = `${full}.${randomBytes(4).toString("hex")}.part`;
  const hash = createHash("sha256");
  let size = 0;
  const chunks = [];
  let headLen = 0;
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > maxBytes) return cb(new TooLarge(maxBytes));
      hash.update(chunk);
      if (headLen < 65536) { chunks.push(chunk); headLen += chunk.length; }
      cb(null, chunk);
    },
  });
  try {
    await pipeline(input, meter, createWriteStream(tmp, { mode: 0o640 }));
    if (size === 0) throw Object.assign(new Error("The file is empty."), { statusCode: 400, code: "invalid-argument" });
    await rename(tmp, full);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return { size, sha256: hash.digest("hex"), head: Buffer.concat(chunks).subarray(0, 65536) };
}

export async function writeBuffer(cfg, objectPath, buf, opts) {
  const { Readable } = await import("node:stream");
  return writeStream(cfg, objectPath, Readable.from([buf]), opts);
}

export async function statObject(cfg, objectPath) {
  try {
    const s = await stat(diskPath(cfg, objectPath));
    return s.isFile() ? s : null;
  } catch {
    return null;
  }
}

export const readStream = (cfg, objectPath, range) => createReadStream(diskPath(cfg, objectPath), range || {});

export async function removeObject(cfg, objectPath) {
  if (!objectPath) return false;
  try {
    await unlink(diskPath(cfg, objectPath));
    return true;
  } catch (err) {
    if (err.code === "ENOENT") return false;
    throw err;
  }
}

export async function readBuffer(cfg, objectPath, { maxBytes = 10 * MB } = {}) {
  const s = await statObject(cfg, objectPath);
  if (!s) return null;
  if (s.size > maxBytes) throw new TooLarge(maxBytes);
  const out = [];
  for await (const c of readStream(cfg, objectPath)) out.push(c);
  return Buffer.concat(out);
}

/** Width and height from the first bytes of a PNG, GIF, JPEG or WebP (functions/src/media/model.js imageSize). */
export function imageSize(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  if (buf.readUInt32BE(0) === 0x89504e47 && buf.toString("ascii", 12, 16) === "IHDR") return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.toString("ascii", 0, 3) === "GIF") return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP" && buf.length >= 30) {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8X") return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (chunk === "VP8L") { const b = buf.readUInt32LE(21); return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 }; }
    if (chunk === "VP8 ") return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i += 1; continue; }
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}

/** Does the content look like what the browser said it is? (an "image/png" upload that is really HTML is refused) */
export function sniffMismatch(ct, head) {
  const t = String(ct || "").toLowerCase();
  if (!Buffer.isBuffer(head) || !head.length) return false;
  const start = head.subarray(0, 512).toString("latin1").trimStart().toLowerCase();
  const looksHtml = /^<(!doctype html|html|head|body|script|iframe)\b/.test(start);
  if (looksHtml && t !== "text/html") return true;
  if (head.length < 12) return false;
  if (t === "image/png") return head.readUInt32BE(0) !== 0x89504e47;
  if (t === "image/jpeg") return !(head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff);
  if (t === "image/gif") return head.toString("ascii", 0, 4) !== "GIF8";
  if (t === "image/webp") return !(head.toString("ascii", 0, 4) === "RIFF" && head.toString("ascii", 8, 12) === "WEBP");
  return false;
}
