/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/support/model.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Customer support requests, the pure parts: topics, statuses, text checks, contact details, search keywords, list
 * parameters. No Firestore here (service.js). Plain-text rules, screenshot checks, page-path stripping, search words and
 * cursors are the suggestions board's (agency/suggestionModel.js); unlike there, e-mails and phone numbers stay in the
 * text: a request is private to the person who sent it and the support team.
 *
 * src/lib/supportModel.js repeats the lists, limits and contact rules for the browser; tests/support-model.test.js fails
 * when the two differ.
 */
const { BRAND } = require("../../lib/brand.cjs"); // VPS: product name
const crypto = require("node:crypto");
const S = require("./suggestionModel.cjs") /* VPS: was ../agency/suggestionModel */;

const SCHEMA = 1;
const TOPICS = Object.freeze(["question", "bug", "billing", "access", "other"]);
const TOPIC_LABELS = Object.freeze({ question: "Question", bug: "Something isn't working", billing: "Billing", access: "Account access", other: "Other" });
const STATUSES = Object.freeze(["open", "answered", "solved"]);
const STATUS_LABELS = Object.freeze({ open: "Open", answered: "Answered", solved: "Solved" });
const PRIORITIES = S.PRIORITIES;

const LIMITS = Object.freeze({
  subjectMin: 3, subjectMax: 150, messageMin: 2, messageMax: 5000, noteMax: 2000, screenshots: S.LIMITS.screenshots,
  screenshotBytes: S.LIMITS.screenshotBytes, hoursMax: 160, urlMax: 300,
});

const TEAM_NAME = BRAND.supportTeam; // VPS: product name

/** { code, message, details }: what the person reads. The board's class, so its text and image checks fit in. */
const SupportError = S.IdeaError;
const bad = S.bad;

function checkText(value, field, { min, max, multiline = false }) {
  const s = S.plainText(value, { multiline });
  if (s.length < min) throw bad(s.length === 0 ? `${field} is required.` : `${field} must be at least ${min} characters.`);
  if (s.length > max) throw bad(`${field} must be at most ${max} characters.`);
  return s;
}
const checkMessage = (value) => checkText(value, "Message", { min: LIMITS.messageMin, max: LIMITS.messageMax, multiline: true });

/** The new request somebody sends: { topic, subject, message }. */
function cleanRequest(data = {}) {
  if (!TOPICS.includes(data.topic)) throw bad("Choose a topic.");
  return {
    topic: data.topic,
    subject: checkText(data.subject, "Subject", { min: LIMITS.subjectMin, max: LIMITS.subjectMax }),
    message: checkMessage(data.message),
  };
}

/** Same topic, subject and text -> same key (a double click, or Send pressed again after a lost connection). */
const dupKey = ({ topic, subject, message }) => crypto.createHash("sha256").update(JSON.stringify([topic, subject, message])).digest("hex").slice(0, 32);

/** The short number people see and can quote: the start of the document id. */
const refOf = (id) => String(id || "").slice(0, 6).toUpperCase();

// ------------------------------------------------------------------ search (the team's console) ----

const searchable = (d) => ({
  title: d.subject,
  tags: [refOf(d.id), d.requester?.name, d.requester?.email, d.agency_name, d.sub_account_name].filter(Boolean),
});
const keywordsFor = (d) => S.keywordsFor(searchable(d));
const matches = (d, words) => S.matchIdea(searchable(d), words).coverage === 1;

/** What a console list may ask for; anything unknown falls back to "no filter". */
function adminListParams(data = {}) {
  const assignee = typeof data.assignee === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(data.assignee) ? data.assignee : null;
  return {
    status: STATUSES.includes(data.status) ? data.status : null,
    topic: TOPICS.includes(data.topic) ? data.topic : null,
    assignee, // a uid, or "none"
    search: S.plainText(data.search).slice(0, 120),
    limit: Math.max(1, Math.min(50, Math.floor(Number(data.limit)) || 25)),
    cursor: S.decodeCursor(data.cursor),
  };
}

// ------------------------------------------------------------------ contact details ----

const EMAIL = /^[^\s@<>"'(),;:\\]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const cleanEmail = (v) => {
  const s = S.plainText(v);
  return s.length <= 254 && EMAIL.test(s) ? s : "";
};
const cleanPhone = (v) => {
  const s = S.plainText(v);
  return /^\+?[\d\s().-]{6,24}$/.test(s) && s.replace(/\D/g, "").length >= 6 ? s : "";
};
/** Digits only, with the country code: what https://wa.me/ takes. */
const cleanWhatsApp = (v) => {
  const s = S.plainText(v);
  const digits = s.replace(/\D/g, "");
  return /^\+?[\d\s().-]+$/.test(s) && digits.length >= 8 && digits.length <= 15 ? digits : "";
};
function cleanHelpUrl(v) {
  const s = S.plainText(v);
  if (s.length > LIMITS.urlMax || !/^https:\/\/[^\s"'<>\\]+$/i.test(s)) return "";
  try {
    const u = new URL(s);
    return u.username || u.password ? "" : s;
  } catch {
    return "";
  }
}

/** SystemSettings/platform_config.support_contact as people may see it; null when nothing is set up. */
function cleanContact(raw) {
  const c = raw && typeof raw === "object" ? raw : {};
  const out = {
    email: cleanEmail(c.email), phone: cleanPhone(c.phone), whatsapp: cleanWhatsApp(c.whatsapp), help_url: cleanHelpUrl(c.help_url),
    hours: S.plainText(c.hours).slice(0, LIMITS.hoursMax),
  };
  return out.email || out.phone || out.whatsapp || out.help_url ? out : null; // opening hours alone reach nobody
}

/** The agency's own support address (Settings -> Company -> White Label), or null. */
function agencyContact(agency) {
  const email = cleanEmail(agency?.company_settings?.white_label?.support_email);
  return email ? { name: S.plainText(agency.name).slice(0, 80) || "Your agency", email } : null;
}

// ------------------------------------------------------------------ where it came from ----

const BROWSERS = [
  ["Edge", /\bEdg(?:A|iOS)?\/(\d+)/], ["Opera", /\bOPR\/(\d+)/], ["Samsung Internet", /\bSamsungBrowser\/(\d+)/],
  ["Firefox", /\b(?:Firefox|FxiOS)\/(\d+)/], ["Chrome", /\b(?:Chrome|CriOS)\/(\d+)/], ["Safari", /\bVersion\/(\d+)\S* (?:\S+ )?Safari\//],
];
const SYSTEMS = [["Windows", /Windows/], ["Android", /Android/], ["iOS", /iPhone|iPad|iPod/], ["macOS", /Macintosh|Mac OS X/], ["ChromeOS", /CrOS/], ["Linux", /Linux/]];

/** "Chrome 131 on Windows" from the User-Agent header; "" when it says nothing known. */
function describeBrowser(userAgent) {
  const ua = typeof userAgent === "string" ? userAgent.slice(0, 400) : "";
  let browser = "";
  for (const [name, re] of BROWSERS) {
    const m = re.exec(ua);
    if (m) { browser = `${name} ${m[1]}`; break; }
  }
  const system = SYSTEMS.find(([, re]) => re.test(ua))?.[0] || "";
  return browser && system ? `${browser} on ${system}` : browser || system;
}

module.exports = {
  SCHEMA, TOPICS, TOPIC_LABELS, STATUSES, STATUS_LABELS, PRIORITIES, LIMITS, TEAM_NAME, SupportError, bad,
  checkText, checkMessage, cleanRequest, dupKey, refOf, keywordsFor, matches, adminListParams,
  cleanEmail, cleanPhone, cleanWhatsApp, cleanHelpUrl, cleanContact, agencyContact, describeBrowser,
};
