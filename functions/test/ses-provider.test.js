// Who pays for an email, and the MIME message built for attachments. The rest of AWS SES: email-aws.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");

const { SesV2EmailProvider } = require("../src/lib/emailProvider");
const { emailAccountOf } = require("../src/billing/whoPays");

test("emailAccountOf bills wallet for platform-managed SES and skips wallet for BYO keys", () => {
  assert.equal(emailAccountOf({ provider: "ses" }), "platform");
  assert.equal(emailAccountOf({ provider: "ses", ses: { auth_mode: "platform_managed" } }), "platform");
  assert.equal(emailAccountOf({ provider: "ses", ses: { access_key_id: "AKIA_TEST", secret_access_key: "SECRET" } }), "customer");
  assert.equal(emailAccountOf({ sub_account_id: "agency_default", api_key: "SG.test" }), "platform");
  assert.equal(emailAccountOf({ sub_account_id: "sub_123", api_key: "SG.test" }), "customer");
});

test("MIME message for attachments", async () => {
  const provider = new SesV2EmailProvider({ region: "ap-southeast-2" });
  const raw = await provider._buildRawMime({
    from: '"Test" <from@example.com>',
    to: ["to@example.com"],
    subject: "Test SES with Attachment",
    html: "<p>Hello SES</p>",
    text: "Hello SES",
    headers: { "List-Unsubscribe": "<https://example.com/unsub>" },
    attachments: [{ filename: "receipt.pdf", data: Buffer.from("fake-pdf-content"), content_type: "application/pdf" }],
  });
  assert.ok(Buffer.isBuffer(raw));
  const str = raw.toString("utf-8");
  assert.ok(str.includes("Subject: Test SES with Attachment"));
  assert.ok(str.includes("List-Unsubscribe: <https://example.com/unsub>"));
  assert.ok(str.includes("receipt.pdf"));
  assert.ok(str.includes("application/pdf"));
});
