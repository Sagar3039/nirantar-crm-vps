/** Importer step "apps" on a real PostgreSQL with SYNTHETIC fixtures (documents, reputation, chat, AI agents). */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPg } from "../../../server/test/helpers/pg.js";
import { runLoad } from "../load.mjs";
import { mapAppDoc, verifyApps } from "../lib/apps.mjs";
import { newContext } from "../lib/map.mjs";
import { readCollection } from "../lib/ndjson.mjs";

const T0 = "2026-10-01T10:00:00.000Z";
const TOKEN_URL = "https://firebasestorage.googleapis.com/v0/b/nirantarcrm.firebasestorage.app/o/accounts%2FS1%2Fdocuments%2Fd1%2Fr1_f.png?alt=media&token=0b9c1e2a-1111-2222-3333-444455556666";
const rec = (coll, id, data) => ({ path: `${coll}/${id}`, id, createTime: T0, updateTime: T0, data });

const fixtures = () => ({
  SubAccount: [rec("SubAccount", "S1", { name: "Alpha", agency_id: "A1" })],
  Document: [
    rec("Document", "d1", { sub_account_id: "S1", name: "NDA", status: "sent", blocks: [{ id: "b", type: "text", html: "x" }], token_hashes: ["h1"], reminders: { enabled: true, every_days: 2 }, payment_pending: true, field_values: { f: { value: TOKEN_URL } }, created_at: T0 }),
    rec("Document", "file1", { sub_account_id: "S1", name: "upload.pdf", url: "x" }),
    rec("Document", "orph", { sub_account_id: "GONE", blocks: [] }),
  ],
  DocumentTemplate: [rec("DocumentTemplate", "t1", { sub_account_id: "S1", name: "Tpl", blocks: [] })],
  DocumentEvent: [rec("DocumentEvent", "e1", { sub_account_id: "S1", document_id: "d1", type: "sent", at: T0 })],
  ReputationSettings: [rec("ReputationSettings", "S1", { google_review_url: "https://g.page/x", widget_token: "abc" })],
  ChatWidget: [rec("ChatWidget", "w1", { sub_account_id: "S1", name: "Chat", enabled: true })],
  ChatSession: [rec("ChatSession", "cs1", { sub_account_id: "S1", widget_id: "w1", status: "open" })],
  AIAgent: [rec("AIAgent", "a1", { sub_account_id: "S1", name: "Bot", status: "active", channels: ["sms"] })],
});

let pg;
let tmp;
let exportDir;
const quiet = { log: () => {} };
before(async () => {
  pg = await startPg();
  process.env.IMPORTER_APPS_URL = pg.url;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "importer-apps-"));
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

test("mapper: safety switches, contact files skipped, storage links rewritten", () => {
  const ctx = newContext();
  ctx.subAccounts.set("S1", { agency_id: "A1" });
  const f = fixtures();
  const d = mapAppDoc("Document", f.Document[0], ctx).row.doc;
  assert.equal(d.reminders.enabled, false);
  assert.equal(d.imported_reminders.enabled, true);
  assert.equal(d.payment_pending, false);
  assert.equal(d.field_values.f.value, "/api/v1/files/accounts/S1/documents/d1/r1_f.png");
  assert.deepEqual(mapAppDoc("Document", f.Document[1], ctx), { skip: "contact file (contacts module)" });
  assert.deepEqual(mapAppDoc("Document", f.Document[2], ctx), { reject: "sub-account not in the SubAccount export" });
  assert.equal(mapAppDoc("ReputationSettings", f.ReputationSettings[0], ctx).row.sub_account_id, "S1");
  const a = mapAppDoc("AIAgent", f.AIAgent[0], ctx).row.doc;
  assert.deepEqual([a.status, a.imported_status], ["paused", "active"]);
});

test("load + verify; a re-run changes nothing; no outbox events", async () => {
  const opts = { export: exportDir, databaseUrlEnv: "IMPORTER_APPS_URL", only: "apps" };
  const r = await runLoad(opts, quiet);
  assert.equal(r.collections.Document.inserted, 1);
  assert.deepEqual(r.collections.Document.skipped, { "contact file (contacts module)": 1 });
  for (const k of ["DocumentTemplate", "DocumentEvent", "ReputationSettings", "ChatWidget", "ChatSession", "AIAgent"]) assert.equal(r.collections[k].inserted, 1, k);
  assert.equal(r.outboxEventsWritten, 0);
  const again = await runLoad(opts, quiet);
  assert.equal(again.collections.Document.unchanged, 1);
  assert.equal(again.collections.Document.inserted + again.collections.Document.updated, 0);
  const found = (await pg.pool.query("SELECT id FROM app_documents WHERE doc @> '{\"token_hashes\": [\"h1\"]}'")).rows;
  assert.deepEqual(found.map((x) => x.id), ["d1"]);
  const ctx = newContext();
  ctx.subAccounts.set("S1", { agency_id: "A1" });
  const v = await verifyApps({ dir: exportDir, ctx, client: pg.pool, usable: () => "ok", readCollection });
  assert.equal(v.ok, true, v.diffs.join("; "));
  assert.deepEqual(v.counts.Document, { export: 1, postgres: 1 });
});
