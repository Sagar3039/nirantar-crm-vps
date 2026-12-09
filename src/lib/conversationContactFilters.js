/**
 * The Conversations inbox's filters (the "Filters" drawer next to "Team inbox") - pure, unit-tested in
 * tests/conversation-inbox-ux.test.js.
 *
 * Like GoHighLevel (help.gohighlevel.com article 48001222121 "Overview of Conversation Filters", and the owner's own
 * GHL account): a drawer with rows of Filter Type / operator ("Is" / "Is not") / Value, joined by AND or OR, with
 * Clear, Cancel and Apply. GHL's types that this CRM has data for are offered (Assigned, Mention, Last Message Direction,
 * Last Message Channel, Tag), plus the Contacts page's contact fields "in a brief format" as the owner asked
 * (Contact Type, Source, DND) and two dates (last message, contact created; operators "After" / "Before").
 *
 *   filters = { match: "all" | "any", conditions: [{ type, op, value }] }
 *
 * Where it runs: the VPS (`GET /v1/accounts/:a/conversations?filters=<json>`, server/src/conversations/repo.js
 * listConversations, the same rules in server/src/conversations/model.js) finds every matching conversation of the
 * sub-account, paged - a sub-account with 170k contacts is never read into the browser. The page also applies
 * `matchesContactFilters` to the conversations it already holds, so a message that arrives after the server answered
 * is filtered at once, and so Firestore sub-accounts (no server query) still filter what is loaded.
 */
import { tagKey } from "./tagNames.js";

import { lt } from "./libText.js";
export const CONTACT_TYPES = [
  { value: "lead", get label() { return lt("conversationContactFilters.contact_types.lead", {}, "Lead"); } },
  { value: "prospect", get label() { return lt("conversationContactFilters.contact_types.prospect", {}, "Prospect"); } },
  { value: "customer", get label() { return lt("conversationContactFilters.contact_types.customer", {}, "Customer"); } },
  { value: "churned", get label() { return lt("conversationContactFilters.contact_types.churned", {}, "Churned"); } },
  { value: "unqualified", get label() { return lt("conversationContactFilters.contact_types.unqualified", {}, "Unqualified"); } },
];
export const CONTACT_SOURCES = ["website", "referral", "social_media", "cold_outreach", "paid_ads", "event", "other"].map((v) => ({
  value: v,
  get label() { return lt(`conversationContactFilters.sources.${v}`, {}, v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())); },
}));
export const FILTER_CHANNELS = [
  { value: "sms", label: "SMS" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "email", get label() { return lt("conversationContactFilters.filter_channels.email", {}, "Email"); } },
  { value: "call", get label() { return lt("conversationContactFilters.filter_channels.call", {}, "Calls"); } },
  { value: "live_chat", get label() { return lt("conversationContactFilters.filter_channels.live_chat", {}, "Website chat"); } },
  { value: "facebook", label: "Facebook" },
  { value: "instagram", label: "Instagram" },
];
export const DIRECTIONS = [{ value: "inbound", get label() { return lt("conversationContactFilters.directions.inbound", {}, "Inbound"); } }, { value: "outbound", get label() { return lt("conversationContactFilters.directions.outbound", {}, "Outbound"); } }];
// "Last Outbound Message Type" (server: conversations.last_outbound_kind) and SLA (server: the SLA clock).
export const OUTBOUND_KINDS = [
  { value: "manual", get label() { return lt("conversationContactFilters.outbound_kinds.manual", {}, "Manual"); } },
  { value: "workflow", get label() { return lt("conversationContactFilters.outbound_kinds.workflow", {}, "Workflow"); } },
  { value: "bulk", get label() { return lt("conversationContactFilters.outbound_kinds.bulk", {}, "Bulk action"); } },
  { value: "ai", get label() { return lt("conversationContactFilters.outbound_kinds.ai", {}, "AI agent"); } },
];
export const SLA_VALUES = [
  { value: "overdue", get label() { return lt("conversationContactFilters.sla_values.overdue", {}, "Overdue"); } },
  { value: "due_soon", get label() { return lt("conversationContactFilters.sla_values.due_soon", {}, "Due soon"); } },
  { value: "on_track", get label() { return lt("conversationContactFilters.sla_values.on_track", {}, "On track"); } },
  { value: "any", get label() { return lt("conversationContactFilters.sla_values.any", {}, "Running (any)"); } },
];
export const DND_VALUES = [{ value: "on", get label() { return lt("conversationContactFilters.dnd_values.on", {}, "On (any channel)"); } }, { value: "off", get label() { return lt("conversationContactFilters.dnd_values.off", {}, "Off"); } }];

const IS = [{ value: "is", get label() { return lt("conversationContactFilters.is.is", {}, "Is"); } }, { value: "is_not", get label() { return lt("conversationContactFilters.is.is_not", {}, "Is not"); } }];
const WHEN = [{ value: "after", get label() { return lt("conversationContactFilters.when.after", {}, "After"); } }, { value: "before", get label() { return lt("conversationContactFilters.when.before", {}, "Before"); } }];

/** The filter types, in the drawer's order. `values`: fixed choices; "tag" / "assigned" get theirs from the page. */
export const FILTER_TYPES = [
  { type: "assigned", get label() { return lt("conversationContactFilters.filter_types.assigned", {}, "Assigned"); }, ops: IS },
  { type: "tag", get label() { return lt("conversationContactFilters.filter_types.tag", {}, "Tag"); }, ops: IS },
  { type: "follower", get label() { return lt("conversationContactFilters.filter_types.follower", {}, "Follower"); }, ops: IS },
  { type: "mention", get label() { return lt("conversationContactFilters.filter_types.mention", {}, "Mention"); }, ops: [{ value: "is", get label() { return lt("conversationContactFilters.filter_types.is", {}, "Is"); } }] },
  { type: "channel", get label() { return lt("conversationContactFilters.filter_types.channel", {}, "Last Message Channel"); }, ops: IS, values: FILTER_CHANNELS },
  { type: "direction", get label() { return lt("conversationContactFilters.filter_types.direction", {}, "Last Message Direction"); }, ops: IS, values: DIRECTIONS },
  { type: "outbound_type", get label() { return lt("conversationContactFilters.filter_types.outbound_type", {}, "Last Outbound Message Type"); }, ops: IS, values: OUTBOUND_KINDS },
  { type: "sla", label: "SLA", ops: IS, values: SLA_VALUES },
  { type: "status", get label() { return lt("conversationContactFilters.filter_types.status", {}, "Contact Type"); }, ops: IS, values: CONTACT_TYPES },
  { type: "source", get label() { return lt("conversationContactFilters.filter_types.source", {}, "Source"); }, ops: IS, values: CONTACT_SOURCES },
  { type: "dnd", label: "DND", ops: [{ value: "is", get label() { return lt("conversationContactFilters.filter_types.is", {}, "Is"); } }], values: DND_VALUES },
  { type: "last_message", get label() { return lt("conversationContactFilters.filter_types.last_message", {}, "Last Message Date"); }, ops: WHEN, date: true },
  { type: "created", get label() { return lt("conversationContactFilters.filter_types.created", {}, "Contact Created"); }, ops: WHEN, date: true },
];
export const filterTypeOf = (type) => FILTER_TYPES.find((t) => t.type === type) || null;
export const MAX_CONDITIONS = 12;

export function emptyContactFilters() {
  return { match: "all", conditions: [] };
}

const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));

/** One condition, cleaned; null when it is incomplete or unknown (a half-filled drawer row is simply ignored). */
export function cleanCondition(c) {
  const def = filterTypeOf(c?.type);
  if (!def) return null;
  const op = def.ops.some((o) => o.value === c.op) ? c.op : def.ops[0].value;
  const value = String(c?.value ?? "").trim().slice(0, 200);
  if (!value) return null;
  if (def.date && !isDay(value)) return null;
  if (def.values && !def.values.some((v) => v.value === value)) return null;
  return { type: def.type, op, value };
}

/** Any input -> { match, conditions } with only complete conditions. */
export function normalizeContactFilters(f) {
  const conditions = (Array.isArray(f?.conditions) ? f.conditions : []).map(cleanCondition).filter(Boolean).slice(0, MAX_CONDITIONS);
  return { match: f?.match === "any" ? "any" : "all", conditions };
}

export const countContactFilters = (f) => normalizeContactFilters(f).conditions.length;
export const hasContactFilters = (f) => countContactFilters(f) > 0;

/** "Tag is not VIP", "Assigned is Me", "Last Message Date after 2026-11-01". `members`: [{ uid, name, email }]. */
export function conditionLabel(c, { members = [] } = {}) {
  const def = filterTypeOf(c.type);
  let value = def.values?.find((v) => v.value === c.value)?.label || c.value;
  if (c.type === "assigned" || c.type === "mention" || c.type === "follower") {
    const m = members.find((p) => (p.uid || p.id) === c.value);
    value = c.value === "me" ? "Me" : c.value === "none" ? "Unassigned" : m?.name || m?.display_name || m?.email || "Team member";
  }
  const op = def.ops.find((o) => o.value === c.op)?.label.toLowerCase() || c.op;
  return `${def.label} ${op} ${value}`;
}

/** One chip per active condition: [{ key, label, clear }] where `clear` is the filters without it. */
export function contactFilterChips(f, opts = {}) {
  const x = normalizeContactFilters(f);
  return x.conditions.map((c, i) => ({
    key: `${i}:${c.type}:${c.op}:${c.value}`,
    label: conditionLabel(c, opts),
    clear: { ...x, conditions: x.conditions.filter((_, j) => j !== i) },
  }));
}

/** Start of a local calendar day (ms); `end` = start of the NEXT day (exclusive bound). */
export function dayBound(d, { end = false } = {}) {
  if (!isDay(d)) return null;
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(y, m - 1, dd + (end ? 1 : 0)).getTime();
}

const timeOf = (v) => {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return v;
  const t = typeof v?.toDate === "function" ? v.toDate().getTime() : Date.parse(v);
  return Number.isFinite(t) ? t : 0;
};

/** Is Do Not Disturb on for any channel? (contact.dnd may be a boolean or an object, plus dnd_settings.) */
export function contactHasDnd(c) {
  if (!c) return false;
  if (c.dnd === true) return true;
  const objs = [c.dnd && typeof c.dnd === "object" ? c.dnd : {}, c.dnd_settings && typeof c.dnd_settings === "object" ? c.dnd_settings : {}];
  return objs.some((o) => Object.values(o).some((v) => v === true));
}

const CONTACT_TYPES_SET = new Set(["assigned", "tag", "status", "source", "dnd", "created", "follower"]);

/** Does one condition hold? Same rules as the server's SQL (server/src/conversations/model.js). */
export function conditionMatches(c, contact, last, { myUid = null, isMine = null, thread = null, summary = null, sla = null } = {}) {
  // A conversation that is not a saved contact has empty contact fields (the server: no contacts row).
  if (CONTACT_TYPES_SET.has(c.type) && (!contact || contact._unsaved)) contact = {};
  const neg = c.op === "is_not";
  const holds = (b) => (neg ? !b : b);
  switch (c.type) {
    case "tag": return holds((contact.tags || []).some((t) => tagKey(t) === tagKey(c.value)));
    case "assigned": {
      const a = contact.assigned_to || "";
      const is = c.value === "none" ? !a : c.value === "me" ? (isMine ? isMine(a) : Boolean(a) && a === myUid) : a === c.value;
      return holds(is);
    }
    case "status": return holds((contact.status || "") === c.value);
    case "source": return holds((contact.source || "") === c.value);
    case "dnd": return contactHasDnd(contact) === (c.value === "on");
    case "created": {
      const t = timeOf(contact.created_date || contact.created_at);
      if (!t) return false;
      return c.op === "after" ? t >= dayBound(c.value) : t < dayBound(c.value);
    }
    case "mention": {
      // A teammate @mentioned in one of the conversation's internal comments (the loaded ones; the server checks all).
      const uid = c.value === "me" ? myUid : c.value;
      return Boolean(uid) && (thread || []).some((m) => m?.type === "note" && Array.isArray(m.mentions) && m.mentions.includes(uid));
    }
    case "follower": {
      // contacts.extra.followers (uids); "me" = the person looking
      const uid = c.value === "me" ? myUid : c.value;
      const followers = Array.isArray(contact?.followers) ? contact.followers : Array.isArray(contact?.extra?.followers) ? contact.extra.followers : [];
      return holds(Boolean(uid) && followers.includes(uid));
    }
    // Known from the server's summary of the conversation (useInboxSummaries); unknown = left to the server's answer.
    case "outbound_type": return summary?.last_outbound_kind ? holds(summary.last_outbound_kind === c.value) : false;
    case "sla": {
      if (!summary) return false;
      const running = Boolean(sla);
      const is = c.value === "any" ? running : running && sla.status === c.value;
      return holds(is);
    }
    case "channel": return last ? holds((last.type || "sms") === c.value) : neg;
    case "direction": {
      if (!last) return neg;
      const inbound = last.direction ? last.direction === "inbound" : Boolean(last.isIncoming);
      return holds(inbound === (c.value === "inbound"));
    }
    case "last_message": {
      const t = last ? timeOf(last.timestamp ?? last.rawDate ?? last.created_date) : 0;
      if (!t) return false;
      return c.op === "after" ? t >= dayBound(c.value) : t < dayBound(c.value);
    }
    default: return true;
  }
}

/**
 * Does this conversation match? `contact` is the inbox row's contact, `last` its newest message (inbox shape:
 * { type, direction | isIncoming, timestamp }). `isMine(assignedTo)` decides "Me" (uids, legacy email / name owners).
 */
export function matchesContactFilters(contact, last, f, opts = {}) {
  const x = normalizeContactFilters(f);
  if (!x.conditions.length) return true;
  const each = (c) => conditionMatches(c, contact, last, opts);
  return x.match === "any" ? x.conditions.some(each) : x.conditions.every(each);
}

/**
 * The `filters` query value of `GET /v1/accounts/:a/conversations` (JSON). Dates go as instants of the person's own
 * calendar days ("after 2026-11-01" = from local midnight of that day); "me" goes as their uid.
 */
export function contactFilterQuery(f, { myUid = null } = {}) {
  const x = normalizeContactFilters(f);
  if (!x.conditions.length) return {};
  const conditions = x.conditions.map((c) => {
    if (c.type === "assigned" && c.value === "me") return { ...c, value: myUid || "none" };
    if (c.type === "mention" && c.value === "me") return { ...c, value: myUid || "" };
    if (c.type === "follower" && c.value === "me") return { ...c, value: myUid || "" };
    if (c.type === "last_message" || c.type === "created") return { ...c, value: new Date(dayBound(c.value)).toISOString() };
    return c;
  });
  return { filters: JSON.stringify({ match: x.match, conditions }) };
}
