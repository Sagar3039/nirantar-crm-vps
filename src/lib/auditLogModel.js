/**
 * Audit Logs screen model (pure: no React / Firebase; relative imports only, unit tested in tests/audit-logs.test.js).
 *
 * The catalog (modules, actions, actor types) is functions/src/audit/catalog.json - the same file the Cloud Functions
 * write from. Screens get it from src/lib/auditCatalog.js; tests read the JSON and pass it in.
 *
 * Filters (what the toolbar holds):
 *   { documentId, actors: ["user:uid", "workflow:id", "system:system", ...], module, action, from: "YYYY-MM-DD",
 *     to: "YYYY-MM-DD", subAccountId (agency page) }
 * Dates are calendar days in the viewer's / account's time zone; buildListFilters turns them into the UTC instants the
 * auditLogs callable filters on (start of `from`, end of `to`).
 */
import { PRODUCT_DEFAULT_TIMEZONE, isValidTimeZone } from "./localeDefaults.js";

import { lt } from "./libText.js";
export const DEFAULT_RANGE_DAYS = 60;
export const PAGE_SIZE = 25;

// ------------------------------------------------------------------------------------------------- time zones --

const pad = (n) => String(n).padStart(2, "0");
const zoneOf = (tz) => (isValidTimeZone(tz) ? tz : PRODUCT_DEFAULT_TIMEZONE);

/** Offset (minutes east of UTC) of a zone at an instant. */
export function zoneOffsetMinutes(tz, at = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zoneOf(tz), hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at);
  const g = (t) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"), g("second"));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}

/** "YYYY-MM-DD" of an instant in a zone. */
export function dayInZone(at, tz) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zoneOf(tz), year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const g = (t) => parts.find((p) => p.type === t)?.value;
  return `${g("year")}-${g("month")}-${g("day")}`;
}

/** The UTC instant of a wall-clock time in a zone ("2026-11-21", 0, 0) -> Date. Correct across DST changes. */
export function zonedToUtc(day, tz, h = 0, m = 0, s = 0, ms = 0) {
  const [y, mo, d] = String(day).split("-").map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, m, s, ms);
  let off = zoneOffsetMinutes(tz, new Date(guess));
  let t = guess - off * 60000;
  const off2 = zoneOffsetMinutes(tz, new Date(t));
  if (off2 !== off) t = guess - off2 * 60000;
  return new Date(t);
}

/** Default range: the last DEFAULT_RANGE_DAYS days up to today, in the zone. */
export function defaultDateRange(tz, now = new Date(), days = DEFAULT_RANGE_DAYS) {
  const to = dayInZone(now, tz);
  const [y, m, d] = to.split("-").map(Number);
  const start = new Date(Date.UTC(y, m - 1, d - days));
  return { from: `${start.getUTCFullYear()}-${pad(start.getUTCMonth() + 1)}-${pad(start.getUTCDate())}`, to };
}

/** Short zone name: IST for India (Intl says "GMT+5:30" in en-US), else what Intl gives ("EST", "GMT+4"). */
export function zoneAbbr(tz, at = new Date()) {
  const zone = zoneOf(tz);
  if (zone === "Asia/Kolkata" || zone === "Asia/Calcutta") return "IST";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value || zone;
  } catch {
    return zone;
  }
}

/** { date: "Nov 21, 2026", time: "at 8:48 PM IST", full: "Nov 21, 2026 at 8:48 PM IST" } in the zone ("" parts when invalid). */
export function formatAuditTime(iso, tz) {
  const d = iso instanceof Date ? iso : new Date(iso || "");
  if (Number.isNaN(d.getTime())) return { date: "", time: "", full: "" };
  const zone = zoneOf(tz);
  const date = d.toLocaleDateString("en-US", { timeZone: zone, month: "short", day: "numeric", year: "numeric" });
  const clock = d.toLocaleTimeString("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" });
  const time = `at ${clock} ${zoneAbbr(zone, d)}`;
  return { date, time, full: `${date} ${time}` };
}

// ---------------------------------------------------------------------------------------------------- filters --

export function emptyFilters(tz, now = new Date()) {
  return { documentId: "", actors: [], module: "all", action: "all", ...defaultDateRange(tz, now), subAccountId: "" };
}

/** Filters to start with: the default range, and ?audit_search=<id> (Bulk Actions > View in Audit Log) as the document id. */
export function initialFilters(search, tz, now = new Date()) {
  const params = new URLSearchParams(search || "");
  const id = (params.get("audit_search") || params.get("document_id") || "").trim();
  return { ...emptyFilters(tz, now), documentId: id };
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** What the auditLogs callable takes: "all" dropped, days turned into UTC instants. Throws Error for a reversed range. */
export function buildListFilters(f, tz) {
  const out = {};
  if (f.documentId && f.documentId.trim()) out.documentId = f.documentId.trim();
  if (Array.isArray(f.actors) && f.actors.length) out.actors = f.actors.slice(0, 30);
  if (f.module && f.module !== "all") out.module = f.module;
  if (f.action && f.action !== "all") out.action = f.action;
  if (f.from && DAY_RE.test(f.from)) out.from = zonedToUtc(f.from, tz).toISOString();
  if (f.to && DAY_RE.test(f.to)) out.to = zonedToUtc(f.to, tz, 23, 59, 59, 999).toISOString();
  if (out.from && out.to && out.from > out.to) throw new Error("The start date is after the end date.");
  if (f.subAccountId) out.subAccountId = f.subAccountId;
  return out;
}

/** A different module clears an action that does not belong to it. */
export function withModule(f, module, catalog) {
  if (module === "all" || f.action === "all" || catalog.actions[f.action]?.module === module) return { ...f, module };
  return { ...f, module, action: "all" };
}

/** True when anything but the default date range is set (for "Clear filters"). */
export function hasActiveFilters(f, tz, now = new Date()) {
  const d = defaultDateRange(tz, now);
  return Boolean(f.documentId || (f.actors && f.actors.length) || f.module !== "all" || f.action !== "all" || f.subAccountId || f.from !== d.from || f.to !== d.to);
}

// ----------------------------------------------------------------------------------------------------- catalog --

export function moduleOptions(catalog) {
  return [{ value: "all", get label() { return lt("auditLog.module_options.all", {}, "Module - All"); } }, ...catalog.modules.map((m) => ({ value: m.id, label: m.label }))];
}

/** Actions of a module (every action when module is "all"), sorted by label; labels repeated across modules get the module. */
export function actionOptions(catalog, module = "all") {
  const entries = Object.entries(catalog.actions).filter(([, a]) => module === "all" || a.module === module);
  const counts = {};
  for (const [, a] of entries) counts[a.label] = (counts[a.label] || 0) + 1;
  const moduleLabel = Object.fromEntries(catalog.modules.map((m) => [m.id, m.label]));
  const opts = entries.map(([code, a]) => ({ value: code, label: counts[a.label] > 1 ? `${a.label} (${moduleLabel[a.module] || a.module})` : a.label }));
  opts.sort((x, y) => x.label.localeCompare(y.label));
  return [{ value: "all", get label() { return lt("auditLog.action_options.all", {}, "Action - All"); } }, ...opts];
}

export const moduleLabel = (catalog, id) => catalog.modules.find((m) => m.id === id)?.label || id || "Other";
export const actionKind = (catalog, code) => catalog.actions[code]?.kind || (/(deleted|removed|revoked)$/.test(code || "") ? "delete" : /(created|added)$/.test(code || "") ? "create" : "update");

// ------------------------------------------------------------------------------------------------------ actors --

export function initialsOf(name) {
  const parts = String(name || "").trim().split(/[\s@._-]+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts.length === 1 ? parts[0].slice(0, 2) : `${parts[0][0]}${parts[parts.length - 1][0]}`).toUpperCase();
}

/** How "Done By" shows an actor: { name, subtitle, initials, kind } (kind picks the avatar look). */
export function actorView(actor) {
  const a = actor || {};
  const type = a.type || "system";
  const name = a.name || (type === "system" ? "System" : "Unknown");
  const subtitle = a.label || (type === "workflow" ? "Workflow" : type === "system" ? "System" : "Web User");
  return {
    name,
    subtitle: a.impersonated ? lt("auditLog.actor.impersonated", { subtitle }, "{{subtitle}} (viewing as this agency)") : subtitle,
    initials: type === "workflow" ? "WF" : type === "system" ? "SY" : type === "api_key" ? "API" : initialsOf(name),
    kind: type === "platform_admin" ? "admin" : ["user", "workflow", "system", "api_key", "public", "ai_agent", "integration"].includes(type) ? type : "system",
    email: a.email || null,
  };
}

/** "Select users" button text. */
export function actorsSummary(selected, options) {
  if (!selected?.length) return "Select users";
  if (selected.length === 1) return options.find((o) => o.key === selected[0])?.name || "1 selected";
  return `${selected.length} selected`;
}

// ------------------------------------------------------------------------------------------------------- diffs --

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;

/** A before / after value as text: "—" for empty, lists joined, Yes / No, ISO dates in the zone, maps as JSON. */
export function formatValue(v, tz) {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.length ? v.map((x) => (x && typeof x === "object" ? JSON.stringify(x) : String(x))).join(", ") : "—";
  if (typeof v === "object") return JSON.stringify(v);
  const s = String(v);
  if (ISO_RE.test(s)) return formatAuditTime(s, tz).full || s;
  return s;
}

/**
 * Rows for the before / after table: { field, label, before, after, kind, added?, removed? }.
 * kind: "added" (was empty), "removed" (now empty), "changed". Lists also say which items came and went.
 */
export function diffRows(changes, tz) {
  return (Array.isArray(changes) ? changes : []).map((c) => {
    const emptyB = c.before === null || c.before === undefined || c.before === "" || (Array.isArray(c.before) && !c.before.length);
    const emptyA = c.after === null || c.after === undefined || c.after === "" || (Array.isArray(c.after) && !c.after.length);
    const row = {
      field: c.field,
      label: c.label || c.field,
      before: formatValue(c.before, tz),
      after: formatValue(c.after, tz),
      kind: emptyB && !emptyA ? "added" : emptyA && !emptyB ? "removed" : "changed",
    };
    if (Array.isArray(c.before) || Array.isArray(c.after)) {
      const b = (Array.isArray(c.before) ? c.before : []).map(String);
      const a = (Array.isArray(c.after) ? c.after : []).map(String);
      const lower = (x) => x.toLowerCase();
      row.added = a.filter((x) => !b.map(lower).includes(lower(x)));
      row.removed = b.filter((x) => !a.map(lower).includes(lower(x)));
    }
    return row;
  });
}

// ------------------------------------------------------------------------------------------------------- links --

const enc = encodeURIComponent;

/** Where the record an entry is about lives in the app (or null). */
export function recordLink(entry) {
  const sub = entry?.sub_account_id;
  const id = entry?.document_id;
  const base = sub ? `/account/${enc(sub)}` : null;
  if (!base) return null;
  switch (entry.module) {
    case "contacts":
      return id && entry.action !== "contact.deleted" ? `${base}/contacts/${enc(id)}` : `${base}/contacts`;
    case "conversations":
      return entry.links?.contact_id ? `${base}/contacts/${enc(entry.links.contact_id)}` : `${base}/conversations`;
    case "opportunities": return `${base}/opportunities`;
    case "appointments": return `${base}/calendars`;
    case "workflows": {
      const wf = entry.links?.workflow_id || (entry.target_type === "Automation" ? id : null);
      return wf && entry.action !== "workflow.deleted" ? `${base}/automation/${enc(wf)}` : `${base}/automation`;
    }
    case "campaigns": return `${base}/marketing`;
    case "forms": return `${base}/sites`;
    case "payments": return `${base}/payments`;
    case "documents": return id && entry.action !== "document.deleted" ? `${base}/documents/${enc(id)}` : `${base}/documents`;
    case "custom_fields": return `${base}/settings-account?tab=custom-fields`;
    case "custom_values": return `${base}/settings-account?tab=custom-values`;
    case "tags": return `${base}/settings-account?tab=tags`;
    case "pipelines": return `${base}/settings-account?tab=opportunities-pipelines`;
    case "calendars": return `${base}/settings-account?tab=calendars`;
    case "media": return `${base}/media-storage`;
    case "users": return `${base}/settings-account?tab=my-staff`;
    case "settings": return `${base}/settings-account?tab=business-profile`;
    case "bulk_actions": {
      const bulk = entry.links?.bulk_action_id || id;
      return bulk ? `${base}/${String(entry.metadata?.type || "").startsWith("opportunities_") && entry.metadata?.type !== "opportunities_create" ? "opportunities" : "contacts"}?tab=bulk-actions&bulkAction=${enc(bulk)}` : null;
    }
    default: return null;
  }
}

/** Every link the drawer offers: [{ label, to }]. */
export function entryLinks(entry) {
  const out = [];
  const sub = entry?.sub_account_id;
  const rec = recordLink(entry);
  if (rec) out.push({ label: lt("auditLog.links.record", {}, "Open record"), to: rec });
  if (sub && entry.links?.contact_id && entry.module !== "contacts" && entry.module !== "conversations") out.push({ label: lt("auditLog.links.contact", {}, "Open contact"), to: `/account/${enc(sub)}/contacts/${enc(entry.links.contact_id)}` });
  if (sub && entry.links?.workflow_id && entry.module !== "workflows") out.push({ label: lt("auditLog.links.workflow", {}, "Open workflow"), to: `/account/${enc(sub)}/automation/${enc(entry.links.workflow_id)}` });
  if (sub && entry.links?.bulk_action_id && entry.module !== "bulk_actions") out.push({ label: lt("auditLog.links.bulk_action", {}, "Open bulk action"), to: `/account/${enc(sub)}/contacts?tab=bulk-actions&bulkAction=${enc(entry.links.bulk_action_id)}` });
  if (sub && (entry.actor?.type === "user" || entry.actor?.type === "platform_admin") && entry.actor?.id) out.push({ label: lt("auditLog.links.user", {}, "Open user"), to: `/account/${enc(sub)}/settings-account?tab=my-staff` });
  return out;
}

/** Export rows on the Exports tab: { status label, tone }. */
export function exportStatus(e) {
  switch (e?.status) {
    case "ready": return { label: lt("auditLog.exports.ready", {}, "Ready"), tone: "green" };
    case "running": return { label: lt("auditLog.exports.running", {}, "Building"), tone: "blue" };
    case "queued": return { label: lt("auditLog.exports.queued", {}, "Queued"), tone: "neutral" };
    case "failed": return { label: lt("auditLog.exports.failed", {}, "Failed"), tone: "red" };
    case "expired": return { label: lt("auditLog.exports.expired", {}, "Expired"), tone: "neutral" };
    default: return { label: e?.status || lt("auditLog.exports.unknown", {}, "Unknown"), tone: "neutral" };
  }
}

/** "1.2 MB" */
export function formatBytes(n) {
  const b = Number(n) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}
