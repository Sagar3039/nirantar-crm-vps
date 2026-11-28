/**
 * Which of the sub-account's numbers to text / call a contact from (the From dropdown in the composers, the dialer's
 * caller ID). Pure; the server keeps the contact's conversation number (functions/src/conversations/conversationNumber.js):
 *   Contact.conversation_number = { number, source: "inbound_sms" | "inbound_call" | "manual_sms" | "manual_call", at }
 * = the sub-account number this contact last talked with (it texted / called it, or someone picked it by hand).
 *
 * Order: a number picked by hand here (for this contact) > the contact's conversation number (while still assigned)
 * > the sub-account default > the first number.
 */

export const digitsOf = (v) => String(v || "").replace(/^whatsapp:/i, "").replace(/\D/g, "");
export const sameNumber = (a, b) => Boolean(digitsOf(a)) && digitsOf(a) === digitsOf(b);

/** The entry of `numbers` equal to `n` (as the list spells it), or "". */
export function matchNumber(numbers, n) {
  if (!n || !Array.isArray(numbers)) return "";
  return numbers.find((x) => sameNumber(x, n)) || "";
}

/** The contact's stored conversation number ("" when none). */
export function storedConversationNumber(contact) {
  const v = contact?.conversation_number;
  return v && typeof v === "object" ? String(v.number || "") : "";
}

/**
 * -> { number, source } with source "manual" (picked by hand), "conversation" (the contact's number), "default"
 * (the sub-account default or first number) or "none" (no numbers).
 */
export function resolveSender({ manual = "", conversation = "", numbers = [], defaultNumber = "" } = {}) {
  const picked = matchNumber(numbers, manual);
  if (picked) return { number: picked, source: "manual" };
  const conv = matchNumber(numbers, conversation);
  if (conv) return { number: conv, source: "conversation" };
  const def = matchNumber(numbers, defaultNumber) || numbers[0] || defaultNumber || "";
  return { number: def, source: def ? "default" : "none" };
}

/** The hint shown next to a number in a From list / caller ID picker. */
export function senderNoteFor(number, { conversation = "", defaultNumber = "" } = {}) {
  if (conversation && sameNumber(number, conversation)) return "Last used with this contact";
  if (defaultNumber && sameNumber(number, defaultNumber)) return "Default";
  return "";
}

/** A Firestore Contact id we can listen to (not a "phone_..." / email stand-in for an unknown sender). */
export function isContactDocId(id) {
  const s = String(id || "");
  return Boolean(s) && !s.startsWith("phone_") && !s.includes("@") && !s.includes("/") && !/^\+?\d[\d\s()-]{5,}$/.test(s);
}
