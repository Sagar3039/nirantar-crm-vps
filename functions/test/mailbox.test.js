// Run with: cd functions && node --test test/mailbox.test.js
const test = require("node:test");
const assert = require("node:assert");
const { encryptToken, decryptToken, pkceChallenge, randomUrlSafe } = require("../src/lib/tokenCrypto");
const { buildMimeMessage, validateReturnUrl } = require("../src/mailbox");

const TEST_SECRET = "super-secret-encryption-key-for-test-32b";

test("tokenCrypto: encrypts and decrypts OAuth tokens cleanly", () => {
  const token = "ya29.a0AfH6SMD...test-google-refresh-token-12345";
  const encrypted = encryptToken(token, TEST_SECRET);
  assert.ok(encrypted.startsWith("v1:"));
  assert.notStrictEqual(encrypted, token);

  const decrypted = decryptToken(encrypted, TEST_SECRET);
  assert.strictEqual(decrypted, token);
});

test("tokenCrypto: decrypt with wrong secret fails", () => {
  const token = "refresh-token-xyz";
  const encrypted = encryptToken(token, TEST_SECRET);
  assert.throws(() => {
    decryptToken(encrypted, "different-wrong-secret-key-123456789");
  });
});

test("tokenCrypto: PKCE S256 challenge generation", () => {
  const verifier = randomUrlSafe(48);
  const challenge = pkceChallenge(verifier);
  assert.ok(challenge && typeof challenge === "string");
  assert.strictEqual(/^[A-Za-z0-9_-]+$/.test(challenge), true);
  // Idempotent for same verifier
  assert.strictEqual(pkceChallenge(verifier), challenge);
});

test("mailbox: buildMimeMessage uses synchronized mailbox as From address", () => {
  const mime = buildMimeMessage({
    fromEmail: "sanata@outlook.com",
    fromName: "Sanata Karmakar",
    to: ["customer@example.com"],
    subject: "Meeting follow up",
    text: "Thanks for meeting today!",
    html: "<p>Thanks for meeting today!</p>",
  });

  assert.ok(mime.includes('From: "Sanata Karmakar" <sanata@outlook.com>'));
  assert.ok(mime.includes("To: customer@example.com"));
  assert.ok(mime.includes("Subject: Meeting follow up"));
  assert.ok(!mime.includes("sanatan@outlook.com"), "Must not use Nirantar login email");
});

test("mailbox: validateReturnUrl allows trusted origins and rejects open redirects", () => {
  assert.strictEqual(
    validateReturnUrl("http://localhost:5173/settings?tab=my-profile"),
    "http://localhost:5173/settings?tab=my-profile"
  );
  assert.strictEqual(
    validateReturnUrl("https://nirantarcrm.web.app/account/acc1/settings-account"),
    "https://nirantarcrm.web.app/account/acc1/settings-account"
  );

  assert.throws(() => {
    validateReturnUrl("https://malicious-site.com/steal-tokens");
  });
  assert.throws(() => {
    validateReturnUrl("javascript:alert(1)");
  });
});

test("mailbox: Microsoft OAuth provider configuration and scopes", () => {
  const { PROVIDERS } = require("../src/mailbox");
  const ms = PROVIDERS.microsoft;
  assert.ok(ms);
  assert.strictEqual(ms.id, "microsoft");
  assert.strictEqual(ms.label, "Outlook");
  assert.ok(ms.scopes.includes("https://graph.microsoft.com/Mail.Send"));
  assert.ok(ms.scopes.includes("offline_access"));
  assert.ok(ms.scopes.includes("openid"));
  assert.strictEqual(ms.hasSendScope("Mail.Send openid profile"), true);
  assert.strictEqual(ms.hasSendScope("https://graph.microsoft.com/Mail.Send"), true);
  assert.strictEqual(ms.hasSendScope("User.Read"), false);
});
