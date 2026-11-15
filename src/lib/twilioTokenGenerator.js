import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";

/**
 * Retrieves a Twilio Voice Access Token for an account.
 *
 * Previously this file generated the JWT itself in the browser, signing it
 * with the account's raw Auth Token (or API Secret) via the Web Crypto API -
 * which meant that secret was reachable from devtools on every call. Token
 * generation now happens entirely in Cloud Functions
 * (see functions/src/twilioVoice.js); this just fetches the finished,
 * time-limited token.
 */
export async function getTwilioVoiceToken(accountId) {
  // The server always uses the signed-in user's uid as the identity (inbound calls ring each person by uid).
  const res = await httpsCallable(functions, "getTwilioVoiceToken")({ accountId });
  return res.data.token;
}
