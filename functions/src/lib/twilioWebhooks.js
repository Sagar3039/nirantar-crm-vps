/**
 * Where Twilio sends a number's incoming texts and calls, and where the browser dialer's TwiML App sends outgoing calls:
 * always the webhook function's OWN address (functionRegions.json via directFunctionUrl), never the region of whichever
 * callable happens to set the number up.
 *
 * The setup callables (assignTwilioNumber, saveTwilioCredentials, ...) run in us-east1 while smsInbound, voiceInbound and
 * voiceOutbound run in us-central1. Building the address from the caller's region pointed numbers at
 * https://us-east1-<project>.cloudfunctions.net/smsInbound, which does not exist, so every reply and incoming call to
 * those numbers was lost. `numberRepair` / `repairNumberWebhooks` / `repairVoiceApp` put them right, touching only
 * addresses that are ours (or empty / Twilio's demo default): a number someone points at another system is left alone.
 */
const { directFunctionUrl, regionOf } = require("./functionUrl");
const { functionsOrigin, ownWebOrigins, projectId } = require("./appUrls");

// Function name -> its route on Firebase Hosting (hosting rewrites drop Twilio's POST body, so those are wrong too).
const HOSTING_PATHS = Object.freeze({
  smsInbound: "/webhooks/sms-inbound",
  smsStatusCallback: "/webhooks/message-status",
  voiceInbound: "/webhooks/voice-inbound",
  voiceOutbound: "/webhooks/voice-outbound",
});

const TWILIO_DEMO = /^https?:\/\/demo\.twilio\.com\//i;
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const digits = (v) => String(v || "").replace(/\D/g, "");

/** The webhooks every number this CRM uses must carry (the shape incomingPhoneNumbers(sid).update takes). */
function numberWebhooks() {
  return {
    smsUrl: directFunctionUrl("smsInbound"),
    smsMethod: "POST",
    statusCallback: directFunctionUrl("smsStatusCallback"),
    statusCallbackMethod: "POST",
    voiceUrl: directFunctionUrl("voiceInbound"),
    voiceMethod: "POST",
  };
}

/** The browser dialer's TwiML App voice URL. */
const voiceAppUrl = () => directFunctionUrl("voiceOutbound");

/** True when `url` is one of this project's addresses for `funcName`: any region, the run.app form, or the hosting route. */
function isOurAddress(url, funcName, env = process.env) {
  const u = String(url || "").trim();
  if (!u) return false;
  const tail = `/${escapeRe(funcName)}(?:[/?#]|$)`;
  if (new RegExp(`^https://[a-z0-9-]+-${escapeRe(projectId(env))}\\.cloudfunctions\\.net${tail}`, "i").test(u)) return true;
  const regions = new Set(["us-central1", regionOf(funcName)]);
  try {
    for (const key of Object.keys(require("../functionRegions.json"))) if (!key.startsWith("_")) regions.add(key);
  } catch { /* default region only */ }
  for (const r of regions) if (new RegExp(`^${escapeRe(functionsOrigin(r, env))}${tail}`, "i").test(u)) return true;
  if (new RegExp(`^https://${escapeRe(funcName.toLowerCase())}-[a-z0-9]+-[a-z]{2}\\.a\\.run\\.app(?:[/?#]|$)`, "i").test(u)) return true;
  const route = HOSTING_PATHS[funcName];
  return Boolean(route && ownWebOrigins(env).some((o) => new RegExp(`^${escapeRe(o)}${escapeRe(route)}(?:[/?#]|$)`, "i").test(u)));
}

/** An address that may be replaced with ours: already ours (but wrong), empty, or Twilio's demo default. */
const replaceable = (url, funcName) => !String(url || "").trim() || TWILIO_DEMO.test(String(url).trim()) || isOurAddress(url, funcName);

/**
 * The update that puts one live Twilio number's webhooks right, or null when nothing needs changing. `number` is an
 * IncomingPhoneNumber as the Twilio library returns it ({ smsUrl, statusCallback, voiceUrl, ... }).
 */
function numberRepair(number) {
  const want = numberWebhooks();
  // A number whose texts go to another system belongs to that system: none of its addresses is touched.
  const sms = String(number?.smsUrl || "").trim();
  if (sms && sms !== want.smsUrl && !replaceable(sms, "smsInbound")) return null;
  const patch = {};
  const fix = (field, method, funcName) => {
    const current = String(number?.[field] || "").trim();
    if (current !== want[field] && replaceable(current, funcName)) {
      patch[field] = want[field];
      patch[method] = "POST";
    }
  };
  fix("smsUrl", "smsMethod", "smsInbound");
  fix("statusCallback", "statusCallbackMethod", "smsStatusCallback");
  fix("voiceUrl", "voiceMethod", "voiceInbound");
  return Object.keys(patch).length ? patch : null;
}

/**
 * Repairs the webhooks of the live numbers in `owned` (phone numbers, any format). Never throws.
 * Returns { repaired: ["+1..."], failed: ["+1..."] }.
 */
async function repairNumberWebhooks(client, liveNumbers, owned) {
  const mine = [...(owned || [])].map(digits).filter((d) => d.length >= 7);
  // Same number: equal digits, or one written without its country code ("(979) 243-2642" vs "+19792432642").
  const isMine = (d) => mine.some((m) => m === d || (Math.min(m.length, d.length) >= 10 && (m.endsWith(d) || d.endsWith(m))));
  const out = { repaired: [], failed: [] };
  for (const n of liveNumbers || []) {
    if (!n?.sid || !isMine(digits(n.phoneNumber))) continue;
    const patch = numberRepair(n);
    if (!patch) continue;
    try {
      await client.incomingPhoneNumbers(n.sid).update(patch);
      out.repaired.push(n.phoneNumber);
      console.log(`[twilioWebhooks] Re-pointed ${n.phoneNumber} (${Object.keys(patch).filter((k) => !k.endsWith("Method")).join(", ")}) at the CRM's webhooks.`);
    } catch (err) {
      out.failed.push(n.phoneNumber);
      console.warn(`[twilioWebhooks] Could not repair the webhooks of ${n.phoneNumber}:`, err?.message);
    }
  }
  return out;
}

/** Re-points the browser dialer's TwiML App when its voice URL is ours but wrong (or empty). True when it is right now. */
async function repairVoiceApp(client, appSid) {
  if (!client || !appSid) return false;
  try {
    const app = await client.applications(appSid).fetch();
    const want = voiceAppUrl();
    const current = String(app?.voiceUrl || "").trim();
    if (current === want) return true;
    if (!replaceable(current, "voiceOutbound")) return true; // someone else's address: theirs to keep
    await client.applications(appSid).update({ voiceUrl: want, voiceMethod: "POST" });
    console.log(`[twilioWebhooks] Re-pointed the dialer's TwiML App ${appSid} at ${want}.`);
    return true;
  } catch (err) {
    console.warn(`[twilioWebhooks] Could not check the dialer's TwiML App ${appSid}:`, err?.message);
    return false;
  }
}

module.exports = { numberWebhooks, voiceAppUrl, isOurAddress, numberRepair, repairNumberWebhooks, repairVoiceApp, HOSTING_PATHS };
