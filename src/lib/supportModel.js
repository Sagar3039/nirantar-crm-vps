/**
 * Customer support in the browser: labels, form checks, contact links, the settings form, links, CSV rows. Pure (no React,
 * no Firebase): importable from Node tests. The server decides everything again (functions/src/support/model.js);
 * tests/support-model.test.js fails when the two differ.
 */
import { BRAND } from "./brand.js";
import { labelOf } from "./suggestionModel.js";

import { lt } from "./libText.js";
export const TOPICS = ["question", "bug", "billing", "access", "other"];
export const TOPIC_LABELS = { question: "Question", bug: "Something isn't working", billing: "Billing", access: "Account access", other: "Other" };
export const STATUSES = ["open", "answered", "solved"];
export const STATUS_META = {
  open: { get label() { return lt("support.status_meta.open", {}, "Open"); }, tone: "amber" },
  answered: { get label() { return lt("support.status_meta.answered", {}, "Answered"); }, tone: "blue" },
  solved: { get label() { return lt("support.status_meta.solved", {}, "Solved"); }, tone: "green" },
};
export const PRIORITIES = ["urgent", "high", "medium", "low"];

export const LIMITS = {
  subjectMin: 3, subjectMax: 150, messageMin: 2, messageMax: 5000, noteMax: 2000, screenshots: 3, screenshotBytes: 1_500_000, hoursMax: 160, urlMax: 300,
};

export const statusMeta = (s) => STATUS_META[s] || STATUS_META.open;
export const topicLabel = (t) => TOPIC_LABELS[t] || TOPIC_LABELS.other;

/** { field: message } for what the server would refuse; {} when it can be sent. */
export function draftErrors(draft) {
  const out = {};
  const subject = String(draft?.subject || "").replace(/\s+/g, " ").trim();
  if (!TOPICS.includes(draft?.topic)) out.topic = "Choose a topic.";
  if (subject.length < LIMITS.subjectMin) out.subject = `Write at least ${LIMITS.subjectMin} characters.`;
  else if (subject.length > LIMITS.subjectMax) out.subject = `Use at most ${LIMITS.subjectMax} characters.`;
  const message = messageError(draft?.message);
  if (message) out.message = message;
  return out;
}

export function messageError(value) {
  const n = String(value || "").trim().length;
  if (n < LIMITS.messageMin) return "Write your message first.";
  return n > LIMITS.messageMax ? `Use at most ${LIMITS.messageMax} characters.` : "";
}

// ------------------------------------------------------------------ contact details ----

const oneLine = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const EMAIL = /^[^\s@<>"'(),;:\\]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export const cleanEmail = (v) => {
  const s = oneLine(v);
  return s.length <= 254 && EMAIL.test(s) ? s : "";
};
export const cleanPhone = (v) => {
  const s = oneLine(v);
  return /^\+?[\d\s().-]{6,24}$/.test(s) && s.replace(/\D/g, "").length >= 6 ? s : "";
};
/** Digits only, with the country code: what https://wa.me/ takes. */
export const cleanWhatsApp = (v) => {
  const s = oneLine(v);
  const digits = s.replace(/\D/g, "");
  return /^\+?[\d\s().-]+$/.test(s) && digits.length >= 8 && digits.length <= 15 ? digits : "";
};
export function cleanHelpUrl(v) {
  const s = oneLine(v);
  if (s.length > LIMITS.urlMax || !/^https:\/\/[^\s"'<>\\]+$/i.test(s)) return "";
  try {
    const u = new URL(s);
    return u.username || u.password ? "" : s;
  } catch {
    return "";
  }
}

/**
 * The contact card from the `config` answer: the agency first, then Inasuitcase, each only with what is set up.
 * [{ key, title, hours, items: [{ key, label, value, href, external }] }]; [] means no card.
 */
export function contactGroups(config) {
  const groups = [];
  const add = (key, title, hours, items) => { if (items.length) groups.push({ key, title, hours, items }); };
  const mail = (email) => ({ key: "email", get label() { return lt("support.contact_groups.email", {}, "Email"); }, value: email, href: `mailto:${email}`, external: false });
  const agencyEmail = cleanEmail(config?.agency?.email);
  if (agencyEmail) add("agency", oneLine(config.agency.name) || "Your agency", "", [mail(agencyEmail)]);
  const n = config?.nirantar || {};
  const email = cleanEmail(n.email);
  const phone = cleanPhone(n.phone);
  const whatsapp = cleanWhatsApp(n.whatsapp);
  const help = cleanHelpUrl(n.help_url);
  add("nirantar", `${BRAND.name} support`, oneLine(n.hours).slice(0, LIMITS.hoursMax), [
    ...(email ? [mail(email)] : []),
    ...(phone ? [{ key: "phone", get label() { return lt("support.contact_groups.phone", {}, "Phone"); }, value: phone, href: `tel:${phone.replace(/[^\d+]/g, "")}`, external: false }] : []),
    ...(whatsapp ? [{ key: "whatsapp", label: "WhatsApp", value: `+${whatsapp}`, href: `https://wa.me/${whatsapp}`, external: true }] : []),
    ...(help ? [{ key: "help", get label() { return lt("support.contact_groups.help", {}, "Help centre"); }, value: new URL(help).hostname, href: help, external: true }] : []),
  ]);
  return groups;
}

/** Platform Settings: the form, its checks and what is stored (SystemSettings/platform_config.support_contact). */
export const EMPTY_CONTACT = { email: "", phone: "", whatsapp: "", help_url: "", hours: "" };
export const contactForm = (stored) => Object.fromEntries(Object.keys(EMPTY_CONTACT).map((k) => [k, typeof stored?.[k] === "string" ? stored[k] : ""]));
export function contactErrors(form) {
  const out = {};
  const wrong = (k, clean) => oneLine(form?.[k]) && !clean(form[k]);
  if (wrong("email", cleanEmail)) out.email = "Enter a full e-mail address, like care@example.com.";
  if (wrong("phone", cleanPhone)) out.phone = "Enter digits only, like +91 98765 43210.";
  if (wrong("whatsapp", cleanWhatsApp)) out.whatsapp = "Enter the number with its country code, like +91 98765 43210.";
  if (wrong("help_url", cleanHelpUrl)) out.help_url = "Enter a link that starts with https://";
  if (oneLine(form?.hours).length > LIMITS.hoursMax) out.hours = `Use at most ${LIMITS.hoursMax} characters.`;
  return out;
}
export const contactToSave = (form) => ({
  email: cleanEmail(form?.email), phone: cleanPhone(form?.phone), whatsapp: cleanWhatsApp(form?.whatsapp), help_url: cleanHelpUrl(form?.help_url),
  hours: oneLine(form?.hours).slice(0, LIMITS.hoursMax),
});

// ------------------------------------------------------------------ links ----

/** The support page for the place somebody is in (sub-account, else the agency page). */
export function supportPathFor(pathname) {
  const m = /^\/account\/([^/?#]+)/.exec(String(pathname || ""));
  return m ? `/account/${m[1]}/support` : "/support";
}

/** Where a neutral /support/:id link (notifications) takes this person, or null when they have no place to open it. */
export function supportHome(user, id) {
  const q = id ? `?r=${encodeURIComponent(id)}` : "";
  if (user?.hasAgencyAccess || user?.isPlatformAdmin) return `/support${q}`;
  const assigned = Array.isArray(user?.assigned_subaccounts) ? user.assigned_subaccounts : [];
  const access = user?.subaccount_access && typeof user.subaccount_access === "object" ? user.subaccount_access : {};
  const open = [...assigned, ...Object.keys(access)].find((a) => access[a]?.status !== "suspended");
  return open ? `/account/${open}/support${q}` : null;
}

/** "Marked as solved by you", "Reopened by Inasuitcase support". `mine`: the reader is the requester. */
export function statusLine(m, { mine = true } = {}) {
  const what = m?.status === "solved" ? "Marked as solved" : m?.status === "answered" ? "Marked as answered" : "Reopened";
  return `${what} by ${m?.by === "team" ? `${BRAND.name} support` : mine ? "you" : "the requester"}`;
}

// ------------------------------------------------------------------ the team's export ----

/** Inbox rows -> CSV rows (header first). Formula characters are handled by src/lib/csv.js toCsv. */
export function supportCsvRows(items) {
  const head = ["Request", "ID", "Subject", "Topic", "Status", "Priority", "Assignee", "Name", "Email", "Role", "Agency", "Sub-account", "Messages", "Waiting for", "Sent from", "App version", "Browser", "Created", "Updated", "Solved"];
  return [head, ...(items || []).map((i) => [
    i.ref, i.id, i.subject, topicLabel(i.topic), statusMeta(i.status).label, labelOf(i.priority), i.assignee_name, i.requester?.name, i.requester?.email, labelOf(i.requester?.role),
    i.agency_name, i.sub_account_name, i.message_count, i.status === "solved" ? "" : i.last_from === "team" ? "Requester" : "Team", i.page_path, i.app_version, i.browser, i.created_at, i.updated_at, i.solved_at || "",
  ])];
}
