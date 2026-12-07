/**
 * Documents & Contracts (GoHighLevel-style proposals, contracts and e-signature): the shared model. Pure JS, no
 * imports from Firebase, so node tests and the server mirror (functions/src/documents/model.js) can use the same rules.
 *
 * COLLECTIONS
 *   DocumentTemplate  { sub_account_id, agency_id, name, kind: "contract"|"proposal"|"agreement"|"other",
 *                       blocks: Block[], roles: Role[], settings, created_by, created_at, updated_at, deleted_at? }
 *   Document          { sub_account_id, agency_id, name, kind, template_id?, contact_id, opportunity_id?,
 *                       status: STATUS, blocks: Block[] (merge tags resolved at send), roles: Role[],
 *                       recipients: Recipient[], signing_order: "parallel"|"sequential",
 *                       expires_at?, reminders: { enabled, every_days, max }, reminder_count,
 *                       payment: { enabled, items: [{product_id?, name, quantity, unit_price}], currency,
 *                                  invoice_id?, collect: "after_signing" },
 *                       field_values: { [fieldId]: { value, recipient_id, at } }  (server-written),
 *                       sent_at, completed_at, voided_at, void_reason, declined_at, decline_reason,
 *                       final_hash (sha256 of the completed content), created_by, created_at, updated_at }
 *   DocumentEvent     { document_id, sub_account_id, type: EVENT, recipient_id?, actor_uid?, ip?, user_agent?,
 *                       detail?, at }   (audit trail; server-written only)
 *   Signing secrets:  recipients never store raw tokens; the server stores sha256(token) as recipient.token_hash.
 *
 * Role      { id, label, color }   ("Client", "Company") - fields are assigned to roles; recipients fill roles.
 * Recipient { id, role_id, contact_id?, name, email, phone?, order (1..n), status: RECIPIENT_STATUS,
 *             sent_at?, viewed_at?, signed_at?, declined_at?, token_hash (server only), channel: "email"|"sms"|"both" }
 *
 * Block (one of):
 *   { id, type: "heading", text, level: 1|2|3 }
 *   { id, type: "text", html }                       rich text; merge tags like {{contact.first_name}}
 *   { id, type: "image", url, alt, width: "full"|"half" }
 *   { id, type: "table", rows: string[][], header: boolean }   in memory; STORED as rows: [{ cells: string[] }]
 *                                                     (Firestore can't hold a list inside a list) - see toStoredBlocks
 *   { id, type: "pricing", items: [{ id, product_id?, name, description, quantity, unit_price, optional?, selected? }],
 *     currency, show_total: true, tax_percent?, discount? }
 *   { id, type: "field", field: Field }               a fillable field placed in the flow
 *   { id, type: "divider" } | { id, type: "page_break" }
 * Field { id, kind: FIELD_KIND, label, required, role_id, placeholder? }
 */

export const DOCUMENT_KINDS = [
  { value: "contract", label: "Contract" }, // i18n-ignore: English fallback; shown translated through documents:model.*
  { value: "proposal", label: "Proposal" }, // i18n-ignore: English fallback; shown translated through documents:model.*
  { value: "agreement", label: "Agreement" }, // i18n-ignore: English fallback; shown translated through documents:model.*
  { value: "other", label: "Other" }, // i18n-ignore: English fallback; shown translated through documents:model.*
];

export const STATUSES = ["draft", "sent", "viewed", "partially_signed", "completed", "declined", "voided", "expired"];
export const STATUS_LABEL = {
  draft: "Draft", sent: "Sent", viewed: "Viewed", partially_signed: "Partially signed", completed: "Completed",
  declined: "Declined", voided: "Voided", expired: "Expired",
};
export const RECIPIENT_STATUSES = ["pending", "sent", "viewed", "signed", "declined"];
export const EVENTS = ["created", "sent", "viewed", "signed", "declined", "completed", "voided", "expired", "reminder", "resent", "downloaded", "paid"];

export const BLOCK_TYPES = ["heading", "text", "image", "table", "pricing", "field", "divider", "page_break"];
export const FIELD_KINDS = [
  { value: "signature", label: "Signature" }, // i18n-ignore: English fallback; shown translated through documents:model.*
  { value: "initials", label: "Initials" }, // i18n-ignore: English fallback; shown translated through documents:model.*
  { value: "date_signed", label: "Date signed" }, // i18n-ignore: English fallback; shown translated through documents:model.*
  { value: "text", label: "Text" }, // i18n-ignore: English fallback; shown translated through documents:model.*
  { value: "date", label: "Date" }, // i18n-ignore: English fallback; shown translated through documents:model.*
  { value: "checkbox", label: "Checkbox" }, // i18n-ignore: English fallback; shown translated through documents:model.*
];

export const DEFAULT_ROLES = [
  { id: "client", label: "Client", color: "#3b82f6" }, // i18n-ignore: English fallback; shown translated through documents:model.*
  { id: "company", label: "Company", color: "#a855f7" }, // i18n-ignore: English fallback; shown translated through documents:model.*
];

const rid = (p) => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
export const newId = rid;

export function newBlock(type, extra = {}) {
  const id = rid("blk");
  switch (type) {
    case "heading": return { id, type, text: "Heading", level: 2, ...extra };
    case "text": return { id, type, html: "<p></p>", ...extra };
    case "image": return { id, type, url: "", alt: "", width: "full", ...extra };
    case "table": return { id, type, header: true, rows: [["Item", "Detail"], ["", ""]], ...extra };
    case "pricing": return { id, type, currency: "USD", show_total: true, tax_percent: 0, items: [], ...extra };
    case "field": return { id, type, field: { id: rid("fld"), kind: "signature", label: "Signature", required: true, role_id: "client", ...(extra.field || {}) } }; // i18n-ignore: default label stored in the document (customer data once saved)
    default: return { id, type, ...extra };
  }
}

export function fieldsOf(blocks = []) {
  return (blocks || []).filter((b) => b?.type === "field" && b.field).map((b) => b.field);
}

export function fieldsForRole(blocks, roleId) {
  return fieldsOf(blocks).filter((f) => f.role_id === roleId);
}

/** Money for a pricing block: { subtotal, discount, tax, total } (selected optional items only). */
export function pricingTotals(block) {
  const items = (block?.items || []).filter((i) => !i.optional || i.selected);
  const subtotal = items.reduce((s, i) => s + (Number(i.quantity) || 0) * (Number(i.unit_price) || 0), 0);
  const discount = Math.min(subtotal, Math.max(0, Number(block?.discount) || 0));
  const tax = ((subtotal - discount) * Math.max(0, Number(block?.tax_percent) || 0)) / 100;
  const round = (n) => Math.round(n * 100) / 100;
  return { subtotal: round(subtotal), discount: round(discount), tax: round(tax), total: round(subtotal - discount + tax) };
}

/** Problems that stop a document from being sent (array of messages). */
export function sendIssues(doc) {
  const issues = [];
  if (!String(doc?.name || "").trim()) issues.push("Give the document a name.");
  if (!(doc?.blocks || []).length) issues.push("The document is empty.");
  const roles = doc?.roles || [];
  const recipients = doc?.recipients || [];
  for (const role of roles) {
    const needs = fieldsForRole(doc.blocks, role.id).length > 0;
    const filled = recipients.some((r) => r.role_id === role.id);
    if (needs && !filled) issues.push(`Add a recipient for "${role.label}" (they have fields to fill).`);
  }
  for (const r of recipients) {
    if (!String(r.name || "").trim()) issues.push("Every recipient needs a name.");
    if ((r.channel || "email") !== "sms" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(r.email || ""))) issues.push(`${r.name || "A recipient"} needs a valid email.`);
    if ((r.channel === "sms" || r.channel === "both") && !String(r.phone || "").trim()) issues.push(`${r.name || "A recipient"} needs a phone number for text messages.`);
  }
  if (!fieldsOf(doc?.blocks).some((f) => f.kind === "signature" || f.kind === "initials") && recipients.length) {
    issues.push("Add at least one signature field.");
  }
  return Array.from(new Set(issues));
}

/** The document status implied by its recipients (server applies this after every sign/decline). */
export function statusFromRecipients(doc) {
  if (["voided", "expired", "declined"].includes(doc?.status)) return doc.status;
  const signers = (doc?.recipients || []).filter((r) => fieldsForRole(doc.blocks, r.role_id).length > 0);
  if (!signers.length) return doc?.status || "draft";
  if (signers.some((r) => r.status === "declined")) return "declined";
  if (signers.every((r) => r.status === "signed")) return "completed";
  if (signers.some((r) => r.status === "signed")) return "partially_signed";
  if (signers.some((r) => r.status === "viewed")) return "viewed";
  return doc?.status === "draft" ? "draft" : "sent";
}

/** Sequential signing: may this recipient sign now? (everyone with a lower order has signed) */
export function canSignNow(doc, recipientId) {
  const me = (doc?.recipients || []).find((r) => r.id === recipientId);
  if (!me || me.status === "signed" || me.status === "declined") return false;
  if ((doc?.signing_order || "parallel") !== "sequential") return true;
  // Only people with fields to fill take part in the order (someone who only receives a copy never blocks it).
  const signs = (r) => fieldsForRole(doc.blocks, r.role_id).length > 0;
  return (doc.recipients || []).filter((r) => signs(r) && (r.order || 0) < (me.order || 0)).every((r) => r.status === "signed");
}

/** The cells of one table row, whether it is in memory (string[]) or stored ({ cells: string[] }). */
export const rowCells = (row) => (Array.isArray(row) ? row : Array.isArray(row?.cells) ? row.cells : []);

/** Blocks as written to Firestore: table rows become { cells } objects (Firestore rejects nested arrays). */
export function toStoredBlocks(blocks) {
  return (Array.isArray(blocks) ? blocks : []).map((b) => (b?.type === "table" ? { ...b, rows: (b.rows || []).map((r) => ({ cells: rowCells(r).map((c) => String(c ?? "")) })) } : b));
}

/** Blocks as read from Firestore, back to the in-memory shape (accepts both shapes). */
export function fromStoredBlocks(blocks) {
  return (Array.isArray(blocks) ? blocks : []).map((b) => (b?.type === "table" ? { ...b, rows: (b.rows || []).map(rowCells) } : b));
}

/** A Firestore record (Document / DocumentTemplate) with its blocks in the in-memory shape. */
export const decodeRecord = (r) => (r && Array.isArray(r.blocks) ? { ...r, blocks: fromStoredBlocks(r.blocks) } : r);
