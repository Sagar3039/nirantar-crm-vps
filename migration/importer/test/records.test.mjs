/** Importer step "records" on a real PostgreSQL with SYNTHETIC fixtures (smart lists, SMS templates, snippets, folders, ...). */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPg } from "../../../server/test/helpers/pg.js";
import { runLoad } from "../load.mjs";
import { mapRecordDoc, verifyRecords } from "../lib/records.mjs";
import { newContext } from "../lib/map.mjs";
import { readCollection } from "../lib/ndjson.mjs";

const T0 = "2026-10-01T10:00:00.000Z";
const rec = (coll, id, data) => ({ path: `${coll}/${id}`, id, createTime: T0, updateTime: T0, data });

const fixtures = () => ({
  SubAccount: [rec("SubAccount", "S1", { name: "Alpha", agency_id: "A1" }), rec("SubAccount", "S2", { name: "Beta", agency_id: "A1" })],
  SmartList: [rec("SmartList", "sl1", { sub_account_id: "S1", name: "Hot", filters: [{ field: "tags", value: "hot" }], created_at: T0 }), rec("SmartList", "sl2", { sub_account_id: "S2", name: "Other" })],
  SmsTemplate: [rec("SmsTemplate", "st1", { sub_account_id: "S1", name: "Welcome", body: "Hi" })],
  Snippet: [rec("Snippet", "sn1", { sub_account_id: "S1", name: "Thanks", type: "text", body: "Thank you" })],
  SnippetFolder: [rec("SnippetFolder", "sf1", { sub_account_id: "S1", name: "Sales" })],
  Folder: [rec("Folder", "f1", { sub_account_id: "S1", name: "Onboarding", folder_type: "workflow" }), rec("Folder", "f2", { sub_account_id: "S1", name: "Contact fields", object_type: "Contact" })],
  Task: [rec("Task", "t1", { sub_account_id: "S1", title: "Call back", status: "pending" }), rec("Task", "t2", { title: "No tenant" })],
  VersionSnapshot: [rec("VersionSnapshot", "v1", { sub_account_id: "S1", scope: "settings", payload: { a: 1 } })],
});

let pg;
let tmp;
let exportDir;
const quiet = { log: () => {} };
before(async () => {
  pg = await startPg();
  process.env.IMPORTER_RECORDS_URL = pg.url;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "importer-records-"));
  exportDir = path.join(tmp, "firestore", "2026-01-01T00-00-00");
  fs.mkdirSync(exportDir, { recursive: true });
  for (const [key, rows] of Object.entries(fixtures())) {
    const body = rows.map((r) => `${JSON.stringify(r)}\n`).join("");
    fs.writeFileSync(path.join(exportDir, `${key}.ndjson`), body);
    fs.writeFileSync(path.join(exportDir, `${key}.checkpoint.json`), JSON.stringify({ key, docs: rows.length, bytes: Buffer.byteLength(body), done: true }));
  }
});
after(async () => {
  await pg?.stop();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test("mapper: tenant required, custom field folders skipped, agency from the sub-account", () => {
  const ctx = newContext();
  ctx.subAccounts.set("S1", { agency_id: "A1" });
  const f = fixtures();
  assert.equal(mapRecordDoc("SmartList", f.SmartList[0], ctx).row.doc.agency_id, "A1");
  assert.deepEqual(mapRecordDoc("Folder", f.Folder[1], ctx), { skip: "custom field folder (custom-schema)" });
  assert.deepEqual(mapRecordDoc("Task", f.Task[1], ctx), { reject: "missing sub_account_id" });
  assert.deepEqual(mapRecordDoc("SmartList", f.SmartList[1], ctx), { reject: "sub-account not in the SubAccount export" });
});

test("load one sub-account + verify; a re-run changes nothing; no outbox events", async () => {
  const opts = { export: exportDir, databaseUrlEnv: "IMPORTER_RECORDS_URL", only: "records", subAccount: "S1" };
  const r = await runLoad(opts, quiet);
  for (const k of ["SmartList", "SmsTemplate", "Snippet", "SnippetFolder", "Folder", "Task", "VersionSnapshot"]) assert.equal(r.collections[k].inserted, 1, k);
  assert.deepEqual(r.collections.SmartList.skipped, { "other sub-account": 1 });
  assert.equal(r.outboxEventsWritten, 0);
  const again = await runLoad(opts, quiet);
  assert.equal(again.collections.SmartList.unchanged, 1);
  assert.equal(again.collections.SmartList.inserted + again.collections.SmartList.updated, 0);
  const rows = (await pg.pool.query("SELECT collection, id, sub_account_id, doc FROM account_records ORDER BY collection, id")).rows;
  assert.deepEqual(rows.map((x) => `${x.collection}/${x.id}`), ["Folder/f1", "SmartList/sl1", "SmsTemplate/st1", "Snippet/sn1", "SnippetFolder/sf1", "Task/t1", "VersionSnapshot/v1"]);
  assert.ok(rows.every((x) => x.sub_account_id === "S1" && x.doc.sub_account_id === undefined));
  const ctx = newContext();
  ctx.subAccounts.set("S1", { agency_id: "A1" });
  ctx.subAccounts.set("S2", { agency_id: "A1" });
  ctx.onlySub = "S1";
  const v = await verifyRecords({ dir: exportDir, ctx, client: pg.pool, usable: () => "ok", readCollection });
  assert.equal(v.ok, true, v.diffs.join("; "));
  assert.deepEqual(v.counts.SmartList, { export: 1, postgres: 1 });
});
