/**
 * Facebook & Instagram Lead Ads (Settings > Integrations): the browser-side rules, kept free of React so node tests
 * can import them. The server (functions/src/leadAds) owns the data; this only decides how it is shown and what is
 * sent back to the leadAds callable.
 */

/** Where a lead form question can be saved. "" = not saved to a field (the answer stays in the contact's activity). */
export const CONTACT_TARGETS = [
  { value: "full_name", label: "Full name (split into first and last)" },
  { value: "first_name", label: "First name" },
  { value: "last_name", label: "Last name" },
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone" },
  { value: "company", label: "Company" },
  { value: "job_title", label: "Job title" },
  { value: "address", label: "Street address" },
  { value: "city", label: "City" },
  { value: "state", label: "State / region" },
  { value: "postal_code", label: "PIN / postal code" },
  { value: "country", label: "Country" },
  { value: "date_of_birth", label: "Date of birth" },
  { value: "website", label: "Website" },
];
export const NO_FIELD = { value: "", label: "Don't save to a field (kept in the activity)" };
export const TAG_TARGET = { value: "tag", label: "Add the answer as a tag" };
export const MAX_IMPORT_DAYS = 90;
export const TESTING_TOOL_URL = "https://developers.facebook.com/tools/lead-ads-testing";

/** Grouped options for a question's "Save to" select. `customFields`: [{ id, name }]. */
export function targetGroups(customFields = []) {
  const groups = [
    { label: "", options: [NO_FIELD, TAG_TARGET] },
    { label: "Contact fields", options: CONTACT_TARGETS },
  ];
  const custom = (customFields || []).filter((f) => f && f.id).map((f) => ({ value: `custom:${f.id}`, label: f.name || f.id }));
  if (custom.length) groups.push({ label: "Custom fields", options: custom });
  return groups;
}

/** A saved target that no longer exists (a deleted custom field) - shown so it isn't silently replaced. */
export function isMissingTarget(target, customFields = []) {
  if (!target || !String(target).startsWith("custom:")) return false;
  const id = String(target).slice(7);
  return !(customFields || []).some((f) => f.id === id);
}

/** "SEO, Diwali , ,seo" -> ["SEO", "Diwali"] (case-insensitive dedupe, at most 20, 60 characters each). */
export function parseTags(text) {
  const seen = new Set();
  const out = [];
  for (const raw of String(text || "").split(",")) {
    const t = raw.trim().slice(0, 60);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * What saveForm gets: the mapping for every question (so a question set to "Don't save" stays that way), tags,
 * pipeline / stage (no pipeline = no opportunity, and then no stage either) and the on / off switch.
 */
export function savePayload({ questions = [], targets = {}, tagsText = "", pipelineId = "", stageId = "", enabled = true }) {
  const mapping = {};
  for (const q of questions) mapping[q.key] = typeof targets[q.key] === "string" ? targets[q.key] : "";
  return {
    mapping,
    tags: parseTags(tagsText),
    pipeline_id: pipelineId || "",
    stage_id: pipelineId ? stageId || "" : "",
    enabled: enabled !== false,
  };
}

/** Two targets for the same identity field: Facebook keeps the first answer, so say so. Returns question keys. */
export function duplicateTargets(questions = [], targets = {}) {
  const seen = new Map();
  const dups = [];
  for (const q of questions) {
    const t = targets[q.key];
    if (!t || t === "tag") continue;
    if (seen.has(t)) dups.push(q.key);
    else seen.set(t, q.key);
  }
  return dups;
}

/** How a Page's lead status reads in the UI. */
export function pageStateView(state) {
  switch (state) {
    case "receiving": return { tone: "green", label: "Receiving leads" };
    case "not_subscribed": return { tone: "amber", label: "Leads not turned on" };
    case "no_permission": return { tone: "amber", label: "No lead access" };
    case "needs_reconnect": return { tone: "amber", label: "Reconnect needed" };
    case "error": return { tone: "red", label: "Problem" };
    default: return { tone: "neutral", label: "Unknown" };
  }
}

/** What fixes a Page in this state: "enable" (Turn on leads), "reconnect" (Facebook Login again) or null. */
export function pageFix(state) {
  if (state === "not_subscribed" || state === "error") return "enable";
  if (state === "no_permission" || state === "needs_reconnect") return "reconnect";
  return null;
}

/** One lead's status chip. */
export function leadStatusView(lead) {
  if (!lead) return { tone: "neutral", label: "" };
  if (lead.status === "saved") {
    if (lead.is_test) return { tone: "blue", label: "Test lead" };
    return lead.contact_created ? { tone: "green", label: "New contact" } : { tone: "green", label: "Added to contact" };
  }
  if (lead.status === "error") return { tone: "red", label: "Not saved" };
  if (lead.status === "skipped") return { tone: "neutral", label: "Form turned off" };
  return { tone: "neutral", label: "Saving…" };
}

/** The card's headline status. */
export function cardStatus(s) {
  if (!s || s.loading) return { tone: "neutral", label: "Checking…", dot: false };
  if (s.error) return { tone: "red", label: "Couldn't load", dot: true };
  if (!s.appConfigured || !s.leadAdsEnabled) return { tone: "neutral", label: "Not available", dot: false };
  const pages = s.pages || [];
  if (!pages.length) return { tone: "neutral", label: "Not connected", dot: true };
  if (pages.some((p) => p.lead_state !== "receiving") || s.failed_count > 0) return { tone: "amber", label: "Needs attention", dot: true };
  return { tone: "green", label: "Receiving leads", dot: true };
}

/** "Imported 12 · 3 already in the CRM · 1 not saved". */
export function importSummary(imp) {
  if (!imp) return "";
  const parts = [`${imp.imported || 0} imported`];
  if (imp.already) parts.push(`${imp.already} already in the CRM`);
  if (imp.skipped) parts.push(`${imp.skipped} skipped`);
  if (imp.failed) parts.push(`${imp.failed} not saved`);
  const head = imp.status === "running" ? "Importing…" : imp.status === "error" ? "Import stopped" : "Import finished";
  return `${head} ${parts.join(" · ")}${imp.error ? `. ${imp.error}` : ""}`;
}

/** 1..90 whole days (empty / bad input -> 90). */
export function clampDays(v) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 1) return MAX_IMPORT_DAYS;
  return Math.min(MAX_IMPORT_DAYS, n);
}

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago", else a date. `now` for tests. */
export function timeAgo(iso, now = Date.now()) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** Meta's form status -> a short label (archived forms take no new leads, but past ones can still be imported). */
export function formStatusLabel(status) {
  const s = String(status || "").toUpperCase();
  if (s === "ACTIVE") return "Active";
  if (s === "ARCHIVED") return "Archived";
  if (s === "DRAFT") return "Draft";
  return s ? s.charAt(0) + s.slice(1).toLowerCase() : "";
}
