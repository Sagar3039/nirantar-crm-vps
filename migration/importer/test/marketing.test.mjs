/**
 * Importer step "marketing" on a real PostgreSQL with SYNTHETIC fixtures: EmailTemplate, Campaign, CampaignRecipient,
 * MediaFolder, MediaFile, the storage manifest and the derived suppression list.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPg } from "../../../server/test/helpers/pg.js";
import { runLoad } from "../load.mjs";
import { mapCampaign, mapCampaignRecipient, mapMediaFile, mapManifestLine } from "../lib/marketing.mjs";
import { newContext } from "../lib/map.mjs";

const T0 = "2026-10-01T10:00:00.000Z";
const TOKEN_URL = "https://firebasestorage.googleapis.com/v0/b/nirantarcrm.firebasestorage.app/o/accounts%2FS1%2Fmedia%2Froot%2F1_logo.png?alt=media&token=0b9c1e2a-1111-2222-3333-444455556666";
const rec = (coll, id, data) => ({ path: `${coll}/${id}`, id, createTime: T0, updateTime: T0, data });
const TOK = "a".repeat(36);

function fixtures() {
  return {
    SubAccount: [rec("SubAccount", "S1", { name: "Alpha", agency_id: "A1" }), rec("SubAccount", "S2", { name: "Beta", agency_id: "A2" })],
    Contact: [
      rec("Contact", "k1", { sub_account_id: "S1", first_name: "Asha", email: "Asha@Example.test", email_bounced: true, email_bounced_at: T0, created_date: T0 }),
      rec("Contact", "k2", { sub_account_id: "S1", first_name: "Ben", email: "ben@example.test", email_unsubscribed_at: T0, created_date: T0 }),
      rec("Contact", "k3", { sub_account_id: "S2", first_name: "Cy", email: "cy@example.test", created_date: T0 }),
    ],
    EmailTemplate: [
      rec("EmailTemplate", "t1", { sub_account_id: "S1", agency_id: "A1", name: "Welcome", subject: "Hi {{contact.first_name}}", body: `<img src="${TOKEN_URL}">`, body_format: "html", snapshot_id: "snap", created_at: T0, updated_at: T0 }),
      rec("EmailTemplate", "t2", { name: "No scope", subject: "x", body: "y" }),
    ],
    Campaign: [
      rec("Campaign", "c1", { sub_account_id: "S1", name: "Done", type: "email", status: "completed", subject: "S", content: "<p>x</p>", sent_count: 2, open_count: 1, target: { mode: "all" }, editor: "blocks", content_blocks: [{ type: "text" }], created_at: T0 }),
      rec("Campaign", "c2", { sub_account_id: "S1", name: "Live", type: "email", status: "sending", lease_until: T0, created_at: T0 }),
      rec("Campaign", "c3", { sub_account_id: "S1", name: "Later", type: "email", status: "scheduled", scheduled_at: "2027-01-01T00:00:00.000Z", created_at: T0 }),
      rec("Campaign", "p1", { sub_account_id: "S1", name: "Post", type: "social", status: "draft", caption: "hello", channels: ["fb"], created_at: T0 }),
    ],
    CampaignRecipient: [
      rec("CampaignRecipient", "r1", { campaign_id: "c1", sub_account_id: "S1", contact_id: "k1", channel: "email", email: "ASHA@example.test", status: "sent", bounced: true, hard_bounced: true, bounce_reason: "550", unsub_token: TOK, provider_message_id: "m-1", sent_at: T0, created_at: T0, opened: false, open_count: 0 }),
      rec("CampaignRecipient", "r2", { campaign_id: "c2", sub_account_id: "S1", contact_id: "k3", channel: "email", email: "x@example.test", status: "pending", created_at: T0 }),
      rec("CampaignRecipient", "r3", { campaign_id: "c2", sub_account_id: "S1", contact_id: "k2", channel: "email", email: "ben@example.test", status: "sending", created_at: T0 }),
      rec("CampaignRecipient", "r4", { campaign_id: "B1", parent_collection: "BulkAction", bulk: true, batch: 2, sub_account_id: "S1", contact_id: "k2", channel: "email", email: "spam@example.test", status: "sent", spam_reported: true, created_at: T0, delivery_status: "delivered" }),
    ],
    MediaFolder: [rec("MediaFolder", "f1", { sub_account_id: "S1", name: "Brand", parent: "root", created_at: T0 })],
    MediaFile: [
      rec("MediaFile", "m1", { sub_account_id: "S1", agency_id: "A1", name: "logo.png", folder: "f1", storage_path: "accounts/S1/media/root/1_logo.png", url: TOKEN_URL, content_type: "image/png", size: 1234, width: 10, height: 5, tags: ["brand"], uploaded_by: "u1", drive_file_id: "d1", created_at: T0 }),
      rec("MediaFile", "m2", { sub_account_id: "S1", name: "evil", storage_path: "accounts/S2/media/root/x.png", created_at: T0 }),
    ],
  };
}

function writeExport(dir, data) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [key, rows] of Object.entries(data)) {
    const body = rows.map((r) => JSON.stringify(r) + "\n").join("");
    fs.writeFileSync(path.join(dir, `${key}.ndjson`), body);
    fs.writeFileSync(path.join(dir, `${key}.checkpoint.json`), JSON.stringify({ key, docs: rows.length, bytes: Buffer.byteLength(body), done: true }));
  }
}

let pg;
let tmp;
let exportDir;
let manifest;
const quiet = { log: () => {} };

before(async () => {
  pg = await startPg();
  process.env.IMPORTER_MKT_URL = pg.url;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "importer-mkt-"));
  exportDir = path.join(tmp, "firestore", "2026-01-01T00-00-00");
  writeExport(exportDir, fixtures());
  manifest = path.join(tmp, "manifest.jsonl");
  fs.writeFileSync(manifest, [
    { name: "accounts/S1/media/root/1_logo.png", size: "1234", contentType: "image/png", md5Hash: "abc==", metadata: { firebaseStorageDownloadTokens: "secret-token" } },
    { name: "support/t/x.png", size: 10, contentType: "image/png" },
    { name: "../bad" },
  ].map((x) => JSON.stringify(x)).join("\n") + "\n");
});
after(async () => {
  await pg?.stop();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test("mappers: live campaigns are paused, waiting rows never left to send, media path checked", () => {
  const ctx = newContext();
  ctx.subAccounts.set("S1", { agency_id: "A1" });
  const f = fixtures();
  const live = mapCampaign(f.Campaign[1], ctx).row;
  assert.equal(live.status, "paused");
  assert.equal(live.paused_reason, "imported");
  assert.equal(live.extra.imported_status, "sending");
  assert.equal(live.extra.lease_until, undefined, "Firebase lease fields are dropped");
  assert.equal(mapCampaign(f.Campaign[0], ctx).row.extra.editor, "blocks");
  assert.equal(mapCampaignRecipient(f.CampaignRecipient[1], ctx).row.status, "cancelled");
  const sending = mapCampaignRecipient(f.CampaignRecipient[2], ctx).row;
  assert.equal(sending.status, "failed");
  assert.equal(sending.interrupted, true);
  assert.equal(mapCampaignRecipient(f.CampaignRecipient[0], ctx).row.email, "asha@example.test");
  assert.deepEqual(mapMediaFile(f.MediaFile[1], ctx), { reject: "storage_path outside its sub-account" });
  const m1 = mapMediaFile(f.MediaFile[0], ctx).row;
  assert.equal(m1.url, "/api/v1/files/accounts/S1/media/root/1_logo.png");
  assert.equal(m1.extra.drive_file_id, "d1");
  assert.deepEqual(mapManifestLine({ name: "accounts/S1/a.png", size: "3", contentType: "image/PNG; x" }), { path: "accounts/S1/a.png", sub_account_id: "S1", content_type: "image/png", size: 3, md5: null });
  assert.equal(mapManifestLine({ name: "a/../b" }), null);
});

test("load: rows, suppressions from recipients and contacts, stored files; a re-run changes nothing", async () => {
  const opts = { export: exportDir, databaseUrlEnv: "IMPORTER_MKT_URL", only: "marketing", storageManifest: manifest };
  const r = await runLoad(opts, quiet);
  assert.equal(r.collections.EmailTemplate.accepted, 1);
  assert.deepEqual(r.collections.EmailTemplate.rejected, { "missing sub_account_id": 1 });
  assert.equal(r.collections.Campaign.inserted, 4);
  assert.equal(r.collections.CampaignRecipient.inserted, 4);
  assert.equal(r.collections.MediaFile.accepted, 1);
  assert.equal(r.collections.stored_files.accepted, 2);
  assert.equal(r.outboxEventsWritten, 0);
  const q = (sql, v = []) => pg.pool.query(sql, v).then((x) => x.rows);
  assert.match((await q("SELECT body FROM email_templates WHERE id = 't1'"))[0].body, /src="\/api\/v1\/files\/accounts\/S1\/media\/root\/1_logo\.png"/);
  assert.deepEqual((await q("SELECT id, status FROM campaigns ORDER BY id")).map((x) => [x.id, x.status]), [["c1", "completed"], ["c2", "paused"], ["c3", "paused"], ["p1", "draft"]]);
  const sup = await q("SELECT email_key, reason, source FROM email_suppressions ORDER BY email_key");
  assert.deepEqual(sup.map((x) => [x.email_key, x.reason]), [["asha@example.test", "hard_bounce"], ["ben@example.test", "unsubscribe"], ["spam@example.test", "complaint"]]);
  const sf = await q("SELECT * FROM stored_files ORDER BY path");
  assert.equal(sf[0].path, "accounts/S1/media/root/1_logo.png");
  assert.equal(Number(sf[0].size), 1234);
  assert.equal(sf[0].sub_account_id, "S1");
  assert.equal(JSON.stringify(sf).includes("secret-token"), false, "download tokens are not copied");
  const r4 = (await q("SELECT * FROM campaign_recipients WHERE id = 'r4'"))[0];
  assert.equal(r4.parent_collection, "BulkAction");
  assert.equal(r4.batch, 2);
  assert.equal(r4.extra.delivery_status, "delivered");

  const again = await runLoad(opts, quiet);
  for (const k of ["EmailTemplate", "Campaign", "CampaignRecipient", "MediaFolder", "MediaFile", "stored_files"]) {
    assert.equal(again.collections[k].inserted + again.collections[k].updated, 0, k);
  }
  assert.equal(again.collections.email_suppressions.inserted, 0);
});
