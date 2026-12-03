/**
 * Media Storage / bulk email / campaigns backend routing (src/lib/marketingApiModel.js): the flag (Firestore stays
 * the default), the request bodies, and that every data path of those screens goes through the router.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bulkEmailBody, campaignWriteBody, dispatchResult, marketingBackendFor, uploadQuery, MEDIA_ENTITY_TYPES } from "../src/lib/marketingApiModel.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(root, p), "utf8");
const PG = { VITE_MARKETING_BACKEND: "postgres", VITE_CRM_API_URL: "https://api.example.test" };

test("Firestore stays the default; postgres only with the flag and an API URL, optionally per sub-account", () => {
  assert.equal(marketingBackendFor("S1", {}), "firestore");
  assert.equal(marketingBackendFor("S1", { VITE_MARKETING_BACKEND: "postgres" }), "firestore");
  assert.equal(marketingBackendFor("S1", { VITE_CONTACTS_BACKEND: "postgres", VITE_CRM_API_URL: "https://x" }), "firestore", "the contacts flag does not move marketing");
  assert.equal(marketingBackendFor("S1", PG), "postgres");
  const only = { ...PG, VITE_MARKETING_PG_ACCOUNTS: " S1 ,S7" };
  assert.equal(marketingBackendFor("S1", only), "postgres");
  assert.equal(marketingBackendFor("S2", only), "firestore");
  assert.equal(marketingBackendFor(undefined, only), "firestore");
});

test("request bodies: server-kept campaign fields are never sent; bulk email keeps the dialog's payload", () => {
  assert.deepEqual(campaignWriteBody({ name: "N", sent_count: 9, owner_uid: "x", updated_at: "t", content_blocks: [], status: "draft", undefinedField: undefined }), { name: "N", content_blocks: [], status: "draft" });
  assert.deepEqual(bulkEmailBody({ accountId: "S1", channel: "email", action_name: "A", consent: true, attachments: [{ media_id: "m1" }] }), { channel: "email", action_name: "A", consent: true, attachments: [{ media_id: "m1" }] });
  assert.deepEqual(dispatchResult({ total: 5, queued: 2, skipped: 3, sent: 0, failed: 0, continuing: true }), { sent: 0, failed: 0, skipped: 3, total: 5, continuing: true, stopped: false, message: "" });
  assert.deepEqual(uploadQuery({ folder: "", name: "a.png", width: 10.4, height: 0, source: "upload" }), { folder: "root", name: "a.png", width: "10", source: "upload" });
  assert.deepEqual(MEDIA_ENTITY_TYPES, ["media_file", "media_folder"]);
});

test("every Media Storage / bulk email / campaign data path goes through the router", () => {
  const media = read("src/components/marketing/media/mediaApi.js");
  for (const fn of ["listMediaFiles", "listMediaFolders", "createMediaFolder", "renameMediaFolder", "moveMediaFolder", "renameMediaFile", "moveMediaFile", "setMediaTags", "deleteMediaFile", "deleteMediaFolderDoc", "uploadMediaFile", "replaceMediaFile"]) {
    const start = media.indexOf(`export async function ${fn}(`);
    assert.ok(start >= 0, fn);
    const body = media.slice(start, media.indexOf("\nexport ", start + 10));
    assert.match(body, /\bpg[A-Z]\w*\(/, `${fn} goes to the VPS`);
  }
  // Firebase-zero: VPS only, no Firestore fallback
  assert.doesNotMatch(media, /firebase\/firestore/);
  assert.match(media, /export const mediaCall = \(accountId, action, data = \{\}\) => \{\s+if \(action === "status"\) return pgMediaStatus\(accountId\)/);
  assert.match(read("src/components/marketing/media/useMediaLibrary.js"), /return pgWatchMedia\(/);
  assert.doesNotMatch(read("src/components/marketing/media/useMediaLibrary.js"), /firebase\/firestore|onSnapshot/);
  const bulk = read("src/lib/bulkMessagingApi.js");
  // bulk messaging is VPS only (Firebase is sign-in only): email goes to the VPS API, no callable fallback
  assert.match(bulk, /payload\?\.channel === "email"\s*\? pgStartBulkEmail\(payload\)/);
  assert.match(bulk, /export const sendBulkTestEmail = \(payload\) => pgSendBulkTestEmail\(payload\)/);
  assert.doesNotMatch(bulk, /httpsCallable|firebase\//);
  const view = read("src/components/marketing/CampaignsManagementView.jsx");
  for (const call of ["pgListCampaigns", "pgListEmailTemplates", "pgCreateCampaign", "pgDispatchCampaign", "pgUpdateCampaign", "pgSendCampaignTest", "pgDeleteCampaign"]) assert.ok(view.includes(`${call}(accountId`), call);
  assert.match(read("src/components/marketing/CampaignEditorDialog.jsx"), /editing \? await pgUpdateCampaign\(accountId, campaign\.id/);
  assert.doesNotMatch(read("src/components/marketing/CampaignEditorDialog.jsx"), /firebase\/firestore|usesPgMarketing/);
  assert.match(read("src/components/marketing/CampaignStatsDialog.jsx"), /const load = pgCampaignStats\(accountId, campaign\.id\)/);
  const tpl = read("src/components/marketing/EmailTemplatesView.jsx");
  for (const call of ["pgListEmailTemplates", "pgSendTemplateTest", "pgCreateEmailTemplate", "pgDeleteEmailTemplate", "pgUpdateEmailTemplate"]) assert.ok(tpl.includes(`${call}(accountId`), call);
  const modal = read("src/components/contacts/BulkEmailModal.jsx");
  assert.match(modal, /const templatesOf = pgListEmailTemplates\(accountId\)/);
  // the bulk email dialog offers no Gmail / Outlook mailbox (the VPS sends bulk email through SES) and reads no Firestore
  assert.match(modal, /const mailboxes = NO_MAILBOXES;/);
  assert.doesNotMatch(modal, /firebase\/firestore|useConnectedMailboxes/);
});
