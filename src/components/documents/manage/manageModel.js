/**
 * Documents & Contracts management screens: pure helpers (no Firebase, no React) so node tests can cover them.
 * List buckets / filters / sorting, recipient progress, document value, new drafts and duplicates, the send form
 * (recipients per role, signing order, reminders, expiry, payment after signing) and the activity timeline labels.
 * The shared data contract lives in ../documentModel.js.
 */
import {
  STATUSES, STATUS_LABEL, DEFAULT_ROLES, newId, newBlock, fieldsOf, fieldsForRole, pricingTotals, sendIssues, canSignNow,
} from "../documentModel.js";

/* ------------------------------------------------------------------ status ------------------------------------------------------------------ */

export const STATUS_TONE = {
  draft: "neutral", sent: "blue", viewed: "blue", partially_signed: "amber", completed: "green",
  declined: "red", voided: "neutral", expired: "amber",
};

export const statusLabel = (s) => STATUS_LABEL[s] || STATUS_LABEL.draft;

export const RECIPIENT_STATUS_LABEL = { pending: "Not sent yet", sent: "Sent", viewed: "Viewed", signed: "Signed", declined: "Declined", undelivered: "Not delivered" };
export const RECIPIENT_STATUS_TONE = { pending: "neutral", sent: "blue", viewed: "blue", signed: "green", declined: "red", undelivered: "red" };

/**
 * The server records what really happened when it emailed / texted a recipient (functions/src/documents/context.js
 * recordDelivery): recipient.delivery = { status: "sent" | "failed", kind, at, channels, reason }. A recipient whose
 * link went out but whose message failed (and who hasn't opened it some other way) is "Not delivered", with the reason.
 * -> { undelivered, reason, at }
 */
export function recipientDelivery(r) {
  const d = r?.delivery;
  const undelivered = Boolean(d && d.status === "failed" && r.status === "sent");
  return { undelivered, reason: undelivered ? String(d.reason || "The message couldn't be delivered.") : "", at: d?.at || null };
}

/** The status shown for a recipient: their signing status, or "undelivered" when the message to them failed. */
export const recipientDisplayStatus = (r) => (recipientDelivery(r).undelivered ? "undelivered" : r?.status || "pending");

const WAITING = ["sent", "viewed", "partially_signed"];
export const statusOf = (doc) => (STATUSES.includes(doc?.status) ? doc.status : "draft");
export const isDraft = (doc) => statusOf(doc) === "draft";
export const isWaiting = (doc) => WAITING.includes(statusOf(doc));
/** Only drafts and voided documents may be deleted (everything else keeps its audit trail). */
export const canDeleteDocument = (doc) => ["draft", "voided"].includes(statusOf(doc));
export const canVoidDocument = (doc) => isWaiting(doc);
export const canRemindDocument = (doc) => isWaiting(doc);

/**
 * The Document collection also holds files uploaded on a contact's Documents tab ({ title, category, url }). Those are
 * not e-signature documents: e-signature documents always carry a `blocks` array.
 */
export function isSignDocument(d) {
  return Boolean(d) && Array.isArray(d.blocks);
}

/* ------------------------------------------------------------------ list buckets ------------------------------------------------------------------ */

export const DOC_BUCKETS = [
  { key: "all", label: "All" }, // i18n-ignore: English fallback; shown translated through documents:model.*
  { key: "drafts", label: "Drafts" }, // i18n-ignore: English fallback; shown translated through documents:model.*
  { key: "waiting", label: "Waiting for others" }, // i18n-ignore: English fallback; shown translated through documents:model.*
  { key: "completed", label: "Completed" }, // i18n-ignore: English fallback; shown translated through documents:model.*
  { key: "closed", label: "Declined, voided or expired" }, // i18n-ignore: English fallback; shown translated through documents:model.*
];

export function bucketOf(doc) {
  const s = statusOf(doc);
  if (s === "draft") return "drafts";
  if (WAITING.includes(s)) return "waiting";
  if (s === "completed") return "completed";
  return "closed";
}

export function bucketCounts(docs = []) {
  const counts = { all: 0, drafts: 0, waiting: 0, completed: 0, closed: 0 };
  for (const d of docs) {
    counts.all += 1;
    counts[bucketOf(d)] += 1;
  }
  return counts;
}

/* ------------------------------------------------------------------ dates ------------------------------------------------------------------ */

/** Milliseconds for an ISO string, a Firestore Timestamp (client or serialized admin), a Date or a number; 0 if none. */
export function toMillis(v) {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (v instanceof Date) return v.getTime() || 0;
  if (typeof v.toMillis === "function") return v.toMillis();
  if (typeof v.seconds === "number") return v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1e6);
  if (typeof v._seconds === "number") return v._seconds * 1000 + Math.floor((v._nanoseconds || 0) / 1e6);
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : 0;
}

/** "YYYY-MM-DD" in local time (what <input type="date"> gives). */
export function dayKey(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** The end of a local calendar day ("YYYY-MM-DD") as an ISO string; null for blank / invalid input. */
export function endOfDayIso(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ""));
  if (!m) return null;
  const [y, mo, da] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  const d = new Date(y, mo, da, 23, 59, 59, 0);
  // new Date() rolls 2026-13-99 over into a later date; refuse it instead.
  if (!Number.isFinite(d.getTime()) || d.getFullYear() !== y || d.getMonth() !== mo || d.getDate() !== da) return null;
  return d.toISOString();
}

/** The most recent thing that happened to a document (sent, viewed, signed, edited...). */
export function lastActivityAt(doc) {
  const times = [doc?.updated_at, doc?.created_at, doc?.sent_at, doc?.completed_at, doc?.voided_at, doc?.declined_at, doc?.last_event_at];
  for (const r of doc?.recipients || []) times.push(r.sent_at, r.viewed_at, r.signed_at, r.declined_at);
  return Math.max(0, ...times.map(toMillis));
}

/** Sent date for sent documents, created date for drafts (what the date range filter and the "Sent" column use). */
export const listDateOf = (doc) => toMillis(doc?.sent_at) || toMillis(doc?.created_at);

/* ------------------------------------------------------------------ recipients + value ------------------------------------------------------------------ */

/** Recipients whose role has fields to fill (the ones who sign); everyone when no role has fields. */
export function signersOf(doc) {
  const recipients = doc?.recipients || [];
  const signers = recipients.filter((r) => fieldsForRole(doc?.blocks, r.role_id).length > 0);
  return signers.length ? signers : recipients;
}

/** { signed, total, label } e.g. { 2, 3, "2/3 signed" }. */
export function recipientProgress(doc) {
  const signers = signersOf(doc);
  const signed = signers.filter((r) => r.status === "signed").length;
  return { signed, total: signers.length, label: signers.length ? `${signed}/${signers.length} signed` : "No recipients" }; // i18n-ignore: English fallback; shown translated through documents:model.*
}

/** Recipients who still have to act (not signed / declined); with sequential signing only those whose turn it is. */
export function pendingSigners(doc, { onlyCurrent = false } = {}) {
  const list = signersOf(doc).filter((r) => r.status !== "signed" && r.status !== "declined");
  return onlyCurrent ? list.filter((r) => canSignNow(doc, r.id)) : list;
}

/** Selected items of every pricing table plus totals: { items, subtotal, discount, tax, total, currency, currencies, hasPricing }. */
export function pricingSummary(blocks = [], fallbackCurrency = "USD") {
  const pricing = (blocks || []).filter((b) => b?.type === "pricing");
  const sum = { subtotal: 0, discount: 0, tax: 0, total: 0 };
  const items = [];
  const currencies = new Set();
  for (const b of pricing) {
    const t = pricingTotals(b);
    for (const k of Object.keys(sum)) sum[k] += t[k];
    if (b.currency) currencies.add(String(b.currency).toUpperCase());
    for (const i of b.items || []) {
      if (i.optional && !i.selected) continue;
      items.push({
        product_id: i.product_id || null,
        name: String(i.name || "").trim() || "Item",
        quantity: Number(i.quantity) || 0,
        unit_price: Number(i.unit_price) || 0,
      });
    }
  }
  const round = (n) => Math.round(n * 100) / 100;
  return {
    items,
    subtotal: round(sum.subtotal),
    discount: round(sum.discount),
    tax: round(sum.tax),
    total: round(sum.total),
    currency: [...currencies][0] || String(fallbackCurrency || "USD").toUpperCase(),
    currencies: [...currencies],
    hasPricing: pricing.length > 0,
  };
}

/** The document's value (pricing tables total) for the list. */
export function documentValue(doc, fallbackCurrency = "USD") {
  const s = pricingSummary(doc?.blocks, doc?.payment?.currency || fallbackCurrency);
  return { total: s.total, currency: s.currency, hasPricing: s.hasPricing };
}

export function formatMoney(amount, currency = "USD") {
  const n = Number(amount) || 0;
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency", currency, currencyDisplay: "narrowSymbol", maximumFractionDigits: Number.isInteger(n) ? 0 : 2,
    }).format(n);
  } catch {
    return `${currency} ${n.toLocaleString()}`;
  }
}

/* ------------------------------------------------------------------ contacts ------------------------------------------------------------------ */

export function contactLabel(c) {
  if (!c) return "";
  const full = `${c.first_name || ""} ${c.last_name || ""}`.trim();
  return full || String(c.name || c.full_name || c.company_name || c.company || c.email || c.phone || "").trim() || "Unnamed contact";
}

/** Who the document is for: the linked contact's name, else the client recipient's name. */
export function contactNameOf(doc, contactsById = {}) {
  const c = doc?.contact_id ? contactsById[doc.contact_id] : null;
  if (c) return contactLabel(c);
  const r = (doc?.recipients || []).find((x) => x.contact_id && x.contact_id === doc?.contact_id) || (doc?.recipients || [])[0];
  return r?.name || "";
}

/* ------------------------------------------------------------------ filter + sort ------------------------------------------------------------------ */

/**
 * opts: { bucket, q, status, kind, from, to, contactName(doc) }. from / to are "YYYY-MM-DD" (inclusive) and apply to
 * the sent date (created date for drafts).
 */
export function filterDocuments(docs = [], opts = {}) {
  const { bucket = "all", q = "", status = "", kind = "", from = "", to = "", contactName = () => "" } = opts;
  const needle = String(q || "").trim().toLowerCase();
  return docs.filter((d) => {
    if (bucket !== "all" && bucketOf(d) !== bucket) return false;
    if (status && statusOf(d) !== status) return false;
    if (kind && (d.kind || "other") !== kind) return false;
    if (from || to) {
      const day = dayKey(listDateOf(d));
      if (!day) return false;
      if (from && day < from) return false;
      if (to && day > to) return false;
    }
    if (needle) {
      const hay = [d.name, contactName(d), ...(d.recipients || []).flatMap((r) => [r.name, r.email, r.phone])]
        .filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export const SORT_KEYS = ["name", "contact", "status", "value", "sent", "activity"];

export function sortDocuments(rows = [], sort = { key: "activity", dir: "desc" }, { contactName = () => "" } = {}) {
  const dir = sort.dir === "asc" ? 1 : -1;
  const val = {
    name: (d) => String(d.name || "").toLowerCase(),
    contact: (d) => String(contactName(d) || "").toLowerCase(),
    status: (d) => STATUSES.indexOf(statusOf(d)),
    value: (d) => documentValue(d).total,
    sent: (d) => listDateOf(d),
    activity: (d) => lastActivityAt(d),
  }[sort.key] || ((d) => lastActivityAt(d));
  return [...rows].sort((a, b) => {
    const x = val(a);
    const y = val(b);
    if (x < y) return -1 * dir;
    if (x > y) return 1 * dir;
    return String(a.id || "").localeCompare(String(b.id || ""));
  });
}

export function filterTemplates(templates = [], q = "") {
  const needle = String(q || "").trim().toLowerCase();
  return templates
    .filter((t) => !t.deleted_at)
    .filter((t) => !needle || `${t.name || ""} ${t.kind || ""}`.toLowerCase().includes(needle))
    .sort((a, b) => toMillis(b.updated_at || b.created_at) - toMillis(a.updated_at || a.created_at));
}

/* ------------------------------------------------------------------ new drafts ------------------------------------------------------------------ */

const cloneJson = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

export function blankBlocks(name) {
  return [newBlock("heading", { text: String(name || "").trim() || "Untitled document", level: 1 }), newBlock("text", { html: "<p></p>" })];
}

export function contactRecipient(contact, roleId = "client", order = 1) {
  return {
    id: newId("rcp"),
    role_id: roleId,
    contact_id: contact?.id || null,
    name: contact ? contactLabel(contact) : "",
    email: String(contact?.email || "").trim(),
    phone: String(contact?.phone || "").trim(),
    order,
    status: "pending",
    channel: "email",
  };
}

const DEFAULT_REMINDERS = { enabled: false, every_days: 3, max: 3 };

function remindersFrom(settings) {
  const r = settings?.reminders || {};
  return {
    enabled: Boolean(r.enabled),
    every_days: clampInt(r.every_days, 1, 30, DEFAULT_REMINDERS.every_days),
    max: clampInt(r.max, 1, 10, DEFAULT_REMINDERS.max),
  };
}

function clampInt(v, min, max, fallback) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * A new Document draft (client write): from a template (blocks + roles copied, never shared) or blank, with the contact
 * prefilled as the "client" recipient.
 */
export function buildDocumentDraft({
  template = null, name = "", kind = "", contact = null, opportunityId = null, accountId, agencyId = null, uid = null,
  currency = "USD", now = new Date().toISOString(),
} = {}) {
  const roles = cloneJson(template?.roles?.length ? template.roles : DEFAULT_ROLES);
  const finalName = String(name || "").trim() || String(template?.name || "").trim() || "Untitled document";
  const blocks = template ? cloneJson(template.blocks || []) : blankBlocks(finalName);
  const clientRole = roles.find((r) => r.id === "client") || roles[0];
  return {
    sub_account_id: accountId,
    agency_id: agencyId || null,
    name: finalName,
    kind: kind || template?.kind || "contract",
    template_id: template?.id || null,
    contact_id: contact?.id || null,
    opportunity_id: opportunityId || null,
    status: "draft",
    blocks,
    roles,
    recipients: contact && clientRole ? [contactRecipient(contact, clientRole.id, 1)] : [],
    signing_order: template?.settings?.signing_order === "sequential" ? "sequential" : "parallel",
    expires_at: null,
    reminders: remindersFrom(template?.settings),
    reminder_count: 0,
    message: String(template?.settings?.message || ""),
    payment: { enabled: false, items: [], currency: String(currency || "USD").toUpperCase(), collect: "after_signing" },
    created_by: uid || null,
    created_at: now,
    updated_at: now,
  };
}

/** A fresh draft copied from any document (statuses, signing data, server fields and the invoice are dropped). */
export function duplicateDocumentData(doc, { uid = null, now = new Date().toISOString() } = {}) {
  const recipients = (doc?.recipients || []).map((r, i) => ({
    id: newId("rcp"),
    role_id: r.role_id,
    contact_id: r.contact_id || null,
    ...(r.user_id ? { user_id: r.user_id } : {}),
    name: r.name || "",
    email: r.email || "",
    phone: r.phone || "",
    order: r.order || i + 1,
    status: "pending",
    channel: r.channel || "email",
  }));
  const payment = doc?.payment || {};
  return {
    sub_account_id: doc.sub_account_id,
    agency_id: doc.agency_id || null,
    name: `${String(doc?.name || "Untitled document").trim()} (copy)`,
    kind: doc?.kind || "contract",
    template_id: doc?.template_id || null,
    contact_id: doc?.contact_id || null,
    opportunity_id: doc?.opportunity_id || null,
    status: "draft",
    blocks: cloneJson(doc?.blocks || []),
    roles: cloneJson(doc?.roles?.length ? doc.roles : DEFAULT_ROLES),
    recipients,
    signing_order: doc?.signing_order === "sequential" ? "sequential" : "parallel",
    expires_at: null,
    reminders: remindersFrom({ reminders: doc?.reminders }),
    reminder_count: 0,
    message: String(doc?.message || ""),
    payment: { enabled: Boolean(payment.enabled), items: cloneJson(payment.items || []), currency: payment.currency || "USD", collect: "after_signing" },
    created_by: uid || null,
    created_at: now,
    updated_at: now,
  };
}

export function blankTemplateData({ accountId, agencyId = null, uid = null, name = "Untitled template", kind = "contract", now = new Date().toISOString() } = {}) {
  return {
    sub_account_id: accountId,
    agency_id: agencyId || null,
    name,
    kind,
    blocks: [
      ...blankBlocks(name),
      newBlock("field", { field: { kind: "signature", label: "Client signature", role_id: "client", required: true } }), // i18n-ignore: default label stored in the document (customer data once saved)
    ],
    roles: cloneJson(DEFAULT_ROLES),
    settings: {},
    created_by: uid || null,
    created_at: now,
    updated_at: now,
  };
}

export function duplicateTemplateData(t, { uid = null, now = new Date().toISOString() } = {}) {
  return {
    sub_account_id: t.sub_account_id,
    agency_id: t.agency_id || null,
    name: `${String(t?.name || "Untitled template").trim()} (copy)`,
    kind: t?.kind || "contract",
    blocks: cloneJson(t?.blocks || []),
    roles: cloneJson(t?.roles?.length ? t.roles : DEFAULT_ROLES),
    settings: cloneJson(t?.settings || {}),
    created_by: uid || null,
    created_at: now,
    updated_at: now,
  };
}

/** "Save as template" from a document. */
export function templateFromDocument(doc, { uid = null, now = new Date().toISOString() } = {}) {
  return {
    sub_account_id: doc.sub_account_id,
    agency_id: doc.agency_id || null,
    name: String(doc?.name || "Untitled template").trim(),
    kind: doc?.kind || "contract",
    blocks: cloneJson(doc?.blocks || []),
    roles: cloneJson(doc?.roles?.length ? doc.roles : DEFAULT_ROLES),
    settings: { signing_order: doc?.signing_order || "parallel", reminders: remindersFrom({ reminders: doc?.reminders }) },
    created_by: uid || null,
    created_at: now,
    updated_at: now,
  };
}

/** The part of a document / template the editor changes: { name, kind, blocks, roles }. */
export function editorValueOf(d) {
  return {
    name: String(d?.name || ""),
    kind: d?.kind || "contract",
    blocks: Array.isArray(d?.blocks) ? d.blocks : [],
    roles: d?.roles?.length ? d.roles : cloneJson(DEFAULT_ROLES),
  };
}

/* ------------------------------------------------------------------ send form ------------------------------------------------------------------ */

const roleHasFields = (doc, roleId) => fieldsForRole(doc?.blocks, roleId).length > 0;

/**
 * The Send dialog's starting state. One recipient row per role that has fields (kept from the draft when present, the
 * contact prefilled for "client"), plus rows the draft already had for roles without fields.
 * Recipient rows: { id, role_id, source: "contact" | "team", contact_id, user_id, name, email, phone, channel }.
 */
export function initialSendForm(doc, { contact = null, currency = "USD", today = new Date() } = {}) {
  const roles = doc?.roles?.length ? doc.roles : DEFAULT_ROLES;
  const existing = [...(doc?.recipients || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
  const rows = [];
  const used = new Set();
  for (const r of existing) {
    if (!roles.some((x) => x.id === r.role_id) || used.has(r.id)) continue;
    used.add(r.id);
    rows.push(rowFromRecipient(r));
  }
  for (const role of roles) {
    if (rows.some((r) => r.role_id === role.id) || !roleHasFields(doc, role.id)) continue;
    if (role.id === "client" && contact) rows.push(rowFromRecipient(contactRecipient(contact, role.id)));
    else rows.push(blankRow(role.id));
  }
  const pay = pricingSummary(doc?.blocks, doc?.payment?.currency || currency);
  const exp = toMillis(doc?.expires_at);
  return {
    recipients: rows,
    signing_order: doc?.signing_order === "sequential" ? "sequential" : "parallel",
    message: String(doc?.message || ""),
    expires_on: exp && exp > today.getTime() ? dayKey(exp) : "",
    reminders: remindersFrom({ reminders: doc?.reminders }),
    payment_enabled: Boolean(doc?.payment?.enabled) && pay.total > 0,
  };
}

function rowFromRecipient(r) {
  return {
    id: r.id || newId("rcp"),
    role_id: r.role_id,
    source: r.user_id ? "team" : "contact",
    contact_id: r.contact_id || null,
    user_id: r.user_id || null,
    name: r.name || "",
    email: r.email || "",
    phone: r.phone || "",
    channel: ["email", "sms", "both"].includes(r.channel) ? r.channel : "email",
  };
}

export function blankRow(roleId) {
  return {
    id: newId("rcp"), role_id: roleId, source: roleId === "company" ? "team" : "contact",
    contact_id: null, user_id: null, name: "", email: "", phone: "", channel: "email",
  };
}

/** Moves item `from` to index `to` (drag and drop / move up / move down). */
export function moveItem(list, from, to) {
  const out = [...list];
  if (from < 0 || from >= out.length || to < 0 || to >= out.length || from === to) return out;
  const [it] = out.splice(from, 1);
  out.splice(to, 0, it);
  return out;
}

/** The Document fields written just before documentSend (the draft keeps them if you "Save for later"). */
export function sendPatch(doc, form, { currency = "USD", now = new Date().toISOString() } = {}) {
  const pay = pricingSummary(doc?.blocks, doc?.payment?.currency || currency);
  const recipients = (form.recipients || []).map((r, i) => ({
    id: r.id || newId("rcp"),
    role_id: r.role_id,
    contact_id: r.source === "contact" ? r.contact_id || null : null,
    ...(r.source === "team" && r.user_id ? { user_id: r.user_id } : {}),
    name: String(r.name || "").trim(),
    email: String(r.email || "").trim(),
    phone: String(r.phone || "").trim(),
    order: i + 1,
    status: "pending",
    channel: ["email", "sms", "both"].includes(r.channel) ? r.channel : "email",
  }));
  const paymentOn = Boolean(form.payment_enabled) && pay.total > 0;
  return {
    recipients,
    signing_order: form.signing_order === "sequential" ? "sequential" : "parallel",
    message: String(form.message || "").trim(),
    expires_at: endOfDayIso(form.expires_on),
    reminders: {
      enabled: Boolean(form.reminders?.enabled),
      every_days: clampInt(form.reminders?.every_days, 1, 30, DEFAULT_REMINDERS.every_days),
      max: clampInt(form.reminders?.max, 1, 10, DEFAULT_REMINDERS.max),
    },
    payment: {
      ...(doc?.payment || {}),
      enabled: paymentOn,
      items: paymentOn ? pay.items : [],
      currency: pay.currency,
      collect: "after_signing",
    },
    updated_at: now,
  };
}

/** Everything that stops the Send dialog from sending (the shared sendIssues plus the dialog's own checks). */
export function sendFormIssues(doc, form, { currency = "USD", now = new Date() } = {}) {
  const patch = sendPatch(doc, form, { currency, now: now.toISOString() });
  const issues = sendIssues({ ...doc, recipients: patch.recipients });
  if (!patch.recipients.length) issues.push("Add at least one recipient.");
  const roles = new Set((doc?.roles || []).map((r) => r.id));
  if (patch.recipients.some((r) => !roles.has(r.role_id))) issues.push("Every recipient needs a role from this document.");
  if (form.expires_on) {
    const at = toMillis(patch.expires_at);
    if (!at) issues.push("Pick a valid expiry date.");
    else if (at <= now.getTime()) issues.push("Pick an expiry date in the future.");
  }
  if (form.reminders?.enabled) {
    const every = Number(form.reminders.every_days);
    const max = Number(form.reminders.max);
    if (!Number.isInteger(every) || every < 1 || every > 30) issues.push("Send reminders every 1 to 30 days.");
    if (!Number.isInteger(max) || max < 1 || max > 10) issues.push("Send between 1 and 10 reminders.");
  }
  if (form.payment_enabled) {
    const pay = pricingSummary(doc?.blocks, currency);
    if (!pay.hasPricing) issues.push("Payment after signing needs a pricing table in the document.");
    else if (pay.total <= 0) issues.push("Payment after signing needs a pricing total above zero.");
    if (pay.currencies.length > 1) issues.push("All pricing tables must use the same currency to collect payment.");
  }
  return Array.from(new Set(issues));
}

/* ------------------------------------------------------------------ activity ------------------------------------------------------------------ */

export const EVENT_LABEL = {
  created: "Created", sent: "Sent", viewed: "Viewed", signed: "Signed", declined: "Declined", completed: "Completed",
  voided: "Voided", expired: "Expired", reminder: "Reminder sent", resent: "Sent again", downloaded: "Downloaded", paid: "Paid",
};

export const EVENT_TONE = {
  created: "neutral", sent: "blue", viewed: "blue", signed: "green", declined: "red", completed: "green",
  voided: "neutral", expired: "amber", reminder: "blue", resent: "blue", downloaded: "neutral", paid: "green",
};

/** "iPhone · Safari", "Windows · Chrome"... from a user agent string; "" when unknown. */
export function deviceFromUserAgent(ua) {
  const s = String(ua || "");
  if (!s) return "";
  const device = /iPad/.test(s) ? "iPad"
    : /iPhone/.test(s) ? "iPhone"
    : /Android/.test(s) ? (/Mobile/.test(s) ? "Android phone" : "Android tablet")
    : /Windows/.test(s) ? "Windows"
    : /Macintosh|Mac OS X/.test(s) ? "Mac"
    : /CrOS/.test(s) ? "Chromebook"
    : /Linux/.test(s) ? "Linux"
    : "";
  const browser = /Edg\//.test(s) ? "Edge"
    : /OPR\/|Opera/.test(s) ? "Opera"
    : /SamsungBrowser/.test(s) ? "Samsung Internet"
    : /Firefox\/|FxiOS/.test(s) ? "Firefox"
    : /Chrome\/|CriOS/.test(s) ? "Chrome"
    : /Safari\//.test(s) ? "Safari"
    : "";
  return [device, browser].filter(Boolean).join(" · ");
}

function detailText(detail) {
  if (detail == null) return "";
  if (typeof detail === "string") return detail;
  if (typeof detail === "object") return String(detail.reason || detail.message || detail.note || "");
  return String(detail);
}

/** { title, who, detail, device, at } for one DocumentEvent row. */
export function describeEvent(ev, recipientsById = {}) {
  const r = ev?.recipient_id ? recipientsById[ev.recipient_id] : null;
  const type = EVENT_LABEL[ev?.type] ? ev.type : "created";
  const detail = detailText(ev?.detail);
  let title = EVENT_LABEL[type];
  if (type === "paid" && ev?.detail && typeof ev.detail === "object" && ev.detail.amount != null) {
    title = `Paid ${formatMoney(ev.detail.amount, ev.detail.currency || "USD")}`;
  }
  return {
    type,
    title,
    who: r?.name || (typeof ev?.detail === "object" && ev.detail?.name) || "",
    detail: type === "paid" ? "" : detail,
    device: type === "viewed" || type === "signed" ? deviceFromUserAgent(ev?.user_agent) : "",
    at: toMillis(ev?.at),
  };
}

export function sortEvents(events = []) {
  return [...events].sort((a, b) => toMillis(b.at) - toMillis(a.at));
}

/** field_values { [fieldId]: { value, recipient_id, at } } -> { [fieldId]: value } (what the renderer takes). */
export function flattenFieldValues(fieldValues) {
  const out = {};
  for (const [k, v] of Object.entries(fieldValues || {})) out[k] = v && typeof v === "object" && "value" in v ? v.value : v;
  return out;
}

/** Counts shown on a template card: { blocks, fields, signatures, roles }. */
export function templateStats(t) {
  const fields = fieldsOf(t?.blocks);
  return {
    blocks: (t?.blocks || []).length,
    fields: fields.length,
    signatures: fields.filter((f) => f.kind === "signature" || f.kind === "initials").length,
    roles: (t?.roles || []).filter((r) => fields.some((f) => f.role_id === r.id)).map((r) => r.label),
  };
}

/** Plain text of a rich-text block (for previews and search). */
export function stripHtml(html) {
  return String(html || "")
    .replace(/<\s*(br|\/p|\/div|\/li|\/h\d)\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}
