// Data rights, the pure parts: which collections an export / a purge covers, secret scrubbing, the zip writer.
// Run with: cd functions && node --test test/data-rights-core.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const reg = require("../src/dataRights/collections");
const { scrub, isSecretName, REMOVED } = require("../src/dataRights/scrub");
const { zipEntry, zipDirectory, crc32 } = require("../src/dataRights/zip");
const lifecycle = require("../src/billing/lifecycle");
const { readZip } = require("./helpers/memoryDb");

// ------------------------------------------------------------------ collections ----
const rulesText = fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8");
const rulesCollections = Array.from(new Set(
  [...rulesText.matchAll(/match \/([A-Za-z_]+)\/\{/g)].map((m) => m[1]).filter((n) => n !== "databases")
));

const exported = reg.exportNames();
const excluded = Object.keys(reg.EXCLUDED_COLLECTIONS);
const classified = new Set([...exported, ...excluded, ...reg.NOT_WORKSPACE_DATA]);

test("every collection in firestore.rules is classified: exported, excluded with a reason, or not workspace data", () => {
  assert.ok(rulesCollections.length > 100, "the rules file was parsed");
  const missing = rulesCollections.filter((c) => !classified.has(c));
  assert.deepStrictEqual(missing, [], `add these to functions/src/dataRights/collections.js: ${missing.join(", ")}`);
});

test("every collection a purge deletes is classified too", () => {
  const missing = lifecycle.TENANT_COLLECTIONS.filter((c) => !classified.has(c));
  assert.deepStrictEqual(missing, []);
});

test("no collection is in two lists, and the purge list has no duplicates", () => {
  const all = [...exported, ...excluded, ...reg.NOT_WORKSPACE_DATA];
  const dup = all.filter((c, i) => all.indexOf(c) !== i);
  assert.deepStrictEqual(dup, []);
  const t = lifecycle.TENANT_COLLECTIONS;
  assert.deepStrictEqual(t.filter((c, i) => t.indexOf(c) !== i), []);
});

test("everything a customer can export is deleted by a purge, except what is kept on purpose", () => {
  const kept = Object.keys(reg.KEPT_AFTER_PURGE);
  const notPurged = exported.filter((c) => !lifecycle.TENANT_COLLECTIONS.includes(c) && !kept.includes(c));
  assert.deepStrictEqual(notPurged, []);
  for (const k of kept) assert.ok(!lifecycle.TENANT_COLLECTIONS.includes(k), `${k} is listed as kept but the purge deletes it`);
});

test("workspace-scoped collections that are not exported are still purged (secrets and bookkeeping do not outlive the workspace)", () => {
  // BookingSlotLock / PayWebhookEvent / CallRecordingMarker / PayConnectState carry no sub_account_id (short-lived, keyed
  // by slot, event id or state token), so a purge cannot select them by workspace.
  const unkeyed = ["BookingSlotLock", "PayWebhookEvent", "CallRecordingMarker", "PayConnectState"];
  const left = excluded.filter((c) => !lifecycle.TENANT_COLLECTIONS.includes(c) && !unkeyed.includes(c));
  assert.deepStrictEqual(left, []);
});

test("credential collections are never exported", () => {
  for (const c of ["TwilioCredentials", "EmailSettings", "OAuthConnections", "CalendarConnections", "AutomationSecret", "SubAccountInvitations", "EmailReplyRoute", "PayConnectState", "ApiKey", "CalendarSecrets", "OAuthStates"]) {
    assert.ok(!exported.includes(c), `${c} must not be exported`);
  }
  for (const c of ["Contact", "Company", "Deal", "Conversation", "Message", "Appointment", "FormSubmission", "PayInvoice", "CallRecording", "Member", "Automation"]) {
    assert.ok(exported.includes(c), `${c} must be exported`);
  }
});

test("one-per-workspace documents are deleted by id as well as by sub_account_id", () => {
  assert.deepStrictEqual([...reg.DOC_PER_WORKSPACE].sort(), [...lifecycle.DOC_PER_SUB_ACCOUNT].sort());
  assert.deepStrictEqual(lifecycle.SUBCOLLECTIONS, { ChatSession: ["messages"] });
});

// Payments documents are keyed by account_id; the first export and purge matched only sub_account_id and missed them.
function sourceFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (e.name.endsWith(".js")) out.push(p);
  }
  return out;
}

test("every collection the code queries by account_id is purged and exported by account_id", () => {
  const src = path.join(__dirname, "../src");
  const found = new Set();
  for (const file of sourceFiles(src)) {
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(/collection\(\s*"([A-Za-z]+)"\s*\)\s*\.where\(\s*"account_id"/g)) found.add(m[1]);
  }
  // billing/payments.js addresses its collections through a type -> collection map (COLL) and col(type)
  const pay = fs.readFileSync(path.join(src, "billing/payments.js"), "utf8");
  const coll = pay.match(/const COLL = \{([\s\S]*?)\};/);
  assert.ok(coll, "billing/payments.js COLL map was found");
  for (const m of coll[1].matchAll(/"([A-Za-z]+)"/g)) found.add(m[1]);
  assert.ok(found.has("PayInvoice") && found.has("PayTransaction"), "the scan found the Payments collections");
  for (const c of found) {
    assert.ok(lifecycle.ACCOUNT_ID_KEYED.includes(c), `${c} is keyed by account_id: add it to ACCOUNT_ID_KEYED in billing/lifecycle.js`);
    assert.ok(lifecycle.TENANT_COLLECTIONS.includes(c), `${c} must be purged`);
    const spec = reg.EXPORT_COLLECTIONS.find((x) => x.name === c);
    assert.ok(spec && spec.key === "account_id", `${c} must be exported by account_id`);
  }
});

test("the export and the purge agree on the field that names the workspace", () => {
  for (const spec of reg.EXPORT_COLLECTIONS) {
    if (!lifecycle.TENANT_COLLECTIONS.includes(spec.name)) continue;
    assert.ok(lifecycle.tenantKeys(spec.name).includes(spec.key || "sub_account_id"), spec.name);
  }
  for (const c of lifecycle.ACCOUNT_ID_KEYED) {
    assert.strictEqual(reg.EXPORT_COLLECTIONS.find((x) => x.name === c)?.key, "account_id", c);
  }
});

test("storage prefixes are only produced for a well-formed sub-account id", () => {
  assert.deepStrictEqual(lifecycle.storagePrefixes("abc_123-X"), ["accounts/abc_123-X/", "exports/abc_123-X/", "support/abc_123-X/"]);
  for (const bad of ["", null, undefined, "a/b", "..", "a b", "x".repeat(200), "ab/"]) {
    assert.deepStrictEqual(lifecycle.storagePrefixes(bad), [], `no prefix for ${JSON.stringify(bad)}`);
  }
});

// ------------------------------------------------------------------------ scrub ----
test("scrub: secret-named fields are blanked at any depth, whatever the spelling", () => {
  const stats = { removed: 0 };
  const out = scrub({
    name: "Ada",
    auth_token: "abc", authToken: "abc", "Auth-Token": "abc", api_key: "k", apiKey: "k", password: "p", temp_password: "p",
    client_secret: "s", webhook_secret: "s", refresh_token: "r", access_token: "a", manage_token_hash: "h", manage_nonce: "n",
    token_hashes: ["a", "b"], key_hash: "h", widget_token: "w", credentials: { user: "u", pass: "p" },
    stripe: { access_token: "sk", stripe_user_id: "acct_1", publishable_key: "pk_live_1" },
    steps: [{ type: "webhook", headers: { Authorization: "Bearer abcdefghijklmnopqrstuvwxyz", "X-Trace": "1" } }],
  }, stats);
  for (const k of ["auth_token", "authToken", "Auth-Token", "api_key", "apiKey", "password", "temp_password", "client_secret", "webhook_secret",
    "refresh_token", "access_token", "manage_token_hash", "manage_nonce", "token_hashes", "key_hash", "widget_token", "credentials"]) {
    assert.strictEqual(out[k], REMOVED, k);
  }
  assert.strictEqual(out.name, "Ada");
  assert.deepStrictEqual(out.stripe, { access_token: REMOVED, stripe_user_id: "acct_1", publishable_key: "pk_live_1" });
  assert.deepStrictEqual(out.steps[0].headers, { Authorization: REMOVED, "X-Trace": "1" });
  assert.ok(stats.removed >= 19);
  assert.ok(!JSON.stringify(out).includes("abcdefghijklmnopqrstuvwxyz"));
});

test("scrub: counters and flags under secret-looking names are kept, and so are ordinary fields", () => {
  const out = scrub({ tokens_used: 1200, input_tokens: 5, has_password: true, token: "", secret: null, final_hash: "sha256:abc", signature: "Ada L.", key: "first_name", notes: "call back" });
  assert.deepStrictEqual(out, { tokens_used: 1200, input_tokens: 5, has_password: true, token: "", secret: null, final_hash: "sha256:abc", signature: "Ada L.", key: "first_name", notes: "call back" });
  assert.strictEqual(isSecretName("final_hash"), false);
  assert.strictEqual(isSecretName("download_url"), false);
});

test("scrub: webhook headers, query and form fields given as key/value or name/value pairs lose secret values", () => {
  const stats = { removed: 0 };
  const step = {
    type: "webhook",
    url: "https://hooks.example.com/in",
    headers: [
      { key: "X-API-Key", value: "abc123" },
      { key: "Authorization", value: "Token abc123" },
      { key: "Content-Type", value: "application/json" },
      { name: "X-Session", value: "s3ss10n" },
    ],
    query: [{ key: "key", value: "AIzaSyFake" }, { key: "sig", value: "deadbeef" }, { key: "page", value: "2" }, { key: "api_key", value: 9876543 }],
    form: [{ name: "password", value: "hunter2" }, { name: "first_name", value: "Ada" }, { key: "token", value: "" }, { key: "x-access-token", value: true }],
  };
  const out = scrub(step, stats);
  assert.deepStrictEqual(out.headers, [
    { key: "X-API-Key", value: REMOVED },
    { key: "Authorization", value: REMOVED },
    { key: "Content-Type", value: "application/json" },
    { name: "X-Session", value: REMOVED },
  ]);
  assert.deepStrictEqual(out.query, [{ key: "key", value: REMOVED }, { key: "sig", value: REMOVED }, { key: "page", value: "2" }, { key: "api_key", value: REMOVED }]);
  assert.deepStrictEqual(out.form, [{ name: "password", value: REMOVED }, { name: "first_name", value: "Ada" }, { key: "token", value: "" }, { key: "x-access-token", value: true }]);
  assert.strictEqual(stats.removed, 7);
  // a custom value named like a secret is a pair too
  assert.deepStrictEqual(scrub({ name: "Stripe secret", value: "plain-looking-value" }), { name: "Stripe secret", value: REMOVED });
  assert.deepStrictEqual(scrub({ name: "Clinic phone", value: "+1 555 0100" }), { name: "Clinic phone", value: "+1 555 0100" });
});

test("scrub: passwords in URLs and secret-named query parameters are removed from any text", () => {
  const stats = { removed: 0 };
  const out = scrub({
    webhook: "https://admin:hunter2@hooks.example.com/in?api_key=abc123&page=2",
    git: "clone https://ghp_tokenAsUser@github.com/acme/site.git now",
    note: "Callback: https://api.example.com/cb?access_token=tok1&token=tok2&key=k3&secret=s4&signature=sg5&sig=s6&password=p7&utm_source=mail",
    relative: "/hooks/in?token=abc&x=1",
    oauth: "https://app.example.com/#access_token=ya&state=xyz",
    template: '<a href="https://app.example.com/unsubscribe?token={{contact.token}}&key=${key}">x</a>',
    plain: "Meet at the cafe & pay=10, email me at ada@example.com, see https://example.com/@ada and https://example.com/p?id=7",
  }, stats);
  assert.strictEqual(out.webhook, `https://${REMOVED}@hooks.example.com/in?api_key=${REMOVED}&page=2`);
  assert.strictEqual(out.git, `clone https://${REMOVED}@github.com/acme/site.git now`);
  assert.strictEqual(out.note, `Callback: https://api.example.com/cb?access_token=${REMOVED}&token=${REMOVED}&key=${REMOVED}&secret=${REMOVED}&signature=${REMOVED}&sig=${REMOVED}&password=${REMOVED}&utm_source=mail`);
  assert.strictEqual(out.relative, `/hooks/in?token=${REMOVED}&x=1`);
  assert.strictEqual(out.oauth, `https://app.example.com/#access_token=${REMOVED}&state=xyz`);
  assert.strictEqual(out.template, '<a href="https://app.example.com/unsubscribe?token={{contact.token}}&key=${key}">x</a>', "template placeholders stay");
  assert.strictEqual(out.plain, "Meet at the cafe & pay=10, email me at ada@example.com, see https://example.com/@ada and https://example.com/p?id=7");
  for (const leak of ["hunter2", "abc123", "ghp_tokenAsUser", "tok1", "tok2", "k3", "s4", "sg5", "s6", "p7", "=ya"]) {
    assert.ok(!JSON.stringify(out).includes(leak), leak);
  }
  assert.strictEqual(stats.removed, 12);
});

test("scrub: the newer secret names (pass, pwd, access key, JWT, session, PIN) and numbers under a secret's own name", () => {
  const out = scrub({
    smtp_pass: "p", pass: "p", pwd: "p", db_pwd: "p", access_key: "AKIA", aws_secret_access_key: "s", jwt: "eyJ", id_jwt: "eyJ",
    session: "abc", user_session: { id: "x" }, pin: "1234", login_pin: "0000",
    // numbers: a PIN or a one-time code is a secret...
    pin_num: 1, otp: 123456, pin2: 7, password_n: 3, door_pin: 4321, sms_otp: 98765, numeric: { pin: 2468, password: 13579, token: 42 },
    // ...a counter is not
    tokens_used: 1200, token_count: 3, input_tokens: 9, max_tokens: 4096, pin_count: 2, session_count: 5, password_age_days: 30,
    // and words that only contain the short ones stay
    passenger: "Ada", passport_country: "IN", shipping: "fast", session_id: "cs_1", chat_session_id: "cs_1", pinned: true, bypass: "no",
  });
  for (const k of ["smtp_pass", "pass", "pwd", "db_pwd", "access_key", "aws_secret_access_key", "jwt", "id_jwt", "session", "user_session", "pin", "login_pin",
    "otp", "door_pin", "sms_otp"]) {
    assert.strictEqual(out[k], REMOVED, k);
  }
  assert.deepStrictEqual(out.numeric, { pin: REMOVED, password: REMOVED, token: REMOVED });
  for (const [k, v] of Object.entries({ pin_num: 1, pin2: 7, password_n: 3, tokens_used: 1200, token_count: 3, input_tokens: 9, max_tokens: 4096, pin_count: 2,
    session_count: 5, password_age_days: 30, passenger: "Ada", passport_country: "IN", shipping: "fast", session_id: "cs_1", chat_session_id: "cs_1", pinned: true, bypass: "no" })) {
    assert.deepStrictEqual(out[k], v, k);
  }
});

test("scrub: text that looks like a provider key is blanked wherever it is", () => {
  const stripeKey = ["sk", "live", "51Habcdefghijklmnop"].join("_");
  const sendgridKey = ["SG", "abcdefghijklmnopqrstuv", "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefg"].join(".");
  const out = scrub({ notes: `our key is ${stripeKey} ok`, body: `send with ${sendgridKey}`, list: [`whsec_${"a".repeat(24)}`], fine: "sk_live is a prefix" });
  assert.strictEqual(out.notes, `our key is ${REMOVED} ok`);
  assert.strictEqual(out.body, `send with ${REMOVED}`);
  assert.deepStrictEqual(out.list, [REMOVED]);
  assert.strictEqual(out.fine, "sk_live is a prefix");
});

test("scrub: Firestore value types become plain JSON and never drag the client along", () => {
  const ts = { toDate: () => new Date("2026-01-02T03:04:05.000Z") };
  const ref = { path: "Contact/c1", firestore: { _settings: { credentials: "x" } }, id: "c1" };
  const geo = { latitude: 1.5, longitude: 2.5 };
  const out = scrub({ at: ts, ref, geo, bytes: Buffer.from("hi"), n: NaN, big: 10n, when: new Date("2026-01-01T00:00:00Z"), undef: undefined, arr: [undefined, 1] });
  assert.deepStrictEqual(out, {
    at: "2026-01-02T03:04:05.000Z", ref: "Contact/c1", geo: { latitude: 1.5, longitude: 2.5 }, bytes: "aGk=", n: null, big: "10",
    when: "2026-01-01T00:00:00.000Z", arr: [null, 1],
  });
  const loop = { a: 1 };
  loop.self = loop;
  assert.doesNotThrow(() => JSON.stringify(scrub(loop)));
});

// -------------------------------------------------------------------------- zip ----
test("zip: entries written separately and glued together read back intact (names, sizes, CRC)", () => {
  const big = Buffer.from(`${JSON.stringify({ id: "c1", name: "Zoë", note: "x".repeat(500) })}\n`.repeat(2000), "utf8");
  const parts = [zipEntry("Contact-0001.ndjson", big, Date.UTC(2026, 10, 19, 12, 30, 10)), zipEntry("Üñí/code.txt", Buffer.from("héllo")), zipEntry("empty.ndjson", Buffer.alloc(0))];
  const archive = Buffer.concat([...parts.map((p) => p.bytes), zipDirectory(parts.map((p) => p.meta))]);
  const files = readZip(archive);
  assert.deepStrictEqual(Object.keys(files), ["Contact-0001.ndjson", "Üñí/code.txt", "empty.ndjson"]);
  assert.ok(files["Contact-0001.ndjson"].equals(big));
  assert.strictEqual(files["Üñí/code.txt"].toString("utf8"), "héllo");
  assert.strictEqual(files["empty.ndjson"].length, 0);
  assert.ok(parts[0].bytes.length < big.length / 5, "deflated");
  assert.strictEqual(parts[0].meta.size, parts[0].bytes.length);
});

test("zip: crc32 matches the standard check value", () => {
  assert.strictEqual(crc32(Buffer.from("123456789")), 0xcbf43926);
});

test("zip: an archive past 4 GB gets zip64 records with the real offsets", () => {
  const a = zipEntry("a.ndjson", Buffer.from("a"));
  const b = zipEntry("b.ndjson", Buffer.from("b"));
  const fiveGb = 5 * 1024 * 1024 * 1024;
  const dir = zipDirectory([{ ...a.meta, size: fiveGb }, b.meta]);
  const end = dir.length - 22;
  assert.strictEqual(dir.readUInt32LE(end), 0x06054b50);
  assert.strictEqual(dir.readUInt32LE(end + 16), 0xffffffff, "the 32-bit offset is the zip64 marker");
  const locator = end - 20;
  assert.strictEqual(dir.readUInt32LE(locator), 0x07064b50);
  const rec = locator - 56;
  assert.strictEqual(dir.readUInt32LE(rec), 0x06064b50);
  assert.strictEqual(dir.readBigUInt64LE(rec + 24), 2n);
  assert.strictEqual(dir.readBigUInt64LE(rec + 48), BigInt(fiveGb + b.meta.size), "directory offset");
  // the second entry starts past 4 GB: its central record carries the 64-bit offset in an extra field
  const second = dir.indexOf(Buffer.from("b.ndjson")) - 46;
  assert.strictEqual(dir.readUInt32LE(second + 42), 0xffffffff);
  const extra = second + 46 + "b.ndjson".length;
  assert.strictEqual(dir.readUInt16LE(extra), 0x0001);
  assert.strictEqual(dir.readBigUInt64LE(extra + 4), BigInt(fiveGb));
});

test("zip: a small archive has no zip64 records", () => {
  const a = zipEntry("a.txt", Buffer.from("a"));
  const dir = zipDirectory([a.meta]);
  assert.strictEqual(dir.length, 46 + 5 + 22);
});
