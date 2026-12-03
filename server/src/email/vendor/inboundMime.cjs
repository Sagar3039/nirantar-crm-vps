/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/lib/inboundMime.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Reads one received email (RFC 5322 / MIME, as raw bytes) without any dependency:
 *
 *   parseInboundMime(raw) -> {
 *     header(name)                      first value of a header, decoded, "" when absent
 *     contentType                       the message's own type, parameters included ("multipart/report; ...")
 *     subject, date, messageId, inReplyTo, references: [ids]
 *     from: { address, name } | null, to: [addresses], cc: [addresses]
 *     text, html                        the readable body (text is made from the HTML when there is no plain part)
 *     attachments: [{ name, contentType, data: Buffer, inline, contentId }]
 *     truncated                         true when a limit cut something off
 *   }
 *
 * Understands folded headers, RFC 2047 encoded words, RFC 2231 parameters, nested multipart (alternative, mixed,
 * related, signed, report), quoted-printable, base64 and every charset TextDecoder knows. Anyone can send us an email,
 * so every step is linear in the message size, bounded by LIMITS, and malformed input gives a partial result instead
 * of an error. Pure: no Firebase here (functions/test/inbound-mime.test.js).
 */
const { isUtf8 } = require("node:buffer");

const LIMITS = Object.freeze({
  bytes: 40 * 1024 * 1024, // what SES accepts for received mail
  headerBytes: 256 * 1024, // per part
  headers: 1000,
  depth: 12,
  parts: 200,
  attachments: 50,
  textBytes: 1024 * 1024, // per body part, and for the whole text / html
  value: 64 * 1024, // one header value
});

const LF = 10;
const CR = 13;

// ---- charsets ---------------------------------------------------------------------------------

const CHARSET_ALIAS = {
  "": "utf-8", utf8: "utf-8", "utf8mb4": "utf-8", "unicode-1-1-utf-8": "utf-8", "us-ascii": "utf-8", ascii: "utf-8", default: "utf-8",
  "unknown-8bit": "utf-8", "x-unknown": "utf-8", binary: "utf-8", cp932: "shift_jis", "windows-31j": "shift_jis", cp936: "gbk",
  cp949: "euc-kr", cp950: "big5", "utf-16": "utf-16le", "ansi_x3.4-1968": "utf-8",
};

const decoders = new Map();
function decoderFor(charset) {
  const raw = String(charset || "").trim().toLowerCase().replace(/^["']+|["']+$/g, "").slice(0, 60);
  const label = Object.prototype.hasOwnProperty.call(CHARSET_ALIAS, raw) ? CHARSET_ALIAS[raw] : raw;
  if (decoders.has(label)) return decoders.get(label);
  let dec = null;
  try { dec = new TextDecoder(label); } catch { dec = null; }
  if (decoders.size < 100) decoders.set(label, dec);
  return dec;
}

const utf8 = new TextDecoder("utf-8");
const latin = new TextDecoder("windows-1252");

/** Bytes -> string. An unknown charset, or bytes that aren't the UTF-8 they claim to be, are read as Windows-1252. */
function decodeText(buf, charset) {
  const dec = decoderFor(charset) || utf8;
  if (dec.encoding === "utf-8") return (isUtf8(buf) ? utf8 : latin).decode(buf);
  return dec.decode(buf);
}

// ---- transfer encodings -----------------------------------------------------------------------

const B64 = new Int8Array(256).fill(-1);
"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".split("").forEach((c, i) => { B64[c.charCodeAt(0)] = i; });
B64["-".charCodeAt(0)] = 62;
B64["_".charCodeAt(0)] = 63;

/** Base64, ignoring anything that isn't base64; padding in the middle (joined pieces) starts a new group. */
function decodeBase64(buf) {
  const out = Buffer.allocUnsafe(Math.floor((buf.length * 3) / 4) + 3);
  let bits = 0;
  let have = 0;
  let n = 0;
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (c === 61) { bits = 0; have = 0; continue; }
    const v = B64[c];
    if (v < 0) continue;
    bits = (bits << 6) | v;
    have += 6;
    if (have >= 8) {
      have -= 8;
      out[n++] = (bits >> have) & 255;
      bits &= (1 << have) - 1;
    }
  }
  return out.subarray(0, n);
}

const hexVal = (c) => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);

/** Quoted-printable (`q`: the RFC 2047 variant, where "_" is a space). A broken escape stays as it is. */
function decodeQuotedPrintable(buf, { q = false } = {}) {
  const out = Buffer.allocUnsafe(buf.length);
  let n = 0;
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (q && c === 95) { out[n++] = 32; continue; }
    if (c !== 61) { out[n++] = c; continue; }
    const hi = hexVal(buf[i + 1]);
    const lo = hexVal(buf[i + 2]);
    if (hi >= 0 && lo >= 0) { out[n++] = (hi << 4) | lo; i += 2; continue; }
    // Soft line break: "=" at the end of the line (some gateways add blanks before the line end).
    let j = i + 1;
    while (j < buf.length && j - i < 80 && (buf[j] === 32 || buf[j] === 9 || buf[j] === CR)) j++;
    if (buf[j] === LF) { i = j; continue; }
    if (j >= buf.length) break;
    out[n++] = c;
  }
  return out.subarray(0, n);
}

function decodeTransfer(buf, encoding) {
  const enc = String(encoding || "").trim().toLowerCase();
  if (enc.startsWith("base64")) return decodeBase64(buf);
  if (enc.startsWith("quoted-printable")) return decodeQuotedPrintable(buf);
  return buf;
}

// ---- header values ----------------------------------------------------------------------------

const ENCODED_WORD = /=\?([^?\s]{1,60})\?([bBqQ])\?([^?\r\n]*)\?=/g;

/** RFC 2047: "=?UTF-8?B?...?=" words -> text. Neighbouring words are joined as bytes (senders split characters). */
function decodeWords(value) {
  const s = String(value ?? "");
  if (!s.includes("=?")) return s;
  let out = "";
  let last = 0;
  let pending = null;
  const flush = () => {
    if (pending) out += decodeText(Buffer.concat(pending.chunks), pending.charset);
    pending = null;
  };
  for (const m of s.matchAll(ENCODED_WORD)) {
    const gap = s.slice(last, m.index);
    const charset = m[1].split("*")[0].toLowerCase();
    const raw = Buffer.from(m[3], "latin1");
    const bytes = /b/i.test(m[2]) ? decodeBase64(raw) : decodeQuotedPrintable(raw, { q: true });
    const adjacent = pending && !gap.trim();
    if (adjacent && pending.charset === charset) pending.chunks.push(bytes);
    else {
      flush();
      if (!adjacent) out += gap;
      pending = { charset, chunks: [bytes] };
    }
    last = m.index + m[0].length;
  }
  flush();
  return out + s.slice(last);
}

/** Percent-escapes of an RFC 2231 value -> bytes. */
function percentBytes(value) {
  const buf = Buffer.from(String(value), "utf8");
  const out = Buffer.allocUnsafe(buf.length);
  let n = 0;
  for (let i = 0; i < buf.length; i++) {
    const hi = buf[i] === 37 ? hexVal(buf[i + 1]) : -1;
    const lo = hi >= 0 ? hexVal(buf[i + 2]) : -1;
    if (lo >= 0) { out[n++] = (hi << 4) | lo; i += 2; } else out[n++] = buf[i];
  }
  return out.subarray(0, n);
}

/** 'text/plain; charset="utf-8"; name*0*=utf-8\'\'a%20; name*1=b.txt' -> { value: "text/plain", params: { charset, name } }. */
function parseParams(header) {
  const s = String(header ?? "").slice(0, LIMITS.value);
  const pieces = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted && c === "\\" && i + 1 < s.length) { cur += c + s[++i]; continue; }
    if (c === '"') quoted = !quoted;
    if (c === ";" && !quoted) { pieces.push(cur); cur = ""; continue; }
    cur += c;
  }
  pieces.push(cur);
  const value = (pieces.shift() || "").trim().toLowerCase().split(/[\s(]/)[0];
  const params = Object.create(null);
  const segments = new Map(); // RFC 2231: name -> [{ index, encoded, value }]
  for (const piece of pieces.slice(0, 100)) {
    const eq = piece.indexOf("=");
    if (eq <= 0) continue;
    const name = piece.slice(0, eq).trim().toLowerCase();
    const raw = piece.slice(eq + 1).trim();
    const val = raw.startsWith('"')
      ? raw.slice(1, raw.length > 1 && raw.endsWith('"') ? -1 : undefined).replace(/\\(.)/g, "$1")
      : raw.split(/\s\(/)[0];
    const m = /^([^*\s]{1,60})\*(?:(\d{1,3})(\*)?)?$/.exec(name);
    if (!m) {
      if (!(name in params)) params[name] = decodeWords(val);
      continue;
    }
    if (!segments.has(m[1])) segments.set(m[1], []);
    segments.get(m[1]).push({ index: Number(m[2] || 0), encoded: m[2] === undefined || Boolean(m[3]), value: val });
  }
  for (const [name, list] of segments) {
    list.sort((a, b) => a.index - b.index);
    let charset = "utf-8";
    const chunks = list.map((seg, i) => {
      let v = seg.value;
      if (i === 0 && seg.encoded) {
        const q = /^([^']*)'[^']*'/.exec(v);
        if (q) { charset = q[1] || charset; v = v.slice(q[0].length); }
      }
      return seg.encoded ? percentBytes(v) : Buffer.from(v, "utf8");
    });
    params[name] = decodeText(Buffer.concat(chunks), charset);
  }
  return { value, params };
}

/** The addresses of a From / To header: [{ address, name }], lower-case addresses, quoted names and groups understood. */
function parseAddresses(header, max = 100) {
  const s = String(header ?? "").slice(0, LIMITS.value);
  const pieces = [];
  let cur = "";
  let quoted = false;
  let angle = false;
  let comment = 0;
  for (let i = 0; i < s.length && pieces.length < max; i++) {
    const c = s[i];
    if (quoted && c === "\\" && i + 1 < s.length) { cur += c + s[++i]; continue; }
    if (!comment && c === '"') quoted = !quoted;
    if (!quoted) {
      if (c === "(") { comment++; continue; }
      if (c === ")" && comment) { comment--; continue; }
      if (comment) continue;
      if (c === "<") angle = true;
      if (c === ">") angle = false;
      if (!angle && (c === "," || c === ";")) { pieces.push(cur); cur = ""; continue; }
      if (!angle && c === ":") { cur = ""; continue; } // group name
    }
    cur += c;
  }
  if (pieces.length < max) pieces.push(cur);
  const out = [];
  for (const piece of pieces) {
    const open = piece.lastIndexOf("<");
    const address = (open >= 0 ? piece.slice(open + 1).split(">")[0] : piece).trim().toLowerCase();
    if (address.length > 320 || !/^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+$/.test(address)) continue;
    const name = open > 0 ? decodeWords(piece.slice(0, open).trim().replace(/^"|"$/g, "").replace(/\\(.)/g, "$1")).trim() : "";
    out.push({ address, name: name.slice(0, 200) });
  }
  return out;
}

/** "<a@x> <b@y>" -> ["<a@x>", "<b@y>"] (message ids only, newest last). */
function messageIds(value, max = 100) {
  const found = String(value ?? "").slice(0, LIMITS.value).match(/<[^<>\s]{1,900}>/g) || [];
  return found.slice(-max);
}

// ---- splitting --------------------------------------------------------------------------------

/** Position right after the line that starts at `pos`. */
function nextLine(buf, pos) {
  const i = buf.indexOf(LF, pos);
  return i === -1 ? buf.length : i + 1;
}

/** Headers of a message or part: { list: [[name, value]], body: Buffer, truncated }. Names lower-case, values unfolded. */
function splitHead(buf) {
  let pos = 0;
  let body = buf.length;
  while (pos < buf.length) {
    if (buf[pos] === LF) { body = pos + 1; break; }
    if (buf[pos] === CR && buf[pos + 1] === LF) { body = pos + 2; break; }
    pos = nextLine(buf, pos);
  }
  const headEnd = Math.min(pos, LIMITS.headerBytes);
  const lines = decodeText(buf.subarray(0, headEnd), "utf-8").split(/\r?\n/);
  if (/^>?From /.test(lines[0] || "")) lines.shift(); // mbox separator
  // Not a header block at all (a part without its blank line): everything is the body.
  if (lines.length && lines[0] && !/^[\x21-\x39\x3b-\x7e]{1,200}[ \t]*:/.test(lines[0])) return { list: [], body: buf, truncated: false };
  const list = [];
  let current = null;
  let truncated = headEnd < pos;
  for (const line of lines) {
    if (!line) continue;
    if (line[0] === " " || line[0] === "\t") {
      if (current && current.size < LIMITS.value) { current.parts.push(line.trim()); current.size += line.length; }
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) { current = null; continue; }
    if (list.length >= LIMITS.headers) { truncated = true; break; }
    current = { name: line.slice(0, colon).trim().toLowerCase(), parts: [line.slice(colon + 1).trim()], size: line.length };
    list.push(current);
  }
  return { list: list.map((h) => [h.name, h.parts.join(" ").slice(0, LIMITS.value)]), body: buf.subarray(body), truncated };
}

const first = (list, name) => {
  const hit = list.find(([n]) => n === name);
  return hit ? hit[1] : "";
};

/** The parts between "--boundary" lines. A missing closing boundary ends the last part at the end of the message. */
function splitMultipart(body, boundary, max) {
  const delim = Buffer.from(`--${boundary}`, "utf8");
  const parts = [];
  let start = -1;
  let from = 0;
  for (;;) {
    const at = body.indexOf(delim, from);
    if (at === -1) break;
    from = at + delim.length;
    if (at !== 0 && body[at - 1] !== LF) continue; // only at the start of a line
    const lineEnd = nextLine(body, from);
    const tail = body.toString("latin1", from, Math.min(lineEnd, from + 100)).trim();
    const closing = tail.startsWith("--");
    if (tail && !closing) continue; // another boundary that only begins like this one
    if (start !== -1) {
      let end = at;
      if (end > start && body[end - 1] === LF) end--;
      if (end > start && body[end - 1] === CR) end--;
      parts.push(body.subarray(start, end));
    }
    start = closing ? -1 : lineEnd;
    from = lineEnd;
    if (closing || parts.length >= max) { start = -1; break; }
  }
  if (start !== -1 && start < body.length) parts.push(body.subarray(start));
  return parts;
}

/** A multipart whose boundary parameter is missing: the first "--something" line that is followed by part headers. */
function guessBoundary(body) {
  const m = /(?:^|\n)--([^\r\n]{1,200})\r?\ncontent-/i.exec(body.toString("latin1", 0, Math.min(body.length, 16 * 1024)));
  return m ? m[1].trim() : "";
}

// ---- bodies and attachments -------------------------------------------------------------------

/** Control characters (tab and line breaks kept), and the marks that hide or reverse text in a file name. */
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u{feff}]/gu;
const NAME_MARKS = /[\x00-\x1f\x7f\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}\u{feff}]/gu;

const cleanText = (s) => String(s).replace(/\r\n?/g, "\n").replace(CONTROL, "");
const cleanFileName = (name) => String(name || "").replace(NAME_MARKS, "").replace(/[\\/]+/g, "_").trim().slice(0, 200).toWellFormed();

const EXTENSION = {
  "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "application/pdf": "pdf",
  "text/calendar": "ics", "text/csv": "csv", "text/plain": "txt", "text/html": "html", "message/rfc822": "eml", "text/vcard": "vcf",
};
const isType = (t) => /^[a-z0-9][a-z0-9!#$&^_.+-]{0,60}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,80}$/.test(t);

/** Machine parts nobody needs to see: delivery / read reports, signatures of signed mail, Mac resource forks. */
const SKIPPED = new Set([
  "message/delivery-status", "message/disposition-notification", "message/global-delivery-status", "text/rfc822-headers",
  "application/pkcs7-signature", "application/x-pkcs7-signature", "application/pgp-signature", "application/applefile",
]);

/** format=flowed (RFC 3676): a line that ends with a space continues on the next one. */
function unflow(text, delSp) {
  const out = [];
  let open = false; // the line above continues on this one (never across a quote mark or the signature line)
  for (const raw of text.split("\n")) {
    const quoted = raw.startsWith(">");
    const line = raw.startsWith(" ") ? raw.slice(1) : raw; // space-stuffing
    const soft = line.endsWith(" ") && line !== "-- ";
    const piece = soft && delSp ? line.slice(0, -1) : line;
    if (open && !quoted && line !== "-- ") out[out.length - 1] += piece;
    else out.push(piece);
    open = soft && !quoted;
  }
  return out.join("\n");
}

function readBody(data, type, params, ctx) {
  let buf = data;
  if (buf.length > LIMITS.textBytes) { buf = buf.subarray(0, LIMITS.textBytes); ctx.truncated = true; }
  // Judge the whole body: a cut in the middle of a character must not make valid UTF-8 look broken.
  const charset = buf.length < data.length && isUtf8(data) && decoderFor(params.charset || "")?.encoding === "utf-8" ? null : params.charset || "";
  const text = cleanText(charset === null ? utf8.decode(buf) : decodeText(buf, charset));
  if (type === "text/html") return { html: text };
  return { text: String(params.format || "").toLowerCase() === "flowed" ? unflow(text, String(params.delsp || "").toLowerCase() === "yes") : text };
}

/** One message or part -> body blocks [{ text?, html? }]; files go to ctx.attachments. */
function readPart(buf, ctx, depth, inherited = "text/plain") {
  if (++ctx.parts > LIMITS.parts) { ctx.truncated = true; return []; }
  const { list, body, truncated } = splitHead(buf);
  if (truncated) ctx.truncated = true;
  if (depth === 0) ctx.headers = list;
  const ct = parseParams(first(list, "content-type"));
  const type = isType(ct.value) ? ct.value : inherited;

  if (type.startsWith("multipart/")) {
    if (depth >= LIMITS.depth) { ctx.truncated = true; return []; }
    const boundary = ct.params.boundary || guessBoundary(body);
    const children = boundary ? splitMultipart(body, boundary, LIMITS.parts) : [];
    if (children.length >= LIMITS.parts) ctx.truncated = true;
    if (!children.length) {
      const block = readBody(decodeTransfer(body, first(list, "content-transfer-encoding")), "text/plain", ct.params, ctx);
      return block.text.trim() ? [block] : [];
    }
    const blocks = children.flatMap((child) => readPart(child, ctx, depth + 1, type === "multipart/digest" ? "message/rfc822" : "text/plain"));
    if (type !== "multipart/alternative" || blocks.length < 2) return blocks;
    // The same content in several formats: one block with both.
    const text = blocks.map((b) => b.text).filter((t) => t && t.trim()).join("\n\n");
    const html = blocks.map((b) => b.html).filter((h) => h && h.trim()).join("\n");
    return [{ ...(text ? { text } : {}), ...(html ? { html } : {}) }];
  }

  if (SKIPPED.has(type)) return [];
  const disposition = parseParams(first(list, "content-disposition"));
  const name = cleanFileName(disposition.params.filename || ct.params.name);
  const isBody = (type === "text/plain" || type === "text/html") && (!disposition.value || (disposition.value === "inline" && !disposition.params.filename));
  if (isBody) return [readBody(decodeTransfer(body, first(list, "content-transfer-encoding")), type, ct.params, ctx)];

  if (ctx.attachments.length >= LIMITS.attachments) { ctx.truncated = true; return []; }
  const data = type === "message/rfc822" ? body : decodeTransfer(body, first(list, "content-transfer-encoding"));
  if (!data.length && !name) return [];
  const contentId = first(list, "content-id").replace(/^\s*<|>\s*$/g, "").slice(0, 300);
  ctx.attachments.push({
    name: name || `attachment-${ctx.attachments.length + 1}.${EXTENSION[type] || "bin"}`,
    contentType: type,
    data,
    inline: disposition.value === "inline" || (Boolean(contentId) && disposition.value !== "attachment"),
    contentId,
  });
  return [];
}

// ---- HTML -> text -----------------------------------------------------------------------------

const ENTITY = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ", zwnj: "", zwj: "", shy: "",
  copy: "©", reg: "®", trade: "™", hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", sbquo: "‚", ldquo: "“", rdquo: "”",
  bdquo: "„", laquo: "«", raquo: "»", bull: "•", middot: "·", euro: "€", pound: "£", yen: "¥", cent: "¢", deg: "°", times: "×",
  frac12: "½", rarr: "→", larr: "←", eacute: "é", egrave: "è", agrave: "à", aacute: "á", uuml: "ü", ouml: "ö", auml: "ä",
  Uuml: "Ü", Ouml: "Ö", Auml: "Ä", szlig: "ß", ccedil: "ç", ntilde: "ñ", iacute: "í", oacute: "ó", uacute: "ú",
};

function decodeEntities(s) {
  if (!s.includes("&")) return s;
  return s.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,20}));?/g, (whole, dec, hex, name) => {
    if (name) return Object.prototype.hasOwnProperty.call(ENTITY, name) ? ENTITY[name] : whole;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    if (code === 160) return " ";
    if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "";
    return String.fromCodePoint(code);
  });
}

/** Elements whose content is never text, with the pattern that finds their end. */
const HIDDEN_ELEMENTS = new Map(["script", "style", "title", "template"].map((name) => [name, "</" + name]));
const BLOCK_ELEMENTS = new Set([
  "p", "div", "li", "ul", "ol", "tr", "table", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "pre", "section",
  "article", "header", "footer", "address", "dl", "dt", "dd", "form", "fieldset", "figure", "center", "body", "html",
]);

/** HTML -> plain text: no tags, scripts, styles or comments. One pass over the input, whatever it contains. */
function htmlToText(html) {
  const src = String(html ?? "").slice(0, LIMITS.textBytes);
  const lines = [""];
  let pre = 0;
  const addWords = (chunk) => {
    const words = decodeEntities(chunk.replace(/\s+/g, " "));
    const cur = lines[lines.length - 1];
    lines[lines.length - 1] = cur + (words.startsWith(" ") && (!cur || cur.endsWith(" ")) ? words.slice(1) : words);
  };
  const add = (chunk) => {
    if (!pre) { addWords(chunk); return; }
    chunk.split(/\r?\n/).forEach((line, i) => { if (i) lines.push(""); addWords(line); });
  };
  const newline = () => { if (lines[lines.length - 1].trim()) lines.push(""); };
  let pos = 0;
  while (pos < src.length) {
    const lt = src.indexOf("<", pos);
    if (lt === -1) { add(src.slice(pos)); break; }
    if (lt > pos) add(src.slice(pos, lt));
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      pos = end === -1 ? src.length : end + 3;
      continue;
    }
    const tag = /^<(\/?)([a-z][a-z0-9:-]{0,30})/i.exec(src.slice(lt, lt + 40));
    if (!tag && !/^<[!?/]/.test(src.slice(lt, lt + 2))) { add("<"); pos = lt + 1; continue; }
    const gt = src.indexOf(">", lt);
    if (gt === -1) break; // an unfinished tag ends the text
    pos = gt + 1;
    if (!tag) continue;
    const closing = Boolean(tag[1]);
    const name = tag[2].toLowerCase();
    if (!closing && HIDDEN_ELEMENTS.has(name) && src[gt - 1] !== "/") {
      const end = new RegExp(HIDDEN_ELEMENTS.get(name), "gi");
      end.lastIndex = pos;
      const hit = end.exec(src);
      const stop = hit ? src.indexOf(">", hit.index) : -1;
      pos = stop === -1 ? src.length : stop + 1;
    } else if (name === "br") {
      lines.push("");
    } else if (name === "td" || name === "th") {
      if (closing) add(" ");
    } else if (BLOCK_ELEMENTS.has(name)) {
      newline();
      if (name === "p" && closing) lines.push("");
      if (name === "li" && !closing) add("- ");
      if (name === "pre") pre = Math.max(0, pre + (closing ? -1 : 1));
    }
  }
  return cleanText(lines.map((l) => l.trim()).join("\n")).replace(/\n{3,}/g, "\n\n").trim();
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---- the whole message ------------------------------------------------------------------------

function parseInboundMime(raw) {
  let buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw ?? ""), "utf8");
  const ctx = { headers: [], attachments: [], parts: 0, truncated: false };
  if (buf.length > LIMITS.bytes) { buf = buf.subarray(0, LIMITS.bytes); ctx.truncated = true; }
  // Leading blank lines would otherwise read as "no headers".
  let start = 0;
  while (start < buf.length && (buf[start] === LF || buf[start] === CR)) start++;

  const blocks = readPart(buf.subarray(start), ctx, 0);
  const header = (name) => decodeWords(first(ctx.headers, String(name).toLowerCase()));
  const bounded = (s) => {
    if (s.length <= LIMITS.textBytes) return s;
    ctx.truncated = true;
    return s.slice(0, LIMITS.textBytes).toWellFormed();
  };
  const text = bounded(blocks.map((b) => (b.text && b.text.trim() ? b.text : b.html ? htmlToText(b.html) : "").trim()).filter(Boolean).join("\n\n"));
  const html = blocks.some((b) => b.html)
    ? bounded(blocks.map((b) => b.html || (b.text ? `<p>${escapeHtml(b.text).replace(/\n/g, "<br>")}</p>` : "")).filter(Boolean).join("\n"))
    : "";

  return {
    header,
    contentType: first(ctx.headers, "content-type"),
    subject: cleanText(header("subject")).replace(/\s+/g, " ").trim().slice(0, 1000).toWellFormed(),
    date: header("date"),
    messageId: messageIds(header("message-id"))[0] || "",
    inReplyTo: messageIds(header("in-reply-to"))[0] || "",
    references: messageIds(header("references")),
    from: parseAddresses(first(ctx.headers, "from"), 5)[0] || null,
    to: parseAddresses(first(ctx.headers, "to")).map((a) => a.address),
    cc: parseAddresses(first(ctx.headers, "cc")).map((a) => a.address),
    text,
    html,
    attachments: ctx.attachments,
    truncated: ctx.truncated,
  };
}

module.exports = { parseInboundMime, htmlToText, decodeWords, parseParams, parseAddresses, messageIds, LIMITS };
