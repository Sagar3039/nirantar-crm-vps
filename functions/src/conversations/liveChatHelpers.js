/**
 * Website chat widget: pure helpers shared by the chatWidgetApi endpoint and the tests (no Firebase imports).
 * The settings page keeps a mirror of normalizeWidget / isWithinBusinessHours / contrastText in
 * src/components/settings/subaccount/chatWidgetModel.js; tests/chat-widget.test.js checks they agree.
 *
 * ChatWidget/{widgetId} (written by the settings page, read here):
 *   { sub_account_id, agency_id, name, enabled, color, position: "left"|"right", title, welcome_message,
 *     agent_name, agent_avatar_url, collect: { name, email, phone: "off"|"optional"|"required" },
 *     ask_mode: "before"|"after", offline_message,
 *     business_hours: { enabled, timezone, days: { mon: { open, start: "HH:MM", end: "HH:MM" }, ... } },
 *     allowed_domains: [string] (empty = any website), show_on_sites, show_branding, created_at, updated_at }
 */
const crypto = require("node:crypto");

const COLLECT_FIELDS = ["name", "email", "phone"];
const COLLECT_MODES = ["off", "optional", "required"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MAX_MESSAGE = 2000;
/** A visitor who has not had the chat open for this long gets agent replies by email too. */
const OFFLINE_AFTER_MS = 5 * 60 * 1000;

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

function defaultBusinessHours(timezone = "UTC") {
  const days = {};
  for (const d of DAYS) days[d] = { open: d !== "sat" && d !== "sun", start: "09:00", end: "17:00" };
  return { enabled: false, timezone, days };
}

const DEFAULT_WIDGET = Object.freeze({
  name: "Website chat",
  enabled: true,
  color: "#2563eb",
  position: "right",
  title: "Chat with us",
  welcome_message: "Hi there! Have a question? Send us a message and we'll reply right here.",
  agent_name: "",
  agent_avatar_url: "",
  collect: { name: "optional", email: "optional", phone: "off" },
  ask_mode: "after",
  offline_message: "We're away right now. Leave a message with your email and we'll get back to you.",
  allowed_domains: [],
  show_on_sites: false,
  show_branding: true,
});

const isId = (v) => typeof v === "string" && ID_RE.test(v);
const isEmail = (v) => typeof v === "string" && v.length <= 254 && EMAIL_RE.test(v);

/** One line of text: control characters and line breaks out, trimmed, capped. */
function cleanLine(v, max = 200) {
  if (v === undefined || v === null) return "";
  return String(v).replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Multi-line text (welcome / offline messages): keeps line breaks, drops other control characters. */
function cleanBlock(v, max = 1000) {
  if (v === undefined || v === null) return "";
  return String(v).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max);
}

/** A chat message as typed: line breaks kept, at most two blank lines in a row. Not capped (callers reject > 2000). */
function cleanMessage(v) {
  if (v === undefined || v === null) return "";
  return String(v).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").replace(/\n{4,}/g, "\n\n\n").trim();
}

function isHttpsUrl(v) {
  try {
    return new URL(String(v)).protocol === "https:";
  } catch {
    return false;
  }
}

/** Hostname (lowercase, no port / trailing dot / "*.") from a URL, an origin or a bare domain; "" when invalid. */
function hostOf(value) {
  let s = String(value || "").trim().toLowerCase();
  if (!s || s === "null") return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) {
    try { s = new URL(s).hostname; } catch { return ""; }
  } else {
    s = s.replace(/[/?#].*$/, "").replace(/:\d+$/, "");
  }
  s = s.replace(/^\*\./, "").replace(/\.$/, "").replace(/^\[|\]$/g, "");
  return HOST_RE.test(s) ? s : "";
}

const stripWww = (h) => h.replace(/^www\./, "");

/** Cleans the allowed-domains list: hostnames only, de-duplicated, at most 50. */
function cleanDomains(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const h = hostOf(raw);
    if (h && !out.includes(h)) out.push(h);
    if (out.length >= 50) break;
  }
  return out;
}

/**
 * Whether a page on `host` may show the widget. Empty list = any website. "example.com" also covers www. and every
 * other subdomain; "shop.example.com" covers only that host and its subdomains.
 */
function domainAllowed(allowedDomains, host) {
  const h = stripWww(hostOf(host));
  if (!h) return false;
  const entries = cleanDomains(allowedDomains).map(stripWww);
  if (!entries.length) return true;
  return entries.some((d) => h === d || h.endsWith(`.${d}`));
}

/** Normalised origin ("https://host[:port]") or "". */
function originOf(value) {
  try {
    const u = new URL(String(value || "").trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : "";
  } catch {
    return "";
  }
}

/**
 * Origins that serve the chat window (public/widget/frame.html): this project's Firebase Hosting domains and preview
 * channels, APP_BASE_URL / CHAT_WIDGET_FRAME_ORIGINS (comma-separated, e.g. the CRM's own custom domain) and, in the
 * emulator only, localhost.
 */
function isFrameOrigin(origin, { projectId = "nirantarcrm", extraOrigins = [], emulator = false } = {}) {
  const o = originOf(origin);
  if (!o || o !== String(origin).trim().replace(/\/+$/, "")) return false;
  const u = new URL(o);
  if (emulator && u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname)) return true;
  if (u.protocol !== "https:") return false;
  if (o === `https://${projectId}.web.app` || o === `https://${projectId}.firebaseapp.com`) return true;
  if (!u.port && u.hostname.startsWith(`${projectId}--`) && u.hostname.endsWith(".web.app")) return true; // preview channels
  return extraOrigins.map(originOf).filter(Boolean).includes(o);
}

function cleanCollect(raw) {
  const out = {};
  for (const f of COLLECT_FIELDS) {
    const v = raw && typeof raw === "object" ? raw[f] : undefined;
    out[f] = COLLECT_MODES.includes(v) ? v : DEFAULT_WIDGET.collect[f];
  }
  return out;
}

function validTimezone(tz) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function cleanBusinessHours(raw) {
  const base = defaultBusinessHours();
  const src = raw && typeof raw === "object" ? raw : {};
  const tz = cleanLine(src.timezone, 64);
  const out = { enabled: src.enabled === true, timezone: tz && validTimezone(tz) ? tz : "UTC", days: {} };
  for (const d of DAYS) {
    const day = src.days && typeof src.days === "object" ? src.days[d] : null;
    const def = base.days[d];
    out.days[d] = day && typeof day === "object"
      ? { open: day.open === true, start: TIME_RE.test(day.start) ? day.start : def.start, end: TIME_RE.test(day.end) ? day.end : def.end }
      : { ...def };
  }
  return out;
}

/** Full, sanitised widget config with defaults filled in. */
function normalizeWidget(raw) {
  const w = raw && typeof raw === "object" ? raw : {};
  const text = (v, def, max) => (typeof v === "string" ? cleanLine(v, max) : def);
  const block = (v, def, max) => (typeof v === "string" ? cleanBlock(v, max) : def);
  return {
    sub_account_id: typeof w.sub_account_id === "string" ? w.sub_account_id : "",
    agency_id: typeof w.agency_id === "string" ? w.agency_id : null,
    name: text(w.name, DEFAULT_WIDGET.name, 80) || DEFAULT_WIDGET.name,
    enabled: w.enabled !== false,
    color: HEX_RE.test(String(w.color || "")) ? String(w.color).toLowerCase() : DEFAULT_WIDGET.color,
    position: w.position === "left" ? "left" : "right",
    title: text(w.title, DEFAULT_WIDGET.title, 60) || DEFAULT_WIDGET.title,
    welcome_message: block(w.welcome_message, DEFAULT_WIDGET.welcome_message, 500),
    agent_name: text(w.agent_name, "", 60),
    agent_avatar_url: isHttpsUrl(w.agent_avatar_url) ? String(w.agent_avatar_url).trim().slice(0, 1000) : "",
    collect: cleanCollect(w.collect),
    ask_mode: w.ask_mode === "before" ? "before" : "after",
    offline_message: block(w.offline_message, DEFAULT_WIDGET.offline_message, 500),
    business_hours: cleanBusinessHours(w.business_hours),
    allowed_domains: cleanDomains(w.allowed_domains),
    show_on_sites: w.show_on_sites === true,
    show_branding: w.show_branding !== false,
  };
}

const toMinutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** True while the business is open (always true when business hours are off). Overnight ranges (22:00-06:00) work. */
function isWithinBusinessHours(hours, date = new Date()) {
  const bh = cleanBusinessHours(hours);
  if (!bh.enabled) return true;
  let weekday = "";
  let minutes = 0;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: bh.timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t)?.value || "";
    weekday = get("weekday").toLowerCase().slice(0, 3);
    minutes = (Number(get("hour")) % 24) * 60 + Number(get("minute"));
  } catch {
    weekday = DAYS[date.getUTCDay()];
    minutes = date.getUTCHours() * 60 + date.getUTCMinutes();
  }
  const idx = DAYS.indexOf(weekday);
  if (idx < 0) return true;
  const today = bh.days[weekday];
  const yesterday = bh.days[DAYS[(idx + 6) % 7]];
  if (today.open) {
    const s = toMinutes(today.start);
    const e = toMinutes(today.end);
    if (e > s ? minutes >= s && minutes < e : minutes >= s) return true;
  }
  if (yesterday.open) {
    const s = toMinutes(yesterday.start);
    const e = toMinutes(yesterday.end);
    if (e <= s && minutes < e) return true;
  }
  return false;
}

/** Readable text colour (#ffffff or #111827) on a background colour. */
function contrastText(hex) {
  const m = HEX_RE.test(String(hex || "")) ? String(hex).slice(1) : "2563eb";
  const lin = (i) => {
    const c = parseInt(m.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * lin(0) + 0.7152 * lin(2) + 0.0722 * lin(4);
  const withWhite = 1.05 / (L + 0.05);
  const withDark = (L + 0.05) / (0.0137 + 0.05); // #111827
  return withWhite >= withDark ? "#ffffff" : "#111827";
}

/** What the chat window and the loader may see (no domains, tenant ids or hours detail). */
function publicWidgetView(widget, id, date = new Date()) {
  const w = normalizeWidget(widget);
  return {
    id,
    name: w.name,
    color: w.color,
    text_color: contrastText(w.color),
    position: w.position,
    title: w.title,
    welcome_message: w.welcome_message,
    agent_name: w.agent_name,
    agent_avatar_url: w.agent_avatar_url,
    collect: w.collect,
    ask_mode: w.ask_mode,
    online: isWithinBusinessHours(w.business_hours, date),
    offline_message: w.offline_message,
    show_branding: w.show_branding,
  };
}

const LABELS = { name: "Name", email: "Email", phone: "Phone" };

/**
 * Validates visitor details against the widget's collect settings. Fields the widget does not ask for are dropped.
 * Returns { ok, errors: { field: message }, visitor: { name, email, phone } }.
 */
function validateVisitor(input, collect, { enforceRequired = false } = {}) {
  const src = input && typeof input === "object" ? input : {};
  const c = cleanCollect(collect);
  const errors = {};
  const visitor = {
    name: cleanLine(src.name, 100),
    email: cleanLine(src.email, 254).toLowerCase(),
    phone: cleanLine(src.phone, 40),
  };
  if (visitor.email && !isEmail(visitor.email)) errors.email = "Enter a valid email address.";
  if (visitor.phone) {
    const digits = visitor.phone.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15 || /[^\d\s()+.-]/.test(visitor.phone)) errors.phone = "Enter a valid phone number.";
  }
  for (const f of COLLECT_FIELDS) {
    if (c[f] === "off") {
      visitor[f] = "";
      delete errors[f];
    } else if (enforceRequired && c[f] === "required" && !visitor[f] && !errors[f]) {
      errors[f] = `${LABELS[f]} is required.`;
    }
  }
  return { ok: Object.keys(errors).length === 0, errors, visitor };
}

/** "Ada Lovelace King" -> { first_name: "Ada", last_name: "Lovelace King" } */
function splitName(name) {
  const parts = cleanLine(name, 100).split(" ").filter(Boolean);
  return { first_name: parts[0] || "", last_name: parts.slice(1).join(" ") };
}

function httpUrl(value) {
  try {
    const u = new URL(String(value || ""));
    return u.protocol === "http:" || u.protocol === "https:" ? u.href.slice(0, 1000) : "";
  } catch {
    return "";
  }
}

/** Page the visitor is on: http(s) URLs only (page + the page that sent them there), title capped, origin derived. */
function cleanPage(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  const url = httpUrl(p.url);
  const origin = originOf(p.origin) || originOf(url);
  return { url, title: cleanLine(p.title, 200), origin, referrer: httpUrl(p.referrer) };
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** The email a visitor gets when an agent replies while they are away from the chat. */
function replyEmail({ businessName, agentName, text, attachments = [], pageUrl = "" }) {
  const biz = cleanLine(businessName, 120) || "our team";
  const who = cleanLine(agentName, 80) || biz;
  const link = /^https?:\/\//i.test(pageUrl) ? pageUrl : "";
  const files = (attachments || []).filter((a) => a && /^https:\/\//i.test(a.url || ""));
  const subject = `New reply from ${biz}`;
  const plain = [
    `${who} replied to your chat:`,
    "",
    text || "",
    ...files.map((a) => `${a.name || "Attachment"}: ${a.url}`),
    "",
    link ? `Continue the chat on our website: ${link}` : "Reply to this email or visit our website to continue the chat.",
  ].join("\n").trim();
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1f2937;max-width:560px">
<p style="margin:0 0 12px">${escapeHtml(who)} replied to your chat:</p>
<div style="margin:0 0 16px;padding:12px 14px;border-radius:10px;background:#f3f4f6;white-space:pre-wrap">${escapeHtml(text || "")}</div>
${files.map((a) => `<p style="margin:0 0 6px"><a href="${escapeHtml(a.url)}">${escapeHtml(a.name || "Attachment")}</a></p>`).join("\n")}
<p style="margin:16px 0 0;color:#6b7280;font-size:13px">${link ? `Continue the chat on <a href="${escapeHtml(link)}">our website</a>.` : "Reply to this email or visit our website to continue the chat."}</p>
</div>`;
  return { subject, text: plain, html };
}

/** True when the visitor has not had the chat open for OFFLINE_AFTER_MS (so a reply should also go by email). */
function visitorAway(session, nowMs = Date.now()) {
  const seen = Date.parse(session?.visitor_last_seen_at || session?.last_inbound_at || session?.created_at || "") || 0;
  return nowMs - seen > OFFLINE_AFTER_MS;
}

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

function sameSecret(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = {
  COLLECT_FIELDS,
  COLLECT_MODES,
  DAYS,
  DEFAULT_WIDGET,
  MAX_MESSAGE,
  OFFLINE_AFTER_MS,
  defaultBusinessHours,
  isId,
  isEmail,
  cleanLine,
  cleanBlock,
  cleanMessage,
  hostOf,
  cleanDomains,
  domainAllowed,
  originOf,
  isFrameOrigin,
  normalizeWidget,
  isWithinBusinessHours,
  contrastText,
  publicWidgetView,
  validateVisitor,
  splitName,
  cleanPage,
  escapeHtml,
  replyEmail,
  visitorAway,
  sha256,
  sameSecret,
};
