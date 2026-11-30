/** Importer step "support" on a real PostgreSQL with SYNTHETIC fixtures (support requests, suggestions board). */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPg } from "../../../server/test/helpers/pg.js";
import { runLoad } from "../load.mjs";
import { mapSupportDoc, verifySupport } from "../lib/support.mjs";
import { newContext } from "../lib/map.mjs";
import { readCollection } from "../lib/ndjson.mjs";

const T0 = "2026-10-01T10:00:00.000Z";
const rec = (coll, id, data) => ({ path: `${coll}/${id}`, id, createTime: T0, updateTime: T0, data });
const fixtures = () => ({
  SubAccount: [rec("SubAccount", "S1", { name: "Alpha", agency_id: "A1" }), rec("SubAccount", "S2", { name: "Beta", agency_id: "A1" })],
  SupportRequest: [rec("SupportRequest", "r1", { created_by: "u1", sub_account_id: "S2", subject: "Help", status: "open", created_at: T0, updated_at: T0 }), rec("SupportRequest", "r2", { created_by: "u2", subject: "No account", status: "solved" })],
  SupportMessage: [rec("SupportMessage", "m1", { request_id: "r1", kind: "user", body: "Hi", internal: false, created_at: T0 })],
  Idea: [rec("Idea", "i1", { title: "Dark mode", created_by: "u1", status: "planned", created_at: T0 })],
  IdeaVote: [rec("IdeaVote", "i1_u2", { idea_id: "i1", uid: "u2", vote: true })],
  IdeaTag: [rec("IdeaTag", "ui", { count: 1 })],
  IdeaComment: [rec("IdeaComment", "c1", { idea_id: "i1", body: "Yes", created_by: "u2" })],
});

let pg;
let tmp;
let exportDir;
before(async () => {
  pg = await startPg();
  process.env.IMPORTER_SUPPORT_URL = pg.url;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "importer-support-"));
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

test("mapper: tenant only when known", () => {
  const ctx = newContext();
  ctx.subAccounts.set("S2", { agency_id: "A1" });
  const f = fixtures();
  assert.equal(mapSupportDoc("SupportRequest", f.SupportRequest[0], ctx).row.sub_account_id, "S2");
  assert.equal(mapSupportDoc("SupportRequest", f.SupportRequest[1], ctx).row.sub_account_id, null);
  assert.ok(mapSupportDoc("Idea", { ...f.Idea[0], path: "Other/i1" }, ctx).reject);
});

test("platform-wide: a --sub-account load still loads everything; re-run changes nothing; verify ok", async () => {
  const opts = { export: exportDir, databaseUrlEnv: "IMPORTER_SUPPORT_URL", only: "support", subAccount: "S1" };
  const r = await runLoad(opts, { log: () => {} });
  assert.equal(r.collections.SupportRequest.inserted, 2);
  for (const k of ["SupportMessage", "Idea", "IdeaVote", "IdeaTag", "IdeaComment"]) assert.equal(r.collections[k].inserted, 1, k);
  assert.equal(r.outboxEventsWritten, 0);
  const again = await runLoad(opts, { log: () => {} });
  assert.equal(again.collections.SupportRequest.unchanged, 2);
  const ctx = newContext();
  ctx.subAccounts.set("S1", { agency_id: "A1" });
  ctx.subAccounts.set("S2", { agency_id: "A1" });
  const v = await verifySupport({ dir: exportDir, ctx, client: pg.pool, usable: () => "ok", readCollection });
  assert.equal(v.ok, true, v.diffs.join("; "));
  assert.deepEqual(v.counts.Idea, { export: 1, postgres: 1 });
});
