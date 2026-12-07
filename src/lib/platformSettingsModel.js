/**
 * Platform Settings: the sections, how they are grouped in the menu, what the search box finds, and the status words of
 * the Overview. Pure (no React, no Firebase): importable from Node tests (tests/platform-settings.test.js).
 */

/**
 * Labels: ids, groups, keywords and every value that is saved, compared or sent stay English. Every text shown goes through
 * `t` (settings:platformModel.*): screens pass their `t` from useTranslation("settings"); without one (node tests, screens
 * not translated yet) the English default is used.
 */

/** English fallback when no translator is passed: the defaultValue (plural-aware) with its {{values}} filled in. */
const english = (key, o = {}) => {
  const text = (o.count !== undefined && o[`defaultValue_${o.count === 1 ? "one" : "other"}`]) || o.defaultValue || key;
  return String(text).replace(/\{\{(\w+)\}\}/g, (_, k) => (o[k] ?? ""));
};

/** Search words people type for each section (lower case, English: matched, not shown). */
const SECTION_KEYWORDS = {
  "overview": ["status", "health", "dashboard", "summary", "errors", "problems"],
  "access": ["sign up", "signup", "registration", "register", "maintenance", "downtime", "banner", "closed", "invite"],
  "defaults": ["trial", "free trial", "founding", "offer", "limit", "limits", "plans", "sub-accounts", "subaccounts", "default", "new agency", "quota", "seats"],
  "legal": ["legal", "terms", "terms of service", "privacy", "privacy policy", "refund", "cancellation", "policy", "links", "razorpay kyc"],
  "support": ["support", "help", "contact", "email", "phone", "whatsapp", "hours", "help centre", "help center"],
  "email": ["email", "mail", "aws", "ses", "smtp", "sender", "from address", "dns", "domain", "bounce", "iam", "role", "test email"],
  "sms": ["sms", "text", "twilio", "phone", "calls", "voice", "otp", "verify", "sign-in codes", "dlt"],
  "whatsapp": ["whatsapp", "wa", "embedded signup", "cloud api", "meta"],
  "system-workflows": ["workflows", "system workflows", "automation", "events", "triggers", "rules", "invitation", "ticket", "notifications", "popup", "pop-up", "highlight"],
  "broadcasts": ["broadcast", "announcement", "announce", "newsletter", "offer", "promotion", "feature", "release", "outage", "unsubscribe"],
  "delivery-log": ["delivery", "delivery log", "sent", "failed", "read", "messages", "who got"],
  "meta": ["meta", "facebook", "instagram", "messenger", "app id", "app secret", "graph", "webhook", "verify token", "oauth"],
  "lead-ads": ["lead ads", "leads", "leadgen", "facebook", "instagram", "forms"],
  "social": ["social", "planner", "linkedin", "google", "youtube", "business profile", "threads", "pinterest", "tiktok", "client id", "client secret", "publishing"],
  "media": ["media", "media storage", "google drive", "drive", "picker", "canva", "canva connect", "api key", "client id", "client secret", "import"],
  "payments": ["payments", "razorpay", "stripe", "billing", "subscription", "keys", "test mode", "live mode", "webhook", "upi", "card"],
  "gst": ["gst", "gstin", "tax", "invoice", "invoices", "gstr", "gstr-1", "sac", "lut", "credit note"],
  "history": ["audit", "history", "log", "changes", "who changed", "activity"],
};
const SECTION_GROUP = {
  "overview": "platform",
  "access": "platform",
  "defaults": "platform",
  "legal": "platform",
  "support": "platform",
  "email": "messaging",
  "sms": "messaging",
  "whatsapp": "messaging",
  "system-workflows": "messaging",
  "broadcasts": "messaging",
  "delivery-log": "messaging",
  "meta": "apps",
  "lead-ads": "apps",
  "social": "apps",
  "media": "apps",
  "payments": "billing",
  "gst": "billing",
  "history": "security",
};

/** Every section of the page, labelled in the person's language (`t` from useTranslation("settings")). */
export function sectionsList(t = english) {
  const text = {
    "overview": [t("platformModel.sections.overview.label", { defaultValue: "Overview" }), t("platformModel.sections.overview.summary", { defaultValue: "Health of every service at a glance." })],
    "access": [t("platformModel.sections.access.label", { defaultValue: "Sign-ups & Maintenance" }), t("platformModel.sections.access.summary", { defaultValue: "Who can sign up, and maintenance mode." })],
    "defaults": [t("platformModel.sections.defaults.label", { defaultValue: "New Agency Defaults" }), t("platformModel.sections.defaults.summary", { defaultValue: "Free trial length, founding offer and plan limits." })],
    "legal": [t("platformModel.sections.legal.label", { defaultValue: "Legal Links" }), t("platformModel.sections.legal.summary", { defaultValue: "Terms, privacy and refund policy links agencies see." })],
    "support": [t("platformModel.sections.support.label", { defaultValue: "Customer Support" }), t("platformModel.sections.support.summary", { defaultValue: "How agencies reach your team." })],
    "email": [t("platformModel.sections.email.label", { defaultValue: "Email (AWS SES)" }), t("platformModel.sections.email.summary", { defaultValue: "The AWS account every email goes out through." })],
    "sms": [t("platformModel.sections.sms.label", { defaultValue: "SMS & Calls" }), t("platformModel.sections.sms.summary", { defaultValue: "The platform's Twilio account and sign-in codes." })],
    "whatsapp": [t("platformModel.sections.whatsapp.label", { defaultValue: "WhatsApp" }), t("platformModel.sections.whatsapp.summary", { defaultValue: "WhatsApp Business Platform through the Meta app." })],
    "system-workflows": [t("platformModel.sections.system-workflows.label", { defaultValue: "System Workflows" }), t("platformModel.sections.system-workflows.summary", { defaultValue: "Automatic emails, notifications, pop-ups and banners when platform events happen." })],
    "broadcasts": [t("platformModel.sections.broadcasts.label", { defaultValue: "Broadcasts" }), t("platformModel.sections.broadcasts.summary", { defaultValue: "Announcements to your users: maintenance notices, offers, new features, newsletters." })],
    "delivery-log": [t("platformModel.sections.delivery-log.label", { defaultValue: "Delivery Log" }), t("platformModel.sections.delivery-log.summary", { defaultValue: "Every platform message: queued, sent, failed, skipped or read." })],
    "meta": [t("platformModel.sections.meta.label", { defaultValue: "Facebook & Instagram" }), t("platformModel.sections.meta.summary", { defaultValue: "The Meta app sub-accounts connect Pages through." })],
    "lead-ads": [t("platformModel.sections.lead-ads.label", { defaultValue: "Lead Ads" }), t("platformModel.sections.lead-ads.summary", { defaultValue: "Leads from Facebook and Instagram ad forms." })],
    "social": [t("platformModel.sections.social.label", { defaultValue: "Social Planner Apps" }), t("platformModel.sections.social.summary", { defaultValue: "LinkedIn, Google, Threads, Pinterest and TikTok apps." })],
    "media": [t("platformModel.sections.media.label", { defaultValue: "Media Storage Apps" }), t("platformModel.sections.media.summary", { defaultValue: "Google Drive and Canva imports in Media Storage." })],
    "payments": [t("platformModel.sections.payments.label", { defaultValue: "Payments (Razorpay)" }), t("platformModel.sections.payments.summary", { defaultValue: "How agencies pay the platform." })],
    "gst": [t("platformModel.sections.gst.label", { defaultValue: "GST Invoices" }), t("platformModel.sections.gst.summary", { defaultValue: "The platform's GST registration and GSTR-1 files." })],
    "history": [t("platformModel.sections.history.label", { defaultValue: "Change History" }), t("platformModel.sections.history.summary", { defaultValue: "Who changed which setting, and when." })],
  };
  return Object.keys(SECTION_KEYWORDS).map((id) => ({ id, label: text[id][0], group: SECTION_GROUP[id], summary: text[id][1], keywords: SECTION_KEYWORDS[id] }));
}
/** The sections with English labels (search, tests and screens that do not pass `t`). */
export const SECTIONS = sectionsList();

/** Menu groups, labelled in the person's language. */
export const groupsList = (t = english) => [
  { id: "platform", label: t("platformModel.groups.platform", { defaultValue: "Platform" }) },
  { id: "messaging", label: t("platformModel.groups.messaging", { defaultValue: "Messaging" }) },
  { id: "apps", label: t("platformModel.groups.apps", { defaultValue: "Apps" }) },
  { id: "billing", label: t("platformModel.groups.billing", { defaultValue: "Billing" }) },
  { id: "security", label: t("platformModel.groups.security", { defaultValue: "Security" }) },
];
export const GROUPS = groupsList();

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
export function groupedSections(sections = SECTIONS, groups = GROUPS) {
  return groups.map((g) => ({ ...g, items: sections.filter((s) => s.group === g.id) })).filter((g) => g.items.length);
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
/** The legal link fields, labelled in the person's language. `key` is the stored field. */
export const legalFieldsList = (t = english) => [
  { key: "terms_url", label: t("platformModel.legal.terms_label", { defaultValue: "Terms of service" }), hint: t("platformModel.legal.terms_hint", { defaultValue: "Leave empty to use this site's own /terms page." }) },
  { key: "privacy_url", label: t("platformModel.legal.privacy_label", { defaultValue: "Privacy policy" }), hint: t("platformModel.legal.privacy_hint", { defaultValue: "Leave empty to use this site's own /privacy page." }) },
  { key: "refund_url", label: t("platformModel.legal.refund_label", { defaultValue: "Refund & cancellation policy" }), hint: t("platformModel.legal.refund_hint", { defaultValue: "Razorpay asks for one before it approves live payments. Hidden while empty." }) },
];
export const LEGAL_FIELDS = legalFieldsList();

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
export function legalErrors(form, t = english) {
  const out = {};
  for (const { key } of LEGAL_FIELDS) {
    const v = String(form?.[key] ?? "").trim();
    if (v && !cleanLegalUrl(v)) {
      out[key] = v.length > LEGAL_URL_MAX
        ? t("platformModel.legal.too_long", { max: LEGAL_URL_MAX, defaultValue: "Use at most {{max}} characters." })
        : t("platformModel.legal.invalid", { defaultValue: "Enter a link that starts with https://, or a page of this site like /terms." });
    }
  }
  return out;
}
export const legalToSave = (form) => Object.fromEntries(LEGAL_FIELDS.map(({ key }) => [key, cleanLegalUrl(form?.[key])]));

/** [{ key, label, href, external }] for the links people see (empty refund link left out). */
export function legalLinks(legal, t = english) {
  const l = normalizeLegal(legal);
  const names = {
    terms_url: t("platformModel.legal.terms_link", { defaultValue: "Terms" }),
    privacy_url: t("platformModel.legal.privacy_link", { defaultValue: "Privacy" }),
    refund_url: t("platformModel.legal.refund_link", { defaultValue: "Refunds & cancellations" }),
  };
  return LEGAL_FIELDS.filter(({ key }) => l[key]).map(({ key }) => ({ key, label: names[key], href: l[key], external: /^https:/i.test(l[key]) }));
}

// ------------------------------------------------------------------------------------------- new agency defaults --

export const TRIAL_LIMITS = { min_days: 1, max_days: 60, max_seats: 100000, default_days: 14, founding_days: 365 };

/** { trial_days?, founding_seats? } messages; the server checks the same again (billing core.trialDaysOf / foundingSeatsProblem). */
export function trialErrors(form, { claimed = 0, limits = TRIAL_LIMITS, t = english } = {}) {
  const out = {};
  const days = Number(form?.trial_days);
  if (String(form?.trial_days ?? "").trim() === "" || !Number.isInteger(days) || days < limits.min_days || days > limits.max_days) {
    out.trial_days = t("platformModel.trial.days_invalid", { min: limits.min_days, max: limits.max_days, defaultValue: "Enter a whole number of days from {{min}} to {{max}}." });
  }
  const seats = Number(form?.founding_seats);
  if (String(form?.founding_seats ?? "").trim() === "" || !Number.isInteger(seats) || seats < 0 || seats > limits.max_seats) {
    out.founding_seats = t("platformModel.trial.seats_invalid", { max: limits.max_seats, defaultValue: "Enter a whole number of places from 0 to {{max}}." });
  } else if (seats < claimed) {
    out.founding_seats = t("platformModel.trial.seats_taken", { count: claimed, defaultValue_one: "{{count}} place is already taken, so there must be at least {{count}}.", defaultValue_other: "{{count}} places are already taken, so there must be at least {{count}}." });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ change history --

/** The Show filter of Change History (the platform's audit log, auditLogs callable). */
export const historyFiltersList = (t = english) => [
  { id: "settings", label: t("platformModel.history.filter_settings", { defaultValue: "Platform settings changes" }), filters: { action: "platform.settings_updated" } },
  { id: "social", label: t("platformModel.history.filter_social", { defaultValue: "Social Planner apps" }), filters: { action: "platform.social_app_saved" } },
  { id: "media", label: t("platformModel.history.filter_media", { defaultValue: "Media Storage apps" }), filters: { action: "platform.media_app_saved" } },
  { id: "all", label: t("platformModel.history.filter_all", { defaultValue: "Everything your team did" }), filters: {} },
];
export const HISTORY_FILTERS = historyFiltersList();
export const historyFilter = (id) => (HISTORY_FILTERS.find((f) => f.id === id) || HISTORY_FILTERS[0]).filters;

/** What a logged document is, in words ("SystemSettings/platform_config" -> "the platform settings"). */
const DOC_NAMES = (t) => ({
  platform_config: t("platformModel.history.docs.platform_config", { defaultValue: "the platform settings" }),
  email: t("platformModel.history.docs.email", { defaultValue: "the email settings (AWS SES)" }),
  meta: t("platformModel.history.docs.meta", { defaultValue: "the Meta app" }),
  whatsapp: t("platformModel.history.docs.whatsapp", { defaultValue: "the WhatsApp settings" }),
  lead_ads: t("platformModel.history.docs.lead_ads", { defaultValue: "the Lead Ads setting" }),
  leadAds: t("platformModel.history.docs.lead_ads", { defaultValue: "the Lead Ads setting" }),
  social: t("platformModel.history.docs.social", { defaultValue: "a Social Planner app" }),
  media: t("platformModel.history.docs.media", { defaultValue: "the Media Storage apps" }),
  tax_profile: t("platformModel.history.docs.tax_profile", { defaultValue: "the GST settings" }),
  trial_policy: t("platformModel.history.docs.trial_policy", { defaultValue: "the new agency defaults" }),
  suggestions_board: t("platformModel.history.docs.suggestions_board", { defaultValue: "the suggestions board" }),
});

/** One line of the list: { what: "changed the Meta app", fields: "App ID · App Secret" }. */
export function historyLine(e = {}, t = english) {
  const docs = DOC_NAMES(t);
  const name = docs[e.document_id] || docs[e.target_type] || null;
  const labels = (Array.isArray(e.changes) ? e.changes : []).map((c) => c.label || c.field).filter(Boolean);
  const unique = [...new Set(labels)];
  const list = unique.slice(0, 6).join(" · ");
  const fields = !unique.length ? "" : unique.length > 6
    ? t("platformModel.history.and_more", { list, n: unique.length - 6, defaultValue: "{{list}} and {{n}} more" })
    : list;
  if (e.action === "platform.settings_updated" && name) return { what: t("platformModel.history.changed", { name, defaultValue: "changed {{name}}" }), fields: fields || stripPrefix(e.summary) };
  const label = String(e.action_label || t("platformModel.history.made_change", { defaultValue: "made a change" })).toLowerCase();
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
const S = "platformModel.status.";
const unknown = (t) => ({ tone: "neutral", status: t(`${S}unknown`, { defaultValue: "Couldn't check" }), detail: t(`${S}unknown_detail`, { defaultValue: "Try again in a moment." }) });
const failed = (part) => !part || typeof part !== "object" || Boolean(part.error);

export function relativeTime(isoValue, now = Date.now(), t = english) {
  const at = Date.parse(isoValue || "");
  if (Number.isNaN(at)) return "";
  const mins = Math.round((now - at) / 60000);
  if (mins < 1) return t("platformModel.time.just_now", { defaultValue: "just now" });
  if (mins < 60) return t("platformModel.time.minutes_ago", { count: mins, defaultValue_one: "{{count}} min ago", defaultValue_other: "{{count}} min ago" });
  const hours = Math.round(mins / 60);
  if (hours < 24) return t("platformModel.time.hours_ago", { count: hours, defaultValue_one: "{{count}} hour ago", defaultValue_other: "{{count}} hours ago" });
  return t("platformModel.time.days_ago", { count: Math.round(hours / 24), defaultValue_one: "{{count}} day ago", defaultValue_other: "{{count}} days ago" });
}

function emailCard(e, t) {
  if (failed(e)) return unknown(t);
  if (!e.provider) return { tone: "red", status: t(`${S}not_set_up`, { defaultValue: "Not set up" }), detail: t(`${S}email.none`, { defaultValue: "Sign-in codes, resets and notifications can't be sent." }) };
  if (e.provider === "sendgrid") return { tone: "amber", status: t(`${S}email.old_provider`, { defaultValue: "Old provider" }), detail: t(`${S}email.old_provider_detail`, { defaultValue: "Still on SendGrid. Set up AWS SES to replace it." }) };
  if (!e.configured) return { tone: "amber", status: t(`${S}email.needs_from`, { defaultValue: "Needs a from address" }), detail: t(`${S}email.needs_from_detail`, { defaultValue: "Save a from address on your own domain." }) };
  if (e.sending_enabled === false) return { tone: "red", status: t(`${S}email.paused`, { defaultValue: "Sending paused" }), detail: t(`${S}email.paused_detail`, { defaultValue: "AWS paused sending on this account. Open the AWS console." }) };
  if (e.sandbox === true) return { tone: "amber", status: t(`${S}test_mode`, { defaultValue: "Test mode" }), detail: t(`${S}email.sandbox_detail`, { defaultValue: "AWS sandbox: only verified addresses receive mail." }) };
  if (e.sandbox === false) {
    const detail = e.from_domain
      ? (e.events_on
        ? t(`${S}email.sending_from_tracked`, { domain: e.from_domain, defaultValue: "AWS SES from {{domain}}, delivery tracked." })
        : t(`${S}email.sending_from`, { domain: e.from_domain, defaultValue: "AWS SES from {{domain}}." }))
      : (e.events_on
        ? t(`${S}email.sending_tracked`, { defaultValue: "AWS SES, delivery tracked." })
        : t(`${S}email.sending_plain`, { defaultValue: "AWS SES." }));
    return { tone: "green", status: t(`${S}email.sending`, { defaultValue: "Sending" }), detail };
  }
  return { tone: "green", status: t(`${S}set_up`, { defaultValue: "Set up" }), detail: t(`${S}email.set_up_detail`, { defaultValue: "AWS SES. Open it to check the account." }) };
}

function smsCard(s, t) {
  if (failed(s)) return unknown(t);
  if (s.inbound_error === "keys_refused") return { tone: "red", status: t(`${S}sms.keys_refused`, { defaultValue: "Keys refused" }), detail: t(`${S}sms.keys_refused_detail`, { defaultValue: "Twilio refused saved keys: texts and calls stopped for an account." }) };
  if (!s.platform_default) return { tone: "neutral", status: t(`${S}not_set_up`, { defaultValue: "Not set up" }), detail: t(`${S}sms.none`, { defaultValue: "Sign-in codes by text are off until the platform's Twilio account is saved." }) };
  if (s.inbound_error === "unreachable") return { tone: "amber", status: t(`${S}sms.unreachable`, { defaultValue: "Twilio unreachable" }), detail: t(`${S}sms.unreachable_detail`, { defaultValue: "The last check of incoming texts couldn't reach Twilio." }) };
  if (!s.verify) return { tone: "amber", status: t(`${S}sms.no_verify`, { defaultValue: "No Verify service" }), detail: t(`${S}sms.no_verify_detail`, { defaultValue: "Save the Twilio account again to create one for sign-in codes." }) };
  const detail = s.default_number
    ? (s.voice
      ? t(`${S}sms.on_number_calls`, { defaultValue: "Sign-in codes on, default number set, calls on." })
      : t(`${S}sms.on_number`, { defaultValue: "Sign-in codes on, default number set." }))
    : (s.voice
      ? t(`${S}sms.on_calls`, { defaultValue: "Sign-in codes on, calls on." })
      : t(`${S}sms.on`, { defaultValue: "Sign-in codes on." }));
  return { tone: "green", status: t(`${S}connected`, { defaultValue: "Connected" }), detail };
}

function paymentsCard(catalog, facts, t) {
  const p = catalog?.provider;
  const demo = { tone: "amber", status: t(`${S}payments.demo`, { defaultValue: "Demo mode" }), detail: t(`${S}payments.demo_detail`, { defaultValue: "No payment provider: only test cards work." }) };
  if (!p) {
    if (failed(facts)) return unknown(t);
    if (facts.provider === "mock") return demo;
    const provider = facts.provider === "razorpay" ? "Razorpay" : "Stripe";
    const live = facts.key_mode === "live";
    return {
      tone: live ? "green" : "amber",
      status: live ? t(`${S}payments.live`, { defaultValue: "Live" }) : t(`${S}test_mode`, { defaultValue: "Test mode" }),
      detail: live
        ? t(`${S}payments.keys_live`, { name: provider, defaultValue: "{{name}} keys live." })
        : t(`${S}payments.keys_test`, { name: provider, defaultValue: "{{name}} keys in test mode." }),
    };
  }
  const name = p.name === "razorpay" ? "Razorpay" : p.name === "stripe" ? t(`${S}payments.stripe_legacy`, { defaultValue: "Stripe (legacy)" }) : t(`${S}payments.demo_name`, { defaultValue: "Demo" });
  if (p.mode === "unavailable" || p.configured === false) return { tone: "red", status: t(`${S}payments.not_working`, { defaultValue: "Not working" }), detail: p.warning || t(`${S}payments.not_configured`, { name, defaultValue: "{{name}} isn't fully configured, so payments are refused." }) };
  if (p.mode === "mock") return demo;
  if (p.mode === "test") return { tone: "amber", status: t(`${S}test_mode`, { defaultValue: "Test mode" }), detail: t(`${S}payments.test_keys`, { name, defaultValue: "{{name}} test keys: no real money moves." }) };
  return { tone: "green", status: t(`${S}payments.live`, { defaultValue: "Live" }), detail: t(`${S}payments.live_detail`, { name, currency: String(catalog.currency || "").toUpperCase() || "INR", defaultValue: "{{name}}, {{currency}}." }) };
}

function webhooksCard(w, now, t) {
  if (failed(w)) return unknown(t);
  if (w.failed > 0) {
    const f = w.last_failure;
    // The event type and its error are data (shown as they come); only the words around them are translated.
    const what = f ? `${f.type}${f.error ? ` (${f.error})` : ""}${f.at ? `, ${relativeTime(f.at, now, t)}` : ""}` : "";
    return {
      tone: "red",
      status: t(`${S}webhooks.failed`, { count: w.failed, defaultValue_one: "{{count}} failed", defaultValue_other: "{{count}} failed" }),
      detail: f ? t(`${S}webhooks.last`, { what, defaultValue: "Last: {{what}}." }) : t(`${S}webhooks.some_failed`, { defaultValue: "Some payment events could not be processed." }),
    };
  }
  if (!w.scanned) return { tone: "neutral", status: t(`${S}webhooks.none`, { defaultValue: "None yet" }), detail: t(`${S}webhooks.none_detail`, { defaultValue: "No payment events have been received." }) };
  return {
    tone: "green",
    status: t(`${S}webhooks.working`, { defaultValue: "Working" }),
    detail: t(`${S}webhooks.working_detail`, { count: w.scanned, when: relativeTime(w.last_received_at, now, t) || t(`${S}webhooks.received`, { defaultValue: "received" }), defaultValue_one: "Last event {{when}}; the last {{count}} all processed.", defaultValue_other: "Last event {{when}}; the last {{count}} all processed." }),
  };
}

function socialCard(a, t) {
  if (failed(a)) return unknown(t);
  const s = a.social || {};
  // i18n-ignore-next: product names
  const names = [["meta_publishing", "Facebook & Instagram"], ["linkedin", "LinkedIn"], ["google", "Google"], ["threads", "Threads"], ["pinterest", "Pinterest"], ["tiktok", "TikTok"]];
  const on = names.filter(([k]) => s[k]).map(([, n]) => n);
  if (!on.length) return { tone: "neutral", status: t(`${S}not_set_up`, { defaultValue: "Not set up" }), detail: t(`${S}social.none`, { defaultValue: "Only Bluesky can be connected (it needs no app)." }) };
  return { tone: "green", status: t(`${S}social.apps`, { n: on.length, total: names.length, defaultValue: "{{n}} of {{total}} apps" }), detail: on.join(", ") };
}

/** [{ id, label, section, tone, status, detail }] in the order the Overview shows them. `t`: the screen's translator. */
export function overviewCards({ health = null, catalog = null, now = Date.now(), t = english } = {}) {
  const h = health || {};
  const apps = h.apps || {};
  const appsFailed = failed(h.apps);
  const cfg = h.config;
  const plans = Array.isArray(catalog?.plans) ? catalog.plans : [];
  const unlimitedStorage = plans.length > 0 && plans.every((p) => Number(p?.limits?.media_storage_gb) < 0);
  const trial = h.trial && !h.trial.error ? h.trial : null;
  const L = (id, en) => t(`${S}labels.${id}`, { defaultValue: en });
  const notSetUp = t(`${S}not_set_up`, { defaultValue: "Not set up" });
  const trialDays = catalog?.trial_days || trial?.trial_days;
  const cards = [
    { id: "access", label: L("access", "Platform access"), section: "access", ...(failed(cfg) ? unknown(t) : cfg.maintenance
      ? { tone: "amber", status: t(`${S}access.maintenance`, { defaultValue: "Maintenance on" }), detail: t(`${S}access.maintenance_detail`, { defaultValue: "Everyone but platform admins is locked out." }) }
      : { tone: "green", status: t(`${S}access.open`, { defaultValue: "Open" }), detail: cfg.signups_open ? t(`${S}access.signups_open`, { defaultValue: "New agencies can sign up." }) : t(`${S}access.signups_closed`, { defaultValue: "Sign-ups closed: invited people only." }) }) },
    { id: "email", label: L("email", "Email"), section: "email", ...emailCard(h.email, t) },
    { id: "sms", label: L("sms", "SMS & sign-in codes"), section: "sms", ...smsCard(h.sms, t) },
    { id: "payments", label: L("payments", "Payments"), section: "payments", ...paymentsCard(catalog, h.payments, t) },
    { id: "webhooks", label: L("webhooks", "Payment webhooks"), section: "payments", ...webhooksCard(h.webhooks, now, t) },
    { id: "meta", label: L("meta", "Facebook & Instagram"), section: "meta", ...(appsFailed ? unknown(t) : apps.meta?.configured
      ? { tone: "green", status: t(`${S}set_up`, { defaultValue: "Set up" }), detail: apps.meta.lead_ads ? t(`${S}meta.with_lead_ads`, { defaultValue: "Messenger, Instagram and Lead Ads." }) : t(`${S}meta.basic`, { defaultValue: "Messenger and Instagram." }) }
      : { tone: "neutral", status: notSetUp, detail: t(`${S}meta.none`, { defaultValue: "Sub-accounts can't connect Pages yet." }) }) },
    { id: "whatsapp", label: L("whatsapp", "WhatsApp"), section: "whatsapp", ...(appsFailed ? unknown(t) : apps.whatsapp?.embedded_signup && apps.meta?.configured
      ? { tone: "green", status: t(`${S}whatsapp.embedded`, { defaultValue: "Embedded Signup" }), detail: t(`${S}whatsapp.embedded_detail`, { defaultValue: "Sub-accounts connect their own number in a few clicks." }) }
      : apps.meta?.configured
        ? { tone: "amber", status: t(`${S}whatsapp.manual`, { defaultValue: "Manual only" }), detail: t(`${S}whatsapp.manual_detail`, { defaultValue: "Add an Embedded Signup configuration ID for the easy way." }) }
        : { tone: "neutral", status: t(`${S}whatsapp.needs_meta`, { defaultValue: "Needs the Meta app" }), detail: t(`${S}whatsapp.needs_meta_detail`, { defaultValue: "Set up Facebook & Instagram first." }) }) },
    { id: "social", label: L("social", "Social Planner"), section: "social", ...socialCard(h.apps, t) },
    { id: "gst", label: L("gst", "GST invoices"), section: "gst", ...(failed(h.gst) ? unknown(t) : h.gst.enabled
      ? { tone: "green", status: t(`${S}gst.on`, { defaultValue: "On" }), detail: h.gst.registration === "regular" ? t(`${S}gst.regular`, { defaultValue: "Tax invoices with GST." }) : t(`${S}gst.composition`, { defaultValue: "Bills of supply, no GST." }) }
      : { tone: "neutral", status: t(`${S}gst.off`, { defaultValue: "Off" }), detail: t(`${S}gst.off_detail`, { defaultValue: "Agency invoices carry no GST." }) }) },
    { id: "defaults", label: L("defaults", "New agencies"), section: "defaults", tone: "neutral",
      status: trialDays ? t(`${S}defaults.trial_days`, { days: trialDays, defaultValue: "{{days}}-day trial" }) : t(`${S}defaults.default_trial`, { defaultValue: "Default trial" }),
      detail: trial?.founding_enabled && trial.founding_left > 0
        ? t(`${S}defaults.founding_open`, { count: trial.founding_left, defaultValue_one: "Founding offer open: {{count}} place left.", defaultValue_other: "Founding offer open: {{count}} places left." })
        : t(`${S}defaults.founding_closed`, { defaultValue: "Founding-member offer closed or full." }) },
    { id: "ai", label: L("ai", "AI (Anthropic)"), section: null, ...(h.ai ? (h.ai.anthropic
      ? { tone: "green", status: t(`${S}ai.key_found`, { defaultValue: "Key found" }), detail: t(`${S}ai.key_found_detail`, { defaultValue: "AI agents, AI workflow steps and caption ideas work." }) }
      : { tone: "amber", status: t(`${S}ai.no_key`, { defaultValue: "No key" }), detail: t(`${S}ai.no_key_detail`, { defaultValue: "Set ANTHROPIC_API_KEY for the functions to turn AI on." }) }) : unknown(t)) },
    { id: "storage", label: L("storage", "Media storage"), section: null, ...(plans.length
      ? { tone: "neutral", status: unlimitedStorage ? t(`${S}storage.unlimited`, { defaultValue: "Unlimited" }) : t(`${S}storage.limited`, { defaultValue: "Limited by plan" }), detail: unlimitedStorage ? t(`${S}storage.unlimited_detail`, { defaultValue: "No storage limit on any plan; files up to 500 MB each." }) : t(`${S}storage.limited_detail`, { defaultValue: "Each plan sets its own storage limit." }) }
      : unknown(t)) },
  ];
  return cards;
}

/** What needs attention, worst first: [{ tone, text, section }]. */
export function overviewProblems({ health = null, cards = [], t = english } = {}) {
  const out = cards.filter((c) => c.tone === "red" || (c.tone === "amber" && c.id !== "defaults"))
    .map((c) => ({ tone: c.tone, text: t("platformModel.problems.line", { label: c.label, status: c.status, detail: c.detail, defaultValue: "{{label}}: {{status}}. {{detail}}" }), section: c.section, id: c.id }));
  const r = health?.reconciliation;
  if (r && !r.error && r.findings > 0) {
    const text = r.high
      ? t("platformModel.problems.billing_serious", { date: r.date, count: r.findings, high: r.high, defaultValue_one: "Billing check of {{date}}: {{count}} difference between Razorpay and the CRM, {{high}} serious. The report was emailed to platform admins.", defaultValue_other: "Billing check of {{date}}: {{count}} differences between Razorpay and the CRM, {{high}} serious. The report was emailed to platform admins." })
      : t("platformModel.problems.billing", { date: r.date, count: r.findings, defaultValue_one: "Billing check of {{date}}: {{count}} difference between Razorpay and the CRM. The report was emailed to platform admins.", defaultValue_other: "Billing check of {{date}}: {{count}} differences between Razorpay and the CRM. The report was emailed to platform admins." });
    out.push({ tone: r.high > 0 ? "red" : "amber", text, section: "payments", id: "reconciliation" });
  }
  if (r && !r.error && r.complete === false) out.push({ tone: "amber", text: t("platformModel.problems.billing_incomplete", { date: r.date, defaultValue: "The billing check of {{date}} did not finish." }), section: "payments", id: "reconciliation-incomplete" });
  return out.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === "red" ? -1 : 1));
}
