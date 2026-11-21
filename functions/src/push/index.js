/**
 * Push notification Cloud Functions (see ./service.js for what they do):
 *
 *   pushDevice               callable (us-west1, functions/src/functionRegions.json). The signed-in, active person
 *                            registers / removes this browser or sends it a test:
 *                            { action: "register", token, label?, platform? } | { action: "unregister", token }
 *                            | { action: "test", token, link? }
 *   pushOnNotificationWrite  Firestore trigger on Notification/{id} (us-central1, next to the database): a new (or
 *                            re-armed) bell entry is pushed to its owner's devices. Read flips and deletes return at once.
 *
 * Needs the Firebase Cloud Messaging API enabled for the project; the browser side needs VITE_FCM_VAPID_KEY
 * (DEPLOY.md, "Push notifications").
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const guard = require("../lib/guard");
const { createPushService, isArrival } = require("./service");

let service = null;
function push() {
  if (!service) {
    const { admin, db } = require("../lib/admin");
    service = createPushService({ db, messaging: () => admin.messaging() });
  }
  return service;
}

async function handlePushDevice(request) {
  const caller = await guard.requireActiveUser(request);
  const data = request.data && typeof request.data === "object" ? request.data : {};
  // Registering happens once per browser every few days; a test is a button. Anything faster is a loop.
  await require("../lib/rateLimit").enforceRateLimit("push_device", caller.uid, 20);
  if (data.action === "register") return push().register(caller.uid, data);
  if (data.action === "unregister") return push().unregister(caller.uid, data);
  if (data.action === "test") return push().sendTest(caller.uid, data);
  throw new HttpsError("invalid-argument", "action must be register, unregister or test.");
}

const pushDevice = onCall(handlePushDevice);

const pushOnNotificationWrite = onDocumentWritten({ document: "Notification/{docId}", retry: false }, async (event) => {
  const before = event.data?.before?.exists ? event.data.before.data() : null;
  const after = event.data?.after?.exists ? event.data.after.data() : null;
  if (!isArrival(before, after)) return;
  await push().sendForNotification(event.params.docId, after);
});

module.exports = { pushDevice, pushOnNotificationWrite, handlePushDevice };
