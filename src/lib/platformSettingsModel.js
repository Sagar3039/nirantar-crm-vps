/**
 * Platform Settings: the sections, how they are grouped in the menu, what the search box finds, and the status words of
 * the Overview. Pure (no React, no Firebase): importable from Node tests (tests/platform-settings.test.js).
 */
import { lt } from "./libText.js";

/** Every section of the page. `keywords`: what people type when they look for it (lower case). */
export const SECTIONS = [
  { id: "overview", get label() { return lt("platformSettings.sections.overview", {}, "Overview"); }, group: "platform", summary: "Health of every service at a glance.", keywords: ["status", "health", "dashboard", "summary", "errors", "problems"] },
  { id: "access", get label() { return lt("platformSettings.sections.access", {}, "Sign-ups & Maintenance"); }, group: "platform", summary: "Who can sign up, and maintenance mode.", keywords: ["sign up", "signup", "registration", "register", "maintenance", "downtime", "banner", "closed", "invite"] },
  { id: "defaults", get label() { return lt("platformSettings.sections.defaults", {}, "New Agency Defaults"); }, group: "platform", summary: "Free trial length, founding offer and plan limits.", keywords: ["trial", "free trial", "founding", "offer", "limit", "limits", "plans", "sub-accounts", "subaccounts", "default", "new agency", "quota", "seats"] },
  { id: "legal", get label() { return lt("platformSettings.sections.legal", {}, "Legal Links"); }, group: "platform", summary: "Terms, privacy and refund policy links agencies see.", keywords: ["legal", "terms", "terms of service", "privacy", "privacy policy", "refund", "cancellation", "policy", "links", "razorpay kyc"] },
  { id: "support", get label() { return lt("platformSettings.sections.support", {}, "Customer Support"); }, group: "platform", summary: "How agencies reach your team.", keywords: ["support", "help", "contact", "email", "phone", "whatsapp", "hours", "help centre", "help center"] },
  { id: "email", get label() { return lt("platformSettings.sections.email", {}, "Email (AWS SES)"); }, group: "messaging", summary: "The AWS account every email goes out through.", keywords: ["email", "mail", "aws", "ses", "smtp", "sender", "from address", "dns", "domain", "bounce", "iam", "role", "test email"] },
  { id: "sms", get label() { return lt("platformSettings.sections.sms", {}, "SMS & Calls"); }, group: "messaging", summary: "The platform's Twilio account and sign-in codes.", keywords: ["sms", "text", "twilio", "phone", "calls", "voice", "otp", "verify", "sign-in codes", "dlt"] },
  { id: "whatsapp", label: "WhatsApp", group: "messaging", summary: "WhatsApp Business Platform through the Meta app.", keywords: ["whatsapp", "wa", "embedded signup", "cloud api", "meta"] },
  { id: "system-workflows", get label() { return lt("platformSettings.sections.system_workflows", {}, "System Workflows"); }, group: "messaging", summary: "Automatic emails, notifications, pop-ups and banners when platform events happen.", keywords: ["workflows", "system workflows", "automation", "events", "triggers", "rules", "invitation", "ticket", "notifications", "popup", "pop-up", "highlight"] },
  { id: "broadcasts", get label() { return lt("platformSettings.sections.broadcasts", {}, "Broadcasts"); }, group: "messaging", summary: "Announcements to your users: maintenance notices, offers, new features, newsletters.", keywords: ["broadcast", "announcement", "announce", "newsletter", "offer", "promotion", "feature", "release", "outage", "unsubscribe"] },
  { id: "delivery-log", get label() { return lt("platformSettings.sections.delivery_log", {}, "Delivery Log"); }, group: "messaging", summary: "Every platform message: queued, sent, failed, skipped or read.", keywords: ["delivery", "delivery log", "sent", "failed", "read", "messages", "who got"] },
  { id: "meta", label: "Facebook & Instagram", group: "apps", summary: "The Meta app sub-accounts connect Pages through.", keywords: ["meta", "facebook", "instagram", "messenger", "app id", "app secret", "graph", "webhook", "verify token", "oauth"] },
  { id: "lead-ads", get label() { return lt("platformSettings.sections.lead_ads", {}, "Lead Ads"); }, group: "apps", summary: "Leads from Facebook and Instagram ad forms.", keywords: ["lead ads", "leads", "leadgen", "facebook", "instagram", "forms"] },
  { id: "social", get label() { return lt("platformSettings.sections.social", {}, "Social Planner Apps"); }, group: "apps", summary: "LinkedIn, Google, Threads, Pinterest and TikTok apps.", keywords: ["social", "planner", "linkedin", "google", "youtube", "business profile", "threads", "pinterest", "tiktok", "client id", "client secret", "publishing"] },
  { id: "media", get label() { return lt("platformSettings.sections.media", {}, "Media Storage Apps"); }, group: "apps", summary: "Google Drive and Canva imports in Media Storage.", keywords: ["media", "media storage", "google drive", "drive", "picker", "canva", "canva connect", "api key", "client id", "client secret", "import"] },
  { id: "payments", get label() { return lt("platformSettings.sections.payments", {}, "Payments (Razorpay)"); }, group: "billing", summary: "How agencies pay the platform.", keywords: ["payments", "razorpay", "stripe", "billing", "subscription", "keys", "test mode", "live mode", "webhook", "upi", "card"] },
  { id: "gst", get label() { return lt("platformSettings.sections.gst", {}, "GST Invoices"); }, group: "billing", summary: "The platform's GST registration and GSTR-1 files.", keywords: ["gst", "gstin", "tax", "invoice", "invoices", "gstr", "gstr-1", "sac", "lut", "credit note"] },
  { id: "history", get label() { return lt("platformSettings.sections.history", {}, "Change History"); }, group: "security", summary: "Who changed which setting, and when.", keywords: ["audit", "history", "log", "changes", "who changed", "activity"] },
];

export const GROUPS = [
  { id: "platform", get label() { return lt("platformSettings.groups.platform", {}, "Platform"); } },
  { id: "messaging", get label() { return lt("platformSettings.groups.messaging", {}, "Messaging"); } },
  { id: "apps", get label() { return lt("platformSettings.groups.apps", {}, "Apps"); } },
  { id: "billing", get label() { return lt("platformSettings.groups.billing", {}, "Billing"); } },
  { id: "security", get label() { return lt("platformSettings.groups.security", {}, "Security"); } },
];

export const DEFAULT_SECTION = "overview";
const BY_ID = new Map(SECTIONS.map((s) => [s.id, s]));

/** The section a ?section= value opens: a known id, else the Overview. Old names (?tab=) are understood too. */
const ALIASES = { policies: "access", maintenance: "access", signup: "access", phone: "sms", twilio: "sms", tax: "gst", audit: "history", brand: "legal", terms: "legal", privacy: "legal", trial: "defaults", contact: "support", razorpay: "payments", facebook: "meta", instagram: "meta", "social-planner": "social", leadads: "lead-ads" };
export function sectionFromParam(value) {
  const v = String(value || "").trim().toLowerCase();
  if (BY_ID.has(v)) return v;
  if (ALIASES[v]) return ALIASES[v];
  return DEFAULT_SECTION;
}

export const sectionById = (id) => BY_ID.get(id) || BY_ID.get(DEFAULT_SECTION);

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9@.+-]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * The sections a search finds, best first: label words, then keywords, then the summary. Every word typed must match
 * somewhere. An empty search finds everything, in menu order.
 */
export function searchSections(query, sections = SECTIONS) {
  const q = norm(query);
  if (!q) return sections.slice();
  const words = q.split(" ");
  const scored = [];
  sections.forEach((s, index) => {
    const label = norm(s.label);
    const keys = s.keywords.map(norm);
    const summary = norm(s.summary);
    let score = 0;
    for (const w of words) {
      if (label.split(" ").some((x) => x.startsWith(w))) score += 3;
      else if (keys.some((k) => k === w || k.split(" ").some((x) => x.startsWith(w)) || (w.length > 3 && k.includes(w)))) score += 2;
      else if (summary.includes(w)) score += 1;
      else return; // a word that matches nothing: not this section
    }
    if (label === q || keys.includes(q)) score += 5;
    scored.push({ s, score, index });
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map((x) => x.s);
}

/** Menu groups with the sections they hold, empty groups left out. */
export function groupedSections(sections = SECTIONS) {
  return GROUPS.map((g) => ({ ...g, items: sections.filter((s) => s.group === g.id) })).filter((g) => g.items.length);
}

// ----------------------------------------------------------------------------------------- sign-ups & maintenance --

export const MAINTENANCE_MAX = 500;

/** The Sign-ups & Maintenance form from the stored document (same defaults as the server's normalizeConfig). */
export function accessForm(d = {}) {
  return {
    allowSelfRegistration: d?.allowSelfRegistration !== false,
    maintenanceMode: d?.maintenanceMode === true,
    maintenanceMessage: typeof d?.maintenanceMessage === "string" ? d.maintenanceMessage : "",
  };
}

export const accessToSave = (f) => ({
  allowSelfRegistration: Boolean(f.allowSelfRegistration),
  maintenanceMode: Boolean(f.maintenanceMode),
  maintenanceMessage: String(f.maintenanceMessage || "").trim().slice(0, MAINTENANCE_MAX),
});

// ---------------------------------------------------------------------------------------------------- legal links --

/** Same as the server (functions/src/agency/platform.js cleanLegalUrl / DEFAULT_LEGAL): checked by tests. */
export const LEGAL_URL_MAX = 300;
export const DEFAULT_LEGAL = Object.freeze({ terms_url: "/terms", privacy_url: "/privacy", refund_url: "" });
export const LEGAL_FIELDS = [
  { key: "terms_url", get label() { return lt("platformSettings.legal_fields.terms_url", {}, "Terms of service"); }, get hint() { return lt("platformSettings.legal_fields.terms_url_hint", {}, "Leave empty to use this site's own /terms page."); } },
  { key: "privacy_url", get label() { return lt("platformSettings.legal_fields.privacy_url", {}, "Privacy policy"); }, get hint() { return lt("platformSettings.legal_fields.privacy_url_hint", {}, "Leave empty to use this site's own /privacy page."); } },
  { key: "refund_url", get label() { return lt("platformSettings.legal_fields.refund_url", {}, "Refund & cancellation policy"); }, get hint() { return lt("platformSettings.legal_fields.refund_url_hint", {}, "Razorpay asks for one before it approves live payments. Hidden while empty."); } },
];

/** An https:// link (no user:password) or a path on this site ("/terms"); "" for anything else. */
export function cleanLegalUrl(v) {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  if (!s || s.length > LEGAL_URL_MAX) return "";
  if (/^\/(?!\/)[A-Za-z0-9\-._~/%#?=&]*$/.test(s)) return s;
  if (!/^https:\/\/[^\s"'<>\\]+$/i.test(s)) return "";
  try {
    const u = new URL(s);
    return u.username || u.password ? "" : s;
  } catch {
    return "";
  }
}

/** The links as shown: each saved link, else the site's own page (the server's normalizeLegal). */
export function normalizeLegal(raw) {
  const l = raw && typeof raw === "object" ? raw : {};
  return Object.fromEntries(LEGAL_FIELDS.map(({ key }) => [key, cleanLegalUrl(l[key]) || DEFAULT_LEGAL[key]]));
}

/** The form: what is stored, as typed ("" = the default). */
export const legalForm = (stored) => Object.fromEntries(LEGAL_FIELDS.map(({ key }) => [key, typeof stored?.[key] === "string" ? stored[key] : ""]));
export function legalErrors(form) {
  const out = {};
  for (const { key } of LEGAL_FIELDS) {
    const v = String(form?.[key] ?? "").trim();
    if (v && !cleanLegalUrl(v)) out[key] = v.length > LEGAL_URL_MAX ? `Use at most ${LEGAL_URL_MAX} characters.` : "Enter a link that starts with https://, or a page of this site like /terms.";
  }
  return out;
}
export const legalToSave = (form) => Object.fromEntries(LEGAL_FIELDS.map(({ key }) => [key, cleanLegalUrl(form?.[key])]));

/** [{ key, label, href, external }] for the links people see (empty refund link left out). */
export function legalLinks(legal) {
  const l = normalizeLegal(legal);
  const names = { terms_url: "Terms", privacy_url: "Privacy", refund_url: "Refunds & cancellations" };
  return LEGAL_FIELDS.filter(({ key }) => l[key]).map(({ key }) => ({ key, label: names[key], href: l[key], external: /^https:/i.test(l[key]) }));
}

// ------------------------------------------------------------------------------------------- new agency defaults --

export const TRIAL_LIMITS = { min_days: 1, max_days: 60, max_seats: 100000, default_days: 14, founding_days: 365 };

/** { trial_days?, founding_seats? } messages; the server checks the same again (billing core.trialDaysOf / foundingSeatsProblem). */
export function trialErrors(form, { claimed = 0, limits = TRIAL_LIMITS } = {}) {
  const out = {};
  const days = Number(form?.trial_days);
  if (String(form?.trial_days ?? "").trim() === "" || !Number.isInteger(days) || days < limits.min_days || days > limits.max_days) {
    out.trial_days = `Enter a whole number of days from ${limits.min_days} to ${limits.max_days}.`;
  }
  const seats = Number(form?.founding_seats);
  if (String(form?.founding_seats ?? "").trim() === "" || !Number.isInteger(seats) || seats < 0 || seats > limits.max_seats) {
    out.founding_seats = `Enter a whole number of places from 0 to ${limits.max_seats}.`;
  } else if (seats < claimed) {
    out.founding_seats = `${claimed} places are already taken, so there must be at least ${claimed}.`;
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ change history --

/** The Show filter of Change History (the platform's audit log, auditLogs callable). */
export const HISTORY_FILTERS = [
  { id: "settings", get label() { return lt("platformSettings.history_filters.settings", {}, "Platform settings changes"); }, filters: { action: "platform.settings_updated" } },
  { id: "social", get label() { return lt("platformSettings.history_filters.social", {}, "Social Planner apps"); }, filters: { action: "platform.social_app_saved" } },
  { id: "media", get label() { return lt("platformSettings.history_filters.media", {}, "Media Storage apps"); }, filters: { action: "platform.media_app_saved" } },
  { id: "all", get label() { return lt("platformSettings.history_filters.all", {}, "Everything your team did"); }, filters: {} },
];
export const historyFilter = (id) => (HISTORY_FILTERS.find((f) => f.id === id) || HISTORY_FILTERS[0]).filters;

/** What a logged document is, in words ("SystemSettings/platform_config" -> "the platform settings"). */
const DOC_NAMES = {
  platform_config: "the platform settings", email: "the email settings (AWS SES)", meta: "the Meta app", whatsapp: "the WhatsApp settings",
  lead_ads: "the Lead Ads setting", leadAds: "the Lead Ads setting", social: "a Social Planner app", media: "the Media Storage apps", tax_profile: "the GST settings", trial_policy: "the new agency defaults", suggestions_board: "the suggestions board",
};

/** One line of the list: { what: "changed the Meta app", fields: "App ID · App Secret" }. */
export function historyLine(e = {}) {
  const name = DOC_NAMES[e.document_id] || DOC_NAMES[e.target_type] || null;
  const labels = (Array.isArray(e.changes) ? e.changes : []).map((c) => c.label || c.field).filter(Boolean);
  const unique = [...new Set(labels)];
  const fields = unique.length ? `${unique.slice(0, 6).join(" · ")}${unique.length > 6 ? ` and ${unique.length - 6} more` : ""}` : "";
  if (e.action === "platform.settings_updated" && name) return { what: `changed ${name}`, fields: fields || stripPrefix(e.summary) };
  const label = String(e.action_label || "made a change").toLowerCase();
  return { what: e.summary ? lowerFirst(stripPrefix(e.summary)) : label, fields };
}
const stripPrefix = (s) => String(s || "").replace(/^Platform settings:\s*/i, "");
const lowerFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);

// ------------------------------------------------------------------------------------------------------ status --

/**
 * The Overview: one card per service from the platformHealth answer (functions/src/agency/health.js) and the billing
 * catalog. card: { id, label, section, tone, status, detail }. tone: green = working, amber = works with a limit (test
 * mode, sandbox, partly set up), red = broken, neutral = not set up or not known. Never throws on a missing part.
 */
const UNKNOWN = { tone: "neutral", status: "Couldn't check", detail: "Try again in a moment." };
const failed = (part) => !part || typeof part !== "object" || Boolean(part.error);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function relativeTime(isoValue, now = Date.now()) {
  const t = Date.parse(isoValue || "");
  if (Number.isNaN(t)) return "";
  const mins = Math.round((now - t) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${plural(hours, "hour")} ago`;
  return `${plural(Math.round(hours / 24), "day")} ago`;
}

function emailCard(e) {
  if (failed(e)) return UNKNOWN;
  if (!e.provider) return { tone: "red", status: "Not set up", detail: "Sign-in codes, resets and notifications can't be sent." };
  if (e.provider === "sendgrid") return { tone: "amber", status: "Old provider", detail: "Still on SendGrid. Set up AWS SES to replace it." };
  if (!e.configured) return { tone: "amber", status: "Needs a from address", detail: "Save a from address on your own domain." };
  if (e.sending_enabled === false) return { tone: "red", status: "Sending paused", detail: "AWS paused sending on this account. Open the AWS console." };
  if (e.sandbox === true) return { tone: "amber", status: "Test mode", detail: "AWS sandbox: only verified addresses receive mail." };
  if (e.sandbox === false) return { tone: "green", status: "Sending", detail: `AWS SES${e.from_domain ? ` from ${e.from_domain}` : ""}${e.events_on ? ", delivery tracked" : ""}.` };
  return { tone: "green", status: "Set up", detail: "AWS SES. Open it to check the account." };
}

function smsCard(s) {
  if (failed(s)) return UNKNOWN;
  if (s.inbound_error === "keys_refused") return { tone: "red", status: "Keys refused", detail: "Twilio refused saved keys: texts and calls stopped for an account." };
  if (!s.platform_default) return { tone: "neutral", status: "Not set up", detail: "Sign-in codes by text are off until the platform's Twilio account is saved." };
  if (s.inbound_error === "unreachable") return { tone: "amber", status: "Twilio unreachable", detail: "The last check of incoming texts couldn't reach Twilio." };
  if (!s.verify) return { tone: "amber", status: "No Verify service", detail: "Save the Twilio account again to create one for sign-in codes." };
  return { tone: "green", status: "Connected", detail: `Sign-in codes on${s.default_number ? ", default number set" : ""}${s.voice ? ", calls on" : ""}.` };
}

function paymentsCard(catalog, facts) {
  const p = catalog?.provider;
  if (!p) {
    if (failed(facts)) return UNKNOWN;
    if (facts.provider === "mock") return { tone: "amber", status: "Demo mode", detail: "No payment provider: only test cards work." };
    return { tone: facts.key_mode === "live" ? "green" : "amber", status: facts.key_mode === "live" ? "Live" : "Test mode", detail: `${facts.provider === "razorpay" ? "Razorpay" : "Stripe"} keys ${facts.key_mode === "live" ? "live" : "in test mode"}.` };
  }
  const name = p.name === "razorpay" ? "Razorpay" : p.name === "stripe" ? "Stripe (legacy)" : "Demo";
  if (p.mode === "unavailable" || p.configured === false) return { tone: "red", status: "Not working", detail: p.warning || `${name} isn't fully configured, so payments are refused.` };
  if (p.mode === "mock") return { tone: "amber", status: "Demo mode", detail: "No payment provider: only test cards work." };
  if (p.mode === "test") return { tone: "amber", status: "Test mode", detail: `${name} test keys: no real money moves.` };
  return { tone: "green", status: "Live", detail: `${name}, ${String(catalog.currency || "").toUpperCase() || "INR"}.` };
}

function webhooksCard(w, now) {
  if (failed(w)) return UNKNOWN;
  if (w.failed > 0) return { tone: "red", status: `${w.failed} failed`, detail: w.last_failure ? `Last: ${w.last_failure.type}${w.last_failure.error ? ` (${w.last_failure.error})` : ""}${w.last_failure.at ? `, ${relativeTime(w.last_failure.at, now)}` : ""}.` : "Some payment events could not be processed." };
  if (!w.scanned) return { tone: "neutral", status: "None yet", detail: "No payment events have been received." };
  return { tone: "green", status: "Working", detail: `Last event ${relativeTime(w.last_received_at, now) || "received"}; the last ${w.scanned} all processed.` };
}

function socialCard(a) {
  if (failed(a)) return UNKNOWN;
  const s = a.social || {};
  const names = [["meta_publishing", "Facebook & Instagram"], ["linkedin", "LinkedIn"], ["google", "Google"], ["threads", "Threads"], ["pinterest", "Pinterest"], ["tiktok", "TikTok"]];
  const on = names.filter(([k]) => s[k]).map(([, n]) => n);
  if (!on.length) return { tone: "neutral", status: "Not set up", detail: "Only Bluesky can be connected (it needs no app)." };
  return { tone: "green", status: `${on.length} of ${names.length} apps`, detail: on.join(", ") };
}

/** [{ id, label, section, tone, status, detail }] in the order the Overview shows them. */
export function overviewCards({ health = null, catalog = null, now = Date.now() } = {}) {
  const h = health || {};
  const apps = h.apps || {};
  const appsFailed = failed(h.apps);
  const cfg = h.config;
  const plans = Array.isArray(catalog?.plans) ? catalog.plans : [];
  const unlimitedStorage = plans.length > 0 && plans.every((p) => Number(p?.limits?.media_storage_gb) < 0);
  const trial = h.trial && !h.trial.error ? h.trial : null;
  const cards = [
    { id: "access", get label() { return lt("platformSettings.overview_cards.access", {}, "Platform access"); }, section: "access", ...(failed(cfg) ? UNKNOWN : cfg.maintenance ? { tone: "amber", status: "Maintenance on", detail: "Everyone but platform admins is locked out." } : { tone: "green", status: "Open", detail: cfg.signups_open ? "New agencies can sign up." : "Sign-ups closed: invited people only." }) },
    { id: "email", get label() { return lt("platformSettings.overview_cards.email", {}, "Email"); }, section: "email", ...emailCard(h.email) },
    { id: "sms", get label() { return lt("platformSettings.overview_cards.sms", {}, "SMS & sign-in codes"); }, section: "sms", ...smsCard(h.sms) },
    { id: "payments", get label() { return lt("platformSettings.overview_cards.payments", {}, "Payments"); }, section: "payments", ...paymentsCard(catalog, h.payments) },
    { id: "webhooks", get label() { return lt("platformSettings.overview_cards.webhooks", {}, "Payment webhooks"); }, section: "payments", ...webhooksCard(h.webhooks, now) },
    { id: "meta", label: "Facebook & Instagram", section: "meta", ...(appsFailed ? UNKNOWN : apps.meta?.configured ? { tone: "green", status: "Set up", detail: apps.meta.lead_ads ? "Messenger, Instagram and Lead Ads." : "Messenger and Instagram." } : { tone: "neutral", status: "Not set up", detail: "Sub-accounts can't connect Pages yet." }) },
    { id: "whatsapp", label: "WhatsApp", section: "whatsapp", ...(appsFailed ? UNKNOWN : apps.whatsapp?.embedded_signup && apps.meta?.configured ? { tone: "green", status: "Embedded Signup", detail: "Sub-accounts connect their own number in a few clicks." } : apps.meta?.configured ? { tone: "amber", status: "Manual only", detail: "Add an Embedded Signup configuration ID for the easy way." } : { tone: "neutral", status: "Needs the Meta app", detail: "Set up Facebook & Instagram first." }) },
    { id: "social", get label() { return lt("platformSettings.overview_cards.social", {}, "Social Planner"); }, section: "social", ...socialCard(h.apps) },
    { id: "gst", get label() { return lt("platformSettings.overview_cards.gst", {}, "GST invoices"); }, section: "gst", ...(failed(h.gst) ? UNKNOWN : h.gst.enabled ? { tone: "green", status: "On", detail: h.gst.registration === "regular" ? "Tax invoices with GST." : "Bills of supply, no GST." } : { tone: "neutral", status: "Off", detail: "Agency invoices carry no GST." }) },
    { id: "defaults", get label() { return lt("platformSettings.overview_cards.defaults", {}, "New agencies"); }, section: "defaults", tone: "neutral", status: catalog?.trial_days ? `${catalog.trial_days}-day trial` : trial?.trial_days ? `${trial.trial_days}-day trial` : "Default trial", detail: trial?.founding_enabled && trial.founding_left > 0 ? `Founding offer open: ${plural(trial.founding_left, "place")} left.` : "Founding-member offer closed or full." },
    { id: "ai", get label() { return lt("platformSettings.overview_cards.ai", {}, "AI (Anthropic)"); }, section: null, ...(h.ai ? (h.ai.anthropic ? { tone: "green", status: "Key found", detail: "AI agents, AI workflow steps and caption ideas work." } : { tone: "amber", status: "No key", detail: "Set ANTHROPIC_API_KEY for the functions to turn AI on." }) : UNKNOWN) },
    { id: "storage", get label() { return lt("platformSettings.overview_cards.storage", {}, "Media storage"); }, section: null, ...(plans.length ? { tone: "neutral", status: unlimitedStorage ? "Unlimited" : "Limited by plan", detail: unlimitedStorage ? "No storage limit on any plan; files up to 500 MB each." : "Each plan sets its own storage limit." } : UNKNOWN) },
  ];
  return cards;
}

/** What needs attention, worst first: [{ tone, text, section }]. */
export function overviewProblems({ health = null, cards = [] } = {}) {
  const out = cards.filter((c) => c.tone === "red" || (c.tone === "amber" && c.id !== "defaults"))
    .map((c) => ({ tone: c.tone, text: `${c.label}: ${c.status}. ${c.detail}`, section: c.section, id: c.id }));
  const r = health?.reconciliation;
  if (r && !r.error && r.findings > 0) {
    out.push({ tone: r.high > 0 ? "red" : "amber", text: `Billing check of ${r.date}: ${plural(r.findings, "difference")} between Razorpay and the CRM${r.high ? `, ${r.high} serious` : ""}. The report was emailed to platform admins.`, section: "payments", id: "reconciliation" });
  }
  if (r && !r.error && r.complete === false) out.push({ tone: "amber", text: `The billing check of ${r.date} did not finish.`, section: "payments", id: "reconciliation-incomplete" });
  return out.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === "red" ? -1 : 1));
}
