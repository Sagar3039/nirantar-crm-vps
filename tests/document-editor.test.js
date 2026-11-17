/**
 * Documents: the block editor's pure helpers (src/components/documents/editor/editorModel.js).
 * Run: node --test tests/document-editor.test.js
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  BLOCK_MENU, blockFromMenu, insertFromMenu, blockTypeLabel, normalizeEditorValue, snapshotOf,
  insertBlock, moveBlock, moveBlockBy, duplicateBlock, removeBlock, updateBlock, updateField, patchField, isBlockEmpty, htmlToText,
  altFromFileName,
  normalizeRows, addTableRow, removeTableRow, addTableColumn, removeTableColumn, setTableCell,
  newPricingItem, productToPricingItem, addPricingItem, updatePricingItem, removePricingItem, toAmountInput, formatAmount,
  ROLE_COLORS, addRole, updateRole, roleFieldCounts, reassignFields, removeRole, fieldsSummary, kindSummary, hexAlpha,
  validationHints, documentMergeTags, emptyHistory, historyRecord, historyUndo, historyRedo,
} from "../src/components/documents/editor/editorModel.js";
import { DEFAULT_ROLES, newBlock, pricingTotals, BLOCK_TYPES } from "../src/components/documents/documentModel.js";

const ids = (list) => list.map((b) => b.id);
const field = (kind, role_id, extra = {}) => newBlock("field", { field: { kind, label: kind, role_id, ...extra } });
const doc = (blocks, roles = DEFAULT_ROLES, name = "Agreement") => ({ name, kind: "contract", blocks, roles });

/* ---------------------------------------------------------------- menu */

test("every menu entry makes a block of a known type; fields get the requested kind and the first role", () => {
  const roles = [{ id: "r1", label: "Buyer", color: "#000000" }];
  for (const m of BLOCK_MENU) {
    const b = blockFromMenu(m.key, { roles, currency: "EUR" });
    assert.ok(BLOCK_TYPES.includes(b.type), m.key);
    assert.ok(b.id.startsWith("blk_"));
    if (m.key.startsWith("field:")) {
      assert.equal(b.field.kind, m.key.slice(6));
      assert.equal(b.field.role_id, "r1");
      assert.ok(b.field.label);
    }
  }
  assert.equal(blockFromMenu("pricing", { currency: "EUR" }).currency, "EUR");
  assert.equal(blockFromMenu("heading").text, "", "new headings start empty (placeholder shows)");
  assert.equal(BLOCK_MENU.length, 13);
});

test("insertFromMenu adds the default role when a field is added to a document without roles", () => {
  const { value, block } = insertFromMenu({ name: "x", blocks: [], roles: [] }, 0, "field:signature");
  assert.equal(value.blocks.length, 1);
  assert.equal(value.blocks[0], block);
  assert.deepEqual(value.roles.map((r) => r.id), ["client"]);
  assert.equal(block.field.role_id, "client");
  // Existing roles are kept as they are.
  const again = insertFromMenu(value, 1, "field:date_signed");
  assert.equal(again.value.roles, value.roles);
  assert.deepEqual(ids(again.value.blocks), [block.id, again.block.id]);
});

test("blockTypeLabel names fields by kind", () => {
  assert.equal(blockTypeLabel(field("signature", "client")), "Signature field");
  assert.equal(blockTypeLabel({ type: "pricing" }), "Pricing table");
  assert.equal(blockTypeLabel({ type: "page_break" }), "Page break");
});

test("normalizeEditorValue fills safe defaults and keeps extra keys; snapshotOf keeps only editor fields", () => {
  const v = normalizeEditorValue({ recipients: [1] });
  assert.deepEqual([v.name, v.kind, v.blocks, v.roles], ["", "contract", [], []]);
  assert.deepEqual(v.recipients, [1]);
  assert.deepEqual(Object.keys(snapshotOf({ name: "a", recipients: [] })).sort(), ["blocks", "kind", "name", "roles"]);
});

/* ---------------------------------------------------------------- blocks */

test("insert / move / moveBy / remove never mutate and clamp indexes", () => {
  const a = newBlock("heading"); const b = newBlock("text"); const c = newBlock("divider");
  const list = [a, b, c];
  const frozen = Object.freeze([...list]);
  assert.deepEqual(ids(insertBlock(frozen, 1, newBlock("divider"))).length, 4);
  assert.equal(insertBlock(frozen, 99, b).at(-1), b);
  assert.equal(insertBlock(frozen, -5, b)[0], b);
  assert.deepEqual(ids(moveBlock(frozen, 0, 2)), [b.id, c.id, a.id]);
  assert.deepEqual(ids(moveBlock(frozen, 2, -3)), [c.id, a.id, b.id]);
  assert.equal(moveBlock(frozen, 1, 1), frozen, "no-op returns the same array");
  assert.equal(moveBlock(frozen, 7, 0), frozen, "bad source is ignored");
  assert.deepEqual(ids(moveBlockBy(frozen, b.id, -1)), [b.id, a.id, c.id]);
  assert.deepEqual(ids(moveBlockBy(frozen, c.id, 1)), ids(frozen), "already last");
  assert.equal(moveBlockBy(frozen, "missing", 1), frozen);
  assert.deepEqual(ids(removeBlock(frozen, b.id)), [a.id, c.id]);
  assert.equal(removeBlock(frozen, "missing"), frozen);
  assert.deepEqual(ids(frozen), ids(list));
});

test("duplicateBlock copies deeply with fresh block, field and pricing item ids", () => {
  const f = field("signature", "client");
  const p = { ...newBlock("pricing"), items: [newPricingItem({ name: "Setup", unit_price: 10 })] };
  const out = duplicateBlock(duplicateBlock([f, p], f.id), p.id);
  assert.equal(out.length, 4);
  const [f1, f2, p1, p2] = out;
  assert.equal(f1, f);
  assert.notEqual(f2.id, f.id);
  assert.notEqual(f2.field.id, f.field.id);
  assert.equal(f2.field.kind, "signature");
  assert.equal(p1, p);
  assert.notEqual(p2.items[0].id, p.items[0].id);
  assert.equal(p2.items[0].name, "Setup");
  p2.items[0].name = "Changed";
  assert.equal(p.items[0].name, "Setup", "copy is independent");
  assert.equal(duplicateBlock([f], "nope").length, 1);
});

test("updateBlock / updateField patch one block; changing a field kind swaps an untouched default label", () => {
  const h = newBlock("heading"); const f = blockFromMenu("field:signature");
  const out = updateBlock([h, f], h.id, { text: "Scope", level: 1 });
  assert.equal(out[0].text, "Scope");
  assert.equal(out[1], f);
  assert.equal(updateBlock([h], "nope", { text: "x" })[0], h);
  assert.equal(updateBlock([h], h.id, (b) => ({ ...b, level: 3 }))[0].level, 3);

  const kinded = updateField([f], f.id, { kind: "initials" });
  assert.equal(kinded[0].field.kind, "initials");
  assert.equal(kinded[0].field.label, "Initials");
  const custom = updateField(updateField([f], f.id, { label: "Client signature" }), f.id, { kind: "initials" });
  assert.equal(custom[0].field.label, "Client signature", "a custom label is kept");
  assert.equal(updateField([h], h.id, { kind: "text" })[0], h, "non-field blocks are left alone");
  assert.equal(patchField(f, { role_id: "company" }).field.role_id, "company");
  assert.equal(patchField(f, { role_id: "company" }).field.id, f.field.id, "field id is kept");
  assert.equal(f.field.role_id, "client", "input untouched");
});

test("altFromFileName gives a readable starting alt text", () => {
  assert.equal(altFromFileName("team-photo_2024.JPG"), "team photo 2024");
  assert.equal(altFromFileName(""), "");
  assert.equal(altFromFileName("logo"), "logo");
});

test("isBlockEmpty decides whether delete needs a confirmation", () => {
  assert.equal(isBlockEmpty(newBlock("text")), true);
  assert.equal(isBlockEmpty({ type: "text", html: "<p><br></p>" }), true);
  assert.equal(isBlockEmpty({ type: "text", html: "<p>Hi&nbsp;there</p>" }), false);
  assert.equal(isBlockEmpty({ type: "heading", text: "  " }), true);
  assert.equal(isBlockEmpty({ type: "heading", text: "Scope" }), false);
  assert.equal(isBlockEmpty({ type: "image", url: "" }), true);
  assert.equal(isBlockEmpty({ type: "image", url: "https://x/y.png" }), false);
  assert.equal(isBlockEmpty({ type: "table", rows: [["", ""], ["", " "]] }), true);
  assert.equal(isBlockEmpty(newBlock("table")), false);
  assert.equal(isBlockEmpty(newBlock("pricing")), true);
  assert.equal(isBlockEmpty(addPricingItem(newBlock("pricing"))), false);
  assert.equal(isBlockEmpty(blockFromMenu("field:signature")), true, "untouched default field");
  assert.equal(isBlockEmpty(field("text", "client", { label: "Company number" })), false);
  assert.equal(isBlockEmpty({ type: "divider" }), true);
  assert.equal(htmlToText("<p>a<br>b &amp; c</p>"), "a b & c");
});

/* ---------------------------------------------------------------- table */

test("table helpers keep the grid rectangular and never drop the last row or column", () => {
  assert.deepEqual(normalizeRows(undefined), [[""]]);
  assert.deepEqual(normalizeRows([["a"], ["b", "c"], null]), [["a", ""], ["b", "c"], ["", ""]]);
  let rows = [["Item", "Detail"], ["x", "y"]];
  rows = addTableRow(rows);
  assert.deepEqual(rows, [["Item", "Detail"], ["x", "y"], ["", ""]]);
  rows = addTableRow(rows, 1);
  assert.deepEqual(rows[1], ["", ""]);
  rows = addTableColumn(rows, 1);
  assert.deepEqual(rows[0], ["Item", "", "Detail"]);
  rows = setTableCell(rows, 0, 1, "Qty");
  assert.deepEqual(rows[0], ["Item", "Qty", "Detail"]);
  rows = removeTableColumn(rows, 2);
  assert.deepEqual(rows[0], ["Item", "Qty"]);
  rows = removeTableRow(rows, 1);
  assert.equal(rows.length, 3);
  assert.deepEqual(removeTableRow([["only"]], 0), [["only"]]);
  assert.deepEqual(removeTableColumn([["a"], ["b"]], 0), [["a"], ["b"]]);
  assert.deepEqual(setTableCell([["a"]], 5, 0, "z"), [["a"]], "out of range is ignored");
});

/* ---------------------------------------------------------------- pricing */

test("pricing items: products become line items and totals follow optional / selected", () => {
  const fromCents = productToPricingItem({ id: "p1", name: "Website", description: "5 pages", price_cents: 150050 });
  assert.equal(fromCents.product_id, "p1");
  assert.equal(fromCents.unit_price, 1500.5);
  assert.equal(fromCents.quantity, 1);
  assert.equal(fromCents.description, "5 pages");
  assert.equal(productToPricingItem({ name: "x", unit_price: 12.345 }).unit_price, 12.35);
  assert.equal(productToPricingItem({ name: "x", price: "40" }).unit_price, 40);
  assert.equal(productToPricingItem({}).name, "Product");
  assert.equal(productToPricingItem({ price_cents: -500 }).unit_price, 0);

  let block = { ...newBlock("pricing"), tax_percent: 10, discount: 100 };
  block = addPricingItem(block, fromCents);
  const addon = newPricingItem({ name: "Hosting", unit_price: 200, optional: true });
  block = addPricingItem(block, addon);
  assert.equal(pricingTotals(block).subtotal, 1500.5, "optional items start unselected");
  block = updatePricingItem(block, addon.id, { selected: true });
  assert.deepEqual(pricingTotals(block), { subtotal: 1700.5, discount: 100, tax: 160.05, total: 1760.55 });
  block = removePricingItem(block, fromCents.id);
  assert.deepEqual(block.items.map((i) => i.name), ["Hosting"]);
  assert.equal(toAmountInput(""), "");
  assert.equal(toAmountInput("-3"), 0);
  assert.equal(toAmountInput("2.5"), 2.5);
  assert.equal(toAmountInput("abc"), "");
  assert.match(formatAmount(1234.5, "USD"), /1,?234\.50/);
  assert.match(formatAmount(3, "NOPE"), /3\.00/);
});

/* ---------------------------------------------------------------- roles */

test("addRole picks a unique label and an unused colour; updateRole renames and recolours", () => {
  let roles = addRole(DEFAULT_ROLES);
  assert.equal(roles.length, 3);
  assert.equal(roles[2].label, "Signer 3");
  assert.ok(ROLE_COLORS.includes(roles[2].color));
  assert.ok(!["#3b82f6", "#a855f7"].includes(roles[2].color));
  roles = addRole(roles, "Client");
  assert.equal(roles[3].label, "Client 2");
  roles = updateRole(roles, "client", { label: "Buyer", color: "#10b981" });
  assert.deepEqual([roles[0].label, roles[0].color], ["Buyer", "#10b981"]);
  assert.equal(new Set(roles.map((r) => r.id)).size, roles.length);
  assert.equal(hexAlpha("#3b82f6", 0.1), "rgba(59, 130, 246, 0.1)");
  assert.equal(hexAlpha("red", 1), "rgba(113, 113, 122, 1)");
});

test("removeRole refuses while the role has fields, then reassigns them", () => {
  const s = field("signature", "client"); const t = field("text", "client"); const c = field("signature", "company");
  const value = doc([s, t, c]);
  assert.deepEqual(roleFieldCounts(value.blocks), { client: 2, company: 1 });
  assert.deepEqual(removeRole(value, "client"), { ok: false, error: "has_fields", count: 2 });
  assert.equal(removeRole(value, "client", { reassignTo: "client" }).error, "bad_target");
  assert.equal(removeRole(value, "client", { reassignTo: "ghost" }).error, "bad_target");
  assert.equal(removeRole(value, "ghost").error, "not_found");
  const moved = removeRole(value, "client", { reassignTo: "company" });
  assert.equal(moved.ok, true);
  assert.deepEqual(moved.value.roles.map((r) => r.id), ["company"]);
  assert.deepEqual(moved.value.blocks.map((b) => b.field.role_id), ["company", "company", "company"]);
  assert.equal(value.blocks[0].field.role_id, "client", "input untouched");
  // A role without fields goes straight away.
  const empty = removeRole(doc([c]), "client");
  assert.equal(empty.ok, true);
  assert.equal(empty.value.blocks.length, 1);
  assert.equal(reassignFields([c], "client", "company")[0], c);
});

test("fieldsSummary groups fields per role and collects fields of removed roles", () => {
  const s = field("signature", "client", { required: true }); const t = field("text", "client", { required: false });
  const lost = field("checkbox", "gone", { required: true });
  const groups = fieldsSummary([s, newBlock("text"), t, lost], DEFAULT_ROLES);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].role.id, "client");
  assert.deepEqual(groups[0].fields.map((f) => f.blockId), [s.id, t.id]);
  assert.equal(groups[0].required, 1);
  assert.deepEqual(groups[0].kinds, { signature: 1, text: 1 });
  assert.equal(groups[1].fields.length, 0);
  assert.equal(groups[2].role, null);
  assert.equal(groups[2].fields[0].blockId, lost.id);
  assert.equal(kindSummary({ signature: 2, text: 1, checkbox: 3 }), "2 signatures, 1 text field, 3 checkboxes");
  assert.equal(kindSummary({}), "");
});

/* ---------------------------------------------------------------- checks */

test("validationHints asks for a signature field per role, a name, content and roles", () => {
  const texts = (v) => validationHints(v).map((h) => h.text);
  assert.ok(texts(doc([], DEFAULT_ROLES, "")).includes("Give the document a name."));
  assert.ok(texts(doc([])).some((t) => t.startsWith("The document is empty")));
  assert.ok(texts(doc([newBlock("text")])).includes("Add a signature field for Client."), "no fields at all");
  assert.ok(texts(doc([newBlock("text")], [])).some((t) => t.startsWith("Add a role")));

  const onlyText = doc([field("text", "company")]);
  assert.ok(texts(onlyText).includes("Add a signature field for Company."));
  assert.ok(texts(onlyText).includes("Add a signature field for Client."));

  const ready = doc([field("signature", "client"), field("initials", "company")]);
  assert.deepEqual(validationHints(ready).filter((h) => h.tone === "warn"), []);

  const idle = validationHints(doc([field("signature", "client")]));
  assert.ok(idle.some((h) => h.tone === "info" && h.text.startsWith("Company has no fields")));
  assert.equal(idle.at(-1).tone, "info", "warnings first");

  const orphan = field("signature", "ghost");
  const o = validationHints(doc([field("signature", "client"), orphan]));
  assert.ok(o.some((h) => h.id === "orphans" && h.blockId === orphan.id));

  const pricing = newBlock("pricing");
  const image = newBlock("image");
  const p = validationHints(doc([field("signature", "client"), pricing, image]));
  assert.ok(p.some((h) => h.blockId === pricing.id));
  assert.ok(p.some((h) => h.blockId === image.id));
  const ids_ = p.map((h) => h.id);
  assert.equal(new Set(ids_).size, ids_.length, "no duplicate hints");
});

test("documentMergeTags offers contact tags like {{contact.first_name}} and leaves out workflow-only tags", () => {
  const groups = documentMergeTags();
  const all = groups.flatMap((g) => g.tags.map((t) => t.tag));
  assert.ok(all.includes("contact.first_name"));
  assert.ok(all.includes("right_now.date"));
  assert.ok(!all.some((t) => t.startsWith("appointment.") || t.startsWith("ai.")));
  assert.equal(groups[0].group, "Contact");
  const found = documentMergeTags("first name").flatMap((g) => g.tags.map((t) => t.tag));
  assert.ok(found.includes("contact.first_name"));
  assert.ok(found.includes("user.first_name"));
  assert.deepEqual(documentMergeTags("zzz-nothing"), []);
});

/* ---------------------------------------------------------------- history */

test("history: undo / redo walk snapshots; typing in one block within the window is one step", () => {
  let h = emptyHistory();
  const s0 = { name: "a", blocks: [] }; const s1 = { name: "ab", blocks: [] }; const s2 = { name: "abc", blocks: [] };
  h = historyRecord(h, s0, { key: "name", now: 1000 });
  h = historyRecord(h, s1, { key: "name", now: 1500 });
  assert.equal(h.past.length, 1, "merged");
  h = historyRecord(h, s2, { key: "name", now: 4000 });
  assert.equal(h.past.length, 2, "outside the window: new step");
  h = historyRecord(h, s2, { now: 4100 });
  assert.equal(h.past.length, 3, "structural changes never merge");

  const current = { name: "final" };
  const u = historyUndo(h, current);
  assert.equal(u.value, s2);
  assert.equal(u.history.future.at(-1), current);
  const r = historyRedo(u.history, u.value);
  assert.equal(r.value, current);
  assert.equal(r.history.past.at(-1), s2);
  assert.equal(historyUndo(emptyHistory(), current), null);
  assert.equal(historyRedo(emptyHistory(), current), null);
  // A new change after undo clears redo.
  assert.deepEqual(historyRecord(u.history, current).future, []);
  // Limit
  let big = emptyHistory();
  for (let i = 0; i < 120; i += 1) big = historyRecord(big, { i }, { limit: 100 });
  assert.equal(big.past.length, 100);
  assert.equal(big.past[0].i, 20);
});
