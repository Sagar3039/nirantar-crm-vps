/**
 * Pure helpers for the opportunity window (no Firebase, no React): form state from a deal, validation, the payload
 * handed to onSave, the duplicate check, dates, money and probability parsing, appointment / task / custom-field
 * helpers. Tested in tests/opportunity-form.test.js.
 */

import { controlKindOf } from "../../../lib/customFieldTypes.js";

export const OPPORTUNITY_TABS = ["details", "notes", "tasks", "appointments", "activity"];

const STATUSES = ["open", "won", "lost", "abandoned"];

/** StatusPill tone per deal status (abandoned is grey, not blue). */
export const DEAL_STATUS_TONE = { open: "blue", won: "green", lost: "red", abandoned: "neutral" };
export const DEAL_STATUS_LABEL = { open: "Open", won: "Won", lost: "Lost", abandoned: "Abandoned" };

export const dealStatusOf = (deal) => {
  const s = String(deal?.status || "open").toLowerCase();
  return STATUSES.includes(s) ? s : "open";
};

const pad = (n) => String(n).padStart(2, "0");

/**
 * "YYYY-MM-DD" for an <input type="date"> from whatever a deal stores as close_date: an ISO string, a date string,
 * a Firestore Timestamp, a Date, epoch millis. Anything unreadable gives "" (never throws).
 */
export function toDateInput(value) {
  if (value === null || value === undefined || value === "") return "";
  let d = null;
  if (typeof value === "string") {
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
    if (m) return m[1];
    d = new Date(value);
  } else if (value instanceof Date) {
    d = value;
  } else if (typeof value === "number") {
    d = new Date(value);
  } else if (typeof value?.toDate === "function") {
    try { d = value.toDate(); } catch { d = null; }
  } else if (typeof value?.seconds === "number") {
    d = new Date(value.seconds * 1000);
  }
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A typed amount ("1,250.50", "$300") as a number; 0 when empty or unreadable. */
export function parseMoney(value) {
  const n = Number(String(value ?? "").replace(/[^0-9.-]+/g, ""));
  return Number.isFinite(n) ? n : 0;
}

/** The win-probability override: null when blank (use the stage's), else a whole number clamped to 0-100. */
export function parseProbability(value) {
  const s = String(value ?? "").trim().replace(/%$/, "").trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.min(100, Math.max(0, Math.round(n)));
}

/** True when the probability field holds something that is not a number (blank is fine). */
export function probabilityInvalid(value) {
  const s = String(value ?? "").trim();
  return Boolean(s) && parseProbability(s) === null;
}

/** The symbol for a currency code in the viewer's locale ("$", "₹", "CA$"); the code itself if Intl can't say. */
export function currencySymbol(code = "USD") {
  try {
    const part = new Intl.NumberFormat(undefined, { style: "currency", currency: code, currencyDisplay: "narrowSymbol" })
      .formatToParts(0)
      .find((p) => p.type === "currency");
    return part?.value || code;
  } catch {
    return code;
  }
}

/* ------------------------------------------------------------------ contacts ------------------------------------------------------------------ */

export function contactDisplayName(c) {
  if (!c) return "";
  const full = `${c.first_name || ""} ${c.last_name || ""}`.trim();
  return full || String(c.name || c.full_name || c.company || c.email || c.phone || "").trim() || "Unnamed contact";
}

export function contactInitials(c) {
  const name = contactDisplayName(c);
  const parts = name.split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/** "Jane Mary Doe" -> { first_name: "Jane", last_name: "Mary Doe" }. */
export function splitName(full) {
  const parts = String(full || "").trim().split(/\s+/).filter(Boolean);
  return { first_name: parts[0] || "", last_name: parts.slice(1).join(" ") };
}

/** The contact a deal points at, built from the copy stored on the deal (until the real doc loads). */
export function contactFromDeal(deal) {
  if (!deal?.contact_id) return null;
  return {
    id: deal.contact_id,
    first_name: deal.contact_name || "",
    last_name: "",
    email: deal.contact_email || "",
    phone: deal.contact_phone || "",
    company: deal.contact_company || "",
    _stub: true,
  };
}

/** Case-insensitive match on name, email, company, and phone digits (3+). */
export function contactMatches(c, term) {
  const q = String(term || "").trim().toLowerCase();
  if (!q) return true;
  const full = `${c?.first_name || ""} ${c?.last_name || ""}`.trim().toLowerCase();
  const hay = [full, c?.name, c?.email, c?.company].map((v) => String(v || "").toLowerCase());
  if (hay.some((h) => h && h.includes(q))) return true;
  const qd = q.replace(/\D/g, "");
  return qd.length >= 3 && String(c?.phone || "").replace(/\D/g, "").includes(qd);
}

/** Best matches first: name starts with the term, then email starts with it, then alphabetical. */
export function rankContacts(list, term) {
  const q = String(term || "").trim().toLowerCase();
  const score = (c) => {
    const name = contactDisplayName(c).toLowerCase();
    if (q && name.startsWith(q)) return 0;
    if (q && String(c.email || "").toLowerCase().startsWith(q)) return 1;
    return 2;
  };
  return [...list].sort((a, b) => score(a) - score(b) || contactDisplayName(a).localeCompare(contactDisplayName(b)));
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* ------------------------------------------------------------------ form ------------------------------------------------------------------ */

const emptyNewContact = () => ({ name: "", email: "", phone: "" });

export function emptyForm({ pipelineId = "", stageName = "" } = {}) {
  return {
    title: "",
    value: "",
    pipelineId,
    stage: stageName,
    status: "open",
    probability: "",
    closeDate: "",
    ownerId: "",
    followerIds: [],
    lostReason: "",
    lostNote: "",
    businessName: "",
    source: "",
    tags: [],
    tagInput: "",
    customValues: {},
    contactId: "",
    newContact: emptyNewContact(),
  };
}

export function formFromDeal(deal, { pipelineId = "", stageName = "" } = {}) {
  const d = deal || {};
  return {
    ...emptyForm({ pipelineId, stageName }),
    title: String(d.title || ""),
    value: d.value !== undefined && d.value !== null && d.value !== "" ? String(d.value) : "",
    status: dealStatusOf(d),
    probability: typeof d.probability === "number" && Number.isFinite(d.probability) ? String(d.probability) : "",
    closeDate: toDateInput(d.close_date),
    ownerId: d.owner_id || "",
    followerIds: Array.isArray(d.follower_ids) ? d.follower_ids.filter(Boolean) : [],
    lostReason: d.lost_reason || "",
    lostNote: d.lost_note || "",
    businessName: d.contact_company || "",
    source: d.source || "",
    tags: Array.isArray(d.tags) ? d.tags.filter(Boolean).map(String) : [],
    customValues: d.custom_fields && typeof d.custom_fields === "object" ? { ...d.custom_fields } : {},
    contactId: d.contact_id || "",
  };
}

const isBlank = (v) => v === undefined || v === null || v === "" || v === false;

/** JSON with sorted keys and blank custom values dropped, so "unchanged" compares equal. */
export function formSnapshot(form) {
  const f = form || {};
  const custom = Object.fromEntries(
    Object.entries(f.customValues || {}).filter(([, v]) => !isBlank(v)).sort(([a], [b]) => a.localeCompare(b))
  );
  const ordered = {};
  for (const k of Object.keys(f).sort()) ordered[k] = k === "customValues" ? custom : f[k];
  return JSON.stringify(ordered);
}

/**
 * First problem with the form, as { field (input id), message }, or null.
 * `hasContact` is true when an existing contact is picked; otherwise the typed new contact must have a name and an
 * email or phone.
 */
export function validateForm(form, { hasContact = false } = {}) {
  const f = form || emptyForm();
  if (!String(f.title || "").trim()) return { code: "name", field: "opp-name", message: "Give the opportunity a name." };
  if (!hasContact) {
    const n = f.newContact || emptyNewContact();
    const name = String(n.name || "").trim();
    const email = String(n.email || "").trim();
    const phone = String(n.phone || "").trim();
    if (!name && !email && !phone) return { code: "pick_contact", field: "opp-contact", message: "Pick a contact, or type a name to add a new one." };
    if (!name) return { code: "new_name", field: "opp-contact", message: "Type the new contact's name." };
    if (!email && !phone) return { code: "new_reach", field: "opp-new-email", message: "Add an email or phone number for the new contact." };
    if (email && !EMAIL_RE.test(email)) return { code: "bad_email", field: "opp-new-email", message: "That email address doesn't look right." };
  }
  if (!f.pipelineId) return { code: "pipeline", field: "opp-pipeline", message: "Pick a pipeline." };
  if (f.status === "open" && probabilityInvalid(f.probability)) return { code: "probability", field: "opp-probability", message: "Win probability must be a number from 0 to 100." };
  if (f.status === "lost" && !f.lostReason) return { code: "lost_reason", field: "opp-lost-reason", message: "Pick why this opportunity was lost." };
  return null;
}

/** Custom field values to store: the deal's map plus the edits, keyed by field id (older name keys folded in). */
export function mergeCustomValues(original, edited, defs = []) {
  const out = { ...(original && typeof original === "object" ? original : {}), ...(edited || {}) };
  for (const cf of defs) {
    if (!cf?.id) continue;
    if (edited && cf.id in edited) out[cf.id] = normalizeCustomValue(cf, edited[cf.id]);
    if (cf.field_name && cf.field_name !== cf.id && cf.field_name in out && cf.id in out) delete out[cf.field_name];
  }
  return out;
}

/** The value of a custom field in a values map (by id, then by its name for older data). */
export function customFieldValue(values, cf) {
  const v = values?.[cf.id] ?? values?.[cf.field_name];
  if (controlKindOf(cf) === "checkbox") return Boolean(v);
  return v === undefined || v === null ? "" : v;
}

/** A raw input value stored in the shape of its field type (src/lib/customFieldTypes.js). */
export function normalizeCustomValue(cf, raw) {
  const kind = controlKindOf(cf);
  if (kind === "checkbox") return Boolean(raw);
  if (kind === "number" || kind === "monetary") {
    if (raw === "" || raw === null || raw === undefined) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  if (kind === "multi") return Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if ((kind === "textbox_list" && raw && typeof raw === "object") || (kind === "file" && Array.isArray(raw))) return raw;
  return raw === null || raw === undefined ? "" : String(raw);
}

/** Opportunity custom fields not already covered by a built-in field of the window. */
const BUILT_IN_FIELD_NAMES = new Set([
  "deal value", "value", "probability", "close date", "expected close date", "stage", "pipeline", "status", "source",
  "lost reason", "assigned to", "owner", "created by", "opportunity name", "name", "tags", "followers", "business name",
]);

export function isOpportunityCustomField(cf) {
  if (!cf || !/^opportunit/i.test(String(cf.object_type || ""))) return false;
  return !BUILT_IN_FIELD_NAMES.has(String(cf.field_name || "").trim().toLowerCase());
}

/**
 * The data handed to onSave (the board / contact page write it through dealWriteFields).
 * ctx: { deal, contact, people, accountId, currency, stageFields: { stage, stage_id }, customFieldDefs, ownerFallback }
 */
export function buildDealPayload(form, ctx = {}) {
  const { deal = null, contact = null, people = [], accountId = null, currency = "USD", stageFields = {}, customFieldDefs = [], ownerFallback = "" } = ctx;
  const nameOf = (id, i) =>
    people.find((p) => p.id === id)?.name ||
    (Array.isArray(deal?.follower_ids) && deal.follower_ids.indexOf(id) >= 0 ? deal.follower_names?.[deal.follower_ids.indexOf(id)] : null) ||
    (i === -1 && id === deal?.owner_id ? deal?.owner_name : null) ||
    "Team member";
  const ownerId = form.ownerId || ownerFallback || "";
  const status = STATUSES.includes(form.status) ? form.status : "open";
  const pendingTag = String(form.tagInput || "").trim().replace(/^,+|,+$/g, "");
  const tags = pendingTag && !form.tags.some((t) => t.toLowerCase() === pendingTag.toLowerCase()) ? [...form.tags, pendingTag] : [...form.tags];
  const payload = {
    title: String(form.title || "").trim(),
    value: parseMoney(form.value),
    currency: deal?.currency || currency,
    pipeline_id: form.pipelineId,
    stage: stageFields.stage ?? form.stage,
    stage_id: stageFields.stage_id ?? null,
    status,
    probability: parseProbability(form.probability),
    close_date: form.closeDate || null,
    owner_id: ownerId || null,
    owner_name: ownerId ? nameOf(ownerId, -1) : null,
    follower_ids: [...form.followerIds],
    follower_names: form.followerIds.map((id, i) => nameOf(id, i)),
    lost_reason: status === "lost" ? form.lostReason || null : null,
    lost_note: status === "lost" ? String(form.lostNote || "").trim() || null : null,
    source: String(form.source || "").trim() || null,
    tags,
    contact_id: contact?.id || null,
    contact_name: contact ? contactDisplayName(contact) : null,
    contact_email: contact?.email || null,
    contact_phone: contact?.phone || null,
    contact_company: String(form.businessName || "").trim() || null,
    custom_fields: mergeCustomValues(deal?.custom_fields, form.customValues, customFieldDefs),
    sub_account_id: accountId || null,
  };
  if (deal?.id) payload.id = deal.id;
  return payload;
}

/** Stable JSON (object keys sorted) so equal values compare equal whatever their key order. */
function stableJson(v) {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v === undefined ? null : v);
}

/**
 * What an edit really changes: the fields of `after` (buildDealPayload of the form as saved) that differ from `before`
 * (buildDealPayload of the form as it was loaded). `id` and `pipeline_id` always stay (the writers need them).
 *
 * The window loads a copy of the deal when it opens. Saving the whole payload wrote that copy back, so a stage move,
 * status change or tag a teammate or a workflow made while the window was open was silently undone. Only what the
 * person changed is written now.
 */
export function changedDealFields(before, after) {
  const out = {};
  for (const [k, v] of Object.entries(after || {})) {
    if (k === "id" || k === "pipeline_id" || stableJson(v) !== stableJson(before?.[k])) out[k] = v;
  }
  return out;
}

/** True when `changedDealFields` found nothing to write (only the id / pipeline_id it always keeps). */
export function isEmptyDealChange(fields) {
  return Object.keys(fields || {}).every((k) => k === "id" || k === "pipeline_id");
}

/**
 * The text of a stage-move Activity entry, the form Forecast reads back (forecastMath.parseStageMove):
 * 'Stage changed from "A" to "B"' (or 'Stage changed to "B"' when the old stage is unknown).
 */
export function stageMoveText(fromName, toName) {
  return `Stage changed${fromName ? ` from "${fromName}"` : ""} to "${toName || ""}"`;
}

/**
 * Ways a typed phone number may be stored on a contact, for lookups and prefix search: as typed, digits only,
 * "+digits", and with each dial code in front of the national number ("98765 43210" -> "+919876543210").
 * Searching only added "+1", so an Indian mobile typed without +91 never found its contact (and a second contact was
 * created for the same person). At most 10 values (Firestore `in` takes 30).
 */
export function phoneLookupVariants(raw, dialCodes = ["91", "1"]) {
  const typed = String(raw || "").trim();
  const digits = typed.replace(/\D/g, "");
  if (digits.length < 3) return typed ? [typed] : [];
  const national = digits.replace(/^0+/, "");
  const out = [typed, digits, `+${digits}`];
  for (const dial of dialCodes) {
    const d = String(dial || "").replace(/\D/g, "");
    if (d && national && !(digits.startsWith(d) && digits.length > 10)) out.push(`+${d}${national}`);
  }
  return [...new Set(out.filter(Boolean))].slice(0, 10);
}

/* ------------------------------------------------------------------ duplicates ------------------------------------------------------------------ */

export const allowsDuplicateOpportunities = (subAccount) => subAccount?.opportunity_settings?.allow_duplicate_opportunities === true;

/** An OPEN deal of the same contact in the same pipeline (other than `excludeId`), or null. */
export function findOpenDuplicate(deals = [], { contactId, pipelineId, excludeId = null } = {}) {
  if (!contactId || !pipelineId) return null;
  return (
    deals.find((d) => d && d.id !== excludeId && d.contact_id === contactId && d.pipeline_id === pipelineId && dealStatusOf(d) === "open") ||
    null
  );
}

/* ------------------------------------------------------------------ tasks / appointments / activity ------------------------------------------------------------------ */

export const taskIsDone = (t) => t?.status === "completed" || t?.completed === true;

const toTime = (v) => {
  if (!v) return NaN;
  if (typeof v?.toDate === "function") return v.toDate().getTime();
  return Date.parse(v);
};

/** Open tasks first by due date (undated last), then done tasks newest first. */
export function sortTasks(tasks = []) {
  const due = (t) => { const n = toTime(t.due_date); return Number.isFinite(n) ? n : Infinity; };
  const created = (t) => { const n = toTime(t.created_date || t.created_at); return Number.isFinite(n) ? n : 0; };
  return [...tasks].sort((a, b) => {
    const da = taskIsDone(a), db = taskIsDone(b);
    if (da !== db) return da ? 1 : -1;
    if (!da) return due(a) - due(b) || created(b) - created(a);
    return created(b) - created(a);
  });
}

/** When an appointment starts (start_time, else date + time), or null. */
export function appointmentStart(a) {
  const t = toTime(a?.start_time);
  if (Number.isFinite(t)) return new Date(t);
  if (a?.date) {
    const d = new Date(`${a.date}T${a.time && /^\d{1,2}:\d{2}/.test(a.time) ? a.time.padStart(5, "0") : "00:00"}`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}

/** { upcoming (soonest first), past (latest first) }. Cancelled ones always count as past. */
export function splitAppointments(appts = [], now = Date.now()) {
  const upcoming = [];
  const past = [];
  for (const a of appts) {
    const s = appointmentStart(a);
    const cancelled = String(a?.status || "").toLowerCase().startsWith("cancel");
    if (s && s.getTime() >= now && !cancelled) upcoming.push(a);
    else past.push(a);
  }
  const at = (a) => appointmentStart(a)?.getTime() ?? 0;
  upcoming.sort((a, b) => at(a) - at(b));
  past.sort((a, b) => at(b) - at(a));
  return { upcoming, past };
}

/** Newest first by created_date / created_at / timestamp. */
export function sortNewestFirst(list = []) {
  const at = (x) => {
    const n = toTime(x?.created_date || x?.created_at || x?.timestamp);
    return Number.isFinite(n) ? n : 0;
  };
  return [...list].sort((a, b) => at(b) - at(a));
}
