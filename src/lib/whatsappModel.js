/**
 * WhatsApp Business Platform (Meta Cloud API) - pure front-end logic (no Firebase / React; unit-tested in
 * tests/whatsapp-model.test.js). The server is the source of truth (functions/src/conversations/whatsapp/*): it
 * enforces the 24-hour window and validates templates; these helpers only drive what the screens show.
 *
 *   whatsappWindow(thread, now)       the 24-hour customer service window from the conversation's messages
 *   windowLabel(window, now)          "Open for 5 h 20 min" / "Closed: send a template"
 *   fillTemplate(text, values, part)  "Hi {{1}}" + { "body.1": "Asha" } -> "Hi Asha"
 *   templatePreview(template, values) header / body / footer / buttons as the contact reads them
 *   missingValues(template, values)   variables still empty (labels)
 *   draftVariables / draftProblems    the "New template" form (numbered variables, samples, limits)
 *   slugTemplateName                  "Order update!" -> "order_update"
 *   templateStatusTone / categoryLabel / statusLabel
 *   parseEmbeddedSignupMessage        the window message Meta's Embedded Signup popup posts when it finishes
 */
import { lt } from "./libText.js";

export const WINDOW_MS = 24 * 60 * 60 * 1000;

const isInbound = (m) => Boolean(m && (m.isIncoming || m.direction === "inbound" || m.from === "contact"));
const timeOf = (m) => Number(m?.timestamp) || Date.parse(m?.created_date || m?.rawDate || "") || 0;

/** { open, lastInboundMs, closesAtMs } from the newest inbound WhatsApp message of a conversation. */
export function whatsappWindow(thread, now = Date.now()) {
  let last = 0;
  for (const m of thread || []) {
    if (m?.type === "whatsapp" && isInbound(m)) last = Math.max(last, timeOf(m));
  }
  if (!last) return { open: false, lastInboundMs: 0, closesAtMs: 0 };
  const closes = last + WINDOW_MS;
  return { open: now < closes, lastInboundMs: last, closesAtMs: closes };
}

/** Short status line for the composer. */
export function windowLabel(w, now = Date.now()) {
  if (!w?.open) return w?.lastInboundMs ? "24-hour window closed: send an approved template" : "No message from this contact yet: start with an approved template";
  const left = Math.max(0, w.closesAtMs - now);
  const h = Math.floor(left / 3600000);
  const min = Math.floor((left % 3600000) / 60000);
  return `Reply window open for ${h ? `${h} h ` : ""}${min} min`;
}

const VAR_RE = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

export function fillTemplate(text, values = {}, part = "body") {
  return String(text || "").replace(VAR_RE, (m, name) => {
    const v = values?.[`${part}.${name}`];
    return v === undefined || v === null || v === "" ? m : String(v);
  });
}

const comp = (t, type) => (Array.isArray(t?.components) ? t.components.find((c) => c.type === type) : null);

/** The template as the contact will read it (same layout as the server's renderPreview). */
export function templatePreview(t, values = {}) {
  const parts = [];
  const header = comp(t, "HEADER");
  if (header?.format === "TEXT" && header.text) parts.push(fillTemplate(header.text, values, "header"));
  const body = comp(t, "BODY");
  if (body?.text) parts.push(fillTemplate(body.text, values, "body"));
  const footer = comp(t, "FOOTER");
  if (footer?.text) parts.push(footer.text);
  const buttons = (comp(t, "BUTTONS")?.buttons || []).map((b) => `[${b.text || b.type}]`);
  if (buttons.length) parts.push(buttons.join(" "));
  return parts.join("\n\n").trim();
}

/** Labels of the variables (server-supplied `template.variables`) that have no value yet. */
export function missingValues(t, values = {}) {
  return (t?.variables || []).filter((v) => !String(values?.[v.key] ?? "").trim()).map((v) => v.label);
}

/** Everything the send needs is filled in (variables and, for a media header, an https link). */
export function templateReady(t, values = {}, headerMediaUrl = "") {
  if (!t?.sendable) return false;
  if (missingValues(t, values).length) return false;
  if (t.needs_header_media && !/^https:\/\/\S+$/i.test(String(headerMediaUrl || "").trim())) return false;
  return true;
}

export const sendableTemplates = (list) => (list || []).filter((t) => t?.sendable);

// ---- new template form ----------------------------------------------------------------------------

export function slugTemplateName(v) {
  return String(v || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 512);
}

/** Numbered variables in a text, in number order: "Hi {{2}} {{1}}" -> [1, 2]. */
export function draftVariables(text) {
  const nums = new Set();
  for (const m of String(text || "").matchAll(VAR_RE)) if (/^\d+$/.test(m[1])) nums.add(Number(m[1]));
  return [...nums].sort((a, b) => a - b);
}

/** Problems with a "New template" draft, in plain words (empty = ready to submit). Mirrors the server's checks. */
export function draftProblems(d = {}) {
  const out = [];
  if (!slugTemplateName(d.name)) out.push("Give the template a name.");
  if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(String(d.language || ""))) out.push("Pick a language.");
  if (!["MARKETING", "UTILITY"].includes(String(d.category || "").toUpperCase())) out.push("Pick a category.");
  const body = String(d.body || "").trim();
  if (!body) out.push("Write the message body.");
  if (body.length > 1024) out.push("The body can be at most 1,024 characters.");
  const vars = draftVariables(body);
  if (vars.some((n, i) => n !== i + 1)) out.push("Number the variables {{1}}, {{2}}, {{3}}... without gaps.");
  if (/\{\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}\}/.test(body)) out.push("Use numbered variables like {{1}} in the body.");
  if (vars.length && (/^\{\{\s*\d+\s*\}\}/.test(body) || /\{\{\s*\d+\s*\}\}$/.test(body))) out.push("The body can't start or end with a variable.");
  const ex = Array.isArray(d.body_examples) ? d.body_examples : [];
  if (vars.some((n) => !String(ex[n - 1] || "").trim())) out.push("Add a sample value for each variable.");
  const header = String(d.header_text || "").trim();
  if (header.length > 60) out.push("The header can be at most 60 characters.");
  const hv = draftVariables(header);
  if (hv.length > 1 || (hv.length && hv[0] !== 1)) out.push("The header can have one variable, {{1}}.");
  if (hv.length && !String(d.header_example || "").trim()) out.push("Add a sample value for the header variable.");
  if (String(d.footer || "").trim().length > 60) out.push("The footer can be at most 60 characters.");
  for (const b of d.buttons || []) {
    if (!String(b.text || "").trim()) out.push("Every button needs a label.");
    else if (String(b.text).trim().length > 25) out.push(`The button label "${b.text}" is longer than 25 characters.`);
    if (b.type === "URL" && !/^https:\/\/\S+$/i.test(String(b.url || "").replace(VAR_RE, "x"))) out.push(`The button "${b.text || "link"}" needs a full https link.`);
    if (b.type === "URL" && /\{\{/.test(String(b.url || "")) && !String(b.url_example || "").trim()) out.push(`Add a sample for the end of the link of "${b.text || "link"}".`);
    if (b.type === "PHONE_NUMBER" && !/^\+\d{8,15}$/.test(String(b.phone_number || "").replace(/[^\d+]/g, ""))) out.push(`The button "${b.text || "call"}" needs a phone number with the country code.`);
  }
  return [...new Set(out)];
}

export const TEMPLATE_LANGUAGES = [
  { value: "en", get label() { return lt("whatsapp.template_languages.en", {}, "English"); } }, { value: "en_US", get label() { return lt("whatsapp.template_languages.en_US", {}, "English (US)"); } }, { value: "en_GB", get label() { return lt("whatsapp.template_languages.en_GB", {}, "English (UK)"); } },
  { value: "hi", get label() { return lt("whatsapp.template_languages.hi", {}, "Hindi"); } }, { value: "bn", get label() { return lt("whatsapp.template_languages.bn", {}, "Bengali"); } }, { value: "ta", get label() { return lt("whatsapp.template_languages.ta", {}, "Tamil"); } }, { value: "te", get label() { return lt("whatsapp.template_languages.te", {}, "Telugu"); } },
  { value: "mr", get label() { return lt("whatsapp.template_languages.mr", {}, "Marathi"); } }, { value: "gu", get label() { return lt("whatsapp.template_languages.gu", {}, "Gujarati"); } }, { value: "kn", get label() { return lt("whatsapp.template_languages.kn", {}, "Kannada"); } }, { value: "ml", get label() { return lt("whatsapp.template_languages.ml", {}, "Malayalam"); } },
  { value: "pa", get label() { return lt("whatsapp.template_languages.pa", {}, "Punjabi"); } }, { value: "ur", get label() { return lt("whatsapp.template_languages.ur", {}, "Urdu"); } }, { value: "ar", get label() { return lt("whatsapp.template_languages.ar", {}, "Arabic"); } }, { value: "es", get label() { return lt("whatsapp.template_languages.es", {}, "Spanish"); } },
];

export function templateStatusTone(status) {
  const s = String(status || "").toUpperCase();
  if (s === "APPROVED") return "green";
  if (s === "PENDING" || s === "IN_APPEAL" || s === "PENDING_DELETION") return "amber";
  if (s === "REJECTED" || s === "DISABLED" || s === "PAUSED" || s === "DELETED") return "red";
  return "neutral";
}

export const statusLabel = (s) => {
  const v = String(s || "").toLowerCase().replace(/_/g, " ");
  return v ? v[0].toUpperCase() + v.slice(1) : "Unknown";
};

export const categoryLabel = (c) => ({ MARKETING: "Marketing", UTILITY: "Utility", AUTHENTICATION: "Authentication" }[String(c || "").toUpperCase()] || "Other");

// ---- Embedded Signup --------------------------------------------------------------------------------

/**
 * A `message` event from Meta's Embedded Signup popup -> { kind: "finish", phone_number_id, waba_id, business_id }
 * | { kind: "cancel", step } | { kind: "error", message } | null (not ours). Only facebook.com origins count.
 */
export function parseEmbeddedSignupMessage(event) {
  let host = "";
  try { host = new URL(String(event?.origin || "")).hostname; } catch { return null; }
  if (!(host === "facebook.com" || host.endsWith(".facebook.com"))) return null;
  let data = event?.data;
  if (typeof data === "string") {
    try { data = JSON.parse(data); } catch { return null; }
  }
  if (!data || data.type !== "WA_EMBEDDED_SIGNUP") return null;
  const ev = String(data.event || "");
  const d = data.data || {};
  if (ev.startsWith("FINISH")) {
    return { kind: "finish", phone_number_id: d.phone_number_id ? String(d.phone_number_id) : "", waba_id: d.waba_id ? String(d.waba_id) : "", business_id: d.business_id ? String(d.business_id) : "" };
  }
  if (ev === "CANCEL") return { kind: "cancel", step: d.current_step ? String(d.current_step) : "" };
  if (ev === "ERROR") return { kind: "error", message: String(d.error_message || "Meta reported an error during sign-up.") };
  return null;
}
