/**
 * The Conversations email composer's pure parts: the rich-text box (src/components/conversations/EmailRichEditor.jsx)
 * and the From picker (EmailFromPicker.jsx). No React.
 */

/** Font sizes offered (execCommand fontSize 1-7). */
export const FONT_SIZES = [
  { id: "small", command: "2", preview: "12px" },
  { id: "normal", command: "3", preview: "14px" },
  { id: "large", command: "5", preview: "18px" },
  { id: "huge", command: "6", preview: "24px" },
];

/** Text colours offered. */
export const TEXT_COLORS = [
  { id: "black", value: "#111827" }, { id: "gray", value: "#6b7280" }, { id: "red", value: "#dc2626" },
  { id: "orange", value: "#ea580c" }, { id: "green", value: "#16a34a" }, { id: "blue", value: "#2563eb" },
  { id: "purple", value: "#7c3aed" }, { id: "pink", value: "#db2777" }, { id: "teal", value: "#0d9488" },
  { id: "yellow", value: "#ca8a04" }, { id: "brown", value: "#92400e" }, { id: "white", value: "#ffffff" },
];

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text -> the editor's HTML (escaped, one line per <div>, empty lines kept). */
export function textToHtml(text) {
  const t = String(text || "");
  if (!t) return "";
  return t.split("\n").map((line) => `<div>${line ? esc(line) : "<br>"}</div>`).join("");
}

/**
 * What a typed link becomes: https:// added when no scheme is given; only http(s) and mailto (an email address
 * becomes mailto:). null for anything else (javascript:, data:, a relative path).
 */
export function linkHref(input) {
  let v = String(input || "").trim();
  if (!v || /\s/.test(v)) return null;
  if (/^[^@/:]+@[^@/:]+\.[a-z]{2,}$/i.test(v)) return `mailto:${v}`;
  if (/^mailto:[^@\s]+@[^@\s]+$/i.test(v)) return v;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) v = `https://${v.replace(/^\/+/, "")}`;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (!u.hostname.includes(".")) return null;
    return u.href;
  } catch {
    return null;
  }
}

/** An image link as an absolute http(s) URL (uploads come back as /api/v1/files/...), else null. */
export function absoluteUrl(url, origin = globalThis.location?.origin || "") {
  const v = String(url || "").trim();
  if (!v) return null;
  try {
    const u = new URL(v, origin || undefined);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

/* ---- CC / BCC ---- */

/** Most addresses in CC, and in BCC (the server's limit too: server/src/records/conversationEmail.js). */
export const MAX_COPIES = 10;

/** "a@x.com, b@y.com; c@z.com" -> { emails (no repeats), bad (what is not an address) }. */
export function parseEmailList(text) {
  const emails = [];
  const bad = [];
  for (const part of String(text || "").split(/[,;\s]+/).filter(Boolean)) {
    const email = part.replace(/^<|>$/g, "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad.push(part);
    else if (!emails.some((e) => e.toLowerCase() === email.toLowerCase())) emails.push(email);
  }
  return { emails, bad };
}

/* ---- From ------------------------------------------------------------------------------------------------------ */

const LOCAL_PART = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/i;

/** "info" + "brand.com" -> "info@brand.com", or null when the part before @ is not usable. */
export function addressOn(local, domain) {
  const l = String(local || "").trim().toLowerCase();
  const d = String(domain || "").trim().toLowerCase();
  if (!d || !LOCAL_PART.test(l) || l.includes("..")) return null;
  return `${l}@${d}`;
}

/**
 * The From choices: the person's connected Gmail / Outlook mailboxes first, then the sub-account's own sender (saved
 * From on a verified domain), then the platform default. Each: { id, kind: "mailbox" | "workspace", email, provider?,
 * label? }. options: the server's from-options ({ defaultFrom, saved, domains, own }).
 */
export function fromChoices(mailboxes = [], options = null) {
  const out = [];
  const seen = new Set();
  const add = (c) => { const k = `${c.kind}:${String(c.email).toLowerCase()}`; if (!c.email || seen.has(k)) return; seen.add(k); out.push(c); };
  for (const m of mailboxes || []) if (m?.email) add({ id: `mailbox:${m.provider}`, kind: "mailbox", provider: m.provider, email: m.email, label: m.label || m.provider });
  if (options?.saved) add({ id: `workspace:${options.saved}`, kind: "workspace", email: options.saved });
  if (options?.defaultFrom) add({ id: `workspace:${options.defaultFrom}`, kind: "workspace", email: options.defaultFrom, isDefault: true });
  return out;
}

/** May this address be used as a workspace From (the server checks again: verified domains only)? */
export function allowedWorkspaceFrom(email, options) {
  const e = String(email || "").trim().toLowerCase();
  if (!e || !options) return false;
  if (e === String(options.defaultFrom || "").toLowerCase() || e === String(options.saved || "").toLowerCase()) return true;
  const domain = e.split("@")[1];
  const local = e.split("@")[0];
  return Boolean(domain && (options.domains || []).includes(domain) && addressOn(local, domain));
}

const KEY = (uid, accountId) => `inasuitcase.emailFrom.${uid || "anon"}.${accountId || ""}`;

/** The last From this person used in this sub-account ({ kind, email, provider, name }), or null. */
export function loadLastFrom(uid, accountId, storage = globalThis.localStorage) {
  try {
    const v = JSON.parse(storage?.getItem(KEY(uid, accountId)) || "null");
    return v && typeof v === "object" && v.email ? v : null;
  } catch {
    return null;
  }
}

export function rememberFrom(uid, accountId, choice, storage = globalThis.localStorage) {
  try {
    if (!choice?.email) storage?.removeItem(KEY(uid, accountId));
    else storage?.setItem(KEY(uid, accountId), JSON.stringify({ kind: choice.kind, email: choice.email, provider: choice.provider || null, name: String(choice.name || "").slice(0, 120) }));
  } catch { /* private mode: this visit only */ }
}

/**
 * The From to start with: the remembered one while it is still offered (or still allowed on a verified domain),
 * else the default mailbox, else the sub-account's sender, else the platform default.
 */
export function initialFrom(choices, options, last, defaultProvider = null) {
  if (last?.email) {
    const hit = choices.find((c) => c.kind === last.kind && c.email.toLowerCase() === String(last.email).toLowerCase());
    if (hit) return { ...hit, name: last.name || "" };
    if (last.kind === "workspace" && allowedWorkspaceFrom(last.email, options)) return { id: `workspace:${last.email}`, kind: "workspace", email: last.email, name: last.name || "" };
  }
  const mailbox = choices.find((c) => c.kind === "mailbox" && (!defaultProvider || c.provider === defaultProvider)) || choices.find((c) => c.kind === "mailbox");
  return mailbox || choices.find((c) => c.kind === "workspace" && !c.isDefault) || choices[0] || null;
}

/** What the send call gets for the chosen From. */
export function fromPayload(choice) {
  if (!choice) return {};
  if (choice.kind === "mailbox") return { mailboxProvider: choice.provider, ...(choice.name ? { senderName: choice.name } : {}) };
  return { transport: "workspace", from: choice.email, ...(choice.name ? { senderName: choice.name } : {}) };
}
