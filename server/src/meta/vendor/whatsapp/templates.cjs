/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/whatsapp/templates.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * WhatsApp message templates - pure helpers (no Firebase / network; unit-tested in functions/test/whatsapp-cloud.test.js).
 *
 * Stored shape (WhatsAppTemplate docs, from Meta's /{waba}/message_templates):
 *   { template_id, name, language, status, category, parameter_format: "POSITIONAL" | "NAMED", rejected_reason,
 *     quality_score, components: [{ type: "HEADER", format, text? }, { type: "BODY", text }, { type: "FOOTER", text },
 *     { type: "BUTTONS", buttons: [{ type, text, url?, phone_number? }] }] }
 *
 * Variables (what a person fills in before sending) are keyed by where they sit:
 *   "header.1" / "header.<name>"   a variable in a TEXT header
 *   "body.1" / "body.<name>"       body variables ({{1}} positional or {{first_name}} named)
 *   "button.<i>"                   the dynamic end of URL button i, or the code of COPY_CODE button i
 * A media header (IMAGE / VIDEO / DOCUMENT) needs a public https link instead (`headerMediaUrl`).
 */

const VAR_RE = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const MEDIA_FORMATS = ["IMAGE", "VIDEO", "DOCUMENT"];
const SENDABLE_CATEGORIES = ["MARKETING", "UTILITY"];
const MAX_PARAM = { header: 60, body: 1024, button: 2000 };

const upper = (v) => String(v || "").toUpperCase();
const str = (v, max = 4096) => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v)).slice(0, max);

/** Unique variable names in order of first appearance: "Hi {{1}}, {{2}} {{1}}" -> ["1", "2"]. */
function varsIn(text) {
  const out = [];
  for (const m of String(text || "").matchAll(VAR_RE)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** One Graph template -> the stored shape (only what the app needs). */
function normalizeTemplate(t) {
  const components = [];
  for (const c of Array.isArray(t?.components) ? t.components.slice(0, 10) : []) {
    const type = upper(c?.type);
    if (type === "HEADER") components.push({ type, format: upper(c.format) || "TEXT", ...(c.text ? { text: str(c.text, 200) } : {}) });
    else if (type === "BODY") components.push({ type, text: str(c.text, 2000) });
    else if (type === "FOOTER") components.push({ type, text: str(c.text, 200) });
    else if (type === "BUTTONS") {
      components.push({
        type,
        buttons: (Array.isArray(c.buttons) ? c.buttons.slice(0, 10) : []).map((b) => ({
          type: upper(b?.type),
          text: str(b?.text, 100),
          ...(b?.url ? { url: str(b.url, 2000) } : {}),
          ...(b?.phone_number ? { phone_number: str(b.phone_number, 30) } : {}),
        })),
      });
    } else if (type) components.push({ type }); // CAROUSEL, LIMITED_TIME_OFFER, ...: kept so isSendable can refuse them
  }
  const body = components.find((c) => c.type === "BODY");
  const named = upper(t?.parameter_format) === "NAMED" || varsIn(body?.text).some((v) => !/^\d+$/.test(v));
  return {
    template_id: String(t?.id || ""),
    name: str(t?.name, 512),
    language: str(t?.language, 20),
    status: upper(t?.status) || "PENDING",
    category: upper(t?.category),
    parameter_format: named ? "NAMED" : "POSITIONAL",
    rejected_reason: t?.rejected_reason && upper(t.rejected_reason) !== "NONE" ? str(t.rejected_reason, 300) : null,
    quality_score: t?.quality_score?.score ? upper(t.quality_score.score) : null,
    components,
  };
}

const comp = (t, type) => (Array.isArray(t?.components) ? t.components.find((c) => c.type === type) : null);

/** Can this template be sent from the inbox / workflows / bulk? { ok, reason } */
function sendability(t) {
  if (!t) return { ok: false, reason: "Template not found." };
  if (t.status !== "APPROVED") return { ok: false, reason: t.status === "REJECTED" ? "Meta rejected this template." : t.status === "PENDING" ? "Meta hasn't approved this template yet." : `This template is ${String(t.status || "not approved").toLowerCase()}.` };
  if (!SENDABLE_CATEGORIES.includes(t.category)) return { ok: false, reason: "Authentication (one-time code) templates are sent by your login system, not from here." };
  const header = comp(t, "HEADER");
  if (header && !["TEXT", ...MEDIA_FORMATS].includes(header.format)) return { ok: false, reason: "Templates with a location header can't be sent from here." };
  const unsupported = (t.components || []).find((c) => !["HEADER", "BODY", "FOOTER", "BUTTONS"].includes(c.type));
  if (unsupported) return { ok: false, reason: "Carousel and limited-time-offer templates can't be sent from here." };
  const buttons = comp(t, "BUTTONS")?.buttons || [];
  const odd = buttons.find((b) => !["QUICK_REPLY", "URL", "PHONE_NUMBER", "COPY_CODE", "FLOW", "VOICE_CALL"].includes(b.type));
  if (odd) return { ok: false, reason: `Templates with a "${odd.type.toLowerCase().replace(/_/g, " ")}" button can't be sent from here.` };
  return { ok: true, reason: null };
}

/** The variables to fill in: [{ key, component, name, label }]. */
function templateVariables(t) {
  const out = [];
  const header = comp(t, "HEADER");
  if (header?.format === "TEXT") {
    for (const v of varsIn(header.text)) out.push({ key: `header.${v}`, component: "header", name: v, label: `Header {{${v}}}` });
  }
  for (const v of varsIn(comp(t, "BODY")?.text)) out.push({ key: `body.${v}`, component: "body", name: v, label: `Body {{${v}}}` });
  (comp(t, "BUTTONS")?.buttons || []).forEach((b, i) => {
    if (b.type === "URL" && varsIn(b.url).length) out.push({ key: `button.${i}`, component: "button", name: String(i), label: `Link of "${b.text || `button ${i + 1}`}"` });
    if (b.type === "COPY_CODE") out.push({ key: `button.${i}`, component: "button", name: String(i), label: `Code of "${b.text || "Copy code"}"` });
  });
  return out;
}

const needsHeaderMedia = (t) => MEDIA_FORMATS.includes(comp(t, "HEADER")?.format);

/** WhatsApp refuses parameters with new lines, tabs or more than 4 spaces in a row (error 132018). */
function cleanParam(v, max) {
  return str(v, 5000).replace(/[\r\n\t]+/g, " ").replace(/ {5,}/g, "    ").trim().slice(0, max);
}

/** "Hi {{1}}" + { "body.1": "Asha" } -> "Hi Asha" (unknown variables stay as they are). */
function fillText(text, params, prefix) {
  return String(text || "").replace(VAR_RE, (m, name) => {
    const v = params?.[`${prefix}.${name}`];
    return v === undefined || v === null || v === "" ? m : String(v);
  });
}

/** The message as the contact will read it (header, body, footer), for the Activity and previews. */
function renderPreview(t, params = {}) {
  const header = comp(t, "HEADER");
  const parts = [];
  if (header?.format === "TEXT" && header.text) parts.push(fillText(header.text, params, "header"));
  const body = comp(t, "BODY");
  if (body?.text) parts.push(fillText(body.text, params, "body"));
  const footer = comp(t, "FOOTER");
  if (footer?.text) parts.push(footer.text);
  const buttons = (comp(t, "BUTTONS")?.buttons || []).map((b) => `[${b.text || b.type}]`);
  if (buttons.length) parts.push(buttons.join(" "));
  return parts.join("\n\n").trim();
}

function isHttpsUrl(u) {
  try {
    const x = new URL(String(u || ""));
    return x.protocol === "https:" && Boolean(x.hostname) && !/^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(x.hostname);
  } catch {
    return false;
  }
}

/**
 * The `template.components` of a Cloud API send for these (already merge-tag-rendered) params. Throws Error with a
 * plain message when a variable is empty or the media link is missing.
 */
function buildSendComponents(t, params = {}, { headerMediaUrl = "" } = {}) {
  const ok = sendability(t);
  if (!ok.ok) throw new Error(ok.reason);
  const named = t.parameter_format === "NAMED";
  const vars = templateVariables(t);
  const value = (v) => cleanParam(params?.[v.key], MAX_PARAM[v.component]);
  const empty = vars.filter((v) => !value(v));
  if (empty.length) throw new Error(`Fill in ${empty.map((v) => v.label).join(", ")}.`);
  const textParam = (v) => ({ type: "text", ...(named && v.component !== "button" ? { parameter_name: v.name } : {}), text: value(v) });

  const components = [];
  const header = comp(t, "HEADER");
  if (header && MEDIA_FORMATS.includes(header.format)) {
    if (!isHttpsUrl(headerMediaUrl)) throw new Error(`This template starts with ${header.format === "IMAGE" ? "an image" : header.format === "VIDEO" ? "a video" : "a document"}: add a public https link to it.`);
    const kind = header.format.toLowerCase();
    components.push({ type: "header", parameters: [{ type: kind, [kind]: { link: String(headerMediaUrl) } }] });
  } else {
    const hv = vars.filter((v) => v.component === "header");
    if (hv.length) components.push({ type: "header", parameters: hv.map(textParam) });
  }
  const bv = vars.filter((v) => v.component === "body");
  if (bv.length) {
    // Positional parameters go in number order ({{1}}, {{2}}, ...), whatever order they appear in.
    const ordered = named ? bv : [...bv].sort((a, b) => Number(a.name) - Number(b.name));
    components.push({ type: "body", parameters: ordered.map(textParam) });
  }
  (comp(t, "BUTTONS")?.buttons || []).forEach((b, i) => {
    const v = vars.find((x) => x.key === `button.${i}`);
    if (!v) return;
    if (b.type === "URL") components.push({ type: "button", sub_type: "url", index: String(i), parameters: [{ type: "text", text: value(v) }] });
    if (b.type === "COPY_CODE") components.push({ type: "button", sub_type: "copy_code", index: String(i), parameters: [{ type: "coupon_code", coupon_code: value(v).slice(0, 15) }] });
  });
  return components;
}

// ---- creating a template ------------------------------------------------------------------------

const NAME_RE = /^[a-z0-9_]{1,512}$/;
const LANG_RE = /^[a-z]{2,3}(_[A-Z]{2})?$/;

/** "Order update!" -> "order_update" (what Meta accepts as a template name). */
function slugName(v) {
  return String(v || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 512);
}

/** Positional variables must be {{1}}..{{n}} with no gaps. Returns the count or throws. */
function positionalCount(text, where) {
  const vars = varsIn(text);
  if (vars.some((v) => !/^\d+$/.test(v))) throw new Error(`${where}: use numbered variables like {{1}}, {{2}}.`);
  const nums = vars.map(Number).sort((a, b) => a - b);
  nums.forEach((n, i) => {
    if (n !== i + 1) throw new Error(`${where}: number the variables {{1}}, {{2}}, {{3}}... without gaps.`);
  });
  return nums.length;
}

/**
 * A person's draft -> Meta's create payload { name, language, category, components }. Throws Error with a plain
 * message. draft: { name, language, category, header_text, header_example, body, body_examples: [], footer,
 * buttons: [{ type: "QUICK_REPLY" | "URL" | "PHONE_NUMBER", text, url, url_example, phone_number }] }
 */
function buildCreatePayload(draft = {}) {
  const name = slugName(draft.name);
  if (!NAME_RE.test(name)) throw new Error("Give the template a name (letters, numbers and underscores).");
  const language = String(draft.language || "").trim();
  if (!LANG_RE.test(language)) throw new Error('Pick the template\'s language (for example "en" or "en_US").');
  const category = upper(draft.category);
  if (!SENDABLE_CATEGORIES.includes(category)) throw new Error("Pick a category: Marketing or Utility.");

  const components = [];
  const headerText = str(draft.header_text, 200).trim();
  if (headerText) {
    if (headerText.length > 60) throw new Error("The header can be at most 60 characters.");
    const n = positionalCount(headerText, "Header");
    if (n > 1) throw new Error("The header can have at most one variable, {{1}}.");
    const header = { type: "HEADER", format: "TEXT", text: headerText };
    if (n) {
      const ex = str(draft.header_example, 60).trim();
      if (!ex) throw new Error("Add a sample value for the header variable {{1}} (Meta reviews templates with samples).");
      header.example = { header_text: [ex] };
    }
    components.push(header);
  }

  const body = str(draft.body, 1100).trim();
  if (!body) throw new Error("Write the message body.");
  if (body.length > 1024) throw new Error("The body can be at most 1,024 characters.");
  const n = positionalCount(body, "Body");
  if (n) {
    if (/^\{\{\s*\d+\s*\}\}/.test(body) || /\{\{\s*\d+\s*\}\}$/.test(body)) throw new Error("Meta doesn't accept a body that starts or ends with a variable. Add some words before and after it.");
    const examples = Array.isArray(draft.body_examples) ? draft.body_examples.map((x) => str(x, 200).trim()) : [];
    if (examples.length < n || examples.slice(0, n).some((x) => !x)) throw new Error(`Add a sample value for each body variable ({{1}} to {{${n}}}).`);
    components.push({ type: "BODY", text: body, example: { body_text: [examples.slice(0, n)] } });
  } else {
    components.push({ type: "BODY", text: body });
  }

  const footer = str(draft.footer, 200).trim();
  if (footer) {
    if (footer.length > 60) throw new Error("The footer can be at most 60 characters.");
    if (varsIn(footer).length) throw new Error("The footer can't have variables.");
    components.push({ type: "FOOTER", text: footer });
  }

  const buttons = [];
  for (const b of Array.isArray(draft.buttons) ? draft.buttons : []) {
    const type = upper(b?.type);
    const text = str(b?.text, 40).trim();
    if (!text) throw new Error("Every button needs a label.");
    if (text.length > 25) throw new Error(`The button label "${text}" is longer than 25 characters.`);
    if (type === "QUICK_REPLY") buttons.push({ type, text });
    else if (type === "URL") {
      const url = str(b?.url, 2000).trim();
      if (!isHttpsUrl(url.replace(VAR_RE, "x"))) throw new Error(`The button "${text}" needs a full https link.`);
      const vars = varsIn(url);
      if (vars.length > 1 || (vars.length && !/\{\{\s*1\s*\}\}$/.test(url))) throw new Error(`The link of "${text}" can have one variable, {{1}}, at the very end.`);
      const button = { type, text, url };
      if (vars.length) {
        const ex = str(b?.url_example, 500).trim();
        if (!ex) throw new Error(`Add a sample for the end of the link of "${text}".`);
        button.example = [ex];
      }
      buttons.push(button);
    } else if (type === "PHONE_NUMBER") {
      const phone = str(b?.phone_number, 30).replace(/[^\d+]/g, "");
      if (!/^\+\d{8,15}$/.test(phone)) throw new Error(`The button "${text}" needs a phone number with the country code, like +919876543210.`);
      buttons.push({ type, text, phone_number: phone });
    } else throw new Error("Buttons can be quick replies, links or phone numbers.");
  }
  if (buttons.length > 10) throw new Error("A template can have at most 10 buttons.");
  if (buttons.filter((b) => b.type === "URL").length > 2) throw new Error("A template can have at most 2 link buttons.");
  if (buttons.filter((b) => b.type === "PHONE_NUMBER").length > 1) throw new Error("A template can have at most 1 phone number button.");
  if (buttons.length) components.push({ type: "BUTTONS", buttons });

  return { name, language, category, parameter_format: "POSITIONAL", components };
}

module.exports = {
  normalizeTemplate, sendability, templateVariables, needsHeaderMedia, renderPreview, fillText, buildSendComponents,
  buildCreatePayload, slugName, varsIn, cleanParam, isHttpsUrl, MEDIA_FORMATS,
};
