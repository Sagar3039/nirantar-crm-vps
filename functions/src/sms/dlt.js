/**
 * India SMS: the TRAI DLT rules as pure functions (no Firestore, no network), so the send path, the tests and the
 * browser decide exactly the same way. The browser copy is src/lib/smsDlt.js; tests/sms-dlt.test.js runs both on the
 * same cases and fails when they drift apart.
 *
 * Background. Indian carriers drop business (A2P) SMS that is not registered on DLT:
 *   - the business is a registered "principal entity" (PE / entity ID),
 *   - the sender header (6 characters, e.g. NIRNTR) is registered to it,
 *   - every message matches an approved content template, word for word, where {#var#} marks a part that may change
 *     (at most 30 characters each),
 *   - the template has a category; promotional messages may only go out between 10:00 and 21:00 IST.
 *
 * What lives here:
 *   matchTemplate / findTemplate   message text -> the approved template it matches (and the variable values), or the
 *                                  reason it matches none (closest template first)
 *   sendTiming                     may this category go out now, or when (promotional window, IST)
 *   parseDltCsv                    templates from a DLT portal CSV export (Jio, Vi, Airtel, BSNL, Tata ... columns)
 *   validate*                      entity ID, sender header and template checks used by the settings screens
 */

// ---- categories ---------------------------------------------------------------------------------------------------

const CATEGORIES = Object.freeze({
  transactional: Object.freeze({
    label: "Transactional", // i18n-ignore: server copy too; shown via src/lib/smsDltText.js
    hint: "One-time passwords and alerts sent by banks. Sent at any time.", // i18n-ignore: server copy too; shown via src/lib/smsDltText.js
    window: false,
  }),
  service_implicit: Object.freeze({
    label: "Service (implicit)", // i18n-ignore: server copy too; shown via src/lib/smsDltText.js
    hint: "Updates about something the customer bought, booked or asked for: orders, appointments, payments. Sent at any time.", // i18n-ignore: server copy too; shown via src/lib/smsDltText.js
    window: false,
  }),
  service_explicit: Object.freeze({
    label: "Service (explicit consent)", // i18n-ignore: server copy too; shown via src/lib/smsDltText.js
    hint: "Messages to people who gave you recorded consent on DLT. Sent at any time.", // i18n-ignore: server copy too; shown via src/lib/smsDltText.js
    window: false,
  }),
  promotional: Object.freeze({
    label: "Promotional", // i18n-ignore: server copy too; shown via src/lib/smsDltText.js
    hint: "Offers and marketing. Only sent between 10:00 and 21:00 IST; outside those hours messages wait until 10:00.", // i18n-ignore: server copy too; shown via src/lib/smsDltText.js
    window: true,
  }),
});
const CATEGORY_KEYS = Object.freeze(Object.keys(CATEGORIES));

/** A category as DLT portals write it ("Service Implicit", "SERVICE-EXPLICIT", "Promotional", "TXN", "SE") -> our key. */
function normalizeCategory(raw) {
  const s = String(raw ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (!s) return null;
  if (CATEGORY_KEYS.includes(String(raw))) return String(raw);
  if (s.startsWith("transaction") || s === "txn" || s === "trans") return "transactional";
  if (s.startsWith("serviceimplicit") || s === "si" || s === "implicit") return "service_implicit";
  if (s.startsWith("serviceexplicit") || s === "se" || s === "explicit") return "service_explicit";
  if (s.startsWith("promo") || s === "pm") return "promotional";
  return null;
}

// ---- template text ------------------------------------------------------------------------------------------------

/** DLT placeholders: {#var#} plus the typed ones the operators added later. Anything else in {# #} counts as {#var#}. */
const VAR_KINDS = Object.freeze({
  var: { max: 30, test: null, label: "any text" }, // i18n-ignore: server copy too; only inside the English send-check reasons
  numeric: { max: 30, test: /^[0-9][0-9.,]*$/, label: "numbers only" }, // i18n-ignore: server copy too; only inside the English send-check reasons
  alphanumeric: { max: 30, test: /^[A-Za-z0-9]+$/, label: "letters and numbers only" }, // i18n-ignore: server copy too; only inside the English send-check reasons
  url: { max: null, test: /^\S+$/, label: "a web link with no spaces" }, // i18n-ignore: server copy too; only inside the English send-check reasons
  urlott: { max: null, test: /^\S+$/, label: "a web link with no spaces" }, // i18n-ignore: server copy too; only inside the English send-check reasons
  cbn: { max: 30, test: /^\+?[0-9][0-9 -]{4,}$/, label: "a phone number" }, // i18n-ignore: server copy too; only inside the English send-check reasons
  email: { max: null, test: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, label: "an email address" }, // i18n-ignore: server copy too; only inside the English send-check reasons
});
const DLT_VAR_MAX = 30;
const PLACEHOLDER_RE = /\{#\s*([A-Za-z]+)\s*#\}/g;
const UNFILLED_RE = /\{#\s*[A-Za-z]+\s*#\}/;
const MERGE_TAG_RE = /\{\{[^{}]+\}\}/;
const MAX_TEMPLATE_LENGTH = 2000;

/** Line endings as \n, no surrounding blanks. */
function normalizeText(s) {
  return String(s ?? "").replace(/\r\n?/g, "\n").trim();
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A fixed piece of template text as a regex source: exact characters, any run of blanks matches any run of blanks. */
const literalSource = (lit) => lit.split(/\s+/).map(escapeRe).join("\\s+");

const compiled = new Map();
const COMPILED_MAX = 5000;

/**
 * Template content -> { lits, groups, kinds, varCount, fixedChars }. lits[i] is the fixed text before group i (lits has
 * one more entry than groups); a group is one or more placeholders with nothing between them.
 */
function compileTemplate(content) {
  const text = normalizeText(content);
  const hit = compiled.get(text);
  if (hit) return hit;
  const lits = [];
  const groups = [];
  const kinds = [];
  let last = 0;
  let open = null; // the group being filled while placeholders follow each other directly
  const re = new RegExp(PLACEHOLDER_RE.source, "g");
  let m;
  while ((m = re.exec(text))) {
    const between = text.slice(last, m.index);
    const kindRaw = m[1].toLowerCase();
    const kind = VAR_KINDS[kindRaw] ? kindRaw : "var";
    if (open && between === "") {
      open.push(kind);
    } else {
      lits.push(between);
      open = [kind];
      groups.push(open);
    }
    kinds.push(kind);
    last = m.index + m[0].length;
  }
  lits.push(text.slice(last));
  const fixedChars = lits.join("").replace(/\s+/g, "").length;
  const out = {
    text,
    lits,
    groups,
    kinds,
    varCount: kinds.length,
    fixedChars,
    sources: lits.map((l) => (l ? literalSource(l) : "")),
  };
  if (compiled.size >= COMPILED_MAX) compiled.clear();
  compiled.set(text, out);
  return out;
}

/** Number of {#...#} placeholders in a template. */
const countVariables = (content) => compileTemplate(content).varCount;

/** Template text with its placeholders replaced by `values`, in order. */
function fillTemplate(content, values = []) {
  let i = 0;
  return normalizeText(content).replace(PLACEHOLDER_RE, () => {
    const v = values[i];
    i += 1;
    return v === undefined || v === null ? "" : String(v);
  });
}

const snippet = (s, n = 40) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const placeholderName = (kind) => `{#${kind}#}`;
const ordinal = (n) => `number ${n}`;

/** Splits one group's text over its placeholders: each takes up to its limit, the last one takes the rest. */
function splitGroup(text, kinds) {
  if (kinds.length === 1) return [text];
  const out = [];
  let rest = text;
  kinds.forEach((kind, i) => {
    if (i === kinds.length - 1) { out.push(rest); return; }
    const max = VAR_KINDS[kind].max;
    const take = max === null ? rest.length : Math.min(max, rest.length);
    out.push(rest.slice(0, take));
    rest = rest.slice(take);
  });
  return out;
}

/**
 * Does `message` match this approved template text?
 *   draft: true  - a value may still hold a {{merge tag}} (filled per contact at send time): its length and type are not
 *                  judged yet. Used by the composers and the bulk / workflow pre-checks.
 * Returns { ok: true, values, kinds, rendered, fixedChars } or { ok: false, code, reason, progress }.
 *   code: start | missing | end | text | unfilled | too_long | type
 *   progress: how much of the template's fixed text matched (ranks the closest template when none matches)
 */
function matchTemplate(message, content, { draft = false } = {}) {
  const tpl = compileTemplate(content);
  const msg = normalizeText(message);
  const { lits, groups, sources } = tpl;
  const fail = (code, reason, progress) => ({ ok: false, code, reason, progress });

  if (!groups.length) {
    if (new RegExp(`^${sources[0]}$`).test(msg)) return { ok: true, values: [], kinds: [], rendered: tpl.text, fixedChars: tpl.fixedChars };
    const a = msg.replace(/\s+/g, " ");
    const b = tpl.text.replace(/\s+/g, " ");
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
    return fail("text", i ? `The wording differs from the approved text after "${snippet(b.slice(Math.max(0, i - 30), i))}".` : "The wording differs from the approved text.", i);
  }

  let pos = 0;
  let progress = 0;
  const spans = [];
  if (lits[0]) {
    const re = new RegExp(sources[0], "y");
    re.lastIndex = 0;
    const m = re.exec(msg);
    if (!m) return fail("start", `It should start with "${snippet(lits[0])}".`, 0);
    pos = m[0].length;
    progress += lits[0].length;
  }
  for (let i = 1; i < lits.length; i += 1) {
    const lit = lits[i];
    const isLast = i === lits.length - 1;
    if (isLast && !lit) {
      spans.push([pos, msg.length]);
      pos = msg.length;
      break;
    }
    if (isLast) {
      const re = new RegExp(`(?:${sources[i]})$`, "g");
      re.lastIndex = pos;
      const m = re.exec(msg);
      if (!m) return fail("end", `It should end with "${snippet(lit)}".`, progress);
      spans.push([pos, m.index]);
      pos = msg.length;
      progress += lit.length;
    } else {
      const re = new RegExp(sources[i], "g");
      re.lastIndex = pos;
      const m = re.exec(msg);
      if (!m) {
        const before = lits.slice(0, i).filter(Boolean).pop();
        return fail("missing", `The template text "${snippet(lit)}" is missing${before ? ` after "${snippet(before, 30)}"` : ""}.`, progress);
      }
      spans.push([pos, m.index]);
      pos = m.index + m[0].length;
      progress += lit.length;
    }
  }

  const values = [];
  groups.forEach((kinds, g) => {
    const [a, b] = spans[g];
    values.push(...splitGroup(msg.slice(a, b), kinds));
  });

  const allFixed = tpl.fixedChars + 1; // a variable problem ranks above any wording mismatch
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    const kind = tpl.kinds[i];
    const spec = VAR_KINDS[kind];
    const name = `${placeholderName(kind)} ${ordinal(i + 1)}`;
    if (UNFILLED_RE.test(v)) return fail("unfilled", `${name} still needs its real value.`, allFixed);
    if (draft && MERGE_TAG_RE.test(v)) continue; // filled per contact; checked again when it is sent
    if (spec.max !== null && v.length > spec.max) {
      return fail("too_long", `The text for ${name} ("${snippet(v, 24)}") is ${v.length} characters; DLT allows at most ${spec.max}.`, allFixed);
    }
    if (spec.test && v !== "" && !spec.test.test(v)) {
      return fail("type", `The text for ${name} ("${snippet(v, 24)}") must be ${spec.label}.`, allFixed);
    }
  }
  return { ok: true, values, kinds: tpl.kinds.slice(), rendered: fillTemplate(tpl.text, values), fixedChars: tpl.fixedChars };
}

const isActive = (t) => Boolean(t && t.active !== false && normalizeText(t.content));

/**
 * The approved template `message` matches, among `templates` ({ id, name, template_id, category, content, active, ... }).
 * When several match, the most specific wins (most fixed text, then fewest variables).
 * Returns
 *   { ok: true, template, values, rendered, category, alternatives }
 *   { ok: false, code, reason, template (closest, may be null), message }   message: one plain sentence for the user
 */
function findTemplate(message, templates, { draft = false } = {}) {
  const msg = normalizeText(message);
  if (!msg) return { ok: false, code: "empty", reason: "", template: null, message: "Write the message first." };
  const list = (Array.isArray(templates) ? templates : []).filter(isActive);
  if (!list.length) {
    return {
      ok: false, code: "no_templates", reason: "", template: null,
      message: "No approved DLT templates are saved for this sub-account yet. Add them in Settings → Compliance → India (DLT).",
    };
  }
  let best = null;
  let closest = null;
  let matches = 0;
  for (const t of list) {
    const r = matchTemplate(msg, t.content, { draft });
    if (r.ok) {
      matches += 1;
      if (!best || r.fixedChars > best.r.fixedChars || (r.fixedChars === best.r.fixedChars && r.values.length < best.r.values.length)) best = { t, r };
    } else if (!closest || r.progress > closest.r.progress) {
      closest = { t, r };
    }
  }
  if (best) {
    return {
      ok: true, template: best.t, values: best.r.values, rendered: best.r.rendered,
      category: normalizeCategory(best.t.category) || null, alternatives: matches - 1,
    };
  }
  const t = closest.t;
  const label = `"${t.name || snippet(t.content, 30)}"${t.template_id ? ` (DLT ID ${t.template_id})` : ""}`;
  const variableProblem = ["unfilled", "too_long", "type"].includes(closest.r.code);
  return {
    ok: false,
    code: variableProblem ? closest.r.code : "no_match",
    reason: closest.r.reason,
    template: t,
    message: variableProblem
      ? `This text follows template ${label}, but ${lowerFirst(closest.r.reason)}`
      : `This text does not match any approved DLT template, so Indian carriers would block it. Closest is ${label}: ${lowerFirst(closest.r.reason)}`,
  };
}

const lowerFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);

// ---- the promotional time window (IST) ------------------------------------------------------------------------------

const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+05:30 all year (India has no daylight saving)
const PROMO_START_MIN = 10 * 60;
const PROMO_END_MIN = 21 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;

const toDate = (d) => (d instanceof Date ? d : new Date(d ?? Date.now()));
/** Minutes since midnight in India. */
function istMinutes(date) {
  const t = new Date(toDate(date).getTime() + IST_OFFSET_MS);
  return t.getUTCHours() * 60 + t.getUTCMinutes();
}
/** True between 10:00 (inclusive) and 21:00 (exclusive) IST. */
function promotionalWindowOpen(date = new Date()) {
  const m = istMinutes(date);
  return m >= PROMO_START_MIN && m < PROMO_END_MIN;
}
/** `date` itself when the window is open, else the next 10:00 IST. */
function nextPromotionalWindowStart(date = new Date()) {
  const d = toDate(date);
  if (promotionalWindowOpen(d)) return d;
  const shifted = new Date(d.getTime() + IST_OFFSET_MS);
  const istMidnightUtc = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - IST_OFFSET_MS;
  const start = istMidnightUtc + PROMO_START_MIN * 60000;
  return new Date(istMinutes(d) >= PROMO_END_MIN ? start + DAY_MS : start);
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "22 Nov, 10:00 IST" */
function formatIst(date) {
  const t = new Date(toDate(date).getTime() + IST_OFFSET_MS);
  const hh = String(t.getUTCHours()).padStart(2, "0");
  const mm = String(t.getUTCMinutes()).padStart(2, "0");
  return `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}, ${hh}:${mm} IST`;
}

/**
 * When a message of this category may go out:
 *   { now: true }  or  { now: false, sendAfter: Date, reason }   (promotional, outside 10:00-21:00 IST)
 */
function sendTiming(category, date = new Date()) {
  const key = normalizeCategory(category);
  if (!key || !CATEGORIES[key].window || promotionalWindowOpen(date)) return { now: true };
  const sendAfter = nextPromotionalWindowStart(date);
  return {
    now: false,
    sendAfter,
    reason: `Promotional SMS may only be sent between 10:00 and 21:00 IST, so this message waits until ${formatIst(sendAfter)}.`,
  };
}

// ---- registry values ----------------------------------------------------------------------------------------------

const ENTITY_ID_RE = /^\d{10,25}$/;
const TEMPLATE_ID_RE = /^\d{10,25}$/;
const HEADER_RE = /^[A-Z0-9]{6}$/;
const MSG91_ID_RE = /^[A-Za-z0-9]{8,40}$/;
const MSG91_VAR_RE = /^[A-Za-z0-9_]{1,40}$/;

const digitsOnly = (s) => String(s ?? "").replace(/[\s-]/g, "");
const normalizeHeader = (h) => String(h ?? "").trim().toUpperCase();

/** "" when fine, else the problem in one sentence. */
function entityIdProblem(raw) {
  const v = digitsOnly(raw);
  if (!v) return "Enter your DLT entity (PE) ID.";
  return ENTITY_ID_RE.test(v) ? "" : "The entity (PE) ID is the long number (usually 19 digits) on your DLT portal profile.";
}
function headerProblem(raw) {
  const v = normalizeHeader(raw);
  if (!v) return "Enter the sender header.";
  return HEADER_RE.test(v) ? "" : `"${String(raw).trim()}" is not a DLT header: use the 6 letters or digits registered on your DLT portal.`;
}

/** A list of headers from text ("NIRNTR, ABCDEF / 123456") or an array; upper-cased, de-duplicated. */
function splitHeaders(raw) {
  const parts = Array.isArray(raw) ? raw : String(raw ?? "").split(/[\s,;|/]+/);
  return Array.from(new Set(parts.map(normalizeHeader).filter(Boolean)));
}

/** Default MSG91 variable names for a template: VAR1, VAR2, ... (MSG91's API reference), or the saved ones. */
function msg91VarNames(template) {
  const n = countVariables(template?.content || "");
  const saved = Array.isArray(template?.msg91_vars) ? template.msg91_vars.map((v) => String(v).trim()).filter(Boolean) : [];
  if (saved.length === n) return saved;
  return Array.from({ length: n }, (_, i) => `VAR${i + 1}`);
}

/**
 * Checks and normalizes one template before it is saved.
 * Returns { ok, errors: { field: sentence }, value }.
 */
function validateTemplate(input = {}) {
  const errors = {};
  const content = normalizeText(input.content);
  const templateId = digitsOnly(input.template_id);
  const category = normalizeCategory(input.category);
  const headers = splitHeaders(input.headers);
  const msg91Id = String(input.msg91_template_id ?? "").trim();
  const rawVars = Array.isArray(input.msg91_vars) ? input.msg91_vars : String(input.msg91_vars ?? "").split(/[\s,;]+/);
  const msg91Vars = rawVars.map((v) => String(v).trim()).filter(Boolean);

  if (!templateId) errors.template_id = "Enter the DLT template ID.";
  else if (!TEMPLATE_ID_RE.test(templateId)) errors.template_id = "The DLT template ID is the long number (usually 19 digits) shown next to the approved template.";
  if (!content) errors.content = "Paste the approved template text.";
  else if (content.length > MAX_TEMPLATE_LENGTH) errors.content = `Template text is too long (max ${MAX_TEMPLATE_LENGTH} characters).`;
  else if (!content.replace(PLACEHOLDER_RE, "").trim()) errors.content = "The template needs some fixed text, not only {#var#}.";
  if (!category) errors.category = "Choose the template category.";
  const badHeader = headers.find((h) => !HEADER_RE.test(h));
  if (badHeader) errors.headers = headerProblem(badHeader);
  if (msg91Id && !MSG91_ID_RE.test(msg91Id)) errors.msg91_template_id = "The MSG91 template ID is the letters-and-numbers ID shown in MSG91 → SMS → Templates.";
  const n = content ? countVariables(content) : 0;
  if (msg91Vars.length) {
    const bad = msg91Vars.find((v) => !MSG91_VAR_RE.test(v));
    if (bad) errors.msg91_vars = `"${bad}" is not a variable name: use letters, digits and _ only.`;
    else if (msg91Vars.length !== n) errors.msg91_vars = `The template has ${n} variable${n === 1 ? "" : "s"}, so list ${n} name${n === 1 ? "" : "s"} (you listed ${msg91Vars.length}).`;
  }
  const name = String(input.name ?? "").trim().slice(0, 100) || snippet(content, 40);
  return {
    ok: Object.keys(errors).length === 0,
    errors,
    value: {
      name,
      template_id: templateId,
      content,
      category: category || "",
      headers,
      msg91_template_id: msg91Id,
      msg91_vars: msg91Vars,
      active: input.active !== false,
    },
  };
}

// ---- CSV import -----------------------------------------------------------------------------------------------------

const MAX_CSV_ROWS = 5000;

/** RFC 4180 CSV (quotes, "" escapes, line breaks inside quotes, CRLF) with , ; or tab, detected from the first line. */
function parseCsv(text) {
  const raw = String(text ?? "");
  const src = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw; // byte-order mark from Excel exports
  const firstLine = src.split(/\r?\n/, 1)[0] || "";
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let inQ = false;
  for (const ch of firstLine) {
    if (ch === '"') inQ = !inQ;
    else if (!inQ && ch in counts) counts[ch] += 1;
  }
  const delim = counts["\t"] > counts[","] && counts["\t"] >= counts[";"] ? "\t" : counts[";"] > counts[","] ? ";" : ",";
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else {
        if (ch === "\n") line += 1;
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === "") { quoted = true; continue; }
    if (ch === delim) { row.push(field); field = ""; continue; }
    if (ch === "\r") continue;
    if (ch === "\n") {
      row.push(field);
      rows.push({ line: rowLine, cells: row });
      row = [];
      field = "";
      line += 1;
      rowLine = line;
      continue;
    }
    field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push({ line: rowLine, cells: row });
  }
  return rows.filter((r) => r.cells.some((c) => String(c).trim() !== ""));
}

const headerKey = (h) => String(h ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Which column holds what, from the header row. Category candidates are kept in priority order. */
function mapColumns(headerCells) {
  const map = { categoryCandidates: [] };
  const keys = headerCells.map(headerKey);
  const first = (pred) => keys.findIndex((k, i) => pred(k, i) && !Object.values(map).includes(i));
  map.msg91_template_id = first((k) => (k.includes("msg91") && !k.includes("var")) || k === "flowid");
  map.msg91_vars = first((k) => (k.includes("msg91") && k.includes("var")) || k === "variablenames");
  map.entity_id = first((k) => k.includes("entity") || k === "peid" || k.includes("principalentity"));
  map.template_id = first((k) => ["templateid", "dlttemplateid", "contenttemplateid", "contenttemplateregistrationid", "ctid", "teid", "dltteid", "templateregistrationid"].includes(k)
    || (k.includes("template") && k.endsWith("id") && !k.includes("name") && !k.includes("consent")));
  map.content = first((k) => ["templatecontent", "templatemessage", "templatetext", "templatebody", "content", "message", "messagecontent", "body", "text", "smscontent", "smstext", "template", "approvedcontent"].includes(k));
  map.headers = first((k) => k.includes("header") || k.includes("sender") || k === "cli");
  map.name = first((k) => ["templatename", "name", "title", "templatetitle"].includes(k));
  map.status = first((k) => k.includes("status"));
  const order = ["templatetype", "messagetype", "type", "smstype", "communicationtype", "contenttype", "templatecategory", "category", "contentcategory"];
  for (const want of order) {
    keys.forEach((k, i) => { if (k === want && !map.categoryCandidates.includes(i)) map.categoryCandidates.push(i); });
  }
  for (const k of Object.keys(map)) if (map[k] === -1) map[k] = null;
  return map;
}

const APPROVED = new Set(["approved", "approve", "active", "verified", "live", "success", "successful", "enabled", "accepted"]);

/**
 * Templates from a DLT portal CSV export. The first non-empty row is the header row; column names vary by operator, so
 * they are matched loosely (Template ID / Template Content / Template Type / Header / Status ...). Rows whose status is
 * not approved are skipped. An optional "MSG91 Template ID" column (added by you) links each template to MSG91.
 * Returns { templates, skipped: [{ line, reason }], columns: { field: header name }, entityIds: [...] }.
 */
function parseDltCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return { templates: [], skipped: [], columns: {}, entityIds: [], error: "The file is empty." };
  const header = rows[0].cells;
  const cols = mapColumns(header);
  const columns = {};
  for (const f of ["template_id", "content", "headers", "name", "status", "entity_id", "msg91_template_id", "msg91_vars"]) {
    if (cols[f] !== null && cols[f] !== undefined) columns[f] = String(header[cols[f]]).trim();
  }
  if (cols.categoryCandidates.length) columns.category = cols.categoryCandidates.map((i) => String(header[i]).trim()).join(" / ");
  if (cols.template_id === null || cols.content === null) {
    return {
      templates: [], skipped: [], columns, entityIds: [],
      error: "Could not find the template ID and template text columns. Export the approved templates from your DLT portal as CSV with the header row.",
    };
  }
  const templates = [];
  const skipped = [];
  const seen = new Map();
  const entityIds = new Set();
  const body = rows.slice(1, MAX_CSV_ROWS + 1);
  if (rows.length - 1 > MAX_CSV_ROWS) skipped.push({ line: rows[MAX_CSV_ROWS + 1].line, reason: `Only the first ${MAX_CSV_ROWS} templates are read.` });
  for (const { line, cells } of body) {
    const cell = (i) => (i === null || i === undefined ? "" : String(cells[i] ?? "").trim());
    const status = cell(cols.status);
    if (cols.status !== null && status && !APPROVED.has(headerKey(status))) {
      skipped.push({ line, reason: `Status is "${status}", not approved.` });
      continue;
    }
    let category = null;
    for (const i of cols.categoryCandidates) {
      category = normalizeCategory(cell(i));
      if (category) break;
    }
    const v = validateTemplate({
      template_id: cell(cols.template_id),
      content: cell(cols.content),
      category,
      headers: cell(cols.headers),
      name: cell(cols.name),
      msg91_template_id: cell(cols.msg91_template_id),
      msg91_vars: cell(cols.msg91_vars),
    });
    if (!v.ok) {
      const first = v.errors.template_id || v.errors.content || v.errors.category || v.errors.headers || v.errors.msg91_template_id || v.errors.msg91_vars;
      skipped.push({ line, reason: v.errors.category && !v.errors.template_id && !v.errors.content ? "No category (transactional, service implicit, service explicit or promotional) in this row." : first });
      continue;
    }
    if (seen.has(v.value.template_id)) {
      skipped.push({ line, reason: `Same template ID as line ${seen.get(v.value.template_id)}.` });
      continue;
    }
    seen.set(v.value.template_id, line);
    const entity = digitsOnly(cell(cols.entity_id));
    if (entity) entityIds.add(entity);
    templates.push({ ...v.value, line });
  }
  return { templates, skipped, columns, entityIds: Array.from(entityIds) };
}

module.exports = {
  CATEGORIES, CATEGORY_KEYS, VAR_KINDS, DLT_VAR_MAX, MAX_TEMPLATE_LENGTH, MAX_CSV_ROWS,
  normalizeCategory, normalizeText, compileTemplate, countVariables, fillTemplate, matchTemplate, findTemplate,
  istMinutes, promotionalWindowOpen, nextPromotionalWindowStart, formatIst, sendTiming,
  entityIdProblem, headerProblem, splitHeaders, normalizeHeader, msg91VarNames, validateTemplate,
  parseCsv, mapColumns, parseDltCsv,
};
