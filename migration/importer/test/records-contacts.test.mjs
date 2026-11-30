/** Importer step "records": contact files (Document without blocks) and finished bulk action records, SYNTHETIC fixtures. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mapRecordDoc, sourceOf, RECORD_COLLECTIONS } from "../lib/records.mjs";
import { newContext } from "../lib/map.mjs";

const T0 = "2026-10-01T10:00:00.000Z";
const rec = (coll, id, data) => ({ path: `${coll}/${id}`, id, createTime: T0, updateTime: T0, data });

test("contact files come from Document (contracts stay with the apps step)", () => {
  const ctx = newContext();
  ctx.subAccounts.set("S1", { agency_id: "A1" });
  assert.equal(sourceOf("ContactFile"), "Document");
  assert.ok(RECORD_COLLECTIONS.includes("ContactFile") && RECORD_COLLECTIONS.includes("BulkAction"));
  const file = mapRecordDoc("ContactFile", rec("Document", "d1", { sub_account_id: "S1", contact_id: "c1", title: "Quote", url: "https://x.test/q.pdf" }), ctx);
  assert.equal(file.row.id, "d1");
  assert.equal(file.row.doc.contact_id, "c1");
  assert.deepEqual(mapRecordDoc("ContactFile", rec("Document", "d2", { sub_account_id: "S1", contact_id: "c1", blocks: [] }), ctx), { skip: "contract / not a contact file (apps step)" });
  assert.equal(mapRecordDoc("ContactFile", rec("ContactFile", "d3", { sub_account_id: "S1", contact_id: "c1" }), ctx).reject, "path is not Document/{id}");
});

test("bulk actions: finished ones as history, running ones stay on Firebase", () => {
  const ctx = newContext();
  ctx.subAccounts.set("S1", { agency_id: "A1" });
  assert.ok(mapRecordDoc("BulkAction", rec("BulkAction", "b1", { sub_account_id: "S1", status: "completed", runner: "browser" }), ctx).row);
  assert.deepEqual(mapRecordDoc("BulkAction", rec("BulkAction", "b2", { sub_account_id: "S1", status: "in_progress" }), ctx), { skip: "still running on Firebase (history only)" });
});
