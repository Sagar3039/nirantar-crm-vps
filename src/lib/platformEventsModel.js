/**
 * Platform events in the browser, the pure parts (tests/platform-events-model.test.js): labels, which pop-up shows,
 * which banners and menu highlights, maintenance banner text, the System workflow and broadcast forms (checked again
 * by the server: server/src/platformEvents/model.js), merge-field insertion and the statistics line.
 */
import { lt } from "./libText.js";

export const CHANNEL_LABELS = Object.freeze({ email: "Email", in_app: "In-app notification", popup: "In-app pop-up", highlight: "In-app highlight" });
export const CHANNEL_ORDER = ["email", "in_app", "popup", "highlight"];
export const STATUS_LABELS = Object.freeze({ queued: "Queued", sent: "Sent", failed: "Failed", skipped: "Skipped", read: "Read" });
export const STATUS_TONES = Object.freeze({ queued: "blue", sent: "green", failed: "red", skipped: "neutral", read: "green" });
export const BROADCAST_STATUS = Object.freeze({
  draft: { get label() { return lt("platformEvents.broadcast_status.draft", {}, "Draft"); }, tone: "neutral" }, scheduled: { get label() { return lt("platformEvents.broadcast_status.scheduled", {}, "Scheduled"); }, tone: "blue" }, sending: { get label() { return lt("platformEvents.broadcast_status.sending", {}, "Sending"); }, tone: "amber" },
  sent: { get label() { return lt("platformEvents.broadcast_status.sent", {}, "Sent"); }, tone: "green" }, cancelled: { get label() { return lt("platformEvents.broadcast_status.cancelled", {}, "Cancelled"); }, tone: "neutral" },
});
export const BROADCAST_TYPES = Object.freeze([
  { id: "maintenance", get label() { return lt("platformEvents.broadcast_types.maintenance", {}, "Maintenance notice"); }, get hint() { return lt("platformEvents.broadcast_types.maintenance_hint", {}, "Shown to everyone as a banner during the window. Can't be unsubscribed."); } },
  { id: "offer", get label() { return lt("platformEvents.broadcast_types.offer", {}, "Offer"); }, get hint() { return lt("platformEvents.broadcast_types.offer_hint", {}, "A discount or promotion. People can turn offers off."); } },
  { id: "feature", get label() { return lt("platformEvents.broadcast_types.feature", {}, "New feature"); }, get hint() { return lt("platformEvents.broadcast_types.feature_hint", {}, "Announce something new. People can turn these off."); } },
  { id: "newsletter", get label() { return lt("platformEvents.broadcast_types.newsletter", {}, "Newsletter"); }, get hint() { return lt("platformEvents.broadcast_types.newsletter_hint", {}, "Regular news. Every email has an unsubscribe link."); } },
]);
export const RECIPIENT_LABELS = Object.freeze({ subject: "The person it is about", actor: "Who did it", agency_admins: "Agency owners", sub_account_admins: "Sub-account admins", platform_admins: "Platform admins" });
export const ROLE_OPTIONS = Object.freeze([
  { id: "platform_admin", get label() { return lt("platformEvents.role_options.platform_admin", {}, "Platform admins"); } }, { id: "agency_admin", get label() { return lt("platformEvents.role_options.agency_admin", {}, "Agency owners & admins"); } },
  { id: "sub_account_admin", get label() { return lt("platformEvents.role_options.sub_account_admin", {}, "Sub-account admins"); } }, { id: "staff", get label() { return lt("platformEvents.role_options.staff", {}, "Staff & viewers"); } },
]);
export const PLAN_STATUS_OPTIONS = Object.freeze([
  { id: "any", get label() { return lt("platformEvents.plan_status_options.any", {}, "Any plan status"); } }, { id: "trialing", get label() { return lt("platformEvents.plan_status_options.trialing", {}, "On a free trial"); } }, { id: "paying", get label() { return lt("platformEvents.plan_status_options.paying", {}, "On a paid plan"); } }, { id: "no_plan", get label() { return lt("platformEvents.plan_status_options.no_plan", {}, "No plan yet"); } },
]);
export const MATCH_OPS = Object.freeze([
  { id: "eq", get label() { return lt("platformEvents.match_ops.eq", {}, "is"); } }, { id: "neq", get label() { return lt("platformEvents.match_ops.neq", {}, "is not"); } }, { id: "in", get label() { return lt("platformEvents.match_ops.in", {}, "is one of"); } }, { id: "contains", get label() { return lt("platformEvents.match_ops.contains", {}, "contains"); } },
  { id: "exists", get label() { return lt("platformEvents.match_ops.exists", {}, "has a value"); } }, { id: "gte", get label() { return lt("platformEvents.match_ops.gte", {}, "is at least"); } }, { id: "lte", get label() { return lt("platformEvents.match_ops.lte", {}, "is at most"); } },
]);
const COMMON_FIELDS = ["recipient.first_name", "recipient.name", "recipient.email", "agency.name", "sub_account.name", "place.name", "actor.name", "brand.name", "app_url"];

/* ---- in-app delivery -------------------------------------------------------------------------------------------- */

/** The pop-up to show now: the oldest one not shown in this page session (once = never again after it was seen). */
export function nextPopup(popups = [], shown = new Set()) {
  return (popups || []).find((p) => p && !shown.has(p.id) && !p.dismissed_at) || null;
}

/** Banner highlights (newest first, at most `max`), never menu-style ones. */
export function bannerHighlights(highlights = [], max = 2) {
  return (highlights || []).filter((h) => (h.options?.style || "banner") === "banner").slice(-max).reverse();
}

/** Menu highlights by menu path. */
export function menuHighlights(highlights = []) {
  const out = new Map();
  for (const h of highlights || []) if (h.options?.style === "menu" && /^\//.test(h.options?.menu_path || "")) out.set(h.options.menu_path, h);
  return out;
}

/** Does a highlighted menu path name this nav link? "/conversations" names "/account/abc/conversations" too. */
export function menuMatches(menuPath, navPath) {
  const m = String(menuPath || "").replace(/\/+$/, "");
  const n = String(navPath || "").split("?")[0].replace(/\/+$/, "");
  if (!m || !n) return false;
  return n === m || n.endsWith(m) || n.startsWith(`${m}/`);
}

/** The highlight a nav path shows (or null). */
export function highlightFor(byPath, navPath) {
  for (const [path, h] of byPath || []) if (menuMatches(path, navPath)) return h;
  return null;
}

/** A link a message carries, for the router (app paths) or a new tab (https). */
export function linkTarget(link) {
  const s = String(link || "").trim();
  if (/^\/(?![/\\])/.test(s)) return { internal: true, to: s };
  if (/^https:\/\//i.test(s)) return { internal: false, href: s };
  return null;
}

const pad = (n) => String(n).padStart(2, "0");
function when(iso, now, timeZone) {
  const d = new Date(iso);
  const day = (x) => x.toLocaleDateString("en-GB", { timeZone });
  const sameDay = day(new Date(now)) === day(d);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone });
  if (sameDay) return `today ${time}`;
  return `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone })}, ${time}`;
}

/** Banner text of a maintenance notice: "Scheduled maintenance Sat 6 Dec, 22:00 – Sun 7 Dec, 00:00: Database upgrade." */
export function maintenanceText(n, now = Date.now(), timeZone = undefined) {
  if (!n) return "";
  const range = `${when(n.starts_at, now, timeZone)} – ${when(n.ends_at, now, timeZone)}`;
  if (n.state === "active") return `Maintenance in progress until ${when(n.ends_at, now, timeZone)}: ${n.title}.${n.body ? ` ${n.body}` : ""}`;
  return `Scheduled maintenance ${range}: ${n.title}.${n.body ? ` ${n.body}` : ""}`;
}

/* ---- System workflow form --------------------------------------------------------------------------------------- */

export function fieldsOf(catalogue, eventType) {
  const e = (catalogue?.events || []).find((x) => x.type === eventType);
  return e?.fields || COMMON_FIELDS;
}

let seq = 0;
export const newActionId = () => `a${Date.now().toString(36)}${(seq++).toString(36)}`;

export function emptyAction(channel = "in_app") {
  return { id: newActionId(), channel, to: ["subject"], subject: "", title: "", body: "", link: "", cta_label: "", popup_mode: "once", highlight_style: "banner", menu_path: "", expires_hours: 0 };
}

export function emptyRule(eventType = "account.invited") {
  return { name: "", event_type: eventType, enabled: true, delay_minutes: 0, conditions: { roles: [], agency_ids: [], exclude_actor: false, match: [] }, actions: [emptyAction("in_app")] };
}

/** A stored rule -> the editor form (every field present). */
export function ruleToForm(rule) {
  const base = emptyRule(rule?.event_type);
  return {
    ...base, ...rule,
    conditions: { ...base.conditions, ...(rule?.conditions || {}), roles: rule?.conditions?.roles || [], agency_ids: rule?.conditions?.agency_ids || [], match: rule?.conditions?.match || [] },
    actions: (rule?.actions || []).map((a) => ({ ...emptyAction(a.channel), ...a, link: a.link || "", cta_label: a.cta_label || "", subject: a.subject || "", menu_path: a.menu_path || "" })),
  };
}

const LINK_OK = (s) => !s || /^\{\{[^}]+\}\}$/.test(s) || /^\/(?![/\\])\S*$/.test(s) || /^https:\/\/\S+$/i.test(s);

/** The editor's own checks (the server checks again): -> list of messages. */
export function ruleErrors(form) {
  const errors = [];
  if (!String(form?.name || "").trim()) errors.push("Give the workflow a name.");
  if (!form?.event_type) errors.push("Choose the event that starts it.");
  const d = Number(form?.delay_minutes);
  if (!(Number.isFinite(d) && d >= 0 && d <= 43200)) errors.push("The delay must be between 0 minutes and 30 days.");
  if (!form?.actions?.length) errors.push("Add at least one action.");
  (form?.actions || []).forEach((a, i) => {
    const at = `Action ${i + 1}`;
    if (!a.to?.length) errors.push(`${at}: choose who gets it.`);
    if (!String(a.title || "").trim()) errors.push(`${at}: add a title.`);
    if ((a.channel === "email" || a.channel === "popup") && !String(a.body || "").trim()) errors.push(`${at}: add the message.`);
    if (!LINK_OK(String(a.link || "").trim())) errors.push(`${at}: the link must be an app path (/...) or an https:// address.`);
    if (a.channel === "highlight" && a.highlight_style === "menu" && !/^\//.test(a.menu_path || "")) errors.push(`${at}: a highlighted menu item needs the menu path (for example /settings).`);
  });
  return errors;
}

/** Delay in minutes <-> { value, unit } for the editor. */
export function splitDelay(minutes) {
  const m = Math.max(0, Number(minutes) || 0);
  if (m && m % 1440 === 0) return { value: m / 1440, unit: "days" };
  if (m && m % 60 === 0) return { value: m / 60, unit: "hours" };
  return { value: m, unit: "minutes" };
}
export const joinDelay = (value, unit) => Math.round((Number(value) || 0) * ({ minutes: 1, hours: 60, days: 1440 }[unit] || 1));

/** "Immediately", "After 3 days", ... */
export function delayLabel(minutes) {
  const { value, unit } = splitDelay(minutes);
  if (!value) return "Immediately";
  return `After ${value} ${value === 1 ? unit.replace(/s$/, "") : unit}`;
}

/** Inserts "{{field}}" at the caret (or the end). -> { text, caret } */
export function insertField(text, field, caret = null) {
  const s = String(text || "");
  const at = caret === null || caret === undefined || caret < 0 || caret > s.length ? s.length : caret;
  const token = `{{${field}}}`;
  return { text: s.slice(0, at) + token + s.slice(at), caret: at + token.length };
}

/** A comma / space separated id list -> ids. */
export const idList = (s) => [...new Set(String(s || "").split(/[\s,]+/).map((x) => x.trim()).filter((x) => /^[A-Za-z0-9_-]{1,128}$/.test(x)))];

/* ---- broadcasts ------------------------------------------------------------------------------------------------- */

/** ISO -> the value of an <input type="datetime-local"> in the browser's time zone, and back. */
export function toLocalInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function fromLocalInput(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function emptyBroadcast(type = "feature") {
  return {
    type, title: "", body: "", cta_label: "", cta_url: "", channels: type === "maintenance" ? ["email", "in_app"] : ["in_app", "highlight"],
    audience: { roles: [], agency_ids: [], sub_account_ids: [], trial_status: "any" }, options: { popup_mode: "once", highlight_style: "banner", menu_path: "", email_subject: "" },
    schedule: "now", send_at: null, starts_at: null, ends_at: null,
  };
}

export function broadcastToForm(b) {
  const base = emptyBroadcast(b?.type);
  return {
    ...base, ...b, cta_label: b?.cta_label || "", cta_url: b?.cta_url || "",
    audience: { ...base.audience, ...(b?.audience || {}), trial_status: b?.audience?.trial_status || "any" },
    options: { ...base.options, ...(b?.options || {}), menu_path: b?.options?.menu_path || "", email_subject: b?.options?.email_subject || "" },
    schedule: b?.send_at ? "later" : "now",
  };
}

/** The form -> what the API stores. */
export function broadcastPayload(form) {
  const a = form.audience || {};
  return {
    type: form.type, title: String(form.title || "").trim(), body: String(form.body || "").trim(), cta_label: String(form.cta_label || "").trim() || null,
    cta_url: String(form.cta_url || "").trim() || null, channels: form.channels || [],
    audience: { roles: a.roles || [], agency_ids: a.agency_ids || [], sub_account_ids: a.sub_account_ids || [], ...(a.trial_status && a.trial_status !== "any" ? { trial_status: a.trial_status } : {}) },
    options: form.options || {}, send_at: form.schedule === "later" ? form.send_at : null,
    starts_at: form.type === "maintenance" ? form.starts_at : null, ends_at: form.type === "maintenance" ? form.ends_at : null,
  };
}

export function broadcastErrors(form, now = Date.now()) {
  const errors = [];
  if (!form?.type) errors.push("Choose the type of broadcast.");
  if (!String(form?.title || "").trim()) errors.push("Add a title.");
  if (!String(form?.body || "").trim()) errors.push("Add the message.");
  if (!form?.channels?.length && form?.type !== "maintenance") errors.push("Choose at least one channel.");
  if (form?.cta_url && !(LINK_OK(form.cta_url) && !/\{\{/.test(form.cta_url))) errors.push("The button link must be an app path (/...) or an https:// address.");
  if (form?.schedule === "later") {
    const t = Date.parse(form.send_at || "");
    if (!Number.isFinite(t)) errors.push("Choose when to send it.");
    else if (t < now - 60000) errors.push("The send time is in the past. Choose a later time, or send now.");
  }
  if (form?.type === "maintenance") {
    const s = Date.parse(form.starts_at || "");
    const e = Date.parse(form.ends_at || "");
    if (!Number.isFinite(s)) errors.push("Set when the maintenance starts.");
    if (!Number.isFinite(e)) errors.push("Set when the maintenance ends.");
    if (Number.isFinite(s) && Number.isFinite(e) && e <= s) errors.push("The maintenance must end after it starts.");
  }
  if (form?.channels?.includes("highlight") && form?.options?.highlight_style === "menu" && !/^\//.test(form?.options?.menu_path || "")) errors.push("A highlighted menu item needs the menu path (for example /settings).");
  return errors;
}

/** "Everyone", "Agency owners & admins · 2 agencies · On a free trial" */
export function audienceLabel(a = {}) {
  const parts = [];
  parts.push(a.roles?.length ? a.roles.map((r) => ROLE_OPTIONS.find((x) => x.id === r)?.label || r).join(", ") : "Everyone");
  if (a.agency_ids?.length) parts.push(`${a.agency_ids.length} ${a.agency_ids.length === 1 ? "agency" : "agencies"}`);
  if (a.sub_account_ids?.length) parts.push(`${a.sub_account_ids.length} ${a.sub_account_ids.length === 1 ? "sub-account" : "sub-accounts"}`);
  if (a.trial_status && a.trial_status !== "any") parts.push(PLAN_STATUS_OPTIONS.find((x) => x.id === a.trial_status)?.label || a.trial_status);
  return parts.join(" · ");
}

/** "12 sent · 5 read · 1 failed" (read as a share when anything was sent). */
export function statsLine(s = {}) {
  const sent = Number(s.sent) || 0;
  const read = Number(s.read) || 0;
  const failed = Number(s.failed) || 0;
  if (!sent && !failed && !s.total) return "Nothing sent yet";
  const pct = sent ? ` (${Math.round((read / sent) * 100)}%)` : "";
  return `${sent} sent · ${read} read${pct}${failed ? ` · ${failed} failed` : ""}`;
}
