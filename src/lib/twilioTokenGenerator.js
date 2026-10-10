import { functions } from "@/lib/firebase";
import { httpsCallable } from "firebase/functions";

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
export async function getTwilioVoiceToken(accountId, identity) {
  const res = await httpsCallable(functions, "getTwilioVoiceToken")({ accountId, identity });
  return res.data.token;
}
