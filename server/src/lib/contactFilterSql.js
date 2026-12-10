/**
 * Contact filter engine: smart-list condition groups -> one parameterised SQL condition over `contacts c`.
 * Pure (no database): the caller passes the parameter collector of repo/contacts.js (`p.add(value)` -> "$n").
 *
 *   filters = { match: "all" | "any", groups: [ { match: "all" | "any", conditions: [ { field, operator, value } ] } ] }
 *
 * Same spec as the browser (src/lib/smartListFilter.js). New filters from the filter drawer are GoHighLevel-shaped:
 * conditions inside a group are ANDed ("+ Add nested filter"), groups are ORed ("+ Add Filter") - that is
 * { match: "any", groups: [{ match: "all", ... }] }. Older saved lists keep whatever `match` they stored.
 *
 * Safety: every value from the request goes through p.add (a bind parameter). Field keys and operators are looked up
 * in fixed tables (FIELDS, OPERATORS) - an unknown one is an InputError, never SQL. A custom field id is a bind
 * parameter too (c.custom_fields -> $n). LIKE patterns are escaped. Sizes are capped (LIMITS).
 *
 * Dates are compared as calendar days in the viewer's time zone (`tz`, IANA name, checked with Intl), with `now`
 * as a parameter (tests pass a fixed one). Timestamp columns stay sargable: the day range becomes two timestamptz
 * bounds ("created_at >= ... AND created_at < ...").
 *
 * Performance (docs/vps/FILTERS_CUSTOM_FIELDS.md): every query is already narrowed to one sub-account by the
 * caller; option-type custom fields use the GIN index contacts_custom_fields through jsonpath equality; tags use
 * contacts_tags; email / phone "is" use their exact-lookup indexes.
 */
import { tagKey } from "./tags.js";
import { InputError } from "./contactModel.js";
import attributionLib from "./attribution.cjs";

const { ATTRIBUTION_KEYS } = attributionLib;

export const LIMITS = Object.freeze({ groups: 20, conditions: 60, text: 500, list: 100, days: 36500 });

const DATE_OPS = ["is", "is_not", "before", "after", "between", "within_last", "more_than_days_ago", "within_next",
  "today", "yesterday", "tomorrow", "this_week", "last_week", "this_month", "last_month", "this_quarter", "this_year", "last_year",
  "is_empty", "is_not_empty"];

/** Operators per value type (the browser's OPERATORS has the same keys: tests/contact-filter-parity.test.js). */
export const OPERATORS = Object.freeze({
  text: ["is", "is_not", "contains", "not_contains", "starts_with", "ends_with", "is_any_of", "is_none_of", "is_empty", "is_not_empty"],
  select: ["is", "is_not", "is_any_of", "is_none_of", "is_empty", "is_not_empty"],
  multi: ["has_any", "has_all", "has_none", "is_empty", "is_not_empty"],
  tags: ["has_any", "has_all", "has_none", "is", "is_not", "is_any_of", "is_empty", "is_not_empty"],
  number: ["eq", "neq", "gt", "gte", "lt", "lte", "between", "is_empty", "is_not_empty"],
  date: DATE_OPS,
  boolean: ["is_true", "is_false"],
  presence: ["is_empty", "is_not_empty"],
  wildcard: ["is", "is_not"],
});

/** Operators that take no value. */
export const NO_VALUE = new Set(["is_empty", "is_not_empty", "is_true", "is_false", "today", "yesterday", "tomorrow", "this_week",
  "last_week", "this_month", "last_month", "this_quarter", "this_year", "last_year"]);

const addr = (...keys) => `nullif(btrim(coalesce(${keys.map((k) => `c.address->>'${k}'`).join(", ")})), '')`;
const dndKey = (k) => `(lower(coalesce(c.dnd_settings->>'${k}', '')) = 'true')`;

const extraText = (k) => `nullif(btrim(c.extra->>'${k}'), '')`;
const WA_DELIVERED = "EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.sub_account_id = c.sub_account_id AND r.contact_id = c.id AND r.channel = 'whatsapp' AND r.delivery_status = 'delivered')";
const WA_INVALID = "EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.sub_account_id = c.sub_account_id AND r.contact_id = c.id AND r.channel = 'whatsapp' AND r.delivery_error_code IN ('63003', '63024', '131026'))";
const WHATSAPP_STATUS = `(CASE WHEN ${WA_DELIVERED} THEN 'valid' WHEN ${WA_INVALID} THEN 'invalid' END)`;
const dealExists = (match) => `EXISTS (SELECT 1 FROM deals d WHERE d.sub_account_id = c.sub_account_id AND ${match} AND (d.contact_id = c.id
  OR d.id IN (SELECT dc.deal_id FROM deal_contacts dc WHERE dc.sub_account_id = c.sub_account_id AND dc.contact_id = c.id)))`;
const memberExists = (match) => `EXISTS (SELECT 1 FROM members m JOIN member_access ma ON ma.member_id = m.id AND ma.sub_account_id = m.sub_account_id
  WHERE m.sub_account_id = c.sub_account_id AND m.contact_id = c.id AND m.status = 'active' AND ma.status = 'active' AND ${match})`;

/**
 * Attribution (lib/attribution.cjs): attr_first_<key> = extra.attribution (first touch), attr_last_<key> = the
 * latest touch (extra.last_attribution, else the first). Narrowed by crm_extra_tokens for "is" / "is any of".
 */
export const ATTRIBUTION_FIELDS = Object.freeze(Object.fromEntries(ATTRIBUTION_KEYS.flatMap((k) => [
  [`attr_first_${k}`, { type: "text", sql: `nullif(btrim(c.extra->'attribution'->>'${k}'), '')`, token: `attr_first_${k}` }],
  [`attr_last_${k}`, {
    type: "text",
    sql: `nullif(btrim(CASE WHEN jsonb_typeof(c.extra->'last_attribution') = 'object' THEN c.extra->'last_attribution'->>'${k}' ELSE c.extra->'attribution'->>'${k}' END), '')`,
    token: `attr_last_${k}`,
  }],
])));

/**
 * Standard fields: key -> { type, sql } (sql = a fixed expression of `c`). `kind` "ts" = a timestamptz column;
 * date fields without it hold text dates. These keys are the browser's STANDARD_FIELDS keys.
 */
export const FIELDS = Object.freeze({
  first_name: { type: "text", sql: "c.first_name" },
  last_name: { type: "text", sql: "c.last_name" },
  full_name: { type: "text", sql: "nullif(btrim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')), '')" },
  email: { type: "text", sql: "c.email", email: true },
  phone: { type: "text", sql: "c.phone", phone: true },
  company: { type: "text", sql: "c.company_name" },
  job_title: { type: "text", sql: "c.job_title" },
  status: { type: "select", sql: "c.status", exact: "c.status" },
  source: { type: "text", sql: "c.source" },
  created_source: { type: "text", sql: "c.created_source" },
  assigned_to: { type: "text", sql: "c.assigned_to", owner: true },
  created_by: { type: "text", sql: "c.created_by" },
  updated_by: { type: "text", sql: "c.updated_by" },
  address: { type: "text", sql: addr("address1", "address") },
  city: { type: "text", sql: addr("city") },
  state: { type: "text", sql: addr("state") },
  postal_code: { type: "text", sql: addr("postal_code", "zip") },
  country: { type: "text", sql: addr("country") },
  timezone: { type: "text", sql: `coalesce(${addr("timezone")}, nullif(btrim(c.extra->>'timezone'), ''))` },
  website: { type: "text", sql: "nullif(btrim(c.extra->>'website'), '')" },
  date_of_birth: { type: "date", sql: "coalesce(c.extra->>'date_of_birth', c.extra->>'dob')" },
  lead_score: { type: "number", sql: "coalesce(c.extra->>'lead_score', c.extra->>'score')" },
  tags: { type: "tags" },
  import_list: { type: "multi", array: "c.import_lists" },
  created: { type: "date", sql: "c.created_at", kind: "ts" },
  updated: { type: "date", sql: "c.updated_at", kind: "ts" },
  last_activity: { type: "date", sql: "c.last_activity_at", kind: "ts" },
  last_activity_type: { type: "text", sql: "c.last_activity_type" },
  dnd: { type: "boolean", sql: `(c.dnd OR ${dndKey("all")})` },
  dnd_sms: { type: "boolean", sql: dndKey("sms") },
  dnd_email: { type: "boolean", sql: dndKey("email") },
  dnd_calls: { type: "boolean", sql: dndKey("calls") },
  dnd_whatsapp: { type: "boolean", sql: dndKey("whatsapp") },
  dnd_facebook: { type: "boolean", sql: dndKey("facebook") },
  dnd_instagram: { type: "boolean", sql: dndKey("instagram") },
  dnd_gmb: { type: "boolean", sql: dndKey("gmb") },
  dnd_inbound: { type: "boolean", sql: dndKey("inbound") },

  /* ---- GoHighLevel list parity (migration 999zzy_contact_list_parity.sql) ---- */
  // Whole years since the date of birth.
  age: { type: "number", sql: `(extract(year FROM age(current_date, crm_try_date(coalesce(c.extra->>'date_of_birth', c.extra->>'dob')))))::text` },
  // "Verify email addresses" (jobs/contactParityHandlers.js): valid | risky | invalid | unknown; empty = never checked.
  email_status: { type: "select", sql: "nullif(btrim(c.extra->'email_verification'->>'status'), '')", exact: "nullif(btrim(c.extra->'email_verification'->>'status'), '')", token: "email_status" },
  facebook_id: { type: "text", sql: extraText("facebook_id"), token: "facebook_id" },
  google_id: { type: "text", sql: extraText("google_id"), token: "google_id" },
  instagram_id: { type: "text", sql: extraText("instagram_id"), token: "instagram_id" },
  tiktok_lead_id: { type: "text", sql: extraText("tiktok_lead_id"), token: "tiktok_lead_id" },
  // Team members following the contact (extra.followers: uids), like Owner.
  followers: { type: "multi", followers: true },
  // The company record the contact belongs to (Companies tab), not the free-text Business Name.
  primary_company: { type: "text", sql: "(SELECT co.name FROM companies co WHERE co.sub_account_id = c.sub_account_id AND co.id = c.company_id)" },
  // First / last name / full name with * (any characters) and ? (one character): "jo*", "*smith", "an?a".
  wildcard_name: { type: "wildcard" },
  // valid: a WhatsApp message was delivered; invalid: one bounced as "not on WhatsApp" (Twilio 63003 / 63024, Meta 131026).
  whatsapp_status: {
    type: "select",
    sql: WHATSAPP_STATUS,
    exact: WHATSAPP_STATUS,
  },

  // Contact activity
  last_appointment: { type: "date", kind: "ts", sql: "(SELECT max(a.start_time) FROM appointments a WHERE a.sub_account_id = c.sub_account_id AND a.contact_id = c.id AND lower(a.status) NOT IN ('cancelled', 'canceled'))" },
  last_email_opened: { type: "date", kind: "ts", sql: "(SELECT max(coalesce(r.last_opened_at, r.opened_at)) FROM campaign_recipients r WHERE r.sub_account_id = c.sub_account_id AND r.contact_id = c.id AND r.channel = 'email')" },
  last_email_clicked: { type: "date", kind: "ts", sql: "(SELECT max(coalesce(r.last_clicked_at, r.clicked_at)) FROM campaign_recipients r WHERE r.sub_account_id = c.sub_account_id AND r.contact_id = c.id AND r.channel = 'email')" },
  // The file import a contact came from or was updated by (src/jobs/importResults.js; older imports: the ones it made).
  import_job: { type: "select", rel: (m) => `(EXISTS (SELECT 1 FROM job_row_results jr WHERE jr.record_id = c.id AND jr.sub_account_id = c.sub_account_id AND jr.object = 'contact' AND jr.outcome IN ('created', 'updated') AND ${m("jr.job_id")})
    OR (c.extra ->> 'created_bulk_action_id' IS NOT NULL AND ${m("(c.extra ->> 'created_bulk_action_id')")}))` },
  workflow_active: { type: "select", rel: (m) => `EXISTS (SELECT 1 FROM automation_runs ar WHERE ar.sub_account_id = c.sub_account_id AND ar.contact_id = c.id AND NOT ar.is_test AND ar.status IN ('running', 'waiting') AND ${m("ar.automation_id")})` },
  workflow_finished: { type: "select", rel: (m) => `EXISTS (SELECT 1 FROM automation_runs ar WHERE ar.sub_account_id = c.sub_account_id AND ar.contact_id = c.id AND NOT ar.is_test AND ar.status NOT IN ('running', 'waiting') AND ${m("ar.automation_id")})` },

  // Opportunity information: any of the contact's opportunities (its own, or one it is an extra contact of).
  opportunity_pipeline: { type: "select", rel: (m) => dealExists(m("d.pipeline_id")) },
  opportunity_stage: { type: "select", rel: (m) => dealExists(m("d.stage_id")) },
  opportunity_status: { type: "select", lower: true, rel: (m) => dealExists(m("d.status")) },

  // Client portal (memberships): an active member with active access.
  portal_offer: { type: "select", rel: (m) => memberExists(m("ma.offer_id")) },
  portal_product: { type: "select", rel: (m) => memberExists(m("ma.course_ids", true)) },

  ...ATTRIBUTION_FIELDS,
});

/**
 * The filter type of a custom field definition ({ field_type, options }), like the browser's customFieldFilterType.
 * text | select | multi | number | date | boolean | presence (file / signature: only "is empty / is not empty").
 */
export function customFieldFilterType(def = {}) {
  const t = String(def.field_type || def.type || def.data_type || "text").trim().toLowerCase();
  const hasOptions = Array.isArray(def.options) && def.options.length > 0;
  if (/file|signature|upload/.test(t)) return "presence";
  if (t.includes("date") || t === "time") return "date";
  if (/number|numeric|numerical|monetary|monetory|currency|decimal|integer|float/.test(t)) return "number";
  if (/multi|checkbox_group|multiple/.test(t)) return "multi";
  if (t === "checkbox" || t === "checkboxes") return hasOptions ? "multi" : "boolean";
  if (/dropdown|select|radio|single_options|picklist|option/.test(t)) return "select";
  return "text";
}

/* ---- value cleaning ------------------------------------------------------------------------------------------- */

const isBlank = (v) => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.every((x) => isBlank(x)));
const text = (v) => {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") throw new InputError("A filter value must be text.");
  const s = String(v).trim();
  if (s.length > LIMITS.text) throw new InputError(`A filter value can have at most ${LIMITS.text} characters.`);
  return s;
};
const list = (v) => {
  const raw = Array.isArray(v) ? v : String(v ?? "").split(",");
  if (raw.length > LIMITS.list) throw new InputError(`A filter can list at most ${LIMITS.list} values.`);
  return [...new Set(raw.map(text).filter(Boolean))];
};
const num = (v) => {
  const s = text(v).replace(/,/g, "");
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) throw new InputError(`"${s.slice(0, 40)}" is not a number.`);
  return n;
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const day = (v) => {
  const s = text(v).slice(0, 10);
  if (!s) return null;
  if (!DATE_RE.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw new InputError(`"${s}" is not a date (YYYY-MM-DD).`);
  return s;
};
const days = (v) => {
  const n = num(v);
  if (n === null) return null;
  if (n < 0 || n > LIMITS.days || !Number.isInteger(n)) throw new InputError("A number of days must be a whole number from 0.");
  return n;
};
/** between: { from, to } or [from, to]. */
const range = (v, one) => {
  const [a, b] = Array.isArray(v) ? v : v && typeof v === "object" ? [v.from, v.to] : [v, null];
  return [one(a), one(b)];
};
const likeEscape = (s) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** Spellings an option value may be stored in (exact first): the index lookups are case-sensitive. */
function optionForms(v) {
  const t = String(v);
  const low = t.toLowerCase();
  const title = low.replace(/(^|[\s_-])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
  return [...new Set([t, low, t.toUpperCase(), low.charAt(0).toUpperCase() + low.slice(1), title])];
}

/** A jsonpath (as text, for a bind parameter) that is true when custom_fields[key] equals - or holds - one of values. */
export function optionPath(key, values) {
  const forms = values.flatMap(optionForms);
  const eq = forms.map((f) => `@ == ${JSON.stringify(f)}`).join(" || ");
  return `$.${JSON.stringify(String(key))} ? (${eq})`;
}

/** IANA time zone or "UTC". */
export function cleanTimeZone(tz) {
  const s = String(tz || "").trim();
  if (!s || s.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(s)) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: s });
    return s;
  } catch {
    return "UTC";
  }
}

/* ---- one condition -------------------------------------------------------------------------------------------- */

/** Text-like comparisons on a SQL text expression (lowercase, trimmed, NULL = ""). */
/**
 * The index tokens of custom-field values (migration 999zzq_perf_custom_field_tokens.sql, crm_cf_tokens): field key,
 * U+001F, the first 64 characters (code points, like PostgreSQL's left()) of the lower-cased trimmed value. `v` is the
 * value exactly as the condition compares it, so every row that matches has one of these tokens.
 */
export function customTokens(keys, values) {
  return keys.flatMap((k) => values.map((v) => `${k}\u001f${Array.from(v).slice(0, 64).join("")}`));
}

function textCond(expr, op, value, p, { phone = false, email = false, aliases = [], cfKeys = null, extraToken = null } = {}) {
  const e = `lower(btrim(coalesce(${expr}, '')))`;
  if (extraToken) {
    // A field of `extra` listed by crm_extra_tokens (migration 999zzy): the same narrowing as custom fields.
    const narrowX = (vals, sql) => `(crm_extra_tokens(c.extra) && ${p.add(customTokens([extraToken], vals))}::text[] AND coalesce(${sql}, false))`;
    if (op === "is_any_of") {
      const vals = list(value).map((v) => v.toLowerCase());
      return vals.length ? narrowX(vals, `${e} = ANY (${p.add(vals)}::text[])`) : null;
    }
    if (op === "is") {
      const v = text(value).toLowerCase();
      return v ? narrowX([v], `${e} = ${p.add(v)}`) : null;
    }
  }
  // A custom field "is" / "is any of": narrow with the token index (contacts_cf_tokens) first; the comparison decides.
  // coalesce(..., false) is for the planner only (the comparison is never null): a plain "expression = value" is
  // guessed at 0.5% of the rows on top of the token estimate, so a common value ("status is Won", a third of the
  // account) looked rare and page 1 read every match through the index and sorted them (0.65 s) instead of walking
  // contacts_list until 51 rows matched. An opaque boolean is guessed at 50%.
  const narrow = (vals, sql) => (cfKeys ? `(crm_cf_tokens(c.custom_fields) && ${p.add(customTokens(cfKeys, vals))}::text[] AND coalesce(${sql}, false))` : sql);
  if (op === "is_empty") return `${e} = ''`;
  if (op === "is_not_empty") return `${e} <> ''`;
  if (op === "is_any_of" || op === "is_none_of") {
    const vals = list(value).map((v) => v.toLowerCase());
    if (!vals.length) return null;
    const any = `${e} = ANY (${p.add(vals)}::text[])`;
    return op === "is_any_of" ? narrow(vals, any) : `NOT (${any})`;
  }
  const v = text(value).toLowerCase();
  if (!v) return null;
  const digits = v.replace(/\D/g, "");
  // A phone number typed any way ("+91 98000 11111", "9800011111") compares by its digits.
  if (phone && digits.length >= 3 && /^[\d\s()+.-]+$/.test(v)) {
    const d = "crm_digits(c.phone)";
    if (op === "is") return `c.phone_tail = ${p.add(digits.slice(-10))}`; // contacts_phone index
    if (op === "is_not") return `NOT (right(${d}, 10) = ${p.add(digits.slice(-10))})`;
    if (op === "contains") return `${d} LIKE ${p.add(`%${digits}%`)}`;
    if (op === "not_contains") return `${d} NOT LIKE ${p.add(`%${digits}%`)}`;
    if (op === "starts_with") return `(${d} LIKE ${p.add(`${digits}%`)} OR ${e} LIKE ${p.add(`${likeEscape(v)}%`)})`;
    if (op === "ends_with") return `${d} LIKE ${p.add(`%${digits}`)}`;
  }
  if (op === "is" || op === "is_not") {
    const forms = [...new Set([v, ...aliases.map((a) => text(a).toLowerCase()).filter(Boolean)])];
    const eq = email && op === "is" ? `c.email_key = ${p.add(v)}` // contacts_email index
      : forms.length > 1 ? `${e} = ANY (${p.add(forms)}::text[])` : `${e} = ${p.add(v)}`;
    return op === "is" ? narrow(forms, eq) : `NOT (${eq})`;
  }
  if (op === "contains") return `${e} LIKE ${p.add(`%${likeEscape(v)}%`)}`;
  if (op === "not_contains") return `${e} NOT LIKE ${p.add(`%${likeEscape(v)}%`)}`;
  if (op === "starts_with") return `${e} LIKE ${p.add(`${likeEscape(v)}%`)}`;
  if (op === "ends_with") return `${e} LIKE ${p.add(`%${likeEscape(v)}`)}`;
  return null;
}

/** Numbers: `numExpr` is a numeric SQL expression. */
function numberCond(numExpr, op, value, p) {
  if (op === "is_empty") return `${numExpr} IS NULL`;
  if (op === "is_not_empty") return `${numExpr} IS NOT NULL`;
  if (op === "between") {
    const [a, b] = range(value, num);
    if (a === null && b === null) return null;
    const parts = [];
    if (a !== null) parts.push(`${numExpr} >= ${p.add(Math.min(a, b ?? a))}::numeric`);
    if (b !== null) parts.push(`${numExpr} <= ${p.add(Math.max(b, a ?? b))}::numeric`);
    return parts.join(" AND ");
  }
  const n = num(value);
  if (n === null) return null;
  const v = `${p.add(n)}::numeric`;
  switch (op) {
    case "eq": return `${numExpr} = ${v}`;
    case "neq": return `${numExpr} IS DISTINCT FROM ${v}`;
    case "gt": return `${numExpr} > ${v}`;
    case "gte": return `${numExpr} >= ${v}`;
    case "lt": return `${numExpr} < ${v}`;
    case "lte": return `${numExpr} <= ${v}`;
    default: return null;
  }
}

/**
 * Dates. `kind` "ts": a timestamptz expression (compared with tz-local day starts as timestamptz, index friendly);
 * otherwise a text expression read with crm_try_date. Ranges are [start, end) in local calendar days.
 */
function dateCond(expr, kind, op, value, p, ctx) {
  const ts = kind === "ts";
  const val = ts ? expr : `crm_try_date(${expr})`;
  if (op === "is_empty") return `${val} IS NULL`;
  if (op === "is_not_empty") return `${val} IS NOT NULL`;
  // Parameters are added only when used (an unused one has no type and PostgreSQL refuses the query).
  let tzRef = null;
  const tzp = () => (tzRef ??= `${p.add(ctx.tz)}::text`);
  let todayRef = null;
  const todayFn = () => (todayRef ??= `((${p.add(ctx.now)}::timestamptz AT TIME ZONE ${tzp()})::date)`);
  /** A local date (SQL date expression) -> the bound to compare `val` with. */
  const at = (d) => (ts ? `((${d})::timestamp AT TIME ZONE ${tzp()})` : `(${d})`);
  const between = (start, end) => [start !== null ? `${val} >= ${at(start)}` : null, end !== null ? `${val} < ${at(end)}` : null].filter(Boolean).join(" AND ");
  const lit = (d) => `${p.add(d)}::date`;
  const trunc = (unit, shift = "0") => `(date_trunc('${unit}', ${todayFn()})::date + (${shift}))`;
  switch (op) {
    case "is": case "is_not": {
      const d = day(value);
      if (!d) return null;
      const inDay = between(lit(d), `${lit(d)} + 1`);
      return op === "is" ? inDay : `(${val} IS NULL OR NOT (${inDay}))`;
    }
    case "before": { const d = day(value); return d ? between(null, lit(d)) : null; }
    case "after": { const d = day(value); return d ? between(`${lit(d)} + 1`, null) : null; }
    case "between": {
      const [a, b] = range(value, day);
      if (!a && !b) return null;
      const [lo, hi] = a && b && a > b ? [b, a] : [a, b];
      return between(lo ? lit(lo) : null, hi ? `${lit(hi)} + 1` : null);
    }
    case "within_last": { const n = days(value); return n === null ? null : between(`${todayFn()} - ${p.add(n)}::int`, `${todayFn()} + 1`); }
    case "more_than_days_ago": { const n = days(value); return n === null ? null : between(null, `${todayFn()} - ${p.add(n)}::int`); }
    case "within_next": { const n = days(value); return n === null ? null : between(todayFn(), `${todayFn()} + ${p.add(n)}::int + 1`); }
    case "today": return between(todayFn(), `${todayFn()} + 1`);
    case "yesterday": return between(`${todayFn()} - 1`, todayFn());
    case "tomorrow": return between(`${todayFn()} + 1`, `${todayFn()} + 2`);
    case "this_week": return between(trunc("week"), trunc("week", "7"));
    case "last_week": return between(trunc("week", "-7"), trunc("week"));
    case "this_month": return between(trunc("month"), `(date_trunc('month', ${todayFn()}) + interval '1 month')::date`);
    case "last_month": return between(`(date_trunc('month', ${todayFn()}) - interval '1 month')::date`, trunc("month"));
    case "this_quarter": return between(trunc("quarter"), `(date_trunc('quarter', ${todayFn()}) + interval '3 months')::date`);
    case "this_year": return between(trunc("year"), `(date_trunc('year', ${todayFn()}) + interval '1 year')::date`);
    case "last_year": return between(`(date_trunc('year', ${todayFn()}) - interval '1 year')::date`, trunc("year"));
    default: return null;
  }
}

/** Tags (case-insensitive, contacts_tags GIN index on tag_keys). */
function tagsCond(op, value, p) {
  if (op === "is_empty") return "cardinality(c.tag_keys) = 0";
  if (op === "is_not_empty") return "cardinality(c.tag_keys) > 0";
  const keys = [...new Set(list(value).map(tagKey).filter(Boolean))];
  if (!keys.length) return null;
  const k = `${p.add(keys)}::text[]`;
  if (op === "has_any" || op === "is_any_of") return `c.tag_keys && ${k}`;
  if (op === "has_all" || op === "is") return `c.tag_keys @> ${k}`;
  if (op === "has_none" || op === "is_not") return `NOT (c.tag_keys && ${k})`;
  return null;
}

/** Followers (extra.followers, uids; any case): narrowed by crm_extra_tokens. */
function followersCond(op, value, p) {
  const have = "crm_jsonb_texts(c.extra->'followers')";
  if (op === "is_empty") return `cardinality(${have}) = 0`;
  if (op === "is_not_empty") return `cardinality(${have}) > 0`;
  const vals = list(value).map((v) => v.toLowerCase());
  if (!vals.length) return null;
  const k = `${p.add(vals)}::text[]`;
  const any = `(crm_extra_tokens(c.extra) && ${p.add(customTokens(["followers"], vals))}::text[] AND ${have} && ${k})`;
  if (op === "has_any") return any;
  if (op === "has_all") return `(${any} AND ${have} @> ${k})`;
  if (op === "has_none") return `NOT ${any}`;
  return null;
}

/** "jo*n", "an?a": * any characters, ? one; on the first, last or full name (case-insensitive). */
function wildcardCond(op, value, p) {
  const v = text(value).toLowerCase();
  if (!v) return null;
  const pattern = p.add(likeEscape(v).replace(/\*/g, "%").replace(/\?/g, "_"));
  const name = (x) => `lower(btrim(coalesce(${x}, ''))) LIKE ${pattern}`;
  const any = `(${name("c.first_name")} OR ${name("c.last_name")} OR ${name("coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')")})`;
  return op === "is" ? any : `NOT ${any}`;
}

/** A field of related rows (opportunities, workflows, memberships): f.rel(match) is an EXISTS over them. */
function relCond(f, op, value, p) {
  if (op === "is_empty") return `NOT ${f.rel(() => "TRUE")}`;
  if (op === "is_not_empty") return f.rel(() => "TRUE");
  let vals = op === "is" || op === "is_not" ? [text(value)].filter(Boolean) : list(value);
  if (f.lower) vals = vals.map((v) => v.toLowerCase());
  if (!vals.length) return null;
  const ref = `${p.add(vals)}::text[]`;
  const sql = f.rel((col, array = false) => (array ? `${col} && ${ref}` : `${col} = ANY (${ref})`));
  return op === "is" || op === "is_any_of" ? sql : `NOT ${sql}`;
}

/** A text[] column (import_lists): exact values. */
function arrayCond(col, op, value, p) {
  if (op === "is_empty") return `cardinality(${col}) = 0`;
  if (op === "is_not_empty") return `cardinality(${col}) > 0`;
  const vals = list(value);
  if (!vals.length) return null;
  const k = `${p.add(vals)}::text[]`;
  if (op === "has_any") return `${col} && ${k}`;
  if (op === "has_all") return `${col} @> ${k}`;
  if (op === "has_none") return `NOT (${col} && ${k})`;
  return null;
}

/** custom_fields[id] (or an older value kept under its name): the jsonb expression and the keys it looks at. */
function customRef(key, def, p) {
  const keys = [key];
  if (def?.alt && def.alt !== key) keys.push(String(def.alt));
  const refs = keys.map((k) => `c.custom_fields -> ${p.add(k)}::text`);
  return { json: refs.length > 1 ? `coalesce(${refs[0]}, ${refs[1]})` : refs[0], keys };
}

function customCond(key, def, op, value, p, ctx) {
  const type = def ? customFieldFilterType(def) : "text";
  const ok = OPERATORS[type];
  if (!ok.includes(op)) throw new InputError(`"${op}" can't be used with this custom field.`);
  const { json, keys } = customRef(key, def, p);
  if (op === "is_empty") return `crm_jsonb_blank(${json})`;
  if (op === "is_not_empty") return `NOT crm_jsonb_blank(${json})`;
  const asText = `crm_jsonb_text(${json})`;
  switch (type) {
    case "number": return numberCond(`crm_try_num(${asText})`, op, value, p);
    case "date": return dateCond(asText, "text", op, value, p, ctx);
    case "boolean": {
      const yes = `lower(btrim(coalesce(${asText}, ''))) IN ('true', 'yes', '1', 'on', 'checked')`;
      return op === "is_true" ? yes : `NOT (${yes})`;
    }
    case "select": case "multi": {
      const vals = op === "is" || op === "is_not" ? [text(value)].filter(Boolean) : list(value);
      if (!vals.length) return null;
      // Index-friendly exact match (GIN jsonb_path_ops), then a case-insensitive check of the parts.
      const lowered = `${p.add(vals.map((v) => v.toLowerCase()))}::text[]`;
      const one = (vs) => `(${keys.map((k) => `c.custom_fields @? ${p.add(optionPath(k, vs))}::jsonpath`).join(" OR ")})`;
      const any = () => `(${one(vals)} AND crm_jsonb_texts(${json}) && ${lowered})`;
      if (op === "is" || op === "is_any_of" || op === "has_any") return any();
      if (op === "is_not" || op === "is_none_of" || op === "has_none") return `NOT (${any()})`;
      if (op === "has_all") return `(${vals.map((v) => one([v])).join(" AND ")} AND crm_jsonb_texts(${json}) @> ${lowered})`;
      return null;
    }
    default: return textCond(asText, op, value, p, { cfKeys: keys });
  }
}

/** One condition -> SQL, or null when it is incomplete (no value where one is needed: it matches everything). */
export function conditionSql(cond, p, ctx = {}) {
  if (!cond || typeof cond !== "object" || !cond.field) return null;
  const field = String(cond.field);
  const op = String(cond.operator || "");
  const c = { tz: cleanTimeZone(ctx.tz), now: ctx.now instanceof Date ? ctx.now.toISOString() : new Date(ctx.now ?? Date.now()).toISOString(), customFields: ctx.customFields || {} };
  if (!op) return null;
  if (!Object.values(OPERATORS).some((ops) => ops.includes(op))) throw new InputError(`Unknown filter operator "${op.slice(0, 40)}".`);
  if (!NO_VALUE.has(op) && isBlank(cond.value)) return null;
  if (field.startsWith("custom.")) {
    const key = field.slice(7);
    if (!key || key.length > 128) throw new InputError("Unknown custom field.");
    return customCond(key, c.customFields[key] || null, op, cond.value, p, c);
  }
  const f = Object.hasOwn(FIELDS, field) ? FIELDS[field] : null;
  if (!f) throw new InputError(`Contacts can't be filtered by "${field.slice(0, 60)}".`);
  if (!OPERATORS[f.type].includes(op)) throw new InputError(`"${op.slice(0, 40)}" can't be used with ${field}.`);
  if (f.rel) return relCond(f, op, cond.value, p);
  switch (f.type) {
    case "tags": return tagsCond(op, cond.value, p);
    case "wildcard": return wildcardCond(op, cond.value, p);
    case "multi": return f.followers ? followersCond(op, cond.value, p) : arrayCond(f.array, op, cond.value, p);
    case "number": return numberCond(`crm_try_num(${f.sql})`, op, cond.value, p);
    case "date": return dateCond(f.sql, f.kind, op, cond.value, p, c);
    case "boolean": return op === "is_true" ? f.sql : `NOT ${f.sql}`;
    case "select": {
      if (op === "is_empty" || op === "is_not_empty") return textCond(f.sql, op, null, p);
      const vals = op === "is" || op === "is_not" ? [text(cond.value)].filter(Boolean) : list(cond.value);
      if (!vals.length) return null;
      // Exact spellings first (contacts_status index), any case after.
      let eq = `(${f.exact} = ANY (${p.add([...new Set(vals.flatMap(optionForms))])}::text[]) OR lower(${f.exact}) = ANY (${p.add(vals.map((v) => v.toLowerCase()))}::text[]))`;
      if (f.token && (op === "is" || op === "is_any_of")) eq = `(crm_extra_tokens(c.extra) && ${p.add(customTokens([f.token], vals.map((v) => v.toLowerCase())))}::text[] AND coalesce(${eq}, false))`;
      return op === "is" || op === "is_any_of" ? eq : `NOT coalesce(${eq}, false)`;
    }
    default: {
      const aliases = f.owner && Array.isArray(cond.aliases) ? cond.aliases.slice(0, 10) : [];
      return textCond(f.sql, op, cond.value, p, { phone: f.phone, email: f.email, aliases, extraToken: f.token || null });
    }
  }
}

/** Number of conditions that have a field. */
export function countConditions(filters) {
  return (filters?.groups || []).reduce((n, g) => n + (Array.isArray(g?.conditions) ? g.conditions.filter((c) => c && c.field).length : 0), 0);
}

/**
 * Condition groups -> SQL (or null when nothing narrows the list).
 * ctx: { tz, now, customFields: { <id>: { field_type, options, alt } } }
 */
export function filtersSql(filters, p, ctx = {}) {
  if (!filters || typeof filters !== "object") return null;
  if (!Array.isArray(filters.groups)) throw new InputError("Filters need groups.");
  if (filters.groups.length > LIMITS.groups) throw new InputError(`At most ${LIMITS.groups} filter groups.`);
  if (countConditions(filters) > LIMITS.conditions) throw new InputError(`At most ${LIMITS.conditions} filters.`);
  const used = filters.groups.filter((g) => g && typeof g === "object" && Array.isArray(g.conditions) && g.conditions.some((c) => c && c.field));
  if (!used.length) return null;
  const real = used.map((g) => {
    const parts = g.conditions.map((cond) => conditionSql(cond, p, ctx)).filter(Boolean);
    // A group whose conditions are all incomplete matches every contact (like the browser).
    return parts.length ? `(${parts.join(g.match === "any" ? " OR " : " AND ")})` : "TRUE";
  });
  return `(${real.join(filters.match === "any" ? " OR " : " AND ")})`;
}
