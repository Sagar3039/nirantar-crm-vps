import { callConversations } from "@/lib/conversationsApi";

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
  // A sub-account on PostgreSQL gets its token from the VPS API (server/src/conversations/voice.js).
  const res = await callConversations("getTwilioVoiceToken", { accountId });
  return res.data.token;
}
