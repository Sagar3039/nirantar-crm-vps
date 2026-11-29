/** Importer step "meta" on a real PostgreSQL with SYNTHETIC fixtures (WhatsApp, Meta threads, Social Planner). */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPg } from "../../../server/test/helpers/pg.js";
import { runLoad } from "../load.mjs";
import { mapMetaDoc, verifyMeta } from "../lib/meta.mjs";
import { newContext } from "../lib/map.mjs";
import { readCollection } from "../lib/ndjson.mjs";

const T0 = "2026-10-01T10:00:00.000Z";
const FB_ENC = "v1:aXY=:dGFn:ZGF0YQ=="; // Firebase tokenCrypto format (synthetic)
const rec = (coll, id, data) => ({ path: `${coll}/${id}`, id, createTime: T0, updateTime: T0, data });

const fixtures = () => ({
  SubAccount: [rec("SubAccount", "S1", { name: "Alpha", agency_id: "A1" })],
  WhatsAppConnection: [
    rec("WhatsAppConnection", "S1", { sub_account_id: "S1", provider: "meta", phone_number_id: "5550001", waba_id: "9990001", token_enc: FB_ENC, status: "connected" }),
    rec("WhatsAppConnection", "GONE", { provider: "twilio" }),
  ],
  WhatsAppTemplate: [rec("WhatsAppTemplate", "S1_T1", { sub_account_id: "S1", template_id: "T1", name: "hello", language: "en", status: "APPROVED" })],
  WhatsAppThread: [rec("WhatsAppThread", "S1_9198", { sub_account_id: "S1", wa_id: "9198", contact_id: "c1", last_inbound_ms: 1 })],
  MetaThread: [rec("MetaThread", "fb_P1_U1", { sub_account_id: "S1", channel: "facebook", contact_id: "c1", last_inbound_ms: 1 })],
  SocialAccount: [rec("SocialAccount", "S1_bluesky_x", { sub_account_id: "S1", network: "bluesky", name: "Shop", status: "connected", credential_id: "S1_bluesky_cx" })],
  SocialCredential: [rec("SocialCredential", "S1_bluesky_cx", { sub_account_id: "S1", network: "bluesky", access_token_enc: FB_ENC, refresh_token_enc: FB_ENC, secret_enc: FB_ENC, status: "ok" })],
  SocialPost: [
    rec("SocialPost", "p1", { sub_account_id: "S1", text: "Sale", status: "scheduled", due_ms: 1900000000000, lease_until_ms: 5, targets: {} }),
    rec("SocialPost", "p2", { sub_account_id: "S1", text: "Done", status: "published" }),
  ],
  SocialInvite: [rec("SocialInvite", "hash1", { sub_account_id: "S1", email: "c@example.test", expires_ms: 1 })],
  SocialCategory: [rec("SocialCategory", "cat1", { sub_account_id: "S1", name: "Tips", active: true, next_slot_ms: 1900000000000 })],
  SocialRssFeed: [rec("SocialRssFeed", "f1", { sub_account_id: "S1", url: "https://example.test/rss", active: true, next_poll_ms: 1 })],
});

let pg;
let tmp;
let exportDir;
const quiet = { log: () => {} };
before(async () => {
  pg = await startPg();
  process.env.IMPORTER_META_URL = pg.url;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "importer-meta-"));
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

test("mapper: Firebase tokens dropped (reconnect), nothing that would publish, feeds / queues off", () => {
  const ctx = newContext();
  ctx.subAccounts.set("S1", { agency_id: "A1" });
  const f = fixtures();
  const wa = mapMetaDoc("WhatsAppConnection", f.WhatsAppConnection[0], ctx).row.doc;
  assert.equal(wa.token_enc, undefined);
  assert.deepEqual([wa.status, wa.imported_status, wa.imported_tokens], ["needs_reconnect", "connected", true]);
  assert.deepEqual(mapMetaDoc("WhatsAppConnection", f.WhatsAppConnection[1], ctx), { reject: "sub-account not in the SubAccount export" });
  const cred = mapMetaDoc("SocialCredential", f.SocialCredential[0], ctx).row.doc;
  assert.equal(JSON.stringify(cred).includes(FB_ENC), false);
  assert.equal(mapMetaDoc("SocialAccount", f.SocialAccount[0], ctx).row.doc.status, "needs_reconnect");
  const p = mapMetaDoc("SocialPost", f.SocialPost[0], ctx).row.doc;
  assert.deepEqual([p.status, p.imported_status, p.due_ms, p.lease_until_ms], ["draft", "scheduled", null, 0]);
  assert.equal(mapMetaDoc("SocialPost", f.SocialPost[1], ctx).row.doc.status, "published");
  const c = mapMetaDoc("SocialCategory", f.SocialCategory[0], ctx).row.doc;
  assert.deepEqual([c.active, c.imported_active, c.next_slot_ms], [false, true, null]);
  assert.equal(mapMetaDoc("SocialRssFeed", f.SocialRssFeed[0], ctx).row.doc.active, false);
});

test("load + verify; a re-run changes nothing; no outbox events", async () => {
  const opts = { export: exportDir, databaseUrlEnv: "IMPORTER_META_URL", only: "meta" };
  const r = await runLoad(opts, quiet);
  for (const k of ["WhatsAppConnection", "WhatsAppTemplate", "WhatsAppThread", "MetaThread", "SocialAccount", "SocialCredential", "SocialInvite", "SocialCategory", "SocialRssFeed"]) assert.equal(r.collections[k].inserted, 1, k);
  assert.equal(r.collections.SocialPost.inserted, 2);
  assert.equal(r.outboxEventsWritten, 0);
  const again = await runLoad(opts, quiet);
  assert.equal(again.collections.SocialPost.unchanged, 2);
  const ctx = newContext();
  ctx.subAccounts.set("S1", { agency_id: "A1" });
  const v = await verifyMeta({ dir: exportDir, ctx, client: pg.pool, usable: () => "ok", readCollection });
  assert.equal(v.ok, true, v.diffs.join("; "));
  assert.deepEqual(v.counts.SocialPost, { export: 2, postgres: 2 });
  // a Firebase token sneaking in is a verify failure
  await pg.pool.query("UPDATE app_social_credentials SET doc = doc || jsonb_build_object('access_token_enc', $1::text)", [FB_ENC]);
  const bad = await verifyMeta({ dir: exportDir, ctx, client: pg.pool, usable: () => "ok", readCollection });
  assert.equal(bad.ok, false);
});
