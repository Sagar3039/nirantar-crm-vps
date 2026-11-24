const test = require("node:test");
const assert = require("node:assert/strict");

const { fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");
stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });

const { isValidSigningCertUrl, buildCanonicalString } = require("../src/growth/snsVerify");
const { normalizeSesEvent, sesEventsHandler } = require("../src/growth/sesEvents");

test("isValidSigningCertUrl validates SNS certificate host and protocol", () => {
  // Valid AWS SNS URLs
  assert.equal(isValidSigningCertUrl("https://sns.us-east-1.amazonaws.com/SimpleNotificationService-123.pem"), true);
  assert.equal(isValidSigningCertUrl("https://sns.ap-southeast-2.amazonaws.com/SimpleNotificationService-456.pem"), true);
  assert.equal(isValidSigningCertUrl("https://sns.cn-north-1.amazonaws.com.cn/SimpleNotificationService-789.pem"), true);

  // Invalid / malicious URLs (SSRF protection)
  assert.equal(isValidSigningCertUrl("http://sns.us-east-1.amazonaws.com/cert.pem"), false); // HTTP not HTTPS
  assert.equal(isValidSigningCertUrl("https://evil.com/cert.pem"), false);
  assert.equal(isValidSigningCertUrl("https://sns.us-east-1.amazonaws.com.evil.com/cert.pem"), false);
  assert.equal(isValidSigningCertUrl("not-a-url"), false);
});

test("buildCanonicalString constructs correct canonical string for Notification and SubscriptionConfirmation", () => {
  const notif = {
    Type: "Notification",
    MessageId: "msg-123",
    TopicArn: "arn:aws:sns:us-east-1:123456789012:my-topic",
    Subject: "SES Event",
    Message: '{"eventType":"Delivery"}',
    Timestamp: "2026-11-24T12:00:00.000Z",
  };
  const canon = buildCanonicalString(notif);
  assert.ok(canon.includes("Message\n{\"eventType\":\"Delivery\"}\n"));
  assert.ok(canon.includes("MessageId\nmsg-123\n"));
  assert.ok(canon.includes("Subject\nSES Event\n"));
  assert.ok(canon.includes("Type\nNotification\n"));

  const sub = {
    Type: "SubscriptionConfirmation",
    MessageId: "sub-123",
    TopicArn: "arn:aws:sns:us-east-1:123456789012:my-topic",
    Message: "You have chosen to subscribe to the topic...",
    SubscribeURL: "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&...",
    Timestamp: "2026-11-24T12:00:00.000Z",
    Token: "tok-abc",
  };
  const subCanon = buildCanonicalString(sub);
  assert.ok(subCanon.includes("SubscribeURL\nhttps://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&...\n"));
  assert.ok(subCanon.includes("Token\ntok-abc\n"));
  assert.ok(subCanon.includes("Type\nSubscriptionConfirmation\n"));
});

test("normalizeSesEvent maps SES v2 events to CRM schema", () => {
  const baseMail = {
    messageId: "0100017a-test-message-id",
    timestamp: "2026-11-24T10:00:00.000Z",
    tags: {
      recipient_id: ["rec_abc123"],
      campaign_id: ["cmp_xyz789"],
      sub_account_id: ["sub_acc001"],
    },
  };

  // 1. Delivery
  const deliveryEvent = normalizeSesEvent({
    eventType: "Delivery",
    mail: baseMail,
    delivery: { timestamp: "2026-11-24T10:00:02.000Z" },
  });
  assert.equal(deliveryEvent.event, "delivered");
  assert.equal(deliveryEvent.recipient_id, "rec_abc123");
  assert.equal(deliveryEvent.campaign_id, "cmp_xyz789");
  assert.equal(deliveryEvent.sg_message_id, "0100017a-test-message-id");
  assert.ok(deliveryEvent.sg_event_id.startsWith("ses_0100017a-test-message-id_delivery_"));

  // 2. Permanent Bounce (hard bounce)
  const bounceEvent = normalizeSesEvent({
    eventType: "Bounce",
    mail: baseMail,
    bounce: {
      bounceType: "Permanent",
      bounceSubType: "General",
      bouncedRecipients: [{ emailAddress: "bounce@test.com", diagnosticCode: "550 User unknown" }],
    },
  });
  assert.equal(bounceEvent.event, "bounce");
  assert.equal(bounceEvent.type, "Permanent");
  assert.equal(bounceEvent.reason, "550 User unknown");

  // 3. Transient Bounce (soft bounce)
  const transientEvent = normalizeSesEvent({
    eventType: "Bounce",
    mail: baseMail,
    bounce: {
      bounceType: "Transient",
      bounceSubType: "MailboxFull",
      bouncedRecipients: [{ emailAddress: "full@test.com", diagnosticCode: "452 Mailbox full" }],
    },
  });
  assert.equal(transientEvent.event, "dropped");
  assert.equal(transientEvent.type, "Transient");

  // 4. Complaint (spam report)
  const complaintEvent = normalizeSesEvent({
    eventType: "Complaint",
    mail: baseMail,
    complaint: { complaintFeedbackType: "abuse" },
  });
  assert.equal(complaintEvent.event, "spamreport");
  assert.equal(complaintEvent.reason, "abuse");

  // 5. Open & Click
  const openEvent = normalizeSesEvent({
    eventType: "Open",
    mail: baseMail,
    open: {},
  });
  assert.equal(openEvent.event, "open");

  const clickEvent = normalizeSesEvent({
    eventType: "Click",
    mail: baseMail,
    click: { link: "https://example.com/promo" },
  });
  assert.equal(clickEvent.event, "click");
  assert.equal(clickEvent.url, "https://example.com/promo");

  // 6. Unknown or irrelevant event
  assert.equal(normalizeSesEvent({ eventType: "Send", mail: baseMail }), null);
  assert.equal(normalizeSesEvent(null), null);
});

test("sesEventsHandler handles unsigned notification in test mode", async () => {
  const origAllow = process.env.SES_EVENTS_ALLOW_UNSIGNED;
  try {
    process.env.SES_EVENTS_ALLOW_UNSIGNED = "true";

    let statusCalled = null;
    let jsonSent = null;

    const req = {
      method: "POST",
      body: JSON.stringify({
        Type: "Notification",
        MessageId: "sns-msg-999",
        TopicArn: "arn:aws:sns:ap-southeast-2:123456:ses-events",
        Message: JSON.stringify({
          eventType: "Delivery",
          mail: {
            messageId: "ses-999-id",
            timestamp: "2026-11-24T12:00:00Z",
            tags: { recipient_id: "non_existent_rec" },
          },
        }),
      }),
    };

    const res = {
      status(s) {
        statusCalled = s;
        return this;
      },
      json(j) {
        jsonSent = j;
        return this;
      },
      send() {
        return this;
      },
      setHeader() {},
    };

    await sesEventsHandler(req, res);
    assert.equal(statusCalled, 200);
    assert.equal(jsonSent.status, "ok");
    assert.equal(jsonSent.event, "delivered");
  } finally {
    if (origAllow !== undefined) process.env.SES_EVENTS_ALLOW_UNSIGNED = origAllow;
    else delete process.env.SES_EVENTS_ALLOW_UNSIGNED;
  }
});
