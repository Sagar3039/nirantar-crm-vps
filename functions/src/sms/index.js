/**
 * India SMS: MSG91 as a second SMS provider, with TRAI DLT compliance. Cloud Functions of this folder:
 *   smsSettings    callable  provider choice, MSG91 key + test, DLT entity / headers / templates, CSV import (sms/api.js)
 *   msg91Webhook   HTTPS     MSG91 delivery reports -> message status (sms/webhook.js)
 *   smsQueueDrain  schedule  every 5 minutes: queued promotional SMS once 10:00 IST comes, late delivery reports (sms/queue.js)
 * The send path itself is twilioMessaging.deliverSms -> sms/routing.js.
 */
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { smsSettings } = require("./api");
const { msg91Webhook } = require("./webhook");

const smsQueueDrain = onSchedule({ schedule: "every 5 minutes", timeZone: "Asia/Kolkata", maxInstances: 1, timeoutSeconds: 300, retryCount: 0 }, async () => {
  const out = await require("./queue").drainQueue();
  if (Object.keys(out).some((k) => k !== "synced" && out[k]) || out.synced) console.log("[smsQueueDrain]", JSON.stringify(out));
});

module.exports = { smsSettings, msg91Webhook, smsQueueDrain };
