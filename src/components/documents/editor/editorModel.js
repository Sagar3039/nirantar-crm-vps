/**
 * Document editor (templates and documents): pure helpers. No React, no Firebase, so node tests cover them
 * (tests/document-editor.test.js).
 *
 *   blocks:  insertBlock, moveBlock, moveBlockBy, duplicateBlock, removeBlock, updateBlock, updateField, isBlockEmpty
 *   menu:    BLOCK_MENU, BLOCK_GROUPS, blockFromMenu, insertFromMenu, blockTypeLabel
 *   table:   normalizeRows, addTableRow, removeTableRow, addTableColumn, removeTableColumn, setTableCell
 *   pricing: newPricingItem, productToPricingItem, addPricingItem, updatePricingItem, removePricingItem, formatAmount
 *   roles:   addRole, updateRole, roleFieldCounts, reassignFields, removeRole, fieldsSummary
 *   checks:  validationHints
 *   history: emptyHistory, historyRecord, historyUndo, historyRedo, snapshotOf
 *
 * Every helper returns new arrays / objects and never mutates its input (the editor is controlled; the parent saves).
 */
import { DEFAULT_ROLES, FIELD_KINDS, fieldsOf, newBlock, newId } from "../documentModel.js";
import { MERGE_TAGS } from "../../../lib/templateRender.js";
import { tr } from "./docText.js";

/* ------------------------------------------------------------------ value ------------------------------------------------------------------ */

/** The editor's view of the controlled value, with safe defaults (never written back on its own). */
export function normalizeEditorValue(value) {
  return {
    ...(value || {}),
    name: value?.name ?? "",
    kind: value?.kind || "contract",
    blocks: Array.isArray(value?.blocks) ? value.blocks : [],
    roles: Array.isArray(value?.roles) ? value.roles : [],
  };
}

/** The part of the value undo / redo restores. */
export const snapshotOf = (v) => {
  const n = normalizeEditorValue(v);
  return { name: n.name, kind: n.kind, blocks: n.blocks, roles: n.roles };
};

/* ------------------------------------------------------------------ menu ------------------------------------------------------------------ */

export const BLOCK_GROUPS = [
  { key: "content", get label() { return tr("documents:editor.model.group.content", {}, "Content"); } },
  { key: "fields", get label() { return tr("documents:editor.model.group.fields", {}, "Fields to fill"); } },
  { key: "layout", get label() { return tr("documents:editor.model.group.layout", {}, "Layout"); } },
];

export const BLOCK_MENU = [
  { key: "heading", get label() { return tr("documents:editor.model.menu.heading", {}, "Heading"); }, group: "content" },
  { key: "text", get label() { return tr("documents:editor.model.menu.text", {}, "Text"); }, group: "content" },
  { key: "image", get label() { return tr("documents:editor.model.menu.image", {}, "Image"); }, group: "content" },
  { key: "table", get label() { return tr("documents:editor.model.menu.table", {}, "Table"); }, group: "content" },
  { key: "pricing", get label() { return tr("documents:editor.model.menu.pricing", {}, "Pricing table"); }, group: "content" },
  { key: "field:signature", get label() { return tr("documents:editor.model.menu.signature", {}, "Signature"); }, group: "fields" },
  { key: "field:initials", get label() { return tr("documents:editor.model.menu.initials", {}, "Initials"); }, group: "fields" },
  { key: "field:date_signed", get label() { return tr("documents:editor.model.menu.date_signed", {}, "Date signed"); }, group: "fields" },
  { key: "field:text", get label() { return tr("documents:editor.model.menu.text_field", {}, "Text field"); }, group: "fields" },
  { key: "field:date", get label() { return tr("documents:editor.model.menu.date_field", {}, "Date field"); }, group: "fields" },
  { key: "field:checkbox", get label() { return tr("documents:editor.model.menu.checkbox", {}, "Checkbox"); }, group: "fields" },
  { key: "divider", get label() { return tr("documents:editor.model.menu.divider", {}, "Divider"); }, group: "layout" },
  { key: "page_break", get label() { return tr("documents:editor.model.menu.page_break", {}, "Page break"); }, group: "layout" },
];

/** What a new field of each kind starts with. */
export const FIELD_DEFAULTS = {
  signature: { get label() { return tr("documents:editor.model.field.signature", {}, "Signature"); }, required: true },
  initials: { get label() { return tr("documents:editor.model.field.initials", {}, "Initials"); }, required: true },
  date_signed: { get label() { return tr("documents:editor.model.field.date_signed", {}, "Date signed"); }, required: true },
  text: { get label() { return tr("documents:editor.model.field.text", {}, "Text"); }, required: false, placeholder: "" },
  date: { get label() { return tr("documents:editor.model.field.date", {}, "Date"); }, required: false },
  checkbox: { get label() { return tr("documents:editor.model.field.checkbox", {}, "I agree to the terms above"); }, required: true },
};

export const fieldKindLabel = (kind) => FIELD_KINDS.find((k) => k.value === kind)?.label || tr("documents:editor.model.fieldWord", {}, "Field");

const TYPE_LABEL = {
  heading: () => tr("documents:editor.model.menu.heading", {}, "Heading"),
  text: () => tr("documents:editor.model.menu.text", {}, "Text"),
  image: () => tr("documents:editor.model.menu.image", {}, "Image"),
  table: () => tr("documents:editor.model.menu.table", {}, "Table"),
  pricing: () => tr("documents:editor.model.menu.pricing", {}, "Pricing table"),
  divider: () => tr("documents:editor.model.menu.divider", {}, "Divider"),
  page_break: () => tr("documents:editor.model.menu.page_break", {}, "Page break"),
};

/** "Text", "Pricing table", "Signature field", ... */
export function blockTypeLabel(block) {
  if (block?.type === "field") return tr("documents:editor.model.kindField", { kind: fieldKindLabel(block.field?.kind) }, "{{kind}} field");
  return TYPE_LABEL[block?.type]?.() || tr("documents:editor.model.block", {}, "Block");
}

/** A new block for a BLOCK_MENU key. Fields go to `roleId` (else the first role, else "client"). */
export function blockFromMenu(key, { roles = [], currency = "USD", roleId } = {}) {
  if (String(key).startsWith("field:")) {
    const kind = String(key).slice(6);
    const defaults = FIELD_DEFAULTS[kind] || FIELD_DEFAULTS.text;
    return newBlock("field", { field: { kind: FIELD_DEFAULTS[kind] ? kind : "text", ...defaults, role_id: roleId || roles[0]?.id || DEFAULT_ROLES[0].id } });
  }
  switch (key) {
    case "heading": return newBlock("heading", { text: "" });
    case "pricing": return newBlock("pricing", { currency: currency || "USD", discount: 0 });
    case "text": case "image": case "table": case "divider": case "page_break": return newBlock(key);
    default: return newBlock("text");
  }
}

/**
 * Inserts the block for a menu key at `index`. A field added while its role is missing brings that role along
 * (the default "Client" role when the document has none). -> { value, block }
 */
export function insertFromMenu(value, index, key, opts = {}) {
  const v = normalizeEditorValue(value);
  const block = blockFromMenu(key, { ...opts, roles: v.roles });
  let roles = v.roles;
  if (block.type === "field" && !roles.some((r) => r.id === block.field.role_id)) {
    const role = DEFAULT_ROLES.find((r) => r.id === block.field.role_id) || DEFAULT_ROLES[0];
    roles = [...roles, { ...role }];
  }
  return { value: { ...v, blocks: insertBlock(v.blocks, index, block), roles }, block };
}

/* ------------------------------------------------------------------ blocks ------------------------------------------------------------------ */

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

export function insertBlock(blocks = [], index, block) {
  const list = [...(blocks || [])];
  const at = Number.isInteger(index) ? clamp(index, 0, list.length) : list.length;
  list.splice(at, 0, block);
  return list;
}

/** Moves the block at `from` to `to` (both clamped). Returns the same array when nothing moves. */
export function moveBlock(blocks = [], from, to) {
  const list = blocks || [];
  if (!Number.isInteger(from) || from < 0 || from >= list.length) return list;
  const dest = clamp(Number.isInteger(to) ? to : from, 0, list.length - 1);
  if (dest === from) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(dest, 0, item);
  return next;
}

/** Moves a block by id one or more places (delta -1 = up, +1 = down). */
export function moveBlockBy(blocks = [], id, delta) {
  const from = (blocks || []).findIndex((b) => b.id === id);
  if (from < 0) return blocks;
  return moveBlock(blocks, from, from + delta);
}

/** A deep copy with fresh ids (block, its field, its pricing items). */
export function cloneBlock(block) {
  const copy = JSON.parse(JSON.stringify(block || {}));
  copy.id = newId("blk");
  if (copy.type === "field" && copy.field) copy.field.id = newId("fld");
  if (copy.type === "pricing" && Array.isArray(copy.items)) copy.items = copy.items.map((i) => ({ ...i, id: newId("item") }));
  return copy;
}

/** Puts a copy (fresh ids) right after the block. The copy is at index + 1 of the result. */
export function duplicateBlock(blocks = [], id) {
  const i = (blocks || []).findIndex((b) => b.id === id);
  if (i < 0) return blocks;
  return insertBlock(blocks, i + 1, cloneBlock(blocks[i]));
}

export function removeBlock(blocks = [], id) {
  const next = (blocks || []).filter((b) => b.id !== id);
  return next.length === (blocks || []).length ? blocks : next;
}

/** Patches one block: `patch` is an object merged in, or a function block -> block. */
export function updateBlock(blocks = [], id, patch) {
  let changed = false;
  const next = (blocks || []).map((b) => {
    if (b.id !== id) return b;
    changed = true;
    return typeof patch === "function" ? patch(b) : { ...b, ...patch };
  });
  return changed ? next : blocks;
}

/** One field block with its field patched. Changing `kind` swaps an untouched default label for the new kind's. */
export function patchField(block, patch = {}) {
  if (block?.type !== "field") return block;
  const field = { ...block.field, ...patch };
  if (patch.kind && patch.kind !== block.field?.kind && patch.label === undefined) {
    const oldDefault = FIELD_DEFAULTS[block.field?.kind]?.label;
    if (!String(block.field?.label || "").trim() || block.field?.label === oldDefault) field.label = FIELD_DEFAULTS[patch.kind]?.label || field.label;
  }
  return { ...block, field };
}

/** Patches the field of the field block `id` (see patchField). */
export function updateField(blocks = [], id, patch) {
  return updateBlock(blocks, id, (b) => patchField(b, patch));
}

/** Plain text of rich-text html (tags dropped, common entities decoded). */
export function htmlToText(html) {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

/** True when deleting the block loses nothing the person typed (no confirmation needed). */
export function isBlockEmpty(block) {
  switch (block?.type) {
    case "heading": return !String(block.text || "").trim();
    case "text": return !htmlToText(block.html).trim();
    case "image": return !String(block.url || "").trim();
    case "table": return normalizeRows(block.rows).every((row) => row.every((c) => !String(c ?? "").trim()));
    case "pricing": return !(block.items || []).length;
    case "field": {
      const f = block.field || {};
      return !String(f.label || "").trim() || f.label === FIELD_DEFAULTS[f.kind]?.label;
    }
    default: return true;
  }
}

/** A starting alt text from an uploaded file name: "team-photo_2024.jpg" -> "team photo 2024". */
export function altFromFileName(name) {
  return String(name || "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
}

/* ------------------------------------------------------------------ table ------------------------------------------------------------------ */

/** At least one row and one column, every row the same width, every cell a string. */
export function normalizeRows(rows) {
  const list = Array.isArray(rows) && rows.length ? rows.map((r) => (Array.isArray(r) ? r : Array.isArray(r?.cells) ? r.cells : [])) : [[""]];
  const width = Math.max(1, ...list.map((r) => r.length));
  return list.map((r) => Array.from({ length: width }, (_, i) => (r[i] == null ? "" : String(r[i]))));
}

export function addTableRow(rows, at) {
  const list = normalizeRows(rows);
  const index = Number.isInteger(at) ? clamp(at, 0, list.length) : list.length;
  const next = [...list];
  next.splice(index, 0, Array.from({ length: list[0].length }, () => ""));
  return next;
}

export function removeTableRow(rows, index) {
  const list = normalizeRows(rows);
  if (list.length <= 1 || index < 0 || index >= list.length) return list;
  return list.filter((_, i) => i !== index);
}

export function addTableColumn(rows, at) {
  const list = normalizeRows(rows);
  const width = list[0].length;
  const index = Number.isInteger(at) ? clamp(at, 0, width) : width;
  return list.map((r) => { const next = [...r]; next.splice(index, 0, ""); return next; });
}

export function removeTableColumn(rows, index) {
  const list = normalizeRows(rows);
  if (list[0].length <= 1 || index < 0 || index >= list[0].length) return list;
  return list.map((r) => r.filter((_, i) => i !== index));
}

export function setTableCell(rows, r, c, text) {
  const list = normalizeRows(rows);
  if (!list[r] || c < 0 || c >= list[r].length) return list;
  return list.map((row, i) => (i === r ? row.map((cell, j) => (j === c ? String(text ?? "") : cell)) : row));
}

/* ------------------------------------------------------------------ pricing ------------------------------------------------------------------ */

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** A blank line item. Optional items start unselected (the signer opts in) until "selected by default" is ticked. */
export function newPricingItem(extra = {}) {
  return { id: newId("item"), name: "", description: "", quantity: 1, unit_price: 0, optional: false, selected: false, ...extra };
}

/** A Payments product -> a pricing line item (price from unit_price, price_cents, amount_cents or price). */
export function productToPricingItem(product = {}) {
  let price = 0;
  if (product.unit_price != null && Number.isFinite(Number(product.unit_price))) price = Number(product.unit_price);
  else if (product.price_cents != null && Number.isFinite(Number(product.price_cents))) price = Number(product.price_cents) / 100;
  else if (product.amount_cents != null && Number.isFinite(Number(product.amount_cents))) price = Number(product.amount_cents) / 100;
  else if (Number.isFinite(Number(product.price))) price = Number(product.price);
  return newPricingItem({
    product_id: product.id || null,
    name: String(product.name || tr("documents:editor.model.product", {}, "Product")),
    description: String(product.description || ""),
    unit_price: round2(Math.max(0, price)),
  });
}

export function addPricingItem(block, item = newPricingItem()) {
  return { ...block, items: [...(block?.items || []), item] };
}

export function updatePricingItem(block, itemId, patch) {
  return { ...block, items: (block?.items || []).map((i) => (i.id === itemId ? { ...i, ...patch } : i)) };
}

export function removePricingItem(block, itemId) {
  return { ...block, items: (block?.items || []).filter((i) => i.id !== itemId) };
}

/** A non-negative number from an input ("" stays "" so the box can be cleared while typing). */
export function toAmountInput(raw) {
  if (raw === "" || raw == null) return "";
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, n) : "";
}

/** Money with two decimals and a plain symbol ($ rather than US$). */
export function formatAmount(amount, currency = "USD") {
  const n = Number(amount) || 0;
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency", currency: currency || "USD", currencyDisplay: "narrowSymbol", minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(n);
  } catch {
    return `${currency || "USD"} ${n.toFixed(2)}`;
  }
}

/* ------------------------------------------------------------------ roles ------------------------------------------------------------------ */

export const ROLE_COLORS = ["#3b82f6", "#a855f7", "#10b981", "#f59e0b", "#ef4444", "#06b6d4", "#ec4899", "#84cc16"];

export const isHexColor = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ""));

/** "#3b82f6" + 0.1 -> "rgba(59, 130, 246, 0.1)" (grey for anything that is not a 6-digit hex colour). */
export function hexAlpha(color, alpha = 1) {
  const hex = isHexColor(color) ? color.slice(1) : "71717a";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Adds a role with a unique label ("Signer 3") and the next unused colour. */
export function addRole(roles = [], label = "") {
  const list = roles || [];
  const taken = new Set(list.map((r) => String(r.label || "").trim().toLowerCase()));
  let base = String(label || "").trim();
  let name = base;
  if (!base) { base = tr("documents:editor.model.signer", {}, "Signer"); name = `${base} ${list.length + 1}`; }
  for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${base} ${n}`;
  const used = new Set(list.map((r) => String(r.color || "").toLowerCase()));
  const color = ROLE_COLORS.find((c) => !used.has(c)) || ROLE_COLORS[list.length % ROLE_COLORS.length];
  return [...list, { id: newId("role"), label: name, color }];
}

/** Rename / recolour: updateRole(roles, id, { label }) or { color }. */
export function updateRole(roles = [], id, patch) {
  return (roles || []).map((r) => (r.id === id ? { ...r, ...patch } : r));
}

/** { [roleId]: number of fields } */
export function roleFieldCounts(blocks = []) {
  const counts = {};
  for (const f of fieldsOf(blocks)) counts[f.role_id] = (counts[f.role_id] || 0) + 1;
  return counts;
}

/** Every field of role `fromId` moves to role `toId`. */
export function reassignFields(blocks = [], fromId, toId) {
  let changed = false;
  const next = (blocks || []).map((b) => {
    if (b?.type !== "field" || b.field?.role_id !== fromId) return b;
    changed = true;
    return { ...b, field: { ...b.field, role_id: toId } };
  });
  return changed ? next : blocks;
}

/**
 * Removes a role. A role that still has fields needs `reassignTo` (another existing role) for them.
 * -> { ok: true, value } | { ok: false, error: "not_found" | "has_fields" | "bad_target", count }
 */
export function removeRole(value, roleId, { reassignTo = null } = {}) {
  const v = normalizeEditorValue(value);
  if (!v.roles.some((r) => r.id === roleId)) return { ok: false, error: "not_found", count: 0 };
  const count = roleFieldCounts(v.blocks)[roleId] || 0;
  let blocks = v.blocks;
  if (count) {
    if (!reassignTo) return { ok: false, error: "has_fields", count };
    if (reassignTo === roleId || !v.roles.some((r) => r.id === reassignTo)) return { ok: false, error: "bad_target", count };
    blocks = reassignFields(blocks, roleId, reassignTo);
  }
  return { ok: true, count, value: { ...v, blocks, roles: v.roles.filter((r) => r.id !== roleId) } };
}

/**
 * Fields grouped by role, in role order, plus a trailing group (role: null) for fields whose role is gone.
 * -> [{ role, fields: [{ blockId, field }], required, kinds: { signature: 1, ... } }]
 */
export function fieldsSummary(blocks = [], roles = []) {
  const groups = (roles || []).map((role) => ({ role, fields: [], required: 0, kinds: {} }));
  const byId = new Map(groups.map((g) => [g.role.id, g]));
  const orphan = { role: null, fields: [], required: 0, kinds: {} };
  for (const b of blocks || []) {
    if (b?.type !== "field" || !b.field) continue;
    const g = byId.get(b.field.role_id) || orphan;
    g.fields.push({ blockId: b.id, field: b.field });
    if (b.field.required) g.required += 1;
    g.kinds[b.field.kind] = (g.kinds[b.field.kind] || 0) + 1;
  }
  return orphan.fields.length ? [...groups, orphan] : groups;
}

const KIND_WORDS = {
  signature: (n) => tr("documents:editor.model.kinds.signature", { count: n }, { one: "{{count}} signature", other: "{{count}} signatures" }),
  initials: (n) => tr("documents:editor.model.kinds.initials", { count: n }, { one: "{{count}} initials", other: "{{count}} initials" }),
  date_signed: (n) => tr("documents:editor.model.kinds.date_signed", { count: n }, { one: "{{count}} signing date", other: "{{count}} signing dates" }),
  text: (n) => tr("documents:editor.model.kinds.text", { count: n }, { one: "{{count}} text field", other: "{{count}} text fields" }),
  date: (n) => tr("documents:editor.model.kinds.date", { count: n }, { one: "{{count}} date field", other: "{{count}} date fields" }),
  checkbox: (n) => tr("documents:editor.model.kinds.checkbox", { count: n }, { one: "{{count}} checkbox", other: "{{count}} checkboxes" }),
};

/** "2 signatures, 1 text field" for a group's `kinds`. */
export function kindSummary(kinds = {}) {
  return FIELD_KINDS.filter((k) => kinds[k.value])
    .map((k) => {
      const n = kinds[k.value];
      return KIND_WORDS[k.value] ? KIND_WORDS[k.value](n) : `${n} ${String(k.label).toLowerCase()}`;
    })
    .join(", ");
}

/* ------------------------------------------------------------------ checks ------------------------------------------------------------------ */

const isSigning = (f) => f?.kind === "signature" || f?.kind === "initials";

/**
 * Plain-language hints for the side panel: [{ id, tone: "warn" | "info", text, blockId?, roleId? }] (warnings first).
 * Editor-level only: recipients are checked at send time by documentModel.sendIssues.
 */
export function validationHints(value) {
  const v = normalizeEditorValue(value);
  const hints = [];
  const fields = fieldsOf(v.blocks);
  const fieldBlocks = v.blocks.filter((b) => b?.type === "field" && b.field);
  const roleIds = new Set(v.roles.map((r) => r.id));

  if (!String(v.name).trim()) hints.push({ id: "name", tone: "warn", text: tr("documents:editor.model.hint.name", {}, "Give the document a name.") });
  if (!v.blocks.length) hints.push({ id: "empty", tone: "warn", text: tr("documents:editor.model.hint.empty", {}, "The document is empty. Add a heading or some text to start.") });
  if (!v.roles.length) hints.push({ id: "no-roles", tone: "warn", text: tr("documents:editor.model.hint.noRoles", {}, "Add a role (for example Client) so fields have someone to fill them.") });

  v.roles.forEach((role, i) => {
    const label = String(role.label || "").trim();
    if (!label) hints.push({ id: `role-name-${role.id}`, tone: "warn", text: tr("documents:editor.model.hint.roleName", { n: i + 1 }, "Role {{n}} needs a name."), roleId: role.id });
    const own = fields.filter((f) => f.role_id === role.id);
    if (own.length && !own.some(isSigning)) {
      const first = fieldBlocks.find((b) => b.field.role_id === role.id);
      hints.push({ id: `sign-${role.id}`, tone: "warn", text: label ? tr("documents:editor.model.hint.signFor", { label }, "Add a signature field for {{label}}.") : tr("documents:editor.model.hint.signForN", { n: i + 1 }, "Add a signature field for role {{n}}."), roleId: role.id, blockId: first?.id });
    }
  });
  if (v.roles.length && !fields.some(isSigning) && !fields.some((f) => f.role_id === v.roles[0].id)) {
    const label = String(v.roles[0].label || "").trim();
    hints.push({ id: `sign-${v.roles[0].id}`, tone: "warn", text: label ? tr("documents:editor.model.hint.signFor", { label }, "Add a signature field for {{label}}.") : tr("documents:editor.model.hint.signFirst", {}, "Add a signature field for the first role."), roleId: v.roles[0].id });
  }

  const orphans = fieldBlocks.filter((b) => !roleIds.has(b.field.role_id));
  if (orphans.length) {
    hints.push({ id: "orphans", tone: "warn", blockId: orphans[0].id,
      text: tr("documents:editor.model.hint.orphans", { count: orphans.length }, { one: "A field belongs to a role that no longer exists. Pick a role for it.", other: "{{count}} fields belong to a role that no longer exists. Pick a role for them." }) });
  }
  const unlabelled = fieldBlocks.find((b) => !String(b.field.label || "").trim());
  if (unlabelled) hints.push({ id: "field-label", tone: "warn", text: tr("documents:editor.model.hint.fieldLabel", {}, "A field has no label, so signers won't know what to enter."), blockId: unlabelled.id });

  for (const b of v.blocks) {
    if (b?.type === "pricing" && !(b.items || []).length) hints.push({ id: `pricing-${b.id}`, tone: "warn", text: tr("documents:editor.model.hint.pricingEmpty", {}, "A pricing table has no line items yet."), blockId: b.id });
    else if (b?.type === "pricing" && (b.items || []).some((i) => !String(i.name || "").trim())) hints.push({ id: `pricing-name-${b.id}`, tone: "warn", text: tr("documents:editor.model.hint.pricingName", {}, "A pricing line item has no name."), blockId: b.id });
    if (b?.type === "image" && !String(b.url || "").trim()) hints.push({ id: `image-${b.id}`, tone: "warn", text: tr("documents:editor.model.hint.imageEmpty", {}, "An image block has no picture yet."), blockId: b.id });
    if (b?.type === "image" && String(b.url || "").trim() && !String(b.alt || "").trim()) hints.push({ id: `alt-${b.id}`, tone: "info", text: tr("documents:editor.model.hint.imageAlt", {}, "Describe the image in its alt text for people using screen readers."), blockId: b.id });
  }

  v.roles.forEach((role) => {
    if (String(role.label || "").trim() && !fields.some((f) => f.role_id === role.id) && fields.length) {
      hints.push({ id: `idle-${role.id}`, tone: "info", text: tr("documents:editor.model.hint.idle", { label: role.label }, "{{label}} has no fields, so they won't be asked to sign."), roleId: role.id });
    }
  });

  const seen = new Set();
  const unique = hints.filter((h) => (seen.has(h.id) ? false : seen.add(h.id)));
  return [...unique.filter((h) => h.tone === "warn"), ...unique.filter((h) => h.tone !== "warn")];
}

/* ------------------------------------------------------------------ merge tags ------------------------------------------------------------------ */

const TAG_GROUPS = [
  ["contact.", () => tr("documents:editor.model.tags.contact", {}, "Contact")],
  ["user.", () => tr("documents:editor.model.tags.user", {}, "Your team member")],
  ["location.", () => tr("documents:editor.model.tags.location", {}, "Business")],
  ["right_now.", () => tr("documents:editor.model.tags.date", {}, "Date")],
  ["opportunity.", () => tr("documents:editor.model.tags.opportunity", {}, "Opportunity")],
];

/** The merge tags a document can use, grouped (workflow-only tags like appointment.* and ai.* are left out). */
export function documentMergeTags(search = "") {
  const q = String(search || "").trim().toLowerCase();
  return TAG_GROUPS.map(([prefix, group]) => ({
    group: group(),
    tags: MERGE_TAGS.filter((mt) => mt.tag.startsWith(prefix))
      .filter((mt) => !q || mt.label.toLowerCase().includes(q) || mt.tag.toLowerCase().includes(q)),
  })).filter((g) => g.tags.length);
}

/* ------------------------------------------------------------------ history ------------------------------------------------------------------ */

export const emptyHistory = () => ({ past: [], future: [], key: null, at: 0 });

/**
 * Records `snapshot` (the value BEFORE a change) as an undo step. Rapid edits with the same `key` (typing in one
 * block) within `mergeMs` share one step. Any new change clears the redo stack.
 */
export function historyRecord(history, snapshot, { key = null, now = Date.now(), mergeMs = 1000, limit = 100 } = {}) {
  const h = history || emptyHistory();
  const merge = Boolean(key) && h.key === key && now - h.at < mergeMs && h.past.length > 0;
  const past = merge ? h.past : [...h.past, snapshot].slice(-limit);
  return { past, future: [], key, at: now };
}

/** -> { history, value } with the previous snapshot, or null when there is nothing to undo. */
export function historyUndo(history, current) {
  if (!history?.past?.length) return null;
  const value = history.past[history.past.length - 1];
  return { history: { past: history.past.slice(0, -1), future: [...history.future, current], key: null, at: 0 }, value };
}

/** -> { history, value } with the next snapshot, or null when there is nothing to redo. */
export function historyRedo(history, current) {
  if (!history?.future?.length) return null;
  const value = history.future[history.future.length - 1];
  return { history: { past: [...history.past, current], future: history.future.slice(0, -1), key: null, at: 0 }, value };
}
