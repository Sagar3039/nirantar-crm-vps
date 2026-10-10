// Twilio Voice SDK & API errors hide the useful info in nested fields.
// This flattens them into one readable message with actionable fixes.
export function describeTwilioError(err) {
  if (!err) return "A connection error occurred.";
  if (typeof err === "string") return err;

  const parts = [];
  const code = err.code ?? err.originalError?.code;
  const rawMsg = err.description || err.message || "A Twilio error occurred.";
  parts.push(rawMsg);
  if (code) parts.push(`(code ${code})`);

  const detail =
    err.explanation ||
    err.originalError?.message ||
    (Array.isArray(err.causes) && err.causes.length ? err.causes.join("; ") : "") ||
    err.twilioError?.description ||
    "";
  if (detail && detail !== rawMsg) parts.push(`— ${detail}`);

  const fix = Array.isArray(err.solutions) && err.solutions.length ? err.solutions[0] : "";
  if (fix) parts.push(`\n\nTry: ${fix}`);

  if (code === 20101) {
    parts.push(
      "\n\nInvalid Access Token: Twilio Voice in the browser requires a Twilio API Key SID (SK...), API Secret, and TwiML App SID (AP...). Please configure these under Settings → Phone Integration."
    );
  } else if (code === 31000 || code === 31005) {
    parts.push(
      "\n\nThe browser could not establish a VoIP connection with Twilio. Ensure your TwiML App Voice URL is configured, or check if an ad-blocker/firewall is blocking WebSockets."
    );
  } else if (code === 21608) {
    parts.push(
      "\n\nTwilio Trial Account: You can only send to verified phone numbers. Add this recipient's number in Twilio Console (Phone Numbers → Verified Caller IDs) or upgrade your Twilio account."
    );
  } else if (code === 63015) {
    parts.push(
      "\n\nTwilio WhatsApp Sandbox: The recipient must first join your WhatsApp Sandbox by sending the sandbox code to your Twilio WhatsApp number."
    );
  } else if (code === 31603) {
    parts.push(
      "\n\nCall Declined (31603): The call was rejected before connecting. Common causes:" +
      "\n• Trial account — you can only call numbers verified in the Twilio Console (Phone Numbers → Verified Caller IDs)" +
      "\n• The TwiML App Voice URL returned an error instead of valid TwiML — check Cloud Functions logs for 'voiceOutbound'" +
      "\n• The 'From' number is not owned by your Twilio account" +
      "\n• The recipient's carrier blocked the call"
    );
  }

  return parts.join(" ");
}