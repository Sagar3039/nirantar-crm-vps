/**
 * Guard for the document / template editor autosave (2026-12-06, owner's console: "Autosave failed: No sub-account is
 * selected", repeated every few seconds). runSave is memoised once, so the first-render `remote` (null until the record
 * loads) was captured: every save went out without a sub-account and was retried forever.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/components/documents/manage/DocumentEditorPage.jsx", import.meta.url), "utf8");
const runSave = src.slice(src.indexOf("const runSave = useCallback"), src.indexOf("const save = useCallback"));

test("autosave takes the sub-account from the route or the latest record, never the first-render closure", () => {
  assert.ok(runSave.length > 0, "runSave not found");
  assert.doesNotMatch(runSave, /remote\?\.sub_account_id/, "runSave must not read the memoised `remote`");
  assert.match(runSave, /remoteRef\.current\?\.sub_account_id \|\| accountId/);
  assert.match(src, /remoteRef\.current = remote;/);
});

test("a save that can never succeed is not retried in a loop", () => {
  const invalid = runSave.indexOf('err?.code === "invalid-argument"');
  const retry = runSave.indexOf("setTimeout(() => saveRef.current?.(), RETRY_MS)");
  assert.ok(invalid > 0 && retry > invalid, "invalid-argument must return before the retry timer");
  assert.match(runSave.slice(invalid, retry), /return false;/);
});
