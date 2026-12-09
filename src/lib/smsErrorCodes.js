/**
 * Plain-language meaning of a provider error code on a bulk text (Twilio SMS / WhatsApp, Meta WhatsApp), in the
 * person's language (lib/smsErrorCodes.json). The same codes as server/src/conversations/smsErrorCodes.js
 * (tests/bulk-error-codes.test.js keeps the two lists equal).
 */
import { lt } from "./libText.js";

export const SMS_ERROR_CODE_TEXT = Object.freeze({
  21211: "Invalid phone number",
  21408: "Sending to this country is not switched on",
  21610: "Opted out (replied STOP)",
  21612: "This number cannot be reached from the sending number",
  21614: "Not a mobile number",
  21617: "Message too long",
  21635: "Landline: cannot receive texts",
  30001: "Too many messages queued",
  30002: "Sending account suspended",
  30003: "Unreachable: phone off or out of coverage",
  30004: "Blocked by the recipient or their carrier",
  30005: "Unknown number: it does not exist",
  30006: "Landline or unreachable carrier",
  30007: "Carrier filtering: marked as spam",
  30008: "Unknown error from the carrier",
  30009: "Part of the message went missing",
  30010: "Message price above the limit",
  30022: "Sending too fast for the registered campaign (10DLC)",
  30024: "Sender ID not registered for this country",
  30032: "Toll-free number not verified",
  30034: "Sending number not registered for 10DLC",
  30410: "Carrier timed out",
  30450: "Blocked by SMS fraud protection",
  63003: "Not on WhatsApp",
  63016: "Outside the 24-hour WhatsApp window: a template is needed",
  63024: "Invalid WhatsApp recipient",
  131026: "WhatsApp could not deliver it (not on WhatsApp or old app)",
  131047: "More than 24 hours since their last message: a template is needed",
  131049: "Not delivered by Meta to keep engagement healthy",
  131050: "They stopped marketing messages from you",
});

/** null / "" -> "No error code reported"; an unknown code -> "Error <code>". */
export function smsErrorText(code) {
  const c = String(code ?? "").trim();
  if (!c) return lt("smsErrorCodes.none", {}, "No error code reported");
  if (SMS_ERROR_CODE_TEXT[c]) return lt(`smsErrorCodes.codes.${c}`, {}, SMS_ERROR_CODE_TEXT[c]);
  return lt("smsErrorCodes.unknown", { code: c }, "Error {{code}}");
}
