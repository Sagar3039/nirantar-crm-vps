/**
 * Platform Settings -> Media Storage apps (functions/src/media/platformApps.js + the PlatformSecret/media fallback in
 * media/config.js): the Canva Connect app and the Google Picker key can be saved by the platform admin instead of
 * deploy-time env / secrets, an env value wins, the Canva id + secret always come from ONE place, a damaged secret
 * fails closed, and nothing secret is ever returned.
 */
const test = require("node:test");
const assert = require("node:assert");
const { makeDb } = require("./helpers/memoryDb");
const { mediaConfig, missingSetup, platformValues, loadPlatformApps, cachedPlatformApps, clearPlatformCache, PLATFORM_DOC } = require("../src/media/config");
const { adminView, buildPatch, savePlatformApps, platformAppsView } = require("../src/media/platformApps");
const { encryptToken, decryptToken } = require("../src/lib/tokenCrypto");

const ENC = "test-encryption-key-0123456789abcdef";
const GOOGLE = { clientId: "123456789-abc.apps.googleusercontent.com", clientSecret: "g-secret" };
const PICKER = "AIzaSyA-test_key_0123456789abcdefghijkl";
const CANVA_ID = "OC-AZabc123def456";
const encrypt = (p) => encryptToken(p, ENC);
const decrypt = (e) => decryptToken(e, ENC);
const REDIRECT = "https://us-central1-demo.cloudfunctions.net/mediaOAuthCallback";

test("config: Drive and Canva are set up from Platform Settings values when the server env has none", () => {
  const platform = { canvaClientId: CANVA_ID, canvaClientSecret: "cnvca-secret-value", pickerKey: PICKER };
  const cfg = mediaConfig({ env: {}, google: GOOGLE, encKey: ENC, platform });
  assert.equal(cfg.drive.configured, true);
  assert.equal(cfg.drive.pickerKey, PICKER);
  assert.equal(cfg.drive.appId, "123456789");
  assert.equal(cfg.canva.configured, true);
  assert.equal(cfg.canva.clientId, CANVA_ID);
  assert.equal(cfg.canva.clientSecret, "cnvca-secret-value");
  assert.deepEqual(missingSetup(cfg).drive, []);
  assert.deepEqual(missingSetup(cfg).canva, []);
});

test("config: an env value wins, and the Canva id and secret never mix env with saved values", () => {
  const platform = { canvaClientId: CANVA_ID, canvaClientSecret: "saved-secret", pickerKey: PICKER };
  const envBoth = mediaConfig({ env: { CANVA_CLIENT_ID: "OC-envid12345", CANVA_CLIENT_SECRET: "env-secret", GOOGLE_PICKER_API_KEY: "env-picker" }, google: GOOGLE, encKey: ENC, platform });
  assert.equal(envBoth.canva.clientId, "OC-envid12345");
  assert.equal(envBoth.canva.clientSecret, "env-secret");
  assert.equal(envBoth.drive.pickerKey, "env-picker");
  // Only the env id: the saved secret belongs to another app, so Canva is NOT set up (fails closed).
  const envIdOnly = mediaConfig({ env: { CANVA_CLIENT_ID: "OC-envid12345" }, google: GOOGLE, encKey: ENC, platform });
  assert.equal(envIdOnly.canva.clientSecret, "");
  assert.equal(envIdOnly.canva.configured, false);
  assert.deepEqual(missingSetup(envIdOnly).canva, ["CANVA_CLIENT_SECRET"]);
});

test("config: Drive still needs the Google sign-in app and the token key, whatever is saved", () => {
  const platform = { pickerKey: PICKER };
  assert.equal(mediaConfig({ env: {}, google: { clientId: "", clientSecret: "" }, encKey: ENC, platform }).drive.configured, false);
  assert.equal(mediaConfig({ env: {}, google: GOOGLE, encKey: "", platform }).drive.configured, false);
  assert.equal(mediaConfig({ env: {}, google: GOOGLE, encKey: ENC, platform: {} }).drive.configured, false);
});

test("platformValues: decrypts the Canva secret; a damaged one counts as not set", () => {
  const doc = { canva: { client_id: CANVA_ID, client_secret_enc: encrypt("cnvca-abc12345") }, drive: { picker_api_key: PICKER } };
  assert.deepEqual(platformValues(doc, decrypt), { canvaClientId: CANVA_ID, canvaClientSecret: "cnvca-abc12345", pickerKey: PICKER });
  const broken = platformValues({ canva: { client_id: CANVA_ID, client_secret_enc: "not-a-real-ciphertext" } }, decrypt);
  assert.equal(broken.canvaClientSecret, "");
  assert.deepEqual(platformValues(undefined, decrypt), { canvaClientId: "", canvaClientSecret: "", pickerKey: "" });
});

test("loadPlatformApps: reads PlatformSecret/media once a minute and feeds mediaConfig's default", async () => {
  clearPlatformCache();
  const db = makeDb({ [`${PLATFORM_DOC.join("/")}`]: { drive: { picker_api_key: PICKER }, canva: { client_id: CANVA_ID, client_secret_enc: encrypt("cnvca-abc12345") } } });
  let reads = 0;
  const counting = { collection: (c) => ({ doc: (d) => ({ get: () => { reads += 1; return db.collection(c).doc(d).get(); } }) }) };
  const t0 = 1_000_000;
  const v = await loadPlatformApps({ db: counting, decrypt, now: t0 });
  assert.equal(v.pickerKey, PICKER);
  await loadPlatformApps({ db: counting, decrypt, now: t0 + 30_000 });
  assert.equal(reads, 1, "cached within the minute");
  await loadPlatformApps({ db: counting, decrypt, now: t0 + 61_000 });
  assert.equal(reads, 2);
  assert.equal(cachedPlatformApps().canvaClientSecret, "cnvca-abc12345");
  assert.equal(mediaConfig({ env: {}, google: GOOGLE, encKey: ENC }).canva.configured, true, "the cached values are mediaConfig's default");
  clearPlatformCache();
  assert.equal(mediaConfig({ env: {}, google: GOOGLE, encKey: ENC }).canva.configured, false);
});

test("loadPlatformApps: a read failure keeps the last good values instead of throwing", async () => {
  clearPlatformCache();
  const good = makeDb({ "PlatformSecret/media": { drive: { picker_api_key: PICKER } } });
  await loadPlatformApps({ db: good, decrypt, now: 1 });
  const failing = { collection: () => ({ doc: () => ({ get: async () => { throw new Error("unavailable"); } }) }) };
  const v = await loadPlatformApps({ db: failing, decrypt, fresh: true, now: 2 });
  assert.equal(v.pickerKey, PICKER);
  clearPlatformCache();
});

test("buildPatch: validates the Canva app and the Picker key, encrypts the secret, keeps it when left blank", () => {
  const opts = { encrypt, hasTokenKey: true, uid: "admin1", now: "2026-11-26T10:00:00.000Z" };
  assert.throws(() => buildPatch({ app: "canva", client_id: "bad", client_secret: "cnvca-abc12345" }, {}, opts), /starts with OC-/);
  assert.throws(() => buildPatch({ app: "canva", client_id: CANVA_ID, client_secret: "" }, {}, opts), /Enter the Canva Client secret/);
  assert.throws(() => buildPatch({ app: "canva", client_id: CANVA_ID, client_secret: "has space inside" }, {}, opts), /doesn't look right/);
  assert.throws(() => buildPatch({ app: "canva", client_id: CANVA_ID, client_secret: "cnvca-abc12345" }, {}, { ...opts, hasTokenKey: false }), /MAILBOX_TOKEN_ENCRYPTION_KEY/);
  const p = buildPatch({ app: "canva", client_id: ` ${CANVA_ID} `, client_secret: "cnvca-abc12345" }, {}, opts);
  assert.equal(p.canva.client_id, CANVA_ID);
  assert.notEqual(p.canva.client_secret_enc, "cnvca-abc12345");
  assert.equal(decrypt(p.canva.client_secret_enc), "cnvca-abc12345");
  assert.equal(p.updated_by, "admin1");
  // Blank secret keeps the stored one for the SAME client id only.
  const kept = buildPatch({ app: "canva", client_id: CANVA_ID, client_secret: "" }, { canva: p.canva }, opts);
  assert.equal(kept.canva.client_secret_enc, p.canva.client_secret_enc);
  assert.throws(() => buildPatch({ app: "canva", client_id: "OC-otherapp999", client_secret: "" }, { canva: p.canva }, opts), /Enter the Canva Client secret/);
  assert.throws(() => buildPatch({ app: "drive", picker_api_key: "not-a-key" }, {}, opts), /starts with AIza/);
  assert.equal(buildPatch({ app: "drive", picker_api_key: PICKER }, {}, opts).drive.picker_api_key, PICKER);
  assert.deepEqual(buildPatch({ app: "remove", target: "canva" }, {}, opts).canva, null);
  assert.throws(() => buildPatch({ app: "remove", target: "meta" }, {}, opts), /Unknown app/);
  assert.throws(() => buildPatch({ app: "pexels" }, {}, opts), /Unknown app/);
});

test("adminView: ids, has-secret flags, sources and the redirect address; never a secret or the key", () => {
  const doc = { canva: { client_id: CANVA_ID, client_secret_enc: encrypt("cnvca-abc12345") }, drive: { picker_api_key: PICKER }, updated_at: "x" };
  const v = adminView(doc, { env: {}, redirectUri: REDIRECT, tokenKey: true });
  assert.deepEqual(v, {
    token_key: true, redirect_uri: REDIRECT,
    canva: { client_id: CANVA_ID, has_secret: true, source: "saved" },
    drive: { has_picker_key: true, source: "saved" },
    updated_at: "x",
  });
  const text = JSON.stringify(v);
  assert.ok(!text.includes(PICKER) && !text.includes("cnvca") && !text.includes(doc.canva.client_secret_enc));
  const fromEnv = adminView({}, { env: { CANVA_CLIENT_ID: "OC-envid12345", GOOGLE_PICKER_API_KEY: "env" }, redirectUri: REDIRECT });
  assert.deepEqual(fromEnv.canva, { client_id: "OC-envid12345", has_secret: false, source: "env" });
  assert.deepEqual(fromEnv.drive, { has_picker_key: true, source: "env" });
  assert.deepEqual(adminView(undefined, {}).canva, { client_id: "", has_secret: false, source: null });
});

test("savePlatformApps: stores into PlatformSecret/media, clears the cache, and the next load sees it", async () => {
  const db = makeDb({});
  const deps = { db, encrypt, hasTokenKey: true, uid: "admin1", env: {}, redirectUri: REDIRECT };
  await savePlatformApps({ app: "drive", picker_api_key: PICKER }, deps);
  const view = await savePlatformApps({ app: "canva", client_id: CANVA_ID, client_secret: "cnvca-abc12345" }, deps);
  assert.equal(view.canva.has_secret, true);
  assert.equal(view.drive.has_picker_key, true);
  const stored = (await db.collection("PlatformSecret").doc("media").get()).data();
  assert.equal(stored.drive.picker_api_key, PICKER);
  assert.equal(decrypt(stored.canva.client_secret_enc), "cnvca-abc12345");
  const loaded = await loadPlatformApps({ db, decrypt });
  const cfg = mediaConfig({ env: {}, google: GOOGLE, encKey: ENC, platform: loaded });
  assert.ok(cfg.drive.configured && cfg.canva.configured);
  assert.deepEqual((await platformAppsView({ db, env: {}, redirectUri: REDIRECT, hasTokenKey: true })).canva, { client_id: CANVA_ID, has_secret: true, source: "saved" });
  await savePlatformApps({ app: "remove", target: "canva" }, deps);
  const after = await loadPlatformApps({ db, decrypt });
  assert.equal(mediaConfig({ env: {}, google: GOOGLE, encKey: ENC, platform: after }).canva.configured, false);
  clearPlatformCache();
});
