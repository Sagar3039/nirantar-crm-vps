const twilio = require("twilio");

/**
 * Voice/SMS/WhatsApp webhooks are public HTTP endpoints - anyone on the
 * internet can find the URL. Without verifying Twilio's signature,
 * anyone could POST forged "inbound call"/"inbound message" requests to
 * inject fake Activity records, or forged outbound-call requests that
 * place real (billed) calls using your Twilio account.
 *
 * Twilio signs every webhook request with the account's Auth Token; this
 * verifies that signature before any webhook handler does anything else.
 */
function isValidTwilioRequest(req, authToken) {
  const signature = req.get("X-Twilio-Signature");
  if (!signature || !authToken) {
    console.warn("[TwilioSignature] Missing signature or authToken.", `signature=${!!signature}, authToken=${!!authToken}`);
    return false;
  }

  const host = req.get("x-forwarded-host") || req.get("host");
  const rawHost = req.get("host");
  const project = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || process.env.PROJECT_ID || "nirantarcrm";
  const region = process.env.FUNCTION_REGION || "us-central1";

  const hosts = Array.from(
    new Set([
      host,
      rawHost,
      project ? `${region}-${project}.cloudfunctions.net` : null,
      project ? `${project}.web.app` : null,
      project ? `${project}.firebaseapp.com` : null,
      "us-central1-nirantarcrm.cloudfunctions.net",
      "nirantarcrm.web.app",
      "nirantarcrm.firebaseapp.com",
    ].filter(Boolean))
  );

  // Function endpoints and known webhook paths
  const knownEndpoints = [
    "/voiceOutbound",
    "/voiceInbound",
    "/outboundCallStatus",
    "/voicemailGreeting",
    "/voicemailRecorded",
    "/smsInbound",
    "/smsStatusCallback",
    "/recordingStatus",
    "/recordingNotice",
    "/webhooks/voice-outbound",
    "/webhooks/voice-inbound",
    "/webhooks/voicemail-greeting",
    "/webhooks/voicemail-recorded",
    "/webhooks/sms-inbound",
    "/webhooks/message-status",
    "/webhooks/outbound-call-status",
    "/webhooks/recording-status",
  ];

  // Extract query string if any
  let queryString = "";
  if (req.originalUrl && req.originalUrl.includes("?")) {
    queryString = "?" + req.originalUrl.split("?").slice(1).join("?");
  } else if (req.url && req.url.includes("?")) {
    queryString = "?" + req.url.split("?").slice(1).join("?");
  }

  const rawPaths = [
    req.originalUrl,
    req.url,
    req.baseUrl + req.path,
    ...knownEndpoints,
  ].filter(Boolean);

  const basePaths = new Set();
  for (const p of rawPaths) {
    const clean = p.split("?")[0];
    basePaths.add(clean);
    if (clean.endsWith("/") && clean.length > 1) {
      basePaths.add(clean.slice(0, -1));
    } else {
      basePaths.add(clean + "/");
    }
  }

  // Paths with and without query strings
  const paths = new Set([...basePaths]);
  if (queryString) {
    for (const bp of basePaths) {
      paths.add(bp + queryString);
    }
  }

  const candidates = [];
  for (const h of hosts) {
    for (const p of paths) {
      candidates.push(`https://${h}${p.startsWith("/") ? p : "/" + p}`);
      candidates.push(`http://${h}${p.startsWith("/") ? p : "/" + p}`);
    }
  }

  for (const candidateUrl of candidates) {
    if (twilio.validateRequest(authToken.trim(), signature, candidateUrl, req.body || {})) {
      return true;
    }
  }

  console.warn(
    `[TwilioSignature] Validation FAILED. Tried ${candidates.length} URL candidates.`,
    `Hosts: [${hosts.join(", ")}].`,
    `First 5 candidates: [${candidates.slice(0, 5).join(", ")}].`,
    `Body keys: [${Object.keys(req.body || {}).join(", ")}]`
  );
  return false;
}

module.exports = { isValidTwilioRequest };
