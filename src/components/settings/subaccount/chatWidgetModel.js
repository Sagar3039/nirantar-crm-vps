/**
 * Settings > Chat Widget: the widget model (ChatWidget docs), the embed snippet and the loader injection used by
 * published sites. Pure functions plus one DOM helper (injectChatWidget), so the rules are unit-tested
 * (tests/chat-widget.test.js). normalizeWidget / isWithinBusinessHours / contrastText mirror
 * functions/src/conversations/liveChatHelpers.js; the test checks both agree.
 */

// Labels are i18n keys (labelKey): the screen shows t(labelKey). This module stays free of the i18n runtime (unit-tested in node).
export const COLLECT_FIELDS = [
  { key: "name", labelKey: "settings:chatWidget.collect_fields.name" },
  { key: "email", labelKey: "settings:chatWidget.collect_fields.email" },
  { key: "phone", labelKey: "settings:chatWidget.collect_fields.phone" },
];
export const COLLECT_MODES = [
  { value: "off", labelKey: "settings:chatWidget.collect_modes.off" },
  { value: "optional", labelKey: "settings:chatWidget.collect_modes.optional" },
  { value: "required", labelKey: "settings:chatWidget.collect_modes.required" },
];
/** Display order (Monday first); keys match the server's days map. */
export const WEEK = [
  { key: "mon", labelKey: "settings:chatWidget.days.mon" },
  { key: "tue", labelKey: "settings:chatWidget.days.tue" },
  { key: "wed", labelKey: "settings:chatWidget.days.wed" },
  { key: "thu", labelKey: "settings:chatWidget.days.thu" },
  { key: "fri", labelKey: "settings:chatWidget.days.fri" },
  { key: "sat", labelKey: "settings:chatWidget.days.sat" },
  { key: "sun", labelKey: "settings:chatWidget.days.sun" },
];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MODES = COLLECT_MODES.map((m) => m.value);

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

export function defaultBusinessHours(timezone = "UTC") {
  const days = {};
  for (const d of DAYS) days[d] = { open: d !== "sat" && d !== "sun", start: "09:00", end: "17:00" };
  return { enabled: false, timezone, days };
}

// Saved defaults, mirrored by the server (liveChatHelpers.js): data, not interface text.
export const DEFAULT_WIDGET = Object.freeze({
  name: "Website chat",
  enabled: true,
  color: "#2563eb",
  position: "right",
  title: "Chat with us", // i18n-ignore (saved default, same as the server)
  welcome_message: "Hi there! Have a question? Send us a message and we'll reply right here.",
  agent_name: "",
  agent_avatar_url: "",
  collect: { name: "optional", email: "optional", phone: "off" },
  ask_mode: "after",
  offline_message: "We're away right now. Leave a message with your email and we'll get back to you.",
  allowed_domains: [],
  show_on_sites: false,
  show_branding: true,
});

function cleanLine(v, max = 200) {
  if (v === undefined || v === null) return "";
  return String(v).replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanBlock(v, max = 1000) {
  if (v === undefined || v === null) return "";
  return String(v).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max);
}

function isHttpsUrl(v) {
  try {
    return new URL(String(v)).protocol === "https:";
  } catch {
    return false;
  }
}

/** Hostname from a URL, origin or bare domain ("" when it isn't one). */
export function hostOf(value) {
  let s = String(value || "").trim().toLowerCase();
  if (!s || s === "null") return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) {
    try { s = new URL(s).hostname; } catch { return ""; }
  } else {
    s = s.replace(/[/?#].*$/, "").replace(/:\d+$/, "");
  }
  s = s.replace(/^\*\./, "").replace(/\.$/, "").replace(/^\[|\]$/g, "");
  return HOST_RE.test(s) ? s : "";
}

function cleanDomains(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const h = hostOf(raw);
    if (h && !out.includes(h)) out.push(h);
    if (out.length >= 50) break;
  }
  return out;
}

/** Splits the "allowed websites" text box (one per line, or commas) into hostnames + what could not be read. */
export function parseDomains(text) {
  const parts = String(text || "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  const domains = [];
  const invalid = [];
  for (const p of parts) {
    const h = hostOf(p);
    if (!h) invalid.push(p);
    else if (!domains.includes(h)) domains.push(h);
  }
  return { domains: domains.slice(0, 50), invalid };
}

function validTimezone(tz) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function cleanBusinessHours(raw) {
  const base = defaultBusinessHours();
  const src = raw && typeof raw === "object" ? raw : {};
  const tz = cleanLine(src.timezone, 64);
  const out = { enabled: src.enabled === true, timezone: tz && validTimezone(tz) ? tz : "UTC", days: {} };
  for (const d of DAYS) {
    const day = src.days && typeof src.days === "object" ? src.days[d] : null;
    const def = base.days[d];
    out.days[d] = day && typeof day === "object"
      ? { open: day.open === true, start: TIME_RE.test(day.start) ? day.start : def.start, end: TIME_RE.test(day.end) ? day.end : def.end }
      : { ...def };
  }
  return out;
}

function cleanCollect(raw) {
  const out = {};
  for (const { key } of COLLECT_FIELDS) {
    const v = raw && typeof raw === "object" ? raw[key] : undefined;
    out[key] = MODES.includes(v) ? v : DEFAULT_WIDGET.collect[key];
  }
  return out;
}

/** Full, sanitised widget settings with defaults filled in (same result as the server's normalizeWidget). */
export function normalizeWidget(raw) {
  const w = raw && typeof raw === "object" ? raw : {};
  const text = (v, def, max) => (typeof v === "string" ? cleanLine(v, max) : def);
  const block = (v, def, max) => (typeof v === "string" ? cleanBlock(v, max) : def);
  return {
    sub_account_id: typeof w.sub_account_id === "string" ? w.sub_account_id : "",
    agency_id: typeof w.agency_id === "string" ? w.agency_id : null,
    name: text(w.name, DEFAULT_WIDGET.name, 80) || DEFAULT_WIDGET.name,
    enabled: w.enabled !== false,
    color: HEX_RE.test(String(w.color || "")) ? String(w.color).toLowerCase() : DEFAULT_WIDGET.color,
    position: w.position === "left" ? "left" : "right",
    title: text(w.title, DEFAULT_WIDGET.title, 60) || DEFAULT_WIDGET.title,
    welcome_message: block(w.welcome_message, DEFAULT_WIDGET.welcome_message, 500),
    agent_name: text(w.agent_name, "", 60),
    agent_avatar_url: isHttpsUrl(w.agent_avatar_url) ? String(w.agent_avatar_url).trim().slice(0, 1000) : "",
    collect: cleanCollect(w.collect),
    ask_mode: w.ask_mode === "before" ? "before" : "after",
    offline_message: block(w.offline_message, DEFAULT_WIDGET.offline_message, 500),
    business_hours: cleanBusinessHours(w.business_hours),
    allowed_domains: cleanDomains(w.allowed_domains),
    show_on_sites: w.show_on_sites === true,
    show_branding: w.show_branding !== false,
  };
}

/** A new widget doc for a sub-account. */
export function newWidget(accountId, agencyId, { timezone } = {}) {
  const tz = timezone && validTimezone(timezone) ? timezone : "UTC";
  return { ...normalizeWidget({ ...DEFAULT_WIDGET, business_hours: defaultBusinessHours(tz) }), sub_account_id: accountId, agency_id: agencyId || null };
}

/**
 * Checks the settings form (form.domains_text is the raw "allowed websites" box). Returns { field: message }.
 * `t` is the screen's translate function (messages live in settings:chatWidget.errors); without it the message is the key.
 */
export function validateWidget(form, t = (key) => key) {
  const errors = {};
  if (!cleanLine(form.name, 80)) errors.name = t("settings:chatWidget.errors.name");
  if (!HEX_RE.test(String(form.color || ""))) errors.color = t("settings:chatWidget.errors.color");
  if (!cleanLine(form.title, 60)) errors.title = t("settings:chatWidget.errors.title");
  if (form.agent_avatar_url && !isHttpsUrl(form.agent_avatar_url)) errors.agent_avatar_url = t("settings:chatWidget.errors.avatar");
  const { invalid } = parseDomains(form.domains_text);
  if (invalid.length) errors.domains = t("settings:chatWidget.errors.domains", { list: invalid.slice(0, 3).join(", ") });
  const bh = form.business_hours || {};
  if (bh.enabled) {
    if (!validTimezone(bh.timezone)) errors.timezone = t("settings:chatWidget.errors.timezone");
    const days = bh.days || {};
    if (!WEEK.some(({ key }) => days[key]?.open)) errors.hours = t("settings:chatWidget.errors.no_open_day");
    for (const { key, labelKey } of WEEK) {
      const d = days[key];
      if (d?.open && (!TIME_RE.test(d.start || "") || !TIME_RE.test(d.end || ""))) errors.hours = t("settings:chatWidget.errors.times", { day: t(labelKey) });
    }
  }
  return errors;
}

/** What gets written to Firestore from the settings form (tenant ids are added on create only). */
export function widgetDocFromForm(form) {
  const { domains } = parseDomains(form.domains_text);
  const w = normalizeWidget({ ...form, allowed_domains: domains });
  delete w.sub_account_id;
  delete w.agency_id;
  return w;
}

const toMinutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** True while the business is open (always true when business hours are off). Overnight ranges work. */
export function isWithinBusinessHours(hours, date = new Date()) {
  const bh = cleanBusinessHours(hours);
  if (!bh.enabled) return true;
  let weekday = "";
  let minutes = 0;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: bh.timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t)?.value || "";
    weekday = get("weekday").toLowerCase().slice(0, 3);
    minutes = (Number(get("hour")) % 24) * 60 + Number(get("minute"));
  } catch {
    weekday = DAYS[date.getUTCDay()];
    minutes = date.getUTCHours() * 60 + date.getUTCMinutes();
  }
  const idx = DAYS.indexOf(weekday);
  if (idx < 0) return true;
  const today = bh.days[weekday];
  const yesterday = bh.days[DAYS[(idx + 6) % 7]];
  if (today.open) {
    const s = toMinutes(today.start);
    const e = toMinutes(today.end);
    if (e > s ? minutes >= s && minutes < e : minutes >= s) return true;
  }
  if (yesterday.open) {
    const s = toMinutes(yesterday.start);
    const e = toMinutes(yesterday.end);
    if (e <= s && minutes < e) return true;
  }
  return false;
}

/** Readable text colour (#ffffff or #111827) on a background colour. */
export function contrastText(hex) {
  const m = HEX_RE.test(String(hex || "")) ? String(hex).slice(1) : "2563eb";
  const lin = (i) => {
    const c = parseInt(m.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * lin(0) + 0.7152 * lin(2) + 0.0722 * lin(4);
  return 1.05 / (L + 0.05) >= (L + 0.05) / (0.0137 + 0.05) ? "#ffffff" : "#111827";
}

// ---------------------------------------------------------------------------------------- embedding

const DEFAULT_PROJECT = "nirantarcrm";
const viteEnv = () => (typeof import.meta !== "undefined" && import.meta.env) || {};

/** { emulator, projectId, apiUrl? } from the Vite env (emulator runs use the demo project). */
export function chatEnv(env = viteEnv()) {
  const emulator = env.VITE_USE_FIREBASE_EMULATOR === "true";
  return { emulator, projectId: (emulator && env.VITE_FIREBASE_PROJECT_ID) || DEFAULT_PROJECT, ...(env.VITE_CRM_API_URL ? { apiUrl: env.VITE_CRM_API_URL } : {}) };
}

/**
 * The website chat API on the VPS (server/src/liveChat, /v1/public/chat). Firebase-zero: there is no chatWidgetApi
 * function any more. `apiUrl` is VITE_CRM_API_URL ("/api" in production); a relative one is put on `appOrigin` (a
 * published site on a customer's domain must call the CRM's own host).
 */
export function chatApiBase({ apiUrl = "", appOrigin = "" } = {}) {
  const api = String(apiUrl || "/api").replace(/\/+$/, "");
  const base = /^https?:\/\//i.test(api) ? api : `${String(appOrigin || "").replace(/\/+$/, "")}${api.startsWith("/") ? "" : "/"}${api}`;
  return `${base}/v1/public/chat`;
}

// The loader and the chat window always talk to the VPS (public/widget/chat.js); only local-emulator flags are added.
function extraQuery({ emulator = false, projectId = DEFAULT_PROJECT } = {}) {
  return `${emulator ? "&emu=1" : ""}${projectId !== DEFAULT_PROJECT || emulator ? `&project=${encodeURIComponent(projectId)}` : ""}`;
}

/** https://<app>/widget/chat.js?w=<id> (+ emulator / project flags when they differ from production). */
export function loaderUrl(origin, widgetId, opts = {}) {
  return `${String(origin || "").replace(/\/+$/, "")}/widget/chat.js?w=${encodeURIComponent(widgetId)}${extraQuery(opts)}`;
}

/** The chat window on its own page (handy for testing a widget). */
export function frameUrl(origin, widgetId, opts = {}) {
  return `${String(origin || "").replace(/\/+$/, "")}/widget/frame.html?w=${encodeURIComponent(widgetId)}${extraQuery(opts)}`;
}

/** The snippet customers paste before </body>. */
export function embedSnippet(origin, widgetId, opts = {}) {
  return `<script src="${loaderUrl(origin, widgetId, opts)}" async></script>`;
}

let injectedFor = "";

/**
 * Published sites and funnels: adds the sub-account's chat (the widget with "Show on my sites and funnels" on) once
 * per page load. `appOrigin` must be the CRM's own origin (the chat window is served from there). Never throws.
 */
export async function injectChatWidget(accountId, { appOrigin, env = viteEnv(), fetchImpl = typeof fetch === "function" ? fetch : null, doc = typeof document !== "undefined" ? document : null } = {}) {
  if (!accountId || !appOrigin || !fetchImpl || !doc || injectedFor === accountId) return null;
  injectedFor = accountId;
  try {
    const opts = chatEnv(env);
    const res = await fetchImpl(`${chatApiBase({ ...opts, appOrigin })}/site?account=${encodeURIComponent(accountId)}`, { credentials: "omit" });
    if (!res.ok) return null;
    const { widget_id: widgetId } = (await res.json()) || {};
    if (!widgetId || !/^[A-Za-z0-9_-]{1,128}$/.test(widgetId)) return null;
    const s = doc.createElement("script");
    s.src = loaderUrl(appOrigin, widgetId, opts);
    s.async = true;
    doc.body.appendChild(s);
    return widgetId;
  } catch {
    return null;
  }
}
