/**
 * Labels of the shared src/lib models in the person's language (src/lib/libText.js): English text given at the call site
 * until a translator is registered (node tests, first paint, English), the translator's text when there is one, and the
 * models' labels follow it at display time while the values the code saves and compares stay English.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { lt, libEnglish, setLibTranslator } from "../src/lib/libText.js";
import { OPERATORS, STANDARD_FIELDS } from "../src/lib/smartListFilter.js";
import { TYPES, statusMeta } from "../src/lib/bulkActionModel.js";
import { STANDARD_CONTACT_IMPORT_FIELDS } from "../src/lib/contactImportModel.js";

test("English: the call site's text, with {{values}} and one / other by count", () => {
  setLibTranslator(null);
  assert.equal(lt("x.y", {}, "contains"), "contains");
  assert.equal(lt("x.y", { name: "Jo" }, "Hi {{name}}"), "Hi Jo");
  assert.equal(lt("x.y", { count: 1, n: "1" }, { one: "{{n}} batch", other: "{{n}} batches" }), "1 batch");
  assert.equal(lt("x.y", { count: 3, n: "3" }, { one: "{{n}} batch", other: "{{n}} batches" }), "3 batches");
  assert.equal(libEnglish({}, "{{missing}} stays"), "{{missing}} stays");
});

test("a registered translator is asked at display time; a failing or empty one falls back to English", () => {
  try {
    setLibTranslator((key, values, english) => `[${key}] ${english}`);
    assert.equal(lt("a.b", {}, "Text"), "[a.b] Text");
    // labels are read when shown, so a constant built at import follows the language
    assert.equal(OPERATORS.text.find((o) => o.key === "contains").label, "[smartListFilter.operators.text.contains] contains");
    assert.equal(STANDARD_FIELDS.find((f) => f.key === "email").label, "[smartListFilter.fields.email] Email");
    assert.equal(statusMeta("failed").label, "[bulkAction.statuses.failed] Failed");
    // what is saved and matched stays English
    assert.equal(TYPES.contacts_import.en, "Import contacts");
    assert.equal(STANDARD_CONTACT_IMPORT_FIELDS.find((f) => f.key === "company").en, "Business Name");
    setLibTranslator(() => { throw new Error("boom"); });
    assert.equal(lt("a.b", {}, "Text"), "Text");
    setLibTranslator(() => "");
    assert.equal(lt("a.b", {}, "Text"), "Text");
  } finally {
    setLibTranslator(null);
  }
  assert.equal(TYPES.contacts_import.label, "Import contacts");
});
