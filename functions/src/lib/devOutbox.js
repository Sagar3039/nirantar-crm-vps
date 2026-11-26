/**
 * Local emulators only: sign-in codes, password-reset codes and their notices are written to the DevOutbox collection
 * instead of being emailed or texted, so those flows can be tried end to end without AWS or Twilio (tests/e2e reads
 * the codes with the Admin SDK).
 *
 * On only when BOTH hold: the Functions emulator runs the code (FUNCTIONS_EMULATOR) and the project is a "demo-"
 * project, which exists only inside the emulators. A deployed function has neither, so it always really sends.
 * DevOutbox is server-only: no Firestore rule opens it (the catch-all at the end of firestore.rules denies it).
 */
const { db } = require("./admin");

const COLLECTION = "DevOutbox";

function devOutboxEnabled(env = process.env) {
  const project = String(env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT || "");
  return env.FUNCTIONS_EMULATOR === "true" && project.startsWith("demo-");
}

/** Keeps one message instead of sending it. Answers like credentialMail.sendAccountEmail: { sent, error }. */
async function recordOutbox({ channel, to, subject = "", text, category = "" }) {
  await db.collection(COLLECTION).add({ channel, to, subject, text: String(text || ""), category, created_ms: Date.now() });
  return { sent: true, error: null };
}

/** credentialMail.sendAccountEmail, or the outbox inside the emulators. Never throws. */
async function sendAccountEmailOrOutbox(args) {
  if (devOutboxEnabled()) {
    try {
      return await recordOutbox({ channel: "email", to: args.to, subject: args.mail.subject, text: args.mail.text, category: args.category });
    } catch (err) {
      return { sent: false, error: err?.message || String(err) };
    }
  }
  return require("./credentialMail").sendAccountEmail(args);
}

module.exports = { devOutboxEnabled, recordOutbox, sendAccountEmailOrOutbox, COLLECTION };
