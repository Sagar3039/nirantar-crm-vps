/**
 * Platform events, system workflows and broadcasts: the pure parts (no database, no I/O), shared by the API, the
 * worker and the unit tests (tests/platform-events-rules.test.js). docs/vps/PLATFORM_EVENTS.md explains the whole.
 *
 *   CATALOGUE          every event type the platform knows (emitted: false = defined, emitted by a later track)
 *   DEFAULT_RULES      the system workflows shipped enabled (Platform Settings > System workflows)
 *   validateRule       an admin's rule -> { rule, errors }
 *   conditionsMatch    does an event pass a rule's conditions (agency, payload matches)
 *   recipientAllowed   does a recipient pass a rule's audience role / "not the person who did it"
 *   render             {{merge.fields}} with {{field|fallback}}
 *   validateBroadcast  a composer form -> { broadcast, errors }
 *   allowedByPrefs     a person's notification preferences for one category + channel
 */

export const EVENT_GROUPS = Object.freeze([
  { id: "ticket", label: "Support tickets", category: "support" },
  { id: "account", label: "Accounts & invitations", category: "account" },
  { id: "trial", label: "Trial & renewal", category: "trial" },
  { id: "payment", label: "Payments", category: "billing" },
  { id: "subscription", label: "Subscriptions", category: "billing" },
]);

const COMMON_FIELDS = ["recipient.first_name", "recipient.name", "recipient.email", "agency.name", "sub_account.name", "place.name", "actor.name", "brand.name", "app_url"];
const TICKET_FIELDS = ["ticket.subject", "ticket.status", "ticket.link", "requester.name"];
const INVITE_FIELDS = ["invitee.label", "invitee.name", "invitee.email", "role_label", "invite.link", "invite.expires_on"];
const TRIAL_FIELDS = ["trial.days_left", "trial.end_date", "plan.name"];
const PAYMENT_FIELDS = ["payment.amount", "payment.invoice_number", "payment.due_date"];
const SUBSCRIPTION_FIELDS = ["plan.name", "subscription.period_end"];

const ev = (type, group, label, description, subject, fields, extra = {}) => ({ type, group, label, description, subject, fields: [...COMMON_FIELDS, ...fields], emitted: true, ...extra });
const BILLING_LATER = { emitted: false, note: "Defined now; emitted when the Razorpay billing track lands." };

/** The event catalogue (v1). `subject`: who "The person it is about" is for this event. */
export const CATALOGUE = Object.freeze([
  ev("ticket.created", "ticket", "Ticket created", "Someone opened a support request.", "The requester", TICKET_FIELDS),
  ev("ticket.updated", "ticket", "Ticket updated", "The requester added a message to an open request.", "The requester", TICKET_FIELDS),
  ev("ticket.replied", "ticket", "Support replied", "The support team answered a request.", "The requester", [...TICKET_FIELDS, "ticket.reply", "replied_by"]),
  ev("ticket.open", "ticket", "Ticket open", "A request went back to Open.", "The requester", TICKET_FIELDS),
  ev("ticket.resolved", "ticket", "Ticket resolved", "A request was marked solved.", "The requester", TICKET_FIELDS),
  ev("ticket.closed", "ticket", "Ticket closed", "A request was closed.", "The requester", TICKET_FIELDS, { note: "Emitted once the support desk has a Closed status." }),
  ev("ticket.reopened", "ticket", "Ticket reopened", "A solved or closed request was opened again.", "The requester", TICKET_FIELDS),
  ev("sla.breached", "ticket", "SLA breached", "A support case missed its first-response or resolution time.", "The requester", [...TICKET_FIELDS, "sla.milestone"], { note: "No built-in rule: the customer is not told; add a rule for the support team." }),
  ev("account.invited", "account", "Invitation sent", "Someone was invited to an agency or sub-account.", "The invited person", INVITE_FIELDS),
  ev("account.invitation_accepted", "account", "Invitation accepted", "An invited person joined.", "The person who joined", INVITE_FIELDS),
  ev("account.invitation_expiring", "account", "Invitation expiring", "An invitation link expires within 2 days and was not used.", "The invited person", INVITE_FIELDS),
  ev("account.invitation_expired", "account", "Invitation expired", "An invitation link expired without being used.", "The invited person", INVITE_FIELDS),
  ev("account.disabled", "account", "Account disabled", "A user, sub-account or agency was disabled (suspended or paused).", "The disabled person (or the account's admins)", ["target.name", "scope_label", "reason"]),
  ev("account.enabled", "account", "Account enabled", "A user, sub-account or agency was enabled again.", "The enabled person (or the account's admins)", ["target.name", "scope_label"]),
  ev("trial.started", "trial", "Trial started", "A free trial began.", "The account's owners", TRIAL_FIELDS),
  ev("trial.ending", "trial", "Trial ending", "A free trial ends in 7, 3 or 1 days (condition: trial.days_left).", "The account's owners", TRIAL_FIELDS),
  ev("trial.ended", "trial", "Trial ended", "A free trial reached its end date.", "The account's owners", TRIAL_FIELDS),
  ev("account.renewed", "trial", "Plan renewed", "A plan renewed for a new period.", "The account's owners", SUBSCRIPTION_FIELDS, BILLING_LATER),
  ev("payment.done", "payment", "Payment received", "A payment went through.", "The account's owners", PAYMENT_FIELDS, BILLING_LATER),
  ev("payment.failed", "payment", "Payment failed", "A payment attempt failed.", "The account's owners", PAYMENT_FIELDS, BILLING_LATER),
  ev("payment.due", "payment", "Payment due", "An invoice is due soon.", "The account's owners", PAYMENT_FIELDS, BILLING_LATER),
  ev("subscription.renewed", "subscription", "Subscription renewed", "A subscription renewed.", "The account's owners", SUBSCRIPTION_FIELDS, BILLING_LATER),
  ev("subscription.cancelled", "subscription", "Subscription cancelled", "A subscription was cancelled.", "The account's owners", SUBSCRIPTION_FIELDS, BILLING_LATER),
  ev("subscription.overdue", "subscription", "Subscription overdue", "A subscription invoice is past due.", "The account's owners", SUBSCRIPTION_FIELDS, BILLING_LATER),
  ev("subscription.failed", "subscription", "Subscription payment failed", "A renewal payment failed.", "The account's owners", SUBSCRIPTION_FIELDS, BILLING_LATER),
  ev("subscription.due", "subscription", "Subscription due", "A renewal is coming up.", "The account's owners", SUBSCRIPTION_FIELDS, BILLING_LATER),
]);

const BY_TYPE = new Map(CATALOGUE.map((e) => [e.type, e]));
export const EVENT_TYPES = new Set(CATALOGUE.map((e) => e.type));
export const eventInfo = (type) => BY_TYPE.get(type) || null;
/** Delivery-log / preferences category of an event type. */
export function categoryOfEvent(type) {
  const g = EVENT_GROUPS.find((x) => x.id === eventInfo(type)?.group);
  return g ? g.category : "account";
}

export const CHANNELS = Object.freeze([
  { id: "email", label: "Email", hint: "Branded email from the platform's no-reply address." },
  { id: "in_app", label: "In-app notification", hint: "A bell item with a link (and a browser push where it's on)." },
  { id: "popup", label: "In-app pop-up", hint: "A window on the next page load: once, or until dismissed." },
  { id: "highlight", label: "In-app highlight", hint: "A banner at the top of the app, or a highlighted menu item, until dismissed." },
]);
export const CHANNEL_IDS = CHANNELS.map((c) => c.id);

export const RECIPIENTS = Object.freeze([
  { id: "subject", label: "The person it is about" },
  { id: "actor", label: "Who did it" },
  { id: "agency_admins", label: "Agency owners" },
  { id: "sub_account_admins", label: "Sub-account admins" },
  { id: "platform_admins", label: "Platform admins" },
]);
const RECIPIENT_IDS = RECIPIENTS.map((r) => r.id);

/** Audience roles (rule condition and broadcast audience). */
export const AUDIENCE_ROLES = Object.freeze([
  { id: "platform_admin", label: "Platform admins" },
  { id: "agency_admin", label: "Agency owners & admins" },
  { id: "sub_account_admin", label: "Sub-account admins" },
  { id: "staff", label: "Staff & viewers" },
]);
const ROLE_IDS = AUDIENCE_ROLES.map((r) => r.id);

const AGENCY_ROLES = new Set(["agency_owner", "agency_admin", "admin", "owner"]);
const SUB_ADMIN_ROLES = new Set(["sub_account_admin", "sub_account_owner", "subaccount_admin"]);
/** The audience role of a person, in a sub-account when one is given (their role there counts). */
export function roleGroup(user, subAccountId = null) {
  const role = String(user?.role || "");
  if (role === "platform_admin" || role === "platformAdmin") return "platform_admin";
  if (AGENCY_ROLES.has(role)) return "agency_admin";
  const scoped = subAccountId ? user?.subaccount_access?.[subAccountId]?.role : null;
  if (SUB_ADMIN_ROLES.has(scoped || role)) return "sub_account_admin";
  return "staff";
}

export const ROLE_LABELS = Object.freeze({ platform_admin: "Platform Admin", agency_owner: "Agency Owner", agency_admin: "Agency Admin", sub_account_admin: "Sub-Account Admin", staff: "Staff", viewer: "Viewer" });

/* ---- templates ---------------------------------------------------------------------------------------------- */

const FIELD_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g;
export function getPath(obj, path) {
  let cur = obj;
  for (const k of String(path).split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[k];
  }
  return cur;
}
/** "Hello {{recipient.first_name|there}}" -> text. Unknown fields become the fallback or "". Never evaluates code. */
export function render(template, vars) {
  return String(template ?? "").replace(FIELD_RE, (_m, path, fallback) => {
    const v = getPath(vars, path);
    if (v === undefined || v === null || v === "" || typeof v === "object") return fallback ?? "";
    return String(v);
  });
}
/** The merge fields a template uses ("recipient.first_name", ...). */
export function fieldsIn(template) {
  return [...String(template ?? "").matchAll(FIELD_RE)].map((m) => m[1]);
}

/* ---- rules -------------------------------------------------------------------------------------------------- */

export const MATCH_OPS = Object.freeze(["eq", "neq", "in", "contains", "exists", "gte", "lte"]);
export const POPUP_MODES = Object.freeze(["once", "until_dismissed"]);
export const HIGHLIGHT_STYLES = Object.freeze(["banner", "menu"]);
export const MAX_DELAY_MINUTES = 30 * 24 * 60;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const PATH_RE = /^[a-z_][a-z0-9_.]{0,60}$/i;

const str = (v, max) => String(v ?? "").replace(/\r\n/g, "\n").trim().slice(0, max);
/** A link a message may carry: an app path, an https URL, or a merge field that becomes one. */
export function linkOk(v) {
  const s = String(v ?? "").trim();
  if (!s) return true;
  if (/^\{\{[^}]+\}\}$/.test(s)) return true;
  if (/^\/(?![/\\])[^\s]*$/.test(s)) return true;
  return /^https:\/\/[^\s/$.?#][^\s]*$/i.test(s);
}

function cleanAction(a, i, errors) {
  const at = `Action ${i + 1}`;
  const channel = String(a?.channel || "");
  if (!CHANNEL_IDS.includes(channel)) errors.push(`${at}: choose a channel.`);
  const to = [...new Set((Array.isArray(a?.to) ? a.to : [a?.to]).filter((x) => RECIPIENT_IDS.includes(x)))];
  if (!to.length) errors.push(`${at}: choose who gets it.`);
  const title = str(a?.title, 200);
  const body = str(a?.body, 5000);
  if (!title) errors.push(`${at}: add a title.`);
  if ((channel === "email" || channel === "popup") && !body) errors.push(`${at}: add the message.`);
  const link = str(a?.link, 500);
  if (!linkOk(link)) errors.push(`${at}: the link must be an app path (/...) or an https:// address.`);
  const out = {
    id: ID_RE.test(String(a?.id || "")) ? String(a.id) : `a${i + 1}`,
    channel, to, title, body, link: link || null, cta_label: str(a?.cta_label, 40) || null,
  };
  if (channel === "email") out.subject = str(a?.subject, 200) || title;
  if (channel === "popup") out.popup_mode = POPUP_MODES.includes(a?.popup_mode) ? a.popup_mode : "once";
  if (channel === "highlight") {
    out.highlight_style = HIGHLIGHT_STYLES.includes(a?.highlight_style) ? a.highlight_style : "banner";
    out.menu_path = out.highlight_style === "menu" ? str(a?.menu_path, 200) || null : null;
    if (out.highlight_style === "menu" && !(out.menu_path && /^\//.test(out.menu_path))) errors.push(`${at}: a highlighted menu item needs the menu path (for example /settings/billing).`);
  }
  if (channel === "popup" || channel === "highlight") {
    const h = Number(a?.expires_hours ?? 0);
    out.expires_hours = Number.isFinite(h) && h > 0 ? Math.min(Math.round(h), 2160) : 0;
  }
  return out;
}

function cleanConditions(c = {}, errors) {
  const out = {};
  const roles = (Array.isArray(c.roles) ? c.roles : []).filter((r) => ROLE_IDS.includes(r));
  if (roles.length) out.roles = [...new Set(roles)];
  const agencies = (Array.isArray(c.agency_ids) ? c.agency_ids : []).map(String).filter((x) => ID_RE.test(x));
  if (agencies.length) out.agency_ids = [...new Set(agencies)].slice(0, 50);
  if (c.exclude_actor === true) out.exclude_actor = true;
  const match = [];
  for (const [i, m] of (Array.isArray(c.match) ? c.match : []).slice(0, 5).entries()) {
    const field = String(m?.field || "").trim();
    const op = MATCH_OPS.includes(m?.op) ? m.op : "eq";
    if (!PATH_RE.test(field)) { errors.push(`Condition ${i + 1}: choose a field.`); continue; }
    match.push(op === "exists" ? { field, op } : { field, op, value: Array.isArray(m.value) ? m.value.map((x) => str(x, 200)).slice(0, 20) : str(m?.value, 200) });
  }
  if (match.length) out.match = match;
  return out;
}

/** An admin's rule (create / edit) -> { rule, errors }. */
export function validateRule(input = {}) {
  const errors = [];
  const name = str(input.name, 120);
  if (!name) errors.push("Give the workflow a name.");
  const event_type = String(input.event_type || "");
  if (!EVENT_TYPES.has(event_type)) errors.push("Choose the event that starts it.");
  const delay = Math.round(Number(input.delay_minutes ?? 0));
  if (!(Number.isFinite(delay) && delay >= 0 && delay <= MAX_DELAY_MINUTES)) errors.push("The delay must be between 0 minutes and 30 days.");
  const rawActions = Array.isArray(input.actions) ? input.actions : [];
  if (!rawActions.length) errors.push("Add at least one action.");
  if (rawActions.length > 6) errors.push("A workflow can have at most 6 actions.");
  const actions = rawActions.slice(0, 6).map((a, i) => cleanAction(a, i, errors));
  const ids = new Set();
  for (const a of actions) { while (ids.has(a.id)) a.id = `${a.id}x`; ids.add(a.id); }
  return {
    rule: { name, event_type, enabled: input.enabled !== false, delay_minutes: Number.isFinite(delay) ? Math.max(0, Math.min(delay, MAX_DELAY_MINUTES)) : 0, conditions: cleanConditions(input.conditions || {}, errors), actions },
    errors,
  };
}

/** The event's fields a condition reads: its payload, plus agency_id / sub_account_id / user_id. */
export const eventFields = (e) => ({ ...(e?.payload || {}), agency_id: e?.agency_id ?? null, sub_account_id: e?.sub_account_id ?? null, user_id: e?.user_id ?? null });

function matchOne(m, fields) {
  const v = getPath(fields, m.field);
  const s = v === undefined || v === null ? "" : String(v);
  switch (m.op) {
    case "exists": return v !== undefined && v !== null && v !== "";
    case "neq": return s !== String(m.value ?? "");
    case "in": return (Array.isArray(m.value) ? m.value : String(m.value ?? "").split(",")).map((x) => String(x).trim()).includes(s);
    case "contains": return s.toLowerCase().includes(String(m.value ?? "").toLowerCase());
    case "gte": return Number(v) >= Number(m.value);
    case "lte": return Number(v) <= Number(m.value);
    default: return s === String(m.value ?? "");
  }
}

/** Event-level conditions: the agency list and every payload match. */
export function conditionsMatch(rule, event) {
  const c = rule?.conditions || {};
  if (c.agency_ids?.length && !c.agency_ids.includes(event?.agency_id)) return false;
  const fields = eventFields(event);
  return (c.match || []).every((m) => matchOne(m, fields));
}

/** Recipient-level conditions: audience roles, and "not the person who did it". */
export function recipientAllowed(rule, recipient, event) {
  const c = rule?.conditions || {};
  if (c.exclude_actor && recipient?.id && event?.actor?.id && recipient.id === event.actor.id) return false;
  if (c.roles?.length) {
    if (!recipient?.id) return false; // an address without a profile has no role
    if (!c.roles.includes(roleGroup(recipient, event?.sub_account_id))) return false;
  }
  return true;
}

/* ---- defaults ----------------------------------------------------------------------------------------------- */

/**
 * The system workflows shipped enabled. Where the platform already sends something itself (the invitation email, the
 * support module's reply email / bell entry, billing's trial notice emails) the default uses the other channels, so
 * nobody gets the same thing twice.
 */
export const DEFAULT_RULES = Object.freeze([
  {
    default_key: "invite_sent", name: "Invitation sent: tell the agency owners", event_type: "account.invited", delay_minutes: 0,
    conditions: { exclude_actor: true },
    actions: [{ id: "a1", channel: "in_app", to: ["agency_admins"], title: "New invitation: {{invitee.email}}", body: "{{actor.name|Someone}} invited {{invitee.label}} to {{place.name}} as {{role_label}}.", link: "/settings?tab=team" }],
  },
  {
    default_key: "invite_accepted", name: "Invitation accepted: tell the agency owners", event_type: "account.invitation_accepted", delay_minutes: 0,
    conditions: { exclude_actor: true },
    actions: [
      { id: "a1", channel: "in_app", to: ["agency_admins"], title: "{{invitee.label}} joined {{place.name}}", body: "They accepted the invitation as {{role_label}}.", link: "/settings?tab=team" },
      { id: "a2", channel: "email", to: ["agency_admins"], subject: "{{invitee.label}} joined {{place.name}}", title: "Invitation accepted", body: "Hello {{recipient.first_name|there}},\n\n{{invitee.label}} accepted the invitation and joined {{place.name}} as {{role_label}}.", link: "/settings?tab=team", cta_label: "Open the team" },
    ],
  },
  {
    default_key: "invite_expiring", name: "Invitation expiring: remind the invited person", event_type: "account.invitation_expiring", delay_minutes: 0,
    conditions: {},
    actions: [{ id: "a1", channel: "email", to: ["subject"], subject: "Your invitation to {{place.name}} expires soon", title: "Your invitation expires soon", body: "Hello,\n\nYou were invited to join {{place.name}} on {{brand.name}} as {{role_label}}. The invitation expires on {{invite.expires_on}}.", link: "{{invite.link}}", cta_label: "Accept the invitation" }],
  },
  {
    default_key: "account_disabled", name: "Account disabled: tell the person", event_type: "account.disabled", delay_minutes: 0,
    conditions: {},
    actions: [{ id: "a1", channel: "email", to: ["subject"], subject: "Your access to {{target.name}} was turned off", title: "Your access was turned off", body: "Hello {{recipient.first_name|there}},\n\nYour access to {{target.name}} was turned off. If you think this is a mistake, contact your administrator." }],
  },
  {
    default_key: "trial_ending_3", name: "Trial ending in 3 days", event_type: "trial.ending", delay_minutes: 0,
    conditions: { match: [{ field: "trial.days_left", op: "eq", value: "3" }] },
    actions: [
      { id: "a1", channel: "in_app", to: ["subject"], title: "Your free trial ends in 3 days", body: "It ends on {{trial.end_date}}. Choose a plan to keep everything running.", link: "/settings?tab=billing" },
      { id: "a2", channel: "highlight", to: ["subject"], title: "Your free trial ends on {{trial.end_date}}.", body: "Choose a plan to keep everything running.", link: "/settings?tab=billing", cta_label: "Choose a plan", highlight_style: "banner", expires_hours: 72 },
    ],
  },
  {
    default_key: "ticket_reply", name: "Support replied: highlight it", event_type: "ticket.replied", delay_minutes: 0,
    conditions: {},
    actions: [{ id: "a1", channel: "highlight", to: ["subject"], title: "Support replied to “{{ticket.subject}}”.", body: "", link: "{{ticket.link}}", cta_label: "Read the reply", highlight_style: "banner", expires_hours: 168 }],
  },
  {
    default_key: "ticket_resolved", name: "Ticket resolved: pop-up", event_type: "ticket.resolved", delay_minutes: 0,
    conditions: {},
    actions: [{ id: "a1", channel: "popup", to: ["subject"], title: "Your support request was resolved", body: "“{{ticket.subject}}” is marked solved. If it's not fixed, reply on the request and it opens again.", link: "{{ticket.link}}", cta_label: "View the request", popup_mode: "once", expires_hours: 336 }],
  },
]);

/* ---- broadcasts --------------------------------------------------------------------------------------------- */

export const BROADCAST_TYPES = Object.freeze([
  { id: "maintenance", label: "Maintenance notice", category: "maintenance", unsubscribable: false },
  { id: "offer", label: "Offer", category: "offer", unsubscribable: true },
  { id: "feature", label: "New feature", category: "feature", unsubscribable: true },
  { id: "newsletter", label: "Newsletter", category: "newsletter", unsubscribable: true },
]);
const BTYPE = new Map(BROADCAST_TYPES.map((t) => [t.id, t]));
export const broadcastType = (id) => BTYPE.get(id) || null;

export const TRIAL_STATUSES = Object.freeze([
  { id: "any", label: "Any plan status" },
  { id: "trialing", label: "On a free trial" },
  { id: "paying", label: "On a paid plan" },
  { id: "no_plan", label: "No plan yet" },
]);

/** Preferences: what a person can switch off. account / billing / maintenance are service messages (always sent). */
export const PREF_CATEGORIES = Object.freeze([
  { id: "account", label: "Account & team", locked: true },
  { id: "billing", label: "Billing", locked: true },
  { id: "maintenance", label: "Maintenance notices", locked: true },
  { id: "support", label: "Support requests", locked: false },
  { id: "trial", label: "Trial reminders", locked: false },
  { id: "feature", label: "New features", locked: false },
  { id: "offer", label: "Offers", locked: false },
  { id: "newsletter", label: "Newsletter", locked: false },
]);
const LOCKED = new Set(PREF_CATEGORIES.filter((c) => c.locked).map((c) => c.id));
export const prefKeyOf = (channel) => (channel === "email" ? "email" : "in_app");
/** true when a person's preferences allow this category on this channel. */
export function allowedByPrefs(prefs, category, channel) {
  if (LOCKED.has(category)) return true;
  return prefs?.[category]?.[prefKeyOf(channel)] !== false;
}
/** A preferences form -> what is stored (locked categories are never stored as off). */
export function cleanPrefs(input = {}) {
  const out = {};
  for (const c of PREF_CATEGORIES) {
    if (c.locked) continue;
    const v = input?.[c.id];
    if (!v || typeof v !== "object") continue;
    const entry = {};
    if (typeof v.email === "boolean") entry.email = v.email;
    if (typeof v.in_app === "boolean") entry.in_app = v.in_app;
    if (Object.keys(entry).length) out[c.id] = entry;
  }
  return out;
}

const iso = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : NaN;
};

export function cleanAudience(a = {}) {
  const ids = (v, max) => [...new Set((Array.isArray(v) ? v : []).map(String).filter((x) => ID_RE.test(x)))].slice(0, max);
  const out = {};
  const agencies = ids(a.agency_ids, 200);
  const subs = ids(a.sub_account_ids, 500);
  const roles = [...new Set((Array.isArray(a.roles) ? a.roles : []).filter((r) => ROLE_IDS.includes(r)))];
  if (agencies.length) out.agency_ids = agencies;
  if (subs.length) out.sub_account_ids = subs;
  if (roles.length) out.roles = roles;
  if (TRIAL_STATUSES.some((t) => t.id === a.trial_status) && a.trial_status !== "any") out.trial_status = a.trial_status;
  return out;
}

/** "All users", "Agency owners & admins in 2 agencies, on a free trial", ... */
export function audienceSummary(a = {}, { agencyNames = {}, subNames = {} } = {}) {
  const parts = [];
  const who = a.roles?.length ? a.roles.map((r) => AUDIENCE_ROLES.find((x) => x.id === r)?.label || r).join(", ") : "All users";
  parts.push(who);
  const list = (ids, names, one, many) => (ids.length === 1 ? `${one} ${names[ids[0]] || ids[0]}` : `${ids.length} ${many}`);
  if (a.agency_ids?.length) parts.push(`in ${list(a.agency_ids, agencyNames, "agency", "agencies")}`);
  if (a.sub_account_ids?.length) parts.push(`in ${list(a.sub_account_ids, subNames, "sub-account", "sub-accounts")}`);
  if (a.trial_status) parts.push(TRIAL_STATUSES.find((t) => t.id === a.trial_status)?.label.toLowerCase());
  return parts.join(" ");
}

/** A composer form -> { broadcast, errors }. `now` (ms) checks the schedule. */
export function validateBroadcast(input = {}, now = Date.now()) {
  const errors = [];
  const type = broadcastType(input.type);
  if (!type) errors.push("Choose the type of broadcast.");
  const title = str(input.title, 150);
  const body = str(input.body, 10000);
  if (!title) errors.push("Add a title.");
  if (!body) errors.push("Add the message.");
  const channels = [...new Set((Array.isArray(input.channels) ? input.channels : []).filter((c) => CHANNEL_IDS.includes(c)))];
  const maintenance = type?.id === "maintenance";
  if (!channels.length && !maintenance) errors.push("Choose at least one channel.");
  const cta_url = str(input.cta_url, 500);
  if (cta_url && !(linkOk(cta_url) && !/\{\{/.test(cta_url))) errors.push("The button link must be an app path (/...) or an https:// address.");
  const send_at = iso(input.send_at);
  if (Number.isNaN(send_at)) errors.push("The send time is not a valid date.");
  else if (send_at && Date.parse(send_at) < now - 60000) errors.push("The send time is in the past. Choose a later time, or send now.");
  else if (send_at && Date.parse(send_at) > now + 366 * 86400000) errors.push("Schedule it within the next year.");
  let starts_at = null;
  let ends_at = null;
  if (maintenance) {
    starts_at = iso(input.starts_at);
    ends_at = iso(input.ends_at);
    if (!starts_at || Number.isNaN(starts_at)) errors.push("Set when the maintenance starts.");
    if (!ends_at || Number.isNaN(ends_at)) errors.push("Set when the maintenance ends.");
    if (starts_at && ends_at && !Number.isNaN(starts_at) && !Number.isNaN(ends_at)) {
      if (Date.parse(ends_at) <= Date.parse(starts_at)) errors.push("The maintenance must end after it starts.");
      else if (Date.parse(ends_at) < now) errors.push("The maintenance window is already over.");
    }
  }
  const o = input.options || {};
  const options = {
    popup_mode: POPUP_MODES.includes(o.popup_mode) ? o.popup_mode : "once",
    highlight_style: HIGHLIGHT_STYLES.includes(o.highlight_style) ? o.highlight_style : "banner",
    menu_path: str(o.menu_path, 200) || null,
    email_subject: str(o.email_subject, 200) || null,
  };
  if (channels.includes("highlight") && options.highlight_style === "menu" && !(options.menu_path && /^\//.test(options.menu_path))) errors.push("A highlighted menu item needs the menu path (for example /settings/billing).");
  return {
    broadcast: {
      type: type?.id || null, title, body, cta_label: str(input.cta_label, 40) || null, cta_url: cta_url || null, channels,
      audience: cleanAudience(input.audience),
      options, send_at: Number.isNaN(send_at) ? null : send_at, starts_at: Number.isNaN(starts_at) ? null : starts_at, ends_at: Number.isNaN(ends_at) ? null : ends_at,
    },
    errors,
  };
}

/** Maintenance window state for the banner: "upcoming" (announced), "active", or null (over / not announced yet). */
export function maintenanceState(b, now = Date.now()) {
  if (!b || b.type !== "maintenance" || !["scheduled", "sending", "sent"].includes(b.status)) return null;
  const start = Date.parse(b.starts_at || "");
  const end = Date.parse(b.ends_at || "");
  if (!Number.isFinite(start) || !Number.isFinite(end) || now >= end) return null;
  const announced = b.status !== "scheduled" || !b.send_at || Date.parse(b.send_at) <= now;
  if (now >= start) return "active";
  return announced ? "upcoming" : null;
}
