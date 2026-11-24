const test = require("node:test");
const assert = require("node:assert/strict");

const { determineProvider, resolveEmailProvider, SesV2EmailProvider, SendGridEmailProvider } = require("../src/lib/emailProvider");
const { emailAccountOf } = require("../src/billing/whoPays");

test("determineProvider selects provider according to precedence", () => {
  // Explicit setting
  assert.equal(determineProvider({ provider: "ses" }), "ses");
  assert.equal(determineProvider({ provider: "sendgrid" }), "sendgrid");

  // SendGrid API key present without explicit provider
  assert.equal(determineProvider({ api_key: "SG.test12345" }), "sendgrid");

  // Custom SES keys present without explicit provider
  assert.equal(determineProvider({ ses: { access_key_id: "AKIA..." } }), "ses");

  // Emergency override via environment variable
  const origForced = process.env.FORCE_EMAIL_PROVIDER;
  try {
    process.env.FORCE_EMAIL_PROVIDER = "sendgrid";
    assert.equal(determineProvider({ provider: "ses" }), "sendgrid");

    process.env.FORCE_EMAIL_PROVIDER = "ses";
    assert.equal(determineProvider({ provider: "sendgrid" }), "ses");
  } finally {
    if (origForced !== undefined) process.env.FORCE_EMAIL_PROVIDER = origForced;
    else delete process.env.FORCE_EMAIL_PROVIDER;
  }
});

test("resolveEmailProvider instantiates correct provider class", () => {
  const sesInst = resolveEmailProvider({ provider: "ses", ses: { region: "us-east-1" } });
  assert.ok(sesInst instanceof SesV2EmailProvider);
  assert.equal(sesInst.region, "us-east-1");

  const sgInst = resolveEmailProvider({ provider: "sendgrid", api_key: "SG.xyz" });
  assert.ok(sgInst instanceof SendGridEmailProvider);
  assert.equal(sgInst.apiKey, "SG.xyz");
});

test("emailAccountOf bills wallet for platform-managed SES and skips wallet for BYO keys", () => {
  // Platform-managed SES (no custom access_key_id) -> "platform" (charges wallet)
  assert.equal(emailAccountOf({ provider: "ses" }), "platform");
  assert.equal(emailAccountOf({ provider: "ses", ses: { auth_mode: "platform_managed" } }), "platform");

  // BYO SES keys (customer has access_key_id) -> "customer" (does NOT charge platform wallet)
  assert.equal(emailAccountOf({ provider: "ses", ses: { access_key_id: "AKIA_TEST", secret_access_key: "SECRET" } }), "customer");

  // SendGrid agency default -> "platform"
  assert.equal(emailAccountOf({ sub_account_id: "agency_default", api_key: "SG.test" }), "platform");

  // SendGrid workspace's own key -> "customer"
  assert.equal(emailAccountOf({ sub_account_id: "sub_123", api_key: "SG.test" }), "customer");
});

test("SesV2EmailProvider compiles MIME buffer for attachments", async () => {
  const provider = new SesV2EmailProvider({ region: "ap-southeast-2" });
  const rawMime = await provider._buildRawMime({
    from: '"Test" <from@example.com>',
    to: ["to@example.com"],
    subject: "Test SES with Attachment",
    html: "<p>Hello SES</p>",
    text: "Hello SES",
    headers: { "List-Unsubscribe": "<https://example.com/unsub>" },
    attachments: [
      {
        filename: "receipt.pdf",
        data: Buffer.from("fake-pdf-content"),
        content_type: "application/pdf",
      },
    ],
  });

  assert.ok(Buffer.isBuffer(rawMime));
  const rawStr = rawMime.toString("utf-8");
  assert.ok(rawStr.includes("Subject: Test SES with Attachment"));
  assert.ok(rawStr.includes("List-Unsubscribe: <https://example.com/unsub>"));
  assert.ok(rawStr.includes("receipt.pdf"));
  assert.ok(rawStr.includes("application/pdf"));
});
