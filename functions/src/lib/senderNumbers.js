/**
 * The phone numbers a sub-account may send texts and place calls from: the ones assigned to it in Settings > Phone
 * System (TwilioCredentials.assigned_numbers) and its default number. Never the whole list of the Twilio account
 * (`phone_numbers`), which sub-accounts sharing one Account SID all see.
 */

const digits = (v) => String(v || "").replace(/\D/g, "");

/** The sub-account's own numbers as stored, default first, no duplicates. */
function ownNumbers(cred) {
  const assigned = Array.isArray(cred?.assigned_numbers) ? cred.assigned_numbers : [];
  const out = [];
  const seen = new Set();
  for (const n of [cred?.default_number, ...assigned]) {
    const d = digits(n);
    if (!d || seen.has(d)) continue;
    seen.add(d);
    out.push(String(n));
  }
  return out;
}

/** Whether `number` (any formatting, "whatsapp:" prefix allowed) is one of the sub-account's own numbers. */
function isOwnNumber(cred, number) {
  const d = digits(String(number || "").replace(/^whatsapp:/i, ""));
  return Boolean(d) && ownNumbers(cred).some((n) => digits(n) === d);
}

/** The number to use when none was picked: the default, else the first assigned one. Null when it has none. */
function defaultSender(cred) {
  return ownNumbers(cred)[0] || null;
}

/** A browser dialer identity ("client:<uid>") or an empty value: not a phone number someone picked. */
const isPickedNumber = (v) => typeof v === "string" && v.trim() !== "" && !/^client:/i.test(v.trim());

module.exports = { ownNumbers, isOwnNumber, defaultSender, isPickedNumber };
