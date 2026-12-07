/**
 * Facebook & Instagram Lead Ads (Settings > Integrations): the browser-side rules, kept free of React so node tests
 * can import them. The server (functions/src/leadAds) owns the data; this only decides how it is shown and what is
 * sent back to the leadAds callable.
 *
 * Labels: the values, ids and states here are what the code saves and matches, so they stay English. Every label goes
 * through `t` (settings:leadAds.*): screens pass their `t` from useTranslation("settings"); without one (node tests)
 * the English default is used.
 */

/** English fallback when no translator is passed: the defaultValue (plural-aware) with its {{values}} filled in. */
const english = (key, o = {}) => {
  const text = (o.count !== undefined && o[`defaultValue_${o.count === 1 ? "one" : "other"}`]) || o.defaultValue || key;
  return String(text).replace(/\{\{(\w+)\}\}/g, (_, k) => (o[k] ?? ""));
};

/** Where a lead form question can be saved. "" = not saved to a field (the answer stays in the contact's activity). */
const CONTACT_TARGET_LABELS = (t = english) => ({
  full_name: t("leadAds.targets.full_name", { defaultValue: "Full name (split into first and last)" }),
  first_name: t("leadAds.targets.first_name", { defaultValue: "First name" }),
  last_name: t("leadAds.targets.last_name", { defaultValue: "Last name" }),
  email: t("leadAds.targets.email", { defaultValue: "Email" }),
  phone: t("leadAds.targets.phone", { defaultValue: "Phone" }),
  company: t("leadAds.targets.company", { defaultValue: "Company" }),
  job_title: t("leadAds.targets.job_title", { defaultValue: "Job title" }),
  address: t("leadAds.targets.address", { defaultValue: "Street address" }),
  city: t("leadAds.targets.city", { defaultValue: "City" }),
  state: t("leadAds.targets.state", { defaultValue: "State / region" }),
  postal_code: t("leadAds.targets.postal_code", { defaultValue: "PIN / postal code" }),
  country: t("leadAds.targets.country", { defaultValue: "Country" }),
  date_of_birth: t("leadAds.targets.date_of_birth", { defaultValue: "Date of birth" }),
  website: t("leadAds.targets.website", { defaultValue: "Website" }),
});
const CONTACT_TARGET_VALUES = ["full_name", "first_name", "last_name", "email", "phone", "company", "job_title", "address", "city", "state", "postal_code", "country", "date_of_birth", "website"];
/** The contact fields a question can fill, labelled in the person's language (`t` from useTranslation("settings")). */
export const contactTargets = (t = english) => {
  const labels = CONTACT_TARGET_LABELS(t);
  return CONTACT_TARGET_VALUES.map((value) => ({ value, label: labels[value] }));
};
export const CONTACT_TARGETS = contactTargets();
export const noField = (t = english) => ({ value: "", label: t("leadAds.targets.none", { defaultValue: "Don't save to a field (kept in the activity)" }) });
export const tagTarget = (t = english) => ({ value: "tag", label: t("leadAds.targets.tag", { defaultValue: "Add the answer as a tag" }) });
export const NO_FIELD = noField();
export const TAG_TARGET = tagTarget();
export const MAX_IMPORT_DAYS = 90;
export const TESTING_TOOL_URL = "https://developers.facebook.com/tools/lead-ads-testing";

/** Grouped options for a question's "Save to" select. `customFields`: [{ id, name }]. */
export function targetGroups(customFields = [], t = english) {
  const groups = [
    { label: "", options: [noField(t), tagTarget(t)] },
    { label: t("leadAds.targets.group_contact", { defaultValue: "Contact fields" }), options: contactTargets(t) },
  ];
  const custom = (customFields || []).filter((f) => f && f.id).map((f) => ({ value: `custom:${f.id}`, label: f.name || f.id }));
  if (custom.length) groups.push({ label: t("leadAds.targets.group_custom", { defaultValue: "Custom fields" }), options: custom });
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
export function pageStateView(state, t = english) {
  switch (state) {
    case "receiving": return { tone: "green", label: t("leadAds.page_state.receiving", { defaultValue: "Receiving leads" }) };
    case "not_subscribed": return { tone: "amber", label: t("leadAds.page_state.not_subscribed", { defaultValue: "Leads not turned on" }) };
    case "no_permission": return { tone: "amber", label: t("leadAds.page_state.no_permission", { defaultValue: "No lead access" }) };
    case "needs_reconnect": return { tone: "amber", label: t("leadAds.page_state.needs_reconnect", { defaultValue: "Reconnect needed" }) };
    case "error": return { tone: "red", label: t("leadAds.page_state.error", { defaultValue: "Problem" }) };
    default: return { tone: "neutral", label: t("leadAds.page_state.unknown", { defaultValue: "Unknown" }) };
  }
}

/** What fixes a Page in this state: "enable" (Turn on leads), "reconnect" (Facebook Login again) or null. */
export function pageFix(state) {
  if (state === "not_subscribed" || state === "error") return "enable";
  if (state === "no_permission" || state === "needs_reconnect") return "reconnect";
  return null;
}

/** One lead's status chip. */
export function leadStatusView(lead, t = english) {
  if (!lead) return { tone: "neutral", label: "" };
  if (lead.status === "saved") {
    if (lead.is_test) return { tone: "blue", label: t("leadAds.lead_state.test", { defaultValue: "Test lead" }) };
    return lead.contact_created
      ? { tone: "green", label: t("leadAds.lead_state.new_contact", { defaultValue: "New contact" }) }
      : { tone: "green", label: t("leadAds.lead_state.added", { defaultValue: "Added to contact" }) };
  }
  if (lead.status === "error") return { tone: "red", label: t("leadAds.lead_state.not_saved", { defaultValue: "Not saved" }) };
  if (lead.status === "skipped") return { tone: "neutral", label: t("leadAds.lead_state.form_off", { defaultValue: "Form turned off" }) };
  return { tone: "neutral", label: t("leadAds.lead_state.saving", { defaultValue: "Saving…" }) };
}

/** The card's headline status. */
export function cardStatus(s, t = english) {
  if (!s || s.loading) return { tone: "neutral", label: t("leadAds.card_state.checking", { defaultValue: "Checking…" }), dot: false };
  if (s.error) return { tone: "red", label: t("leadAds.card_state.error", { defaultValue: "Couldn't load" }), dot: true };
  if (!s.appConfigured || !s.leadAdsEnabled) return { tone: "neutral", label: t("leadAds.card_state.unavailable", { defaultValue: "Not available" }), dot: false };
  const pages = s.pages || [];
  if (!pages.length) return { tone: "neutral", label: t("leadAds.card_state.not_connected", { defaultValue: "Not connected" }), dot: true };
  if (pages.some((p) => p.lead_state !== "receiving") || s.failed_count > 0) return { tone: "amber", label: t("leadAds.card_state.attention", { defaultValue: "Needs attention" }), dot: true };
  return { tone: "green", label: t("leadAds.card_state.receiving", { defaultValue: "Receiving leads" }), dot: true };
}

/** "Imported 12 · 3 already in the CRM · 1 not saved". */
export function importSummary(imp, t = english) {
  if (!imp) return "";
  const parts = [t("leadAds.import.imported", { count: imp.imported || 0, defaultValue: "{{count}} imported" })];
  if (imp.already) parts.push(t("leadAds.import.already", { count: imp.already, defaultValue: "{{count}} already in the CRM" }));
  if (imp.skipped) parts.push(t("leadAds.import.skipped", { count: imp.skipped, defaultValue: "{{count}} skipped" }));
  if (imp.failed) parts.push(t("leadAds.import.failed", { count: imp.failed, defaultValue: "{{count}} not saved" }));
  const head = imp.status === "running"
    ? t("leadAds.import.running", { defaultValue: "Importing…" })
    : imp.status === "error" ? t("leadAds.import.stopped", { defaultValue: "Import stopped" }) : t("leadAds.import.finished", { defaultValue: "Import finished" });
  return t("leadAds.import.summary", { head, parts: parts.join(" · "), defaultValue: "{{head}} {{parts}}" }) + (imp.error ? `. ${imp.error}` : "");
}

/** 1..90 whole days (empty / bad input -> 90). */
export function clampDays(v) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 1) return MAX_IMPORT_DAYS;
  return Math.min(MAX_IMPORT_DAYS, n);
}

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago", else a date. `now` for tests. */
export function timeAgo(iso, now = Date.now(), t = english) {
  const at = Date.parse(iso || "");
  if (!Number.isFinite(at)) return "";
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return t("leadAds.time.just_now", { defaultValue: "just now" });
  const m = Math.round(s / 60);
  if (m < 60) return t("leadAds.time.minutes", { count: m, defaultValue_one: "{{count}} minute ago", defaultValue_other: "{{count}} minutes ago" });
  const h = Math.round(m / 60);
  if (h < 24) return t("leadAds.time.hours", { count: h, defaultValue_one: "{{count}} hour ago", defaultValue_other: "{{count}} hours ago" });
  const d = Math.round(h / 24);
  if (d < 30) return t("leadAds.time.days", { count: d, defaultValue_one: "{{count}} day ago", defaultValue_other: "{{count}} days ago" });
  return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** Meta's form status -> a short label (archived forms take no new leads, but past ones can still be imported). */
export function formStatusLabel(status, t = english) {
  const s = String(status || "").toUpperCase();
  if (s === "ACTIVE") return t("leadAds.form_status.active", { defaultValue: "Active" });
  if (s === "ARCHIVED") return t("leadAds.form_status.archived", { defaultValue: "Archived" });
  if (s === "DRAFT") return t("leadAds.form_status.draft", { defaultValue: "Draft" });
  return s ? s.charAt(0) + s.slice(1).toLowerCase() : "";
}
