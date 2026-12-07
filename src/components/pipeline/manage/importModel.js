/**
 * Pure rules for the opportunity CSV import: column auto-matching, cell parsing, contact / duplicate planning and
 * the fields each Deal write starts from. No Firebase and no "@/" imports, so Node tests can load it
 * (tests/opportunity-import.test.js). The modal (ImportOpportunitiesModal.jsx) and importRunner.js do the I/O, and
 * every Deal write still goes through dealWriteFields() in src/lib/pipelineOps.js.
 */
import { stagesForEditing } from "./stageModel.js";
import {
  coerceCustomFieldValue, customFieldKeyName, customFieldKind, customFieldTypeLabel, detectDateOrder as detectColumnDateOrder,
} from "../../../lib/customFieldValues.js";

/* ── Fields ─────────────────────────────────────────────────────────────────────────────────── */

/**
 * Columns a CSV can fill. aliases are normalised headers (see normalizeHeader) matched exactly; weakAliases only
 * apply when no other column claimed the field (e.g. a bare "Name" column, or GHL's "Pipeline ID").
 */
/**
 * Row messages in the reader's language. The screen sets `importText.t` (i18next's t); Node tests and the server
 * leave it null and get the English text. Keys live in pipeline:import.rows.
 */
export const importText = { t: null };
const fill = (s, v = {}) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => (v[k] ?? ""));
const word = (path, en) => (importText.t ? importText.t(`pipeline:import.${path}`, { defaultValue: en }) : en);
const msg = (key, en, values = {}) => (importText.t ? importText.t(`pipeline:import.rows.${key}`, { ...values, defaultValue: en }) : fill(en, values));

export const IMPORT_FIELDS = [
  { key: "title", label: "Opportunity name", aliases: ["opportunity name", "opportunity", "opportunity title", "deal name", "deal title", "deal", "title"], weakAliases: ["name"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "contact_name", label: "Contact name", aliases: ["contact name", "contact full name", "full name", "contact", "customer name", "customer", "client name", "client", "lead name"], weakAliases: ["name"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "contact_email", label: "Contact email", aliases: ["email", "contact email", "email address", "contact email address", "e mail", "mail"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "contact_phone", label: "Contact phone", aliases: ["phone", "contact phone", "phone number", "contact phone number", "mobile", "mobile number", "cell", "telephone", "tel", "whatsapp"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "contact_company", label: "Company", aliases: ["company", "company name", "business name", "business", "organization", "organisation", "account name"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "pipeline", label: "Pipeline (name or ID)", aliases: ["pipeline", "pipeline name"], weakAliases: ["pipeline id"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "stage", label: "Stage (name or ID)", aliases: ["stage", "stage name", "pipeline stage", "deal stage", "opportunity stage"], weakAliases: ["stage id", "pipeline stage id"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "status", label: "Status", aliases: ["status", "opportunity status", "deal status"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "value", label: "Value", aliases: ["value", "opportunity value", "deal value", "lead value", "amount", "deal amount", "monetary value", "price", "revenue"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "owner", label: "Owner (email or name)", aliases: ["owner", "opportunity owner", "owner email", "owner name", "assigned to", "assigned user", "assigned", "assignee", "sales rep", "rep", "user"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "source", label: "Source", aliases: ["source", "opportunity source", "lead source", "deal source", "origin"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "tags", label: "Tags", aliases: ["tags", "tag", "labels", "label"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "lost_reason", label: "Lost reason", aliases: ["lost reason", "lost reason name", "reason lost", "loss reason"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "close_date", label: "Expected close date", aliases: ["close date", "expected close date", "expected close", "closing date", "close", "due date"] }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "probability", label: "Win probability %", aliases: ["probability", "win probability", "win chance", "chance", "forecast probability", "probability percent"] } // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
];

export const DUPLICATE_MODES = [
  { key: "skip", label: "Skip the row", hint: "Keep the existing opportunity as it is." }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "update", label: "Update that opportunity", hint: "Fill in the existing opportunity with the row's values." }, // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
  { key: "create", label: "Create another one anyway", hint: "The contact ends up with two open opportunities." } // i18n-ignore: English fallback, shown via pipeline:import.fields / import.duplicates
];

export const MAX_IMPORT_ROWS = 10000;

export function normalizeHeader(h) {
  return String(h ?? "")
    .replace(/^\uFEFF/, "")
    .toLowerCase()
    .replace(/%/g, " percent ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/ percent$/, "");
}

/**
 * The built-in fields plus the sub-account's opportunity custom fields (key "cf:<CustomField id>"; the caller passes
 * Opportunity fields only). Each has a group ("Standard fields", or the custom field's folder) and a type label for
 * the field picker; a custom field matches a header by its name or its merge-tag key ({{opportunity.x}} / x).
 */
export function importFields(customFields = []) {
  const custom = (customFields || [])
    .filter((cf) => cf && cf.id)
    .map((cf) => {
      const label = String(cf.field_name || cf.name || "Custom field");
      const aliases = Array.from(new Set([normalizeHeader(label), customFieldKeyName(cf)].filter(Boolean)));
      return {
        key: `cf:${cf.id}`, label, aliases, custom: cf, group: String(cf.folder || "").trim() || word("groups.custom", "Custom fields"),
        typeLabel: customFieldTypeLabel(cf), kind: customFieldKind(cf),
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
  return [...IMPORT_FIELDS.map((f) => ({ ...f, label: word(`fields.${f.key}`, f.label), group: word("groups.standard", "Standard fields"), typeLabel: word(`types.${STANDARD_TYPE[f.key] || "Text"}`, STANDARD_TYPE[f.key] || "Text") })), ...custom];
}

const STANDARD_TYPE = { value: "Monetary", probability: "Number", close_date: "Date", status: "Dropdown", stage: "Dropdown", pipeline: "Dropdown", tags: "Tags", owner: "User" };

/**
 * Picks a field for each CSV column (array of field keys, "" = not imported). In order: a built-in field's own name
 * (its label or first alias), a custom field's exact name / key (so a custom "Revenue" beats Value's synonym
 * "revenue"), the built-in fields' other aliases, weak aliases, then a header that contains an alias as whole words
 * (the longest alias wins, so "Contact Phone Number" is the phone, not the contact name). Each field is used once.
 */
export function autoMapColumns(headers = [], fields = IMPORT_FIELDS) {
  const norm = headers.map(normalizeHeader);
  const mapping = headers.map(() => "");
  const used = new Set();
  const claim = (i, key) => { mapping[i] = key; used.add(key); };
  const exact = (list, pickAliases) => {
    for (const f of list) {
      if (used.has(f.key)) continue;
      for (const a of pickAliases(f)) {
        const i = norm.findIndex((h, idx) => !mapping[idx] && h === a);
        if (i >= 0) { claim(i, f.key); break; }
      }
    }
  };
  const builtIn = fields.filter((f) => !f.custom);
  const custom = fields.filter((f) => f.custom);

  exact(builtIn, (f) => [normalizeHeader(f.label), ...(f.aliases || []).slice(0, 1)]);
  exact(custom, (f) => f.aliases || []);
  exact(builtIn, (f) => (f.aliases || []).slice(1));
  exact(fields, (f) => f.weakAliases || []);
  norm.forEach((h, i) => {
    if (mapping[i] || !h) return;
    let best = null;
    for (const f of fields) {
      if (used.has(f.key)) continue;
      for (const a of f.aliases || []) {
        if (a.length < 4 || !` ${h} `.includes(` ${a} `)) continue;
        if (!best || a.length > best.len) best = { key: f.key, len: a.length };
      }
    }
    if (best) claim(i, best.key);
  });
  return mapping;
}

/* ── Cell parsing ───────────────────────────────────────────────────────────────────────────── */

/** "$1,250.50", "-500", "(75)", "INR 1,000", "1.234,56" -> number. Blank -> null. Text -> { error }. */
export function parseMoney(raw) {
  const original = String(raw ?? "").trim();
  if (!original) return { value: null };
  let s = original;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1).trim(); }
  s = s.replace(/^rs\.?\s*/i, "").replace(/^[A-Z]{3}\s?/, "").replace(/\s?[A-Z]{3}$/, "");
  s = s.replace(/\p{Sc}/gu, "").replace(/[\s'\u2019]/g, "");
  if (s.startsWith("-")) { negative = !negative; s = s.slice(1); } else if (s.startsWith("+")) s = s.slice(1);
  s = s.replace(/\p{Sc}/gu, "");
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", "."); // 1.234,56
  else s = s.replace(/,/g, "");
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return { error: msg("not_number", "“{{v}}” is not a number", { v: original }) };
  const n = Number(s);
  return { value: negative && n !== 0 ? -n : n };
}

/** "60", "60%", "0" -> 0-100 (0 stays 0). Blank -> null (use the stage's). Text or out of range -> { error }. */
export function parsePercent(raw) {
  const original = String(raw ?? "").trim();
  if (!original) return { value: null };
  const s = original.replace(/%$/, "").trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return { error: msg("not_percent", "“{{v}}” is not a percentage", { v: original }) };
  const n = Number(s);
  if (n > 100) return { error: msg("out_of_range", "“{{v}}” must be between 0 and 100", { v: original }) };
  return { value: Math.round(n) };
}

const STATUS_WORDS = {
  open: ["open", "opened", "active", "in progress", "new"],
  won: ["won", "win", "closed won", "closedwon", "success", "successful"],
  lost: ["lost", "lose", "closed lost", "closedlost"],
  abandoned: ["abandoned", "abandon", "cancelled", "canceled", "dead", "inactive"]
};

/** Status words -> open / won / lost / abandoned. Blank -> null. Unknown -> { error }. */
export function parseStatus(raw) {
  const original = String(raw ?? "").trim();
  if (!original) return { value: null };
  const s = original.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  for (const [status, words] of Object.entries(STATUS_WORDS)) if (words.includes(s)) return { value: status };
  return { error: msg("bad_status", "Status “{{v}}” isn't one of open, won, lost or abandoned", { v: original }) };
}

const pad = (n) => String(n).padStart(2, "0");
const validYmd = (y, m, d) => {
  if (!(y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1)) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
};
const SHORT_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/;

/**
 * Which way round "03/04/2026" is meant, from the column itself: "dmy" if some first part is over 12, "mdy" if some
 * second part is, else `fallback` (the browser's habit, see the modal).
 */
export function detectDateOrder(values = [], fallback = "mdy") {
  for (const v of values) {
    const m = String(v ?? "").trim().match(SHORT_DATE);
    if (!m) continue;
    if (Number(m[1]) > 12) return "dmy";
    if (Number(m[2]) > 12) return "mdy";
  }
  return fallback;
}

/** True when the column has short dates that read differently day-first and month-first. */
export function hasAmbiguousDates(values = []) {
  return values.some((v) => {
    const m = String(v ?? "").trim().match(SHORT_DATE);
    return m && Number(m[1]) <= 12 && Number(m[2]) <= 12 && m[1] !== m[2];
  });
}

/** Date text -> "YYYY-MM-DD" (the format the opportunity form stores). Blank -> null. Unreadable -> { error }. */
export function parseDate(raw, order = "mdy") {
  const original = String(raw ?? "").trim();
  if (!original) return { value: null };
  let y; let m; let d;
  let hit = original.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (hit) [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  else if ((hit = original.match(SHORT_DATE))) {
    const a = Number(hit[1]); const b = Number(hit[2]);
    y = Number(hit[3]) < 100 ? 2000 + Number(hit[3]) : Number(hit[3]);
    [d, m] = order === "dmy" ? [a, b] : [b, a];
  } else if (/[a-z]/i.test(original)) {
    const t = Date.parse(original);
    if (Number.isFinite(t)) {
      const dt = new Date(t);
      [y, m, d] = [dt.getFullYear(), dt.getMonth() + 1, dt.getDate()];
    }
  }
  if (!validYmd(y, m, d)) return { error: msg("bad_date", "“{{v}}” is not a date we can read (use YYYY-MM-DD)", { v: original }) };
  return { value: `${y}-${pad(m)}-${pad(d)}` };
}

/** "a, b; c" -> ["a", "b", "c"] (comma or semicolon, no blanks, no case-insensitive repeats). */
export function splitTags(raw) {
  const seen = new Set();
  const out = [];
  for (const t of String(raw ?? "").split(/[,;]/)) {
    const tag = t.trim();
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
  }
  return out;
}

const lc = (v) => String(v ?? "").trim().toLowerCase();

/** A pipeline by id, else by name (case-insensitive). */
export function matchPipeline(raw, pipelines = []) {
  const v = String(raw ?? "").trim();
  if (!v) return null;
  return pipelines.find((p) => p.id === v) || pipelines.find((p) => lc(p.name) === lc(v)) || null;
}

/** A stage of `stages` by id, else by name (case-insensitive). */
export function matchStage(raw, stages = []) {
  const v = String(raw ?? "").trim();
  if (!v) return null;
  return stages.find((s) => s.id && String(s.id) === v) || stages.find((s) => lc(s.name) === lc(v)) || null;
}

/** A team member (from listAssignees: { id, name, email }) by email, id or name. */
export function matchOwner(raw, assignees = []) {
  const v = lc(raw);
  if (!v) return null;
  return assignees.find((a) => lc(a.email) === v) || assignees.find((a) => lc(a.id) === v) || assignees.find((a) => lc(a.name) === v) || null;
}

export const emailKey = (v) => lc(v);
/** Phone compared on its last 10 digits (needs 7+ digits). */
export function phoneKey(v) {
  const digits = String(v ?? "").replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-10) : "";
}

/**
 * What to look existing contacts up by: every email and phone in the file once, as typed (rows with problems are not
 * imported, so they are left out). `matchedEmails` (lower case): rows whose email already found a contact need no phone.
 */
export function importContactKeys(rows = [], matchedEmails = new Set()) {
  const emails = new Map();
  const phones = new Map();
  for (const row of rows) {
    if (row?.errors?.length) continue;
    const e = emailKey(row.contact?.email);
    const p = phoneKey(row.contact?.phone);
    if (e && !emails.has(e)) emails.set(e, String(row.contact.email).trim());
    if (p && !(e && matchedEmails.has(e)) && !phones.has(p)) phones.set(p, String(row.contact.phone).trim());
  }
  return { emails: [...emails.values()], phones: [...phones.values()] };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* ── Rows ───────────────────────────────────────────────────────────────────────────────────── */

/**
 * CSV data rows (arrays of cells, header excluded) + column mapping -> import rows:
 *   { line, cells, title, contact: { name, email, phone, company }, pipeline, stage,
 *     deal: { value, status, probability, close_date, owner_id, owner_name, source, tags, lost_reason, custom_fields },
 *     provided: Set of fields the row actually filled (an update only touches those), errors: [], warnings: [] }
 * ctx: { pipelines, defaultPipelineId, defaultStageId, assignees, customFields, dateOrder, forceOwner }
 *   forceOwner { id, name }: staff limited to "only assigned data" may only create opportunities they own, so every
 *   row is assigned to them (a different owner in the file becomes a warning).
 * `line` is the spreadsheet row number (the header is row 1).
 */
export function buildImportRows(dataRows = [], mapping = [], ctx = {}) {
  const { pipelines = [], defaultPipelineId = null, defaultStageId = null, assignees = [], customFields = [], dateOrder = "mdy", forceOwner = null } = ctx;
  const defaultPipeline = pipelines.find((p) => p.id === defaultPipelineId) || pipelines.find((p) => p.is_default) || pipelines[0] || null;
  const stagesOf = new Map(pipelines.map((p) => [p.id, stagesForEditing(p.stages || [])]));
  const customById = new Map((customFields || []).map((cf) => [String(cf.id), cf]));
  const colOf = (key) => mapping.indexOf(key);
  const cfCols = mapping.map((k, i) => [k, i]).filter(([k]) => k && k.startsWith("cf:"));
  // Short dates in a custom date column: day first unless that column's values say month first, else ctx.dateOrder.
  const cfDateOrder = new Map(cfCols.map(([, idx]) => [idx, detectColumnDateOrder(dataRows.map((r) => r?.[idx]), dateOrder)]));

  return dataRows.map((cells, i) => {
    const cell = (key) => {
      const idx = colOf(key);
      return idx < 0 ? "" : String(cells?.[idx] ?? "").trim();
    };
    const errors = [];
    const warnings = [];
    const provided = new Set();
    const deal = { custom_fields: {}, tags: [] };

    const contact = { name: cell("contact_name"), email: cell("contact_email"), phone: cell("contact_phone"), company: cell("contact_company") };
    if (contact.email && !EMAIL_RE.test(contact.email)) {
      warnings.push(msg("bad_email", "Email “{{v}}” doesn't look right, so it was left out", { v: contact.email }));
      contact.email = "";
    }

    // Pipeline and stage
    let pipeline = defaultPipeline;
    const pRaw = cell("pipeline");
    if (pRaw) {
      pipeline = matchPipeline(pRaw, pipelines);
      if (!pipeline) errors.push(msg("no_such_pipeline", "Pipeline “{{v}}” doesn't exist", { v: pRaw }));
    }
    if (!pipeline && !pRaw) errors.push(msg("no_pipeline", "There is no pipeline to import into"));
    const stages = pipeline ? stagesOf.get(pipeline.id) || [] : [];
    let stage = null;
    const sRaw = cell("stage");
    if (pipeline && !stages.length) errors.push(msg("no_stages", "The “{{name}}” pipeline has no stages", { name: pipeline.name }));
    else if (pipeline && sRaw) {
      stage = matchStage(sRaw, stages);
      if (stage) provided.add("stage");
      else errors.push(msg("no_such_stage", "Stage “{{v}}” isn't in the “{{name}}” pipeline", { v: sRaw, name: pipeline.name }));
    } else if (pipeline) {
      stage = (pipeline.id === defaultPipeline?.id && defaultStageId && stages.find((s) => s.id === defaultStageId)) || stages[0];
    }

    // Values
    const value = parseMoney(cell("value"));
    if (value.error) errors.push(msg("value", "Value {{error}}", { error: value.error }));
    else if (value.value !== null) { deal.value = value.value; provided.add("value"); }

    const status = parseStatus(cell("status"));
    if (status.error) errors.push(status.error);
    else if (status.value) { deal.status = status.value; provided.add("status"); }

    const prob = parsePercent(cell("probability"));
    if (prob.error) errors.push(msg("probability", "Probability {{error}}", { error: prob.error }));
    else if (prob.value !== null) { deal.probability = prob.value; provided.add("probability"); }

    const close = parseDate(cell("close_date"), dateOrder);
    if (close.error) errors.push(msg("close_date", "Close date {{error}}", { error: close.error }));
    else if (close.value) { deal.close_date = close.value; provided.add("close_date"); }

    const ownerRaw = cell("owner");
    if (ownerRaw) {
      const owner = matchOwner(ownerRaw, assignees);
      if (owner) {
        deal.owner_id = owner.id;
        deal.owner_name = owner.name || owner.email || null;
        provided.add("owner");
      } else warnings.push(msg("owner_unknown", "Owner “{{v}}” isn't a team member here, so the opportunity was left unassigned", { v: ownerRaw }));
    }
    if (forceOwner) {
      if (ownerRaw && deal.owner_id !== forceOwner.id) {
        warnings.push(msg("owner_forced", "Owner set to you instead of “{{v}}” (you can only add opportunities you own)", { v: ownerRaw }));
        provided.delete("owner");
      }
      deal.owner_id = forceOwner.id;
      deal.owner_name = forceOwner.name || null;
    }

    const source = cell("source");
    if (source) { deal.source = source; provided.add("source"); }
    const tags = splitTags(cell("tags"));
    if (tags.length) { deal.tags = tags; provided.add("tags"); }
    const lostReason = cell("lost_reason");
    if (lostReason) { deal.lost_reason = lostReason.slice(0, 120); provided.add("lost_reason"); }

    // Custom values in their field's type (number, "YYYY-MM-DD", Yes / No, an option as it is spelled). A value
    // that doesn't fit is left out with a note; the rest of the row is imported.
    for (const [key, idx] of cfCols) {
      const raw = String(cells?.[idx] ?? "").trim();
      if (!raw) continue;
      const id = key.slice(3);
      const def = customById.get(id);
      if (!def) continue;
      const res = coerceCustomFieldValue(def, cells[idx], { dateOrder: cfDateOrder.get(idx) || dateOrder });
      if (res.error) { warnings.push(msg("left_out", "{{error}}, so it was left out", { error: res.error })); continue; }
      if (res.empty) continue;
      deal.custom_fields[id] = res.value;
      provided.add("custom_fields");
    }

    // Name: the column, else the contact's name / company / email / phone.
    const titleCell = cell("title");
    const title = (titleCell || contact.name || contact.company || contact.email || contact.phone).slice(0, 200);
    if (titleCell) provided.add("title");
    if (!title) errors.push(msg("no_name", "No opportunity name (and no contact name to use instead)"));

    return { line: i + 2, cells, title, contact, pipeline, stage, deal, provided, errors, warnings };
  });
}

/* ── Plan ───────────────────────────────────────────────────────────────────────────────────── */

/**
 * What happens to each row:
 *   contacts: matched to existing contacts by email, then phone (last 10 digits); when `createContacts`, rows with
 *             no match get a new contact (rows of the same file sharing an email / phone / name share it).
 *   duplicates: a row whose contact already has an OPEN opportunity in the same pipeline (existing, or created by an
 *             earlier row of the file) is skipped ("skip"), updates that opportunity ("update") or is created anyway
 *             ("create").
 * Returns { entries: [{ row, action: "create" | "update" | "skip" | "fail", contactRef, target?, reason? }],
 *           newContacts: [{ tempId, data }] }.
 * contactRef is { existing: contact } or { pending: newContact } or null (no contact info / creation off).
 * For "update", target is { existing: deal } or { pending: createEntry } (an earlier row of the same file).
 */
export function planImport(rows = [], { contacts = [], deals = [], duplicateMode = "skip", createContacts = true } = {}) {
  const byEmail = new Map();
  const byPhone = new Map();
  const byNewName = new Map();
  for (const c of contacts || []) {
    if (!c?.id) continue;
    const e = emailKey(c.email);
    const p = phoneKey(c.phone);
    if (e && !byEmail.has(e)) byEmail.set(e, { existing: c });
    if (p && !byPhone.has(p)) byPhone.set(p, { existing: c });
  }
  const openDeals = new Map();
  for (const d of deals || []) {
    if (!d?.id || !d.contact_id || !d.pipeline_id || d._legacy) continue;
    if (String(d.status || "open").toLowerCase() !== "open") continue;
    const key = `${d.contact_id}|${d.pipeline_id}`;
    if (!openDeals.has(key)) openDeals.set(key, { existing: d });
  }

  const entries = [];
  const newContacts = [];
  for (const row of rows) {
    if (row.errors?.length) {
      entries.push({ row, action: "fail", contactRef: null, reason: row.errors.join("; ") });
      continue;
    }
    const e = emailKey(row.contact?.email);
    const p = phoneKey(row.contact?.phone);
    const n = lc(row.contact?.name);
    let contactRef = (e && byEmail.get(e)) || (p && byPhone.get(p)) || (!e && !p && n && byNewName.get(n)) || null;
    if (!contactRef && createContacts && (e || p || n)) {
      const created = { tempId: `new:${newContacts.length}`, data: { ...row.contact } };
      newContacts.push(created);
      contactRef = { pending: created };
      if (e) byEmail.set(e, contactRef);
      if (p) byPhone.set(p, contactRef);
      if (!e && !p) byNewName.set(n, contactRef);
    }

    const contactKey = contactRef ? contactRef.existing?.id || contactRef.pending?.tempId : null;
    const dupKey = contactKey && row.pipeline ? `${contactKey}|${row.pipeline.id}` : null;
    const open = dupKey ? openDeals.get(dupKey) : null;

    if (open && duplicateMode === "skip") {
      entries.push({
        row,
        action: "skip",
        contactRef,
        reason: open.existing
          ? msg("dup_existing", "This contact already has an open opportunity in “{{name}}” (“{{title}}”)", { name: row.pipeline.name, title: open.existing.title || msg("untitled", "Untitled") })
          : msg("dup_row", "Same contact and pipeline as row {{n}}", { n: open.pending.row.line })
      });
      continue;
    }
    if (open && duplicateMode === "update") {
      entries.push({ row, action: "update", contactRef, target: open });
      continue;
    }
    const entry = { row, action: "create", contactRef };
    entries.push(entry);
    if (dupKey && !open && (row.deal?.status || "open") === "open") openDeals.set(dupKey, { pending: entry });
  }
  return { entries, newContacts };
}

/** Counts for the review screen. */
export function summarizePlan(plan) {
  const out = { create: 0, update: 0, skip: 0, fail: 0, newContacts: 0, warnings: 0 };
  const used = new Set();
  for (const e of plan?.entries || []) {
    out[e.action] += 1;
    if (e.row?.warnings?.length && e.action !== "fail") out.warnings += 1;
    if ((e.action === "create" || e.action === "update") && e.contactRef?.pending) used.add(e.contactRef.pending);
  }
  out.newContacts = used.size;
  return out;
}

/* ── Writes ─────────────────────────────────────────────────────────────────────────────────── */

const fullName = (c) => [c?.first_name, c?.last_name].filter(Boolean).join(" ").trim() || c?.name || "";

/** A later row of the same file folded into the opportunity an earlier row creates ("update" mode). */
export function mergeRows(base, later) {
  const merged = { ...base, deal: { ...base.deal, custom_fields: { ...base.deal.custom_fields } }, provided: new Set(base.provided) };
  for (const f of later.provided) {
    merged.provided.add(f);
    if (f === "title") merged.title = later.title;
    else if (f === "stage") merged.stage = later.stage;
    else if (f === "owner") { merged.deal.owner_id = later.deal.owner_id; merged.deal.owner_name = later.deal.owner_name; }
    else if (f === "tags") merged.deal.tags = splitTags([...(merged.deal.tags || []), ...later.deal.tags].join(","));
    else if (f === "custom_fields") Object.assign(merged.deal.custom_fields, later.deal.custom_fields);
    else merged.deal[f] = later.deal[f];
  }
  merged.contact = { ...base.contact };
  for (const k of ["name", "email", "phone", "company"]) if (!merged.contact[k] && later.contact?.[k]) merged.contact[k] = later.contact[k];
  return merged;
}

/**
 * The new Contact doc for a row with no matching contact. meta: { accountId, agencyId, uid, fileName, batchId,
 * skipAutomation, now }.
 */
export function contactDocFor(data, meta) {
  const parts = String(data?.name || "").trim().split(/\s+/).filter(Boolean);
  const first = parts.shift() || (data?.email ? data.email.split("@")[0] : "") || data?.company || data?.phone || "Imported contact";
  const out = {
    first_name: first,
    last_name: parts.join(" "),
    status: "lead",
    source: "Opportunity import",
    tags: [],
    created_source: "import",
    created_by_name: "CSV import",
    created_by_id: meta.uid || null,
    import_file: meta.fileName || "",
    import_batch_id: meta.batchId,
    skip_automation: Boolean(meta.skipAutomation),
    sub_account_id: meta.accountId,
    agency_id: meta.agencyId || null,
    created_date: meta.now,
    created_at: meta.now,
    updated_at: meta.now
  };
  if (data?.email) out.email = data.email.trim().toLowerCase();
  if (data?.phone) out.phone = data.phone.trim();
  if (data?.company) out.company = data.company.trim();
  return out;
}

/**
 * The patch for a new opportunity (pass it through dealWriteFields(null, patch, pipeline, { currency })).
 * contact: the linked contact ({ id, first_name, ... }) or null. meta as in contactDocFor.
 */
export function createPatch(row, contact, meta) {
  const d = row.deal || {};
  const status = d.status || "open";
  return {
    title: row.title,
    value: d.value ?? 0,
    pipeline_id: row.pipeline.id,
    stage_id: row.stage?.id ?? null,
    stage: row.stage?.name ?? "",
    status,
    probability: d.probability ?? null,
    close_date: d.close_date || null,
    owner_id: d.owner_id || null,
    owner_name: d.owner_name || null,
    follower_ids: [],
    follower_names: [],
    lost_reason: status === "lost" ? d.lost_reason || null : null,
    lost_note: null,
    source: d.source || "CSV import",
    tags: d.tags || [],
    custom_fields: d.custom_fields || {},
    contact_id: contact?.id || null,
    contact_name: row.contact?.name || fullName(contact),
    contact_email: row.contact?.email || contact?.email || "",
    contact_phone: row.contact?.phone || contact?.phone || "",
    contact_company: row.contact?.company || contact?.company || "",
    created_by: meta.uid || null,
    sub_account_id: meta.accountId,
    agency_id: meta.agencyId || null,
    import_batch_id: meta.batchId,
    skip_automation: Boolean(meta.skipAutomation)
  };
}

/**
 * The patch for updating an existing opportunity from a row: only what the row filled in (blank cells never wipe a
 * value), tags added to the existing ones, custom fields merged, contact details only filled where empty.
 * Pass it through dealWriteFields(existing, patch, pipeline).
 * Never sets import_batch_id / skip_automation: firestore.rules only allow those on create, so updates made by an
 * import run their workflows as usual.
 */
export function updatePatch(row, existing, contact) {
  const d = row.deal || {};
  const has = (f) => row.provided?.has(f);
  const patch = {};
  if (has("title")) patch.title = row.title;
  if (has("value")) patch.value = d.value;
  if (has("stage") && row.stage) { patch.stage_id = row.stage.id ?? null; patch.stage = row.stage.name; }
  if (has("status")) patch.status = d.status;
  const lostAfter = has("status") ? d.status === "lost" : String(existing?.status || "").toLowerCase() === "lost";
  if (has("lost_reason") && lostAfter) patch.lost_reason = d.lost_reason;
  if (has("probability")) patch.probability = d.probability;
  if (has("close_date")) patch.close_date = d.close_date;
  if (has("owner")) { patch.owner_id = d.owner_id; patch.owner_name = d.owner_name; }
  if (has("source")) patch.source = d.source;
  if (has("tags")) patch.tags = splitTags([...(Array.isArray(existing?.tags) ? existing.tags : []), ...d.tags].join(","));
  if (has("custom_fields")) patch.custom_fields = { ...(existing?.custom_fields || {}), ...d.custom_fields };
  if (!existing?.contact_id && contact?.id) patch.contact_id = contact.id;
  const fill = (field, v) => { if (v && !existing?.[field]) patch[field] = v; };
  fill("contact_name", row.contact?.name || fullName(contact));
  fill("contact_email", row.contact?.email || contact?.email);
  fill("contact_phone", row.contact?.phone || contact?.phone);
  fill("contact_company", row.contact?.company || contact?.company);
  return patch;
}

/**
 * Why a row (or a batch of rows) could not be saved, in words for the import report and the Bulk Actions record.
 * A Firestore error's own message is for developers ("Transaction too big. Decrease transaction size.",
 * "Function WriteBatch.set() called with invalid data..."), so only its code is turned into a sentence.
 */
export function importErrorReason(err) {
  const code = String(err?.code || "").replace(/^[a-z]+\//, "");
  if (code.includes("permission-denied")) return msg("err_permission", "You don't have permission to save this");
  if (code.includes("unavailable") || code.includes("deadline-exceeded")) return msg("err_connection", "Connection lost while saving");
  if (code === "resource-exhausted") return msg("err_busy", "Too many changes at once. Try again in a minute");
  if (code === "invalid-argument") return msg("err_value", "A value in this row can't be saved");
  if (code || err?.name === "FirebaseError") return msg("err_failed", "Could not be saved");
  return err?.message || msg("err_failed", "Could not be saved");
}

/** Firestore rejects undefined: turn it into null (top level and one level down). */
export function withoutUndefined(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined) out[k] = null;
    else if (v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype) {
      out[k] = Object.fromEntries(Object.entries(v).map(([k2, v2]) => [k2, v2 === undefined ? null : v2]));
    } else out[k] = v;
  }
  return out;
}

/* ── CSV out ────────────────────────────────────────────────────────────────────────────────── */

const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csvLine = (cells) => cells.map(csvCell).join(",");

/**
 * The downloadable report: every row that was skipped, failed or imported with a warning, with the reason, followed
 * by the original columns (so it can be fixed and imported again).
 *   results: [{ line, outcome: "created" | "updated" | "skipped" | "failed", reason, cells }]
 */
export function buildReportCsv(headers = [], results = []) {
  const lines = [csvLine([msg("csv_row", "Row"), msg("csv_result", "Result"), msg("csv_reason", "Reason"), ...headers])];
  const label = { created: msg("csv_created", "Created"), updated: msg("csv_updated", "Updated"), skipped: msg("csv_skipped", "Skipped"), failed: msg("csv_failed", "Failed") };
  for (const r of results) {
    if (!r.reason) continue;
    lines.push(csvLine([r.line, label[r.outcome] || r.outcome, r.reason, ...(r.cells || [])]));
  }
  return lines.join("\r\n");
}

/** Template CSV using the chosen pipeline's real name and stages. */
export function buildTemplateCsv(pipeline = null) {
  const stages = stagesForEditing(pipeline?.stages || []);
  const stageName = (i) => stages[Math.min(i, Math.max(0, stages.length - 1))]?.name || ["New Lead", "Contacted", "Proposal Sent"][i] || "New Lead";
  const pipelineName = pipeline?.name || "Sales Pipeline";
  const header = ["Opportunity Name", "Contact Name", "Contact Email", "Contact Phone", "Company", "Pipeline", "Stage", "Status", "Value", "Owner", "Source", "Tags", "Lost Reason", "Close Date", "Probability"];
  const rows = [
    ["Enterprise plan", "John Carter", "john@acme.com", "+1 555 123 4567", "Acme Corp", pipelineName, stageName(0), "open", "15000", "", "Website", "Enterprise; High priority", "", "2026-12-31", "20"],
    ["Website redesign", "Sarah Miller", "sarah@designhub.io", "+1 555 987 6543", "Design Hub", pipelineName, stageName(1), "open", "4500.50", "", "Referral", "Design", "", "2027-01-15", ""],
    ["Annual support", "Devon Lane", "devon@techflow.ai", "+1 555 444 3322", "TechFlow", pipelineName, stageName(2), "lost", "12000", "", "Cold call", "", "Price too high", "", "0"]
  ];
  return [csvLine(header), ...rows.map(csvLine)].join("\r\n");
}
