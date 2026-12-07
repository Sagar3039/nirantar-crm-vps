/**
 * Pure helpers for the export and deletion screens (progress, sizes, dates, the type-the-name check).
 * No Firebase or "@/" imports, so node tests load this file directly (tests/data-rights.test.js).
 */
import { lt } from "./libText.js";

const STEP_LABELS = {
  _workspace: "workspace settings",
  _team: "team list",
  _files: "list of uploaded files",
  "ChatSession.messages": "website chat messages",
  Deal: "opportunities",
  Opportunity: "older opportunities",
  Activity: "activity history",
  PayInvoice: "invoices",
  PayTransaction: "payments",
  CallRecording: "call recording details",
  Automation: "workflows",
  AutomationRun: "workflow history",
};

/** "FormSubmission" -> "form submissions": what the progress line calls the step it is on. */
export function exportStepLabel(step) {
  if (!step) return "";
  if (STEP_LABELS[step]) return STEP_LABELS[step];
  const words = String(step).replace(/^Pay(?=[A-Z])/, "Payment ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().trim();
  if (/(s|data|history|progress|access)$/.test(words)) return words;
  return /[^aeiou]y$/.test(words) ? `${words.slice(0, -1)}ies` : `${words}s`;
}

/** 0-100 for the progress bar. Never 100 before the file is ready. */
export function exportPercent(job) {
  if (!job) return 0;
  if (job.status === "ready") return 100;
  const total = Number(job.steps_total) || 0;
  const done = Number(job.steps_done) || 0;
  if (total <= 0) return 0;
  return Math.max(0, Math.min(99, Math.round((done / total) * 100)));
}

export function formatBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "0 KB";
  if (v < 1024 * 1024) return `${Math.max(1, Math.round(v / 1024)).toLocaleString("en-US")} KB`;
  if (v < 1024 * 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
  return `${(v / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const count = (n) => (Number(n) || 0).toLocaleString("en-US");

/** One line under the export button for the state the job is in. */
export function exportStatusText(job, now = Date.now()) {
  if (!job) return "";
  const n = count(job.records);
  const records = { n, count: Number(job.records) || 0 };
  switch (job.status) {
    case "running":
      return job.current
        ? lt("dataRights.export_status.running_step", { ...records, step: exportStepLabel(job.current) }, { one: "Exporting {{step}}. {{n}} record so far.", other: "Exporting {{step}}. {{n}} records so far." })
        : lt("dataRights.export_status.running", records, { one: "Exporting. {{n}} record so far.", other: "Exporting. {{n}} records so far." });
    case "finalizing":
      return lt("dataRights.export_status.finalizing", records, { one: "Putting {{n}} record into one file.", other: "Putting {{n}} records into one file." });
    case "ready":
      return lt("dataRights.export_status.ready", { ...records, size: formatBytes(job.size_bytes), left: timeLeftLabel(job.expires_at, now) }, {
        one: "Ready: {{n}} record, {{size}}. The file is deleted {{left}}.",
        other: "Ready: {{n}} records, {{size}}. The file is deleted {{left}}.",
      });
    case "failed":
      return job.error || lt("dataRights.export_status.failed", {}, "The export stopped. Start it again.");
    case "expired":
      return lt("dataRights.export_status.expired", {}, "The last export was deleted after 24 hours. Start a new one to download your data.");
    default:
      return "";
  }
}

/**
 * Errors of a "carry on" call that are worth waiting out: the function is busy (resource-exhausted: every instance is
 * taken), unreachable or slow (unavailable, deadline-exceeded), or hit a passing storage / database error (internal,
 * aborted, unknown: the server marks the export failed itself if that keeps happening). Anything else (no access,
 * expired, not found) stops at once.
 */
const RETRYABLE_EXPORT_ERRORS = new Set(["resource-exhausted", "unavailable", "deadline-exceeded", "internal", "aborted", "unknown"]);
export const EXPORT_RETRY_LIMIT = 6;

/**
 * How long to wait before asking again after `err`, for the `attempt`-th retry in a row (1, 2, ...): 2 s, 4 s, 8 s ...
 * up to 30 s, with jitter so several tabs do not knock at the same moment. null: stop and tell the person.
 */
export function exportRetryDelay(err, attempt, random = Math.random) {
  const code = String(err?.code || "").replace(/^functions\//, "");
  if (!RETRYABLE_EXPORT_ERRORS.has(code) || !(attempt >= 1) || attempt > EXPORT_RETRY_LIMIT) return null;
  const base = Math.min(30000, 2000 * 2 ** (attempt - 1));
  return Math.round(base / 2 + (random() * base) / 2);
}

/** What has to be typed to delete a workspace: its name, or its id when it has none (the server checks the same). */
export function deletionConfirmWord(name, id) {
  return String(name ?? "").trim() || String(id ?? "").trim();
}

/** Should the screen keep asking the server to carry on? */
export const exportInProgress = (job) => Boolean(job) && (job.status === "running" || job.status === "finalizing");
export const exportDownloadable = (job, now = Date.now()) => Boolean(job) && job.status === "ready" && Date.parse(job.expires_at) > now;

/** "in 6 days" / "in 5 hours" / "in less than an hour" / "now". */
export function timeLeftLabel(iso, now = Date.now()) {
  const ms = Date.parse(iso) - (now instanceof Date ? now.getTime() : Number(now));
  if (!Number.isFinite(ms) || ms <= 0) return lt("dataRights.time_left.now", {}, "now");
  const hours = ms / 3600000;
  if (hours < 1) return lt("dataRights.time_left.under_hour", {}, "in less than an hour");
  if (hours < 48) {
    const h = Math.round(hours);
    return lt("dataRights.time_left.hours", { count: h }, { one: "in {{count}} hour", other: "in {{count}} hours" });
  }
  const d = Math.floor(hours / 24);
  return lt("dataRights.time_left.days", { count: d }, { one: "in {{count}} day", other: "in {{count}} days" });
}

/** "26 Nov 2026, 3:30 PM" in the reader's own time zone (or the one given). */
export function formatDeletionDate(iso, timeZone, locale = "en-GB") {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const opts = { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true };
  try {
    return new Intl.DateTimeFormat(locale, timeZone ? { ...opts, timeZone } : opts).format(new Date(t));
  } catch {
    return new Intl.DateTimeFormat(locale, opts).format(new Date(t));
  }
}

/**
 * The Sub-Accounts page line for a sub-account scheduled for deletion. Without a usable purge time (an old copy of the
 * row) it says when it was asked for and the 24-hour rule instead of "on  (now)".
 */
export function deletionBannerText(name, purgeAt, { requestedAt = null, now = Date.now(), timeZone } = {}) {
  const who = String(name || "").trim() || lt("dataRights.deletion_banner.default_name", {}, "Sub-account");
  const when = formatDeletionDate(purgeAt, timeZone);
  if (when && Date.parse(purgeAt) > (now instanceof Date ? now.getTime() : Number(now))) {
    return lt("dataRights.deletion_banner.scheduled", { who, when, left: timeLeftLabel(purgeAt, now) }, "{{who}} will be permanently deleted on {{when}} ({{left}}).");
  }
  if (when) return lt("dataRights.deletion_banner.in_progress", { who, when }, "{{who}} is being permanently deleted (scheduled for {{when}}).");
  const asked = formatDeletionDate(requestedAt, timeZone);
  return asked
    ? lt("dataRights.deletion_banner.after_request", { who, asked }, "{{who}} will be permanently deleted 24 hours after {{asked}}.")
    : lt("dataRights.deletion_banner.after_request_unknown", { who }, "{{who}} will be permanently deleted 24 hours after the deletion was requested.");
}

/** The type-the-name check, the same comparison the server makes (exact, ignoring spaces at the ends). */
export function nameMatches(typed, name) {
  const real = String(name ?? "").trim();
  return real !== "" && String(typed ?? "").trim() === real;
}

/** "7 days" / "24 hours" for a window given in hours. */
export function windowLabel(hours) {
  const h = Number(hours);
  if (!Number.isFinite(h) || h <= 0) return "";
  return h % 24 === 0 && h > 24 ? lt("dataRights.window.days", { n: h / 24 }, "{{n}} days") : lt("dataRights.window.hours", { n: h }, "{{n}} hours");
}

/**
 * What releasing a legal hold means for this recording, given the retention period of the workspace (0 = keep
 * forever): the sentence shown before the admin confirms.
 */
export function releaseHoldConsequence(rec, retentionDays, now = Date.now()) {
  const days = Number(retentionDays);
  if (!Number.isFinite(days) || days <= 0) return lt("dataRights.release_hold.no_retention", {}, "After that it can be deleted again by an admin. Nothing deletes it automatically.");
  const created = Date.parse(rec?.created_date);
  if (!Number.isFinite(created)) return lt("dataRights.release_hold.retention", { days }, "After that it can be deleted again by an admin, and by the {{days}}-day retention period.");
  const left = Math.ceil((created + days * 86400000 - (now instanceof Date ? now.getTime() : Number(now))) / 86400000);
  if (left <= 0) return lt("dataRights.release_hold.overdue", { days }, "It is older than the {{days}}-day retention period of this account, so it will be deleted automatically within a day of releasing the hold.");
  return lt("dataRights.release_hold.deletes_in", { days, count: left }, {
    one: "After that it can be deleted again by an admin, and the {{days}}-day retention period deletes it in {{count}} day.",
    other: "After that it can be deleted again by an admin, and the {{days}}-day retention period deletes it in {{count}} days.",
  });
}

/**
 * "Placed 3 Nov 2026 by ada@x.com" for a recording on hold; "" when the record does not say.
 * `locale` formats the date (en-GB by default, as before).
 */
export function holdPlacedText(rec, timeZone, locale = "en-GB") {
  if (!rec || rec.legal_hold !== true) return "";
  const when = rec.legal_hold_set_at ? formatDeletionDate(rec.legal_hold_set_at, timeZone, locale) : "";
  const who = rec.legal_hold_set_by_email || "";
  if (!when && !who) return "";
  if (when && who) return lt("dataRights.hold_placed.when_who", { when, who }, "Placed {{when}} by {{who}}");
  if (when) return lt("dataRights.hold_placed.when", { when }, "Placed {{when}}");
  return lt("dataRights.hold_placed.who", { who }, "Placed by {{who}}");
}
