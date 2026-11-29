/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/documents/model.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Documents & Contracts - pure helpers for the server (no Firebase imports, so node tests use them directly).
 *
 * PART 1 mirrors src/components/documents/documentModel.js (the shared data contract) function for function. Keep the
 * two in step: functions/test/documents.test.js runs both on the same fixtures and fails when they disagree.
 *
 * PART 2 is server-only: signing tokens (only sha256(token) is stored), origin / link checks, the rich-text sanitizer
 * (same allowlist as src/components/documents/render/renderModel.js), block / recipient clean-up at send, merge-tag
 * resolution, what a signer may submit (field values, drawn / typed signatures), pricing -> invoice lines, the final
 * hash, the public (signer) views, expiry and reminder timing.
 *
 * Server-only Document fields (firestore.rules keeps them out of client writes):
 *   token_hashes[]        every signing-link hash that still works (lookup: array-contains)
 *   recipients[].token_hash / prior_token_hashes[] / status / sent_at / viewed_at / signed_at / declined_at / signed_ip
 *   field_values, final_hash, sent_at, sent_by, signing_origin, completed_at, voided_at, void_reason, declined_at,
 *   decline_reason, expired_at, reminder_count, last_reminder_at, payment_pending, payment.invoice_*
 */
const crypto = require("node:crypto");

// =====================================================================================================================
// PART 1 - mirror of documentModel.js
// =====================================================================================================================

const DOCUMENT_KINDS = ["contract", "proposal", "agreement", "other"];
const STATUSES = ["draft", "sent", "viewed", "partially_signed", "completed", "declined", "voided", "expired"];
const RECIPIENT_STATUSES = ["pending", "sent", "viewed", "signed", "declined"];
const EVENTS = ["created", "sent", "viewed", "signed", "declined", "completed", "voided", "expired", "reminder", "resent", "downloaded", "paid"];
const BLOCK_TYPES = ["heading", "text", "image", "table", "pricing", "field", "divider", "page_break"];
const FIELD_KINDS = ["signature", "initials", "date_signed", "text", "date", "checkbox"];
const DEFAULT_ROLES = [
  { id: "client", label: "Client", color: "#3b82f6" },
  { id: "company", label: "Company", color: "#a855f7" },
];

function fieldsOf(blocks = []) {
  return (blocks || []).filter((b) => b?.type === "field" && b.field).map((b) => b.field);
}

function fieldsForRole(blocks, roleId) {
  return fieldsOf(blocks).filter((f) => f.role_id === roleId);
}

/** Money for a pricing block: { subtotal, discount, tax, total } (selected optional items only). */
function pricingTotals(block) {
  const items = (block?.items || []).filter((i) => !i.optional || i.selected);
  const subtotal = items.reduce((s, i) => s + (Number(i.quantity) || 0) * (Number(i.unit_price) || 0), 0);
  const discount = Math.min(subtotal, Math.max(0, Number(block?.discount) || 0));
  const tax = ((subtotal - discount) * Math.max(0, Number(block?.tax_percent) || 0)) / 100;
  const round = (n) => Math.round(n * 100) / 100;
  return { subtotal: round(subtotal), discount: round(discount), tax: round(tax), total: round(subtotal - discount + tax) };
}

/** Problems that stop a document from being sent (array of messages). */
function sendIssues(doc) {
  const issues = [];
  if (!String(doc?.name || "").trim()) issues.push("Give the document a name.");
  if (!(doc?.blocks || []).length) issues.push("The document is empty.");
  const roles = doc?.roles || [];
  const recipients = doc?.recipients || [];
  for (const role of roles) {
    const needs = fieldsForRole(doc.blocks, role.id).length > 0;
    const filled = recipients.some((r) => r.role_id === role.id);
    if (needs && !filled) issues.push(`Add a recipient for "${role.label}" (they have fields to fill).`);
  }
  for (const r of recipients) {
    if (!String(r.name || "").trim()) issues.push("Every recipient needs a name.");
    if ((r.channel || "email") !== "sms" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(r.email || ""))) issues.push(`${r.name || "A recipient"} needs a valid email.`);
    if ((r.channel === "sms" || r.channel === "both") && !String(r.phone || "").trim()) issues.push(`${r.name || "A recipient"} needs a phone number for text messages.`);
  }
  if (!fieldsOf(doc?.blocks).some((f) => f.kind === "signature" || f.kind === "initials") && recipients.length) {
    issues.push("Add at least one signature field.");
  }
  return Array.from(new Set(issues));
}

/** The document status implied by its recipients (server applies this after every sign/decline). */
function statusFromRecipients(doc) {
  if (["voided", "expired", "declined"].includes(doc?.status)) return doc.status;
  const signers = (doc?.recipients || []).filter((r) => fieldsForRole(doc.blocks, r.role_id).length > 0);
  if (!signers.length) return doc?.status || "draft";
  if (signers.some((r) => r.status === "declined")) return "declined";
  if (signers.every((r) => r.status === "signed")) return "completed";
  if (signers.some((r) => r.status === "signed")) return "partially_signed";
  if (signers.some((r) => r.status === "viewed")) return "viewed";
  return doc?.status === "draft" ? "draft" : "sent";
}

/** Sequential signing: may this recipient sign now? (everyone with a lower order has signed) */
function canSignNow(doc, recipientId) {
  const me = (doc?.recipients || []).find((r) => r.id === recipientId);
  if (!me || me.status === "signed" || me.status === "declined") return false;
  if ((doc?.signing_order || "parallel") !== "sequential") return true;
  return (doc.recipients || []).filter((r) => (r.order || 0) < (me.order || 0)).every((r) => r.status === "signed");
}

// =====================================================================================================================
// PART 2 - server only
// =====================================================================================================================

const OPEN_STATUSES = ["sent", "viewed", "partially_signed"];
const DAY_MS = 24 * 60 * 60 * 1000;
const LIMITS = Object.freeze({
  blocks: 500,
  recipients: 10,
  roles: 10,
  name: 200,
  message: 2000,
  heading: 300,
  html: 100000,
  tableRows: 100,
  tableCols: 12,
  cell: 1000,
  pricingItems: 100,
  label: 200,
  text: 500, // a signer's text field
  typed: 80, // a typed signature / initials
  reason: 500, // decline / void reason
  signatureBytes: 150 * 1024, // decoded PNG
  priorTokens: 4, // older links of one recipient that keep working (reminders re-send a fresh link)
});
/** Typed-signature fonts (ids shared with the signing page, renderModel.SIGNATURE_FONTS). */
const SIGNATURE_FONTS = ["flowing", "brush", "casual"];

/** A problem the caller should see. code: HttpsError code; status / reason: for the public endpoint. */
class DocError extends Error {
  constructor(code, message, { status = null, reason = null } = {}) {
    super(message);
    this.name = "DocError";
    this.code = code;
    this.status = status;
    this.reason = reason;
  }
}
const INVALID_LINK = "This link is no longer valid.";
const invalidLink = () => new DocError("not-found", INVALID_LINK, { status: 404, reason: "invalid" });

const str = (v, n) => String(v ?? "").trim().slice(0, n);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const newId = (prefix) => `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(4).toString("hex")}`;
/** An id that is safe in Storage paths and map keys (field ids, recipient ids). */
const safeId = (v, prefix) => (SAFE_ID.test(String(v || "")) ? String(v) : newId(prefix));

// ---- tokens ---------------------------------------------------------------------------------------------------------

/** 32 random bytes, base64url (43 characters). Only its sha256 is ever stored. */
const newToken = () => crypto.randomBytes(32).toString("base64url");
const hashToken = (token) => crypto.createHash("sha256").update(String(token || ""), "utf8").digest("hex");
const isToken = (token) => typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);

/** Every hash that still opens this recipient's link (newest first). */
const validHashes = (r) => [r?.token_hash, ...(Array.isArray(r?.prior_token_hashes) ? r.prior_token_hashes : [])].filter(Boolean);
/** The flat lookup list for the Document. */
const allTokenHashes = (recipients) => Array.from(new Set((recipients || []).flatMap(validHashes)));

/** The recipient with a fresh link. keep: older links keep working (reminders); otherwise they stop (rotation). */
function withNewToken(recipient, { keep = true } = {}) {
  const token = newToken();
  const prior = keep ? validHashes(recipient).slice(0, LIMITS.priorTokens) : [];
  return { token, recipient: { ...recipient, token_hash: hashToken(token), prior_token_hashes: prior } };
}

// ---- origins and links ----------------------------------------------------------------------------------------------

/**
 * The web app origin signing links point at: https (any host - agencies use their own domains), or http on
 * localhost / 127.0.0.1 (emulator). Null for anything else (paths, credentials, other schemes).
 */
function cleanOrigin(raw) {
  let u;
  try {
    u = new URL(String(raw || "").trim());
  } catch {
    return null;
  }
  if (u.username || u.password || u.search || u.hash || (u.pathname && u.pathname !== "/")) return null;
  if (u.protocol === "https:" && u.hostname) return u.origin;
  if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) return u.origin;
  return null;
}

const signingUrl = (origin, token) => `${String(origin).replace(/\/+$/, "")}/sign/${token}`;
const payUrlFor = (origin, invoiceToken) => (origin && invoiceToken ? `${String(origin).replace(/\/+$/, "")}/pay/invoice/${invoiceToken}` : null);

// ---- rich text (same allowlist as renderModel.sanitizeHtml) ---------------------------------------------------------

const ALLOWED_TAGS = new Set([
  "p", "br", "strong", "b", "em", "i", "u", "s", "strike", "del", "ins", "sub", "sup", "span", "div", "small", "mark",
  "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "code", "a", "img", "hr",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "colgroup", "col",
]);
const VOID_TAGS = new Set(["br", "hr", "img", "col"]);
const DROP_WITH_CONTENT = new Set([
  "script", "style", "iframe", "frame", "frameset", "object", "embed", "applet", "noscript", "noembed", "noframes",
  "template", "textarea", "select", "option", "title", "head", "svg", "math", "xmp", "plaintext", "audio", "video", "canvas",
]);
const GLOBAL_ATTRS = new Set(["class", "style", "title", "dir"]);
const TAG_ATTRS = {
  a: new Set(["href", "target", "rel"]),
  img: new Set(["src", "alt", "width", "height"]),
  td: new Set(["colspan", "rowspan"]),
  th: new Set(["colspan", "rowspan", "scope"]),
  ol: new Set(["start"]),
  li: new Set(["data-list"]),
  col: new Set(["span"]),
};
const STYLE_PROPS = new Set([
  "color", "background-color", "text-align", "font-weight", "font-style", "text-decoration", "text-decoration-line",
  "font-size", "line-height", "padding-left", "margin-left",
]);
const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", colon: ":", tab: "\t", newline: "\n",
  lpar: "(", rpar: ")", sol: "/", bsol: "\\", period: ".", comma: ",", semi: ";", equals: "=", excl: "!",
};

function decodeEntities(input) {
  return String(input ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, ref) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
      try { return String.fromCodePoint(code); } catch { return ""; }
    }
    const named = NAMED_ENTITIES[ref.toLowerCase()];
    return named !== undefined ? named : m;
  });
}

function escapeHtml(input) {
  return String(input ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const SAFE_IMAGE_DATA = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;

/** A URL safe for href / src, or "". Links: http(s), mailto, tel, relative. Images: http(s), relative, raster data:. */
function safeUrl(raw, { image = false } = {}) {
  const value = decodeEntities(raw).trim();
  if (!value) return "";
  const probe = value.replace(/[\u0000- \u007f-\u009f]+/g, "").toLowerCase();
  const scheme = probe.match(/^([a-z][a-z0-9+.-]*):/);
  if (!scheme) return probe.startsWith("\\") ? "" : value;
  const s = scheme[1];
  if (s === "http" || s === "https") return value;
  if (!image && (s === "mailto" || s === "tel")) return value;
  if (image && s === "data" && SAFE_IMAGE_DATA.test(value)) return value.replace(/\s+/g, "");
  return "";
}

function sanitizeStyle(style) {
  const out = [];
  for (const decl of String(style).split(";")) {
    const idx = decl.indexOf(":");
    if (idx < 0) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (!STYLE_PROPS.has(prop) || !val) continue;
    if (!/^[#(),.%\w\s-]+$/.test(val) || /url|expression|javascript|var\s*\(|@import/i.test(val)) continue;
    out.push(`${prop}: ${val}`);
  }
  return out.join("; ");
}

function cleanAttr(name, rawValue) {
  const value = decodeEntities(rawValue ?? "");
  switch (name) {
    case "href": return safeUrl(value) || null;
    case "src": return safeUrl(value, { image: true }) || null;
    case "class": {
      const tokens = value.split(/\s+/).filter((t) => /^ql-[a-z0-9-]+$/i.test(t));
      return tokens.length ? tokens.join(" ") : null;
    }
    case "style": return sanitizeStyle(value) || null;
    case "target": return value === "_blank" ? "_blank" : null;
    case "rel": return null;
    case "dir": return /^(ltr|rtl|auto)$/i.test(value) ? value.toLowerCase() : null;
    case "width":
    case "height": return /^\d{1,4}%?$/.test(value.trim()) ? value.trim() : null;
    case "colspan":
    case "rowspan":
    case "span":
    case "start": {
      const n = parseInt(value, 10);
      return Number.isFinite(n) && n >= 0 && n <= 1000 ? String(n) : null;
    }
    case "scope": return /^(row|col|rowgroup|colgroup)$/i.test(value) ? value.toLowerCase() : null;
    case "data-list": return /^[a-z]+$/i.test(value) ? value : null;
    default: return value;
  }
}

const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/y;
const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/**
 * Allowlist HTML sanitizer for text blocks: unknown tags are dropped (their text kept), scripts / styles / frames are
 * removed with their content, attributes are filtered per tag, URLs checked, stray "<" escaped and the output balanced.
 */
function sanitizeHtml(input) {
  const html = String(input ?? "").slice(0, LIMITS.html);
  let out = "";
  const stack = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) { out += html.slice(i).replace(/>/g, "&gt;"); break; }
    if (lt > i) out += html.slice(i, lt).replace(/>/g, "&gt;");
    i = lt;
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[i + 1] === "!" || html[i + 1] === "?") {
      const end = html.indexOf(">", i);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    TAG_RE.lastIndex = i;
    const m = TAG_RE.exec(html);
    if (!m) { out += "&lt;"; i += 1; continue; }
    i = TAG_RE.lastIndex;
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    if (DROP_WITH_CONTENT.has(tag)) {
      if (!closing && !(m[4] && (tag === "svg" || tag === "math"))) {
        const close = new RegExp(`</${tag}\\s*>`, "ig");
        close.lastIndex = i;
        const found = close.exec(html);
        i = found ? close.lastIndex : html.length;
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) continue;
    if (closing) {
      const at = stack.lastIndexOf(tag);
      if (at < 0) continue;
      while (stack.length > at) out += `</${stack.pop()}>`;
      continue;
    }
    const allowed = TAG_ATTRS[tag];
    const attrs = [];
    let blank = false;
    ATTR_RE.lastIndex = 0;
    let a;
    const seen = new Set();
    while ((a = ATTR_RE.exec(m[3] || ""))) {
      const name = a[1].toLowerCase();
      if (seen.has(name) || !(GLOBAL_ATTRS.has(name) || allowed?.has(name))) continue;
      seen.add(name);
      const value = cleanAttr(name, a[2] ?? a[3] ?? a[4] ?? "");
      if (value === null) continue;
      if (name === "target") blank = true;
      attrs.push(` ${name}="${escapeHtml(value)}"`);
    }
    if (tag === "a" && blank) attrs.push(' rel="noopener noreferrer"');
    out += `<${tag}${attrs.join("")}>`;
    if (!VOID_TAGS.has(tag)) stack.push(tag);
  }
  while (stack.length) out += `</${stack.pop()}>`;
  return out;
}

// ---- blocks, roles, recipients (clean-up at send) -------------------------------------------------------------------

const num = (v, min, max, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

function cleanField(raw, usedIds) {
  const f = isPlainObject(raw) ? raw : {};
  let id = safeId(f.id, "fld");
  while (usedIds.has(id)) id = `${id.slice(0, 58)}_${crypto.randomBytes(2).toString("hex")}`;
  usedIds.add(id);
  return {
    id,
    kind: FIELD_KINDS.includes(f.kind) ? f.kind : "text",
    label: str(f.label, LIMITS.label),
    required: f.required === true,
    role_id: str(f.role_id, 64),
    ...(f.placeholder ? { placeholder: str(f.placeholder, LIMITS.label) } : {}),
  };
}

/** Blocks as stored after send: known types only, every value capped, rich text sanitized, field ids unique. */
function cleanBlocks(blocks) {
  const usedFieldIds = new Set();
  const usedBlockIds = new Set();
  const out = [];
  for (const raw of (Array.isArray(blocks) ? blocks : []).slice(0, LIMITS.blocks)) {
    if (!isPlainObject(raw) || !BLOCK_TYPES.includes(raw.type)) continue;
    let id = safeId(raw.id, "blk");
    while (usedBlockIds.has(id)) id = `${id.slice(0, 58)}_${crypto.randomBytes(2).toString("hex")}`;
    usedBlockIds.add(id);
    const type = raw.type;
    switch (type) {
      case "heading":
        out.push({ id, type, text: str(raw.text, LIMITS.heading), level: [1, 2, 3].includes(Number(raw.level)) ? Number(raw.level) : 2 });
        break;
      case "text":
        out.push({ id, type, html: sanitizeHtml(raw.html) });
        break;
      case "image":
        out.push({ id, type, url: safeUrl(str(raw.url, 4000), { image: true }), alt: str(raw.alt, 300), width: raw.width === "half" ? "half" : "full" });
        break;
      case "table": {
        const rows = (Array.isArray(raw.rows) ? raw.rows : []).slice(0, LIMITS.tableRows)
          .map((row) => (Array.isArray(row) ? row : Array.isArray(row?.cells) ? row.cells : []).slice(0, LIMITS.tableCols).map((c) => String(c ?? "").slice(0, LIMITS.cell)));
        out.push({ id, type, header: raw.header !== false, rows });
        break;
      }
      case "pricing": {
        const usedItems = new Set();
        const items = (Array.isArray(raw.items) ? raw.items : []).slice(0, LIMITS.pricingItems).filter(isPlainObject).map((i) => {
          let itemId = safeId(i.id, "itm");
          while (usedItems.has(itemId)) itemId = `${itemId.slice(0, 58)}_${crypto.randomBytes(2).toString("hex")}`;
          usedItems.add(itemId);
          return {
            id: itemId,
            ...(i.product_id ? { product_id: str(i.product_id, 64) } : {}),
            name: str(i.name, 200),
            description: str(i.description, 1000),
            quantity: num(i.quantity, 0, 1000000),
            unit_price: num(i.unit_price, 0, 100000000),
            ...(i.optional ? { optional: true, selected: i.selected === true } : {}),
          };
        });
        out.push({
          id, type, items,
          currency: /^[A-Za-z]{3}$/.test(String(raw.currency || "")) ? String(raw.currency).toUpperCase() : "USD",
          show_total: raw.show_total !== false,
          tax_percent: num(raw.tax_percent, 0, 100),
          ...(raw.discount ? { discount: num(raw.discount, 0, 100000000) } : {}),
        });
        break;
      }
      case "field":
        out.push({ id, type, field: cleanField(raw.field, usedFieldIds) });
        break;
      default:
        out.push({ id, type });
    }
  }
  return out;
}

function cleanRoles(roles) {
  const out = [];
  const seen = new Set();
  for (const r of (Array.isArray(roles) ? roles : []).slice(0, LIMITS.roles)) {
    if (!isPlainObject(r) || !SAFE_ID.test(String(r.id || "")) || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({ id: r.id, label: str(r.label, 80) || r.id, color: /^#[0-9a-f]{3,8}$/i.test(String(r.color || "")) ? r.color : "#64748b" });
  }
  return out.length ? out : clone(DEFAULT_ROLES);
}

const CHANNELS = ["email", "sms", "both"];

/** Recipients as stored at send (signing state reset; the server sets status / tokens next). */
function cleanRecipients(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).filter(isPlainObject).slice(0, LIMITS.recipients).map((r, i) => {
    let id = safeId(r.id, "rcp");
    while (seen.has(id)) id = newId("rcp");
    seen.add(id);
    const order = Math.round(Number(r.order));
    return {
      id,
      role_id: str(r.role_id, 64),
      contact_id: r.contact_id ? str(r.contact_id, 128) : null,
      ...(r.user_id ? { user_id: str(r.user_id, 128) } : {}),
      name: str(r.name, 120),
      email: str(r.email, 254).toLowerCase(),
      phone: str(r.phone, 40),
      order: Number.isFinite(order) && order >= 1 ? Math.min(order, 100) : i + 1,
      channel: CHANNELS.includes(r.channel) ? r.channel : "email",
      status: "pending",
      sent_at: null,
      viewed_at: null,
      signed_at: null,
      declined_at: null,
      token_hash: null,
      prior_token_hashes: [],
    };
  });
}

function cleanReminders(r) {
  const x = isPlainObject(r) ? r : {};
  const every = Math.round(Number(x.every_days));
  const max = Math.round(Number(x.max));
  return {
    enabled: x.enabled === true,
    every_days: Number.isFinite(every) ? Math.min(30, Math.max(1, every)) : 3,
    max: Number.isFinite(max) ? Math.min(10, Math.max(1, max)) : 3,
  };
}

/** payment as stored at send (the invoice fields are always cleared: only the server sets them, at completion). */
function cleanPayment(p) {
  const x = isPlainObject(p) ? p : {};
  const items = (Array.isArray(x.items) ? x.items : []).filter(isPlainObject).slice(0, LIMITS.pricingItems).map((i) => ({
    ...(i.product_id ? { product_id: str(i.product_id, 64) } : {}),
    name: str(i.name, 200) || "Item",
    quantity: num(i.quantity, 0, 1000000),
    unit_price: num(i.unit_price, 0, 100000000),
  }));
  return {
    enabled: x.enabled === true,
    items,
    currency: /^[A-Za-z]{3}$/.test(String(x.currency || "")) ? String(x.currency).toUpperCase() : "USD",
    collect: "after_signing",
    invoice_id: null,
    invoice_number: null,
    invoice_token: null,
  };
}

// ---- merge tags -----------------------------------------------------------------------------------------------------

/** Every text a block can hold merge tags in (to know what merge data to load). */
function mergeTexts(doc) {
  const texts = [doc?.name, doc?.message];
  for (const b of doc?.blocks || []) {
    if (b.type === "heading") texts.push(b.text);
    else if (b.type === "text") texts.push(b.html);
    else if (b.type === "table") for (const row of b.rows || []) texts.push(...(Array.isArray(row) ? row : row?.cells || []));
    else if (b.type === "pricing") for (const i of b.items || []) texts.push(i.name, i.description);
  }
  return texts.filter((t) => typeof t === "string" && t.includes("{{"));
}

/**
 * Blocks with merge tags resolved. render(text, { html }) -> string; html text is rendered with escaped values and
 * sanitized again afterwards.
 */
function resolveBlocks(blocks, render) {
  const plain = (t, n) => (typeof t === "string" && t.includes("{{") ? String(render(t, { html: false })).slice(0, n) : t);
  return (blocks || []).map((b) => {
    switch (b.type) {
      case "heading": return { ...b, text: plain(b.text, LIMITS.heading) };
      case "text": return b.html && b.html.includes("{{") ? { ...b, html: sanitizeHtml(render(b.html, { html: true })) } : b;
      case "table": return { ...b, rows: (b.rows || []).map((row) => (Array.isArray(row) ? row : row?.cells || []).map((c) => plain(c, LIMITS.cell))) };
      case "pricing": return { ...b, items: (b.items || []).map((i) => ({ ...i, name: plain(i.name, 200), description: plain(i.description, 1000) })) };
      default: return b;
    }
  });
}

// ---- signing state --------------------------------------------------------------------------------------------------

/** Recipients whose role has fields (observers - roles without fields - only receive the document). */
const signersOf = (doc) => (doc?.recipients || []).filter((r) => fieldsForRole(doc.blocks, r.role_id).length > 0);
const isSigner = (doc, r) => Boolean(r) && fieldsForRole(doc?.blocks, r.role_id).length > 0;

/**
 * canSignNow, deciding the turn among signers only: an observer with a lower order never signs, so counting them
 * (as the shared canSignNow does) would stop a sequential document for good.
 */
const turnOf = (doc, recipientId) => canSignNow({ ...doc, recipients: signersOf(doc) }, recipientId);

/** Who gets the document when it is sent: observers always, signers whose turn it is. */
const notifiedAtSend = (doc, r) => !isSigner(doc, r) || turnOf(doc, r.id);

/** The recipient a token hash opens, or null. */
function recipientForHash(doc, hash) {
  if (!hash) return null;
  return (doc?.recipients || []).find((r) => validHashes(r).includes(hash)) || null;
}

const isExpired = (doc, nowMs) => {
  const at = Date.parse(doc?.expires_at || "");
  return Number.isFinite(at) && at <= nowMs;
};

/** Is an automatic reminder due? (enabled, under the max, every_days since the last one / the send; 12 h slack for the daily job) */
function reminderDue(doc, nowMs) {
  const r = doc?.reminders;
  if (!r || r.enabled !== true || !OPEN_STATUSES.includes(doc.status)) return false;
  const every = Math.round(Number(r.every_days));
  const max = Math.round(Number(r.max));
  if (!(every >= 1) || !(max >= 1) || (Number(doc.reminder_count) || 0) >= max) return false;
  const last = Date.parse(doc.last_reminder_at || doc.sent_at || "");
  return Number.isFinite(last) && nowMs - last >= every * DAY_MS - DAY_MS / 2;
}

// ---- what a signer submits ------------------------------------------------------------------------------------------

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isIsoDate(v) {
  const m = ISO_DATE.exec(String(v || ""));
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** A drawn signature: "data:image/png;base64,..." -> Buffer (real PNG, <= 150 KB), else an error message. */
function parseDrawnPng(dataUrl) {
  const s = String(dataUrl || "");
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(s);
  if (!m) return { error: "Draw your signature again." };
  const b64 = m[1].replace(/\s+/g, "");
  if (b64.length > Math.ceil((LIMITS.signatureBytes * 4) / 3) + 8) return { error: "That drawing is too large. Clear it and try again." };
  const buf = Buffer.from(b64, "base64");
  if (!buf.length || buf.length > LIMITS.signatureBytes) return { error: "That drawing is too large. Clear it and try again." };
  if (buf.length < 64 || !buf.subarray(0, 8).equals(PNG_MAGIC)) return { error: "Draw your signature again." };
  return { buffer: buf };
}

/** A signature / initials submission -> { draw: Buffer } | { typed: { type, text, font } } | { error }. */
function readSignature(sig, kind) {
  const what = kind === "initials" ? "initials" : "signature";
  if (!isPlainObject(sig)) return { error: `Add your ${what}.` };
  if (sig.type === "draw") {
    const p = parseDrawnPng(sig.data);
    return p.error ? { error: p.error } : { draw: p.buffer };
  }
  if (sig.type === "type") {
    const text = String(sig.text ?? "").replace(/\s+/g, " ").trim();
    if (!text) return { error: `Type your ${what}.` };
    if (text.length > LIMITS.typed) return { error: `Keep the typed ${what} under ${LIMITS.typed} characters.` };
    const font = sig.font === undefined || sig.font === null || sig.font === "" ? SIGNATURE_FONTS[0] : String(sig.font);
    if (!SIGNATURE_FONTS.includes(font)) return { error: "Pick one of the signature styles." };
    return { typed: { type: "type", text, font } };
  }
  return { error: `Add your ${what}.` };
}

const pricingKey = (blockId, itemId) => `pricing:${blockId}:${itemId}`;

/**
 * Checks one signer's POST /sign body against their role's fields.
 * -> { values: { fieldId: value }, images: [{ fieldId, buffer }], pricing: { key: boolean } }   (throws DocError)
 *   text <= 500 characters, date YYYY-MM-DD, checkbox boolean (a required one must be ticked), date_signed is set by
 *   the server, signature / initials from body.signature / body.initials (or a per-field object in values):
 *   drawn PNG (<= 150 KB, real PNG) or typed text (<= 80 characters) in an allowed font.
 *   "pricing:<blockId>:<itemId>" keys pick optional pricing items (booleans).
 */
function validateSubmission(doc, recipient, body, { todayIso }) {
  const bad = (msg, field = null) => new DocError("invalid-argument", msg, { status: 400, reason: field ? `field:${field}` : "invalid_value" });
  if (body?.consent !== true) throw new DocError("invalid-argument", "Please agree to use electronic signatures before signing.", { status: 400, reason: "consent" });
  const fields = fieldsForRole(doc.blocks, recipient.role_id);
  const mine = new Map(fields.map((f) => [f.id, f]));
  const input = isPlainObject(body?.values) ? body.values : {};
  const out = { values: {}, images: [], pricing: {} };

  const optionalItems = new Set();
  for (const b of doc.blocks || []) if (b.type === "pricing") for (const i of b.items || []) if (i.optional) optionalItems.add(pricingKey(b.id, i.id));

  for (const [key, value] of Object.entries(input)) {
    if (key.startsWith("pricing:")) {
      if (!optionalItems.has(key) || typeof value !== "boolean") throw bad("One of the price options isn't valid.");
      out.pricing[key] = value;
      continue;
    }
    if (!mine.has(key)) throw bad("One of the fields isn't yours to fill.");
  }

  const sigCache = {};
  for (const f of fields) {
    const raw = input[f.id];
    switch (f.kind) {
      case "date_signed":
        out.values[f.id] = todayIso;
        break;
      case "text": {
        if (raw !== undefined && raw !== null && typeof raw !== "string") throw bad(`"${f.label || "Text"}" must be text.`, f.id);
        const v = String(raw ?? "").trim();
        if (v.length > LIMITS.text) throw bad(`Keep "${f.label || "this field"}" under ${LIMITS.text} characters.`, f.id);
        if (!v && f.required) throw bad(`Fill in "${f.label || "the required field"}".`, f.id);
        if (v) out.values[f.id] = v;
        break;
      }
      case "date": {
        const v = String(raw ?? "").trim();
        if (v && !isIsoDate(v)) throw bad(`Enter a valid date for "${f.label || "the date"}".`, f.id);
        if (!v && f.required) throw bad(`Fill in "${f.label || "the date"}".`, f.id);
        if (v) out.values[f.id] = v;
        break;
      }
      case "checkbox": {
        if (raw !== undefined && raw !== null && typeof raw !== "boolean") throw bad(`"${f.label || "Checkbox"}" must be ticked or not.`, f.id);
        if (f.required && raw !== true) throw bad(`Tick "${f.label || "the box"}" to continue.`, f.id);
        if (typeof raw === "boolean") out.values[f.id] = raw;
        break;
      }
      case "signature":
      case "initials": {
        const shared = f.kind === "initials" ? body?.initials : body?.signature;
        const given = isPlainObject(raw) ? raw : shared;
        if (!given) {
          if (f.required) throw bad(f.kind === "initials" ? "Add your initials." : "Add your signature.", f.id);
          break;
        }
        const cacheKey = given === shared ? `shared:${f.kind}` : `field:${f.id}`;
        const sig = sigCache[cacheKey] || (sigCache[cacheKey] = readSignature(given, f.kind));
        if (sig.error) throw bad(sig.error, f.id);
        if (sig.draw) out.images.push({ fieldId: f.id, buffer: sig.draw });
        else out.values[f.id] = { ...sig.typed };
        break;
      }
      default:
        break;
    }
  }
  return out;
}

// ---- pricing -> invoice ---------------------------------------------------------------------------------------------

/** Pricing blocks with the signers' optional-item choices (field_values "pricing:<block>:<item>") applied. */
function effectiveBlocks(blocks, fieldValues = {}) {
  return (blocks || []).map((b) => {
    if (b.type !== "pricing") return b;
    const items = (b.items || []).map((i) => {
      if (!i.optional) return i;
      const choice = fieldValues?.[pricingKey(b.id, i.id)]?.value;
      return { ...i, selected: typeof choice === "boolean" ? choice : Boolean(i.selected) };
    });
    return { ...b, items };
  });
}

/** Sum of every pricing block (after choices). */
function documentTotal(doc) {
  const blocks = effectiveBlocks(doc?.blocks, doc?.field_values).filter((b) => b.type === "pricing");
  return Math.round(blocks.reduce((s, b) => s + pricingTotals(b).total, 0) * 100) / 100;
}

const cents = (amount) => Math.round((Number(amount) || 0) * 100);

/** The Payments module's totals (billing/payments.js computeTotals without a coupon). */
function invoiceTotalCents(items, discountPercent, taxPercent) {
  const subtotal = items.reduce((s, i) => s + i.qty * i.unit_cents, 0);
  const manual = Math.round(subtotal * (Number(discountPercent || 0) / 100));
  const tax = Math.round((subtotal - manual) * (Number(taxPercent || 0) / 100));
  return subtotal - manual + tax;
}

/** One invoice line from a priced item (fractional quantities become one line for the full amount). */
function invoiceLine(name, quantity, unitPrice, productId) {
  const q = Number(quantity) || 0;
  const label = String(name || "").trim().slice(0, 120) || "Item";
  const base = { name: label, product_id: productId || null };
  if (Number.isInteger(q) && q >= 1 && q <= 10000) return { ...base, qty: q, unit_cents: cents(unitPrice) };
  return { ...base, name: `${label} (${q} × ${Number(unitPrice) || 0})`.slice(0, 120), qty: 1, unit_cents: cents(q * (Number(unitPrice) || 0)) };
}

/**
 * The invoice to create when a document with payment is completed:
 * { items: [{ name, qty, unit_cents, product_id }], discount_percent, tax_percent, total_cents } | null (nothing to pay).
 * One pricing block keeps its lines, discount and tax; several blocks (or totals the invoice can't reproduce) become one
 * line per block for its total; without pricing blocks, payment.items are used.
 */
function invoiceDraftFor(doc) {
  const blocks = effectiveBlocks(doc?.blocks, doc?.field_values).filter((b) => b.type === "pricing");
  if (blocks.length) {
    const totals = blocks.map(pricingTotals);
    const wantCents = totals.reduce((s, t) => s + cents(t.total), 0);
    if (wantCents <= 0) return null;
    if (blocks.length === 1) {
      const b = blocks[0];
      const t = totals[0];
      const items = (b.items || []).filter((i) => (!i.optional || i.selected) && (Number(i.quantity) || 0) > 0)
        .map((i) => invoiceLine(i.name, i.quantity, i.unit_price, i.product_id));
      const subtotalCents = items.reduce((s, i) => s + i.qty * i.unit_cents, 0);
      const discountPercent = subtotalCents > 0 ? Math.round((cents(t.discount) / subtotalCents) * 1000000) / 10000 : 0;
      const taxPercent = Math.max(0, Number(b.tax_percent) || 0);
      if (items.length && items.length <= 50 && discountPercent <= 100 && Math.abs(invoiceTotalCents(items, discountPercent, taxPercent) - wantCents) <= 1) {
        return { items, discount_percent: discountPercent, tax_percent: taxPercent, total_cents: invoiceTotalCents(items, discountPercent, taxPercent) };
      }
    }
    const items = blocks.slice(0, 50).map((b, i) => {
      const first = (b.items || []).find((x) => (!x.optional || x.selected) && String(x.name || "").trim());
      const name = blocks.length === 1 ? String(doc?.name || "Document") : first ? `${first.name}${(b.items || []).length > 1 ? " and more" : ""}` : `${doc?.name || "Document"} (${i + 1})`;
      return { name: String(name).slice(0, 120), qty: 1, unit_cents: cents(totals[i].total), product_id: null };
    }).filter((i) => i.unit_cents > 0);
    return { items, discount_percent: 0, tax_percent: 0, total_cents: items.reduce((s, i) => s + i.unit_cents, 0) };
  }
  const items = (doc?.payment?.items || []).filter((i) => (Number(i.quantity) || 0) > 0 && (Number(i.unit_price) || 0) > 0)
    .slice(0, 50).map((i) => invoiceLine(i.name, i.quantity, i.unit_price, i.product_id));
  const total = items.reduce((s, i) => s + i.qty * i.unit_cents, 0);
  return total > 0 ? { items, discount_percent: 0, tax_percent: 0, total_cents: total } : null;
}

// ---- final hash -----------------------------------------------------------------------------------------------------

/** JSON with object keys sorted at every level (stable across runs). */
function canonicalJson(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

/** sha256 of the completed content: blocks + every value + who signed when. */
function finalHashOf(doc, docId) {
  const recipients = [...(doc?.recipients || [])]
    .sort((a, b) => (a.order || 0) - (b.order || 0) || String(a.id).localeCompare(String(b.id)))
    .map((r) => ({ id: r.id, name: r.name || "", role_id: r.role_id || "", signed_at: r.signed_at || null }));
  const values = {};
  for (const [k, v] of Object.entries(doc?.field_values || {})) values[k] = { value: v?.value ?? null, recipient_id: v?.recipient_id || null, at: v?.at || null };
  const payload = { document_id: docId || null, name: doc?.name || "", blocks: doc?.blocks || [], values, recipients };
  return crypto.createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex");
}

// ---- public (signer) views ------------------------------------------------------------------------------------------

const flatValues = (fieldValues) => {
  const out = {};
  for (const [k, v] of Object.entries(fieldValues || {})) out[k] = isPlainObject(v) && "value" in v ? v.value : v;
  return out;
};

/** { name, logo_url } of the sending sub-account (logo only when it is a safe image URL). */
function publicCompany(company) {
  const c = isPlainObject(company) ? company : { name: company };
  const logo = safeUrl(String(c.logo_url || ""), { image: true });
  return { name: String(c.name || "").slice(0, 200), logo_url: /^https:\/\//i.test(logo) ? logo : null };
}

/** Why this recipient can't sign right now (a short code the signing page maps to a screen), or null. */
function blockedReason(doc, me, nowMs) {
  if (doc.status === "voided") return "voided";
  if (doc.status === "completed") return "completed";
  if (me.status === "declined" || doc.status === "declined") return "declined";
  if (doc.status === "expired" || (OPEN_STATUSES.includes(doc.status) && isExpired(doc, nowMs))) return "expired";
  if (!OPEN_STATUSES.includes(doc.status)) return "unavailable";
  if (me.status === "signed") return "signed";
  if (!isSigner(doc, me)) return "nothing_to_sign";
  if (!turnOf(doc, me.id)) return "waiting_for_turn";
  return null;
}

function publicPayment(doc) {
  const p = doc?.payment;
  if (!p || p.enabled !== true) return undefined;
  return {
    enabled: true,
    currency: p.currency || "USD",
    items: (p.items || []).map((i) => ({ name: i.name, quantity: i.quantity, unit_price: i.unit_price })),
    total: documentTotal(doc) || Math.round((p.items || []).reduce((s, i) => s + (Number(i.quantity) || 0) * (Number(i.unit_price) || 0), 0) * 100) / 100,
  };
}

/**
 * GET /doc for one recipient. Never includes token hashes, other recipients' emails / phones / IPs, the creator or
 * any other internal field.
 */
function publicView(doc, docId, me, { nowMs, company = null, payUrl = null }) {
  const reason = blockedReason(doc, me, nowMs);
  const status = doc.status !== "expired" && OPEN_STATUSES.includes(doc.status) && isExpired(doc, nowMs) ? "expired" : doc.status;
  const payment = publicPayment(doc);
  return {
    document: {
      id: docId,
      name: doc.name || "",
      kind: doc.kind || "other",
      status,
      blocks: doc.blocks || [],
      roles: doc.roles || [],
      signing_order: doc.signing_order === "sequential" ? "sequential" : "parallel",
      expires_at: doc.expires_at || null,
      sent_at: doc.sent_at || null,
      completed_at: doc.completed_at || null,
      ...(doc.message ? { message: doc.message } : {}),
      ...(payment ? { payment } : {}),
    },
    company: publicCompany(company),
    me: { recipient_id: me.id, role_id: me.role_id, name: me.name || "", status: me.status },
    recipients: (doc.recipients || []).map((r) => ({ id: r.id, name: r.name || "", role_id: r.role_id, status: r.status, signed_at: r.signed_at || null })),
    values: flatValues(doc.field_values),
    canSign: !reason,
    ...(reason ? { reason } : {}),
    ...(payUrl ? { payUrl } : {}),
  };
}

/** "ja***@example.com" */
function maskEmail(email) {
  const s = String(email || "").trim();
  const at = s.lastIndexOf("@");
  if (at < 1) return "";
  const local = s.slice(0, at);
  return `${local.length > 3 ? `${local[0]}***${local[local.length - 1]}` : `${local[0]}***`}@${s.slice(at + 1)}`;
}

/** GET /final: the completed document, every value and the audit trail (for the signed copy + certificate). */
function finalView(doc, docId, me, events, { company = null, payUrl = null, values = null }) {
  return {
    document: {
      id: docId,
      name: doc.name || "",
      kind: doc.kind || "other",
      status: doc.status,
      blocks: doc.blocks || [],
      roles: doc.roles || [],
      signing_order: doc.signing_order === "sequential" ? "sequential" : "parallel",
      sent_at: doc.sent_at || null,
      completed_at: doc.completed_at || null,
      final_hash: doc.final_hash || null,
    },
    company: publicCompany(company),
    me: { recipient_id: me.id, role_id: me.role_id, name: me.name || "", status: me.status },
    recipients: (doc.recipients || []).map((r) => ({
      id: r.id, name: r.name || "", role_id: r.role_id, status: r.status, signed_at: r.signed_at || null,
      email: maskEmail(r.email), ...(r.signed_ip ? { ip: r.signed_ip, signed_ip: r.signed_ip } : {}),
    })),
    values: values || flatValues(doc.field_values),
    events: (events || [])
      .filter((e) => EVENTS.includes(e.type) && e.type !== "downloaded")
      .sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")))
      .map((e) => ({ type: e.type, at: e.at || null, recipient_id: e.recipient_id || null, ...(e.ip ? { ip: e.ip } : {}) })),
    ...(payUrl ? { payUrl } : {}),
  };
}

/** Fingerprint of what a draft send depends on (a draft edited while it is being sent is not sent stale). */
function draftFingerprint(doc) {
  const pick = {
    name: doc?.name, blocks: doc?.blocks, roles: doc?.roles, recipients: doc?.recipients, signing_order: doc?.signing_order,
    expires_at: doc?.expires_at, reminders: doc?.reminders, payment: doc?.payment, message: doc?.message, contact_id: doc?.contact_id,
  };
  return crypto.createHash("sha256").update(canonicalJson(pick), "utf8").digest("hex");
}

/** Firestore rejects nested arrays: table rows are stored as { cells } (see src/components/documents/documentModel.js). */
function toStoredBlocks(blocks) {
  return (Array.isArray(blocks) ? blocks : []).map((b) => (b && b.type === "table"
    ? { ...b, rows: (b.rows || []).map((r) => ({ cells: (Array.isArray(r) ? r : r?.cells || []).map((c) => String(c ?? "")) })) }
    : b));
}

module.exports = {
  toStoredBlocks,
  // mirror
  DOCUMENT_KINDS, STATUSES, RECIPIENT_STATUSES, EVENTS, BLOCK_TYPES, FIELD_KINDS, DEFAULT_ROLES,
  fieldsOf, fieldsForRole, pricingTotals, sendIssues, statusFromRecipients, canSignNow,
  // server
  OPEN_STATUSES, DAY_MS, LIMITS, SIGNATURE_FONTS, CHANNELS, DocError, INVALID_LINK, invalidLink,
  newId, safeId, clone, isPlainObject, str,
  newToken, hashToken, isToken, validHashes, allTokenHashes, withNewToken,
  cleanOrigin, signingUrl, payUrlFor,
  decodeEntities, escapeHtml, safeUrl, sanitizeHtml,
  cleanBlocks, cleanRoles, cleanRecipients, cleanReminders, cleanPayment,
  mergeTexts, resolveBlocks,
  signersOf, isSigner, turnOf, notifiedAtSend, recipientForHash, isExpired, reminderDue,
  isIsoDate, parseDrawnPng, readSignature, pricingKey, validateSubmission,
  effectiveBlocks, documentTotal, invoiceDraftFor, invoiceTotalCents,
  canonicalJson, finalHashOf,
  flatValues, blockedReason, publicCompany, publicView, finalView, maskEmail, draftFingerprint,
};
