import test from "node:test";
import assert from "node:assert/strict";
import { newBlock, toStoredBlocks, fromStoredBlocks, decodeRecord } from "../src/components/documents/documentModel.js";
import { starterTemplateDocs } from "../src/components/documents/manage/starterTemplates.js";

const hasNestedArray = (v) => Array.isArray(v) ? v.some((x) => Array.isArray(x) || hasNestedArray(x)) : v && typeof v === "object" ? Object.values(v).some(hasNestedArray) : false;

test("stored blocks never contain a list inside a list (Firestore rejects them)", () => {
  const blocks = [newBlock("heading"), newBlock("table"), newBlock("pricing"), newBlock("field")];
  assert.ok(hasNestedArray(blocks), "in-memory tables are string[][]");
  const stored = toStoredBlocks(blocks);
  assert.ok(!hasNestedArray(stored));
  assert.deepEqual(fromStoredBlocks(stored), blocks, "round trip");
  assert.deepEqual(fromStoredBlocks(blocks), blocks, "reading the in-memory shape is a no-op");
  assert.deepEqual(decodeRecord({ id: "x", blocks: stored }).blocks, blocks);
});

test("starter templates are storable once encoded", () => {
  for (const { data } of starterTemplateDocs({ accountId: "S1", agencyId: "A", uid: "u", currency: "USD" })) {
    assert.ok(!hasNestedArray({ ...data, blocks: toStoredBlocks(data.blocks) }), data.name);
  }
});
