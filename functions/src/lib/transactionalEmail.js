/**
 * Rules shared by the emails that belong to something a person did or agreed to (a booking, an invoice, a document to
 * sign, a payment, a chat): not marketing.
 *
 *   contactRefuses(contact, { asked })  may this email not go out? Unsubscribing from emails never stops it. Do Not
 *                                       Disturb on every channel does, unless the person asked for the email
 *                                       themselves (they booked, paid, signed, wrote in the chat).
 *   logNotSent(where, err)              a failed email is logged with a severity and without the address in it. The
 *                                       caller goes on: an email never breaks the booking, payment or signature.
 */

const scrubAddresses = (message) => String(message || "").replace(/[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+/g, "<email>").slice(0, 300);

function contactRefuses(contact, { asked = false } = {}) {
  if (asked || !contact) return false;
  return Boolean({ ...(contact.dnd || {}), ...(contact.dnd_settings || {}) }.all);
}

function logNotSent(where, err, logger = require("firebase-functions/logger")) {
  logger.warn(`[${where}] email not sent: ${scrubAddresses(err?.message)}`);
}

module.exports = { contactRefuses, logNotSent, scrubAddresses };
