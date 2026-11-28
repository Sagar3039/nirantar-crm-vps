/**
 * "Lead", "lead " and "LEAD" are one tag on a contact. The server paths that write tags keep one copy (the first
 * spelling): CSV import (importModel: new contacts, updates, rows folded into one contact), the public REST API, bulk
 * add tags, workflow Add tag and the Settings > Tags rename job.
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const M = require("../src/contacts/importModel");
const { cleanContactInput } = require("../src/agency/publicApi");
const engine = require("../src/automation/engine");
const { retag } = require("../src/contacts/tagJob");

describe("tag de-duplication on the server", () => {
  it("uniqueTags: trimmed, once each ignoring case, first spelling kept", () => {
    assert.deepEqual(M.uniqueTags(["Lead", "lead ", " LEAD", "VIP", "", null, 4, "vip"]), ["Lead", "VIP"]);
    assert.deepEqual(M.uniqueTags(undefined), []);
  });

  it("import: a new contact's row tags are de-duplicated", () => {
    assert.deepEqual(M.importRowFields({ first_name: "A", tags: ["Lead", "lead", "New "] }).tags, ["Lead", "New"]);
  });

  it("import: an update adds only tags the contact does not have in any case, once", () => {
    const patch = M.buildImportUpdate({ tags: ["lead", "Hot", "hot ", "VIP"] }, { tags: ["Lead ", "vip"] });
    assert.deepEqual(patch.tags, ["Hot"]);
    assert.equal(M.buildImportUpdate({ tags: ["LEAD"] }, { tags: ["lead"] }), null);
  });

  it("public API: tags sent as Lead / lead / LEAD are stored once", () => {
    assert.deepEqual(cleanContactInput({ first_name: "A", tags: ["Lead", "lead ", "LEAD", "Hot"] }).tags, ["Lead", "Hot"]);
  });

  it("workflow Add tag: the contact already has it in another case -> unchanged", () => {
    assert.deepEqual(engine.applyTagChange(["Lead"], "lead ", true), { changed: false, tags: ["Lead"] });
    assert.deepEqual(engine.applyTagChange(["Lead"], "Hot", true).tags, ["Lead", "Hot"]);
  });

  it("rename job: renaming onto a tag the contact has in another case keeps one", () => {
    assert.deepEqual(retag(["old", "Lead"], new Set(["old"]), "lead"), ["lead"]);
  });
});
