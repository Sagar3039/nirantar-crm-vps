/**
 * A contact's "conversation number": the sub-account number this contact last talked with. It is the default sender
 * (From / caller ID) for that contact everywhere - the Conversations and contact-page composers, the dialer, and
 * server sends that pick a default (deliverSms with no `from`: workflows, automations, payments...).
 *
 * Stored on the Contact as one map, kept by the server only:
 *   conversation_number: { number: "+18128073133", source, at: ISO }
 *   source: "inbound_sms" | "inbound_call"  - the contact texted / called that number
 *           "manual_sms"  | "manual_call"   - a team member picked that number by hand and sent / called from it
 * The newest event wins ("until we change manually"). A send from the default number alone never changes it.
 * A stored number that is no longer assigned to the sub-account is ignored (the sub-account default is used).
 */
const FIELD = "conversation_number";
const SOURCES = Object.freeze(["inbound_sms", "inbound_call", "manual_sms", "manual_call"]);

const digitsOf = (v) => String(v || "").replace(/^whatsapp:/i, "").replace(/\D/g, "");

/** The sub-account's own sender numbers (assigned numbers, then its default). */
function ownNumbers(cred) {
  const list = Array.isArray(cred?.assigned_numbers) ? cred.assigned_numbers.filter(Boolean).map(String) : [];
  if (cred?.default_number && !list.some((n) => digitsOf(n) === digitsOf(cred.default_number))) list.push(String(cred.default_number));
  return list;
}

/** The sub-account's own number equal to `number` (as the sub-account stores it), or null. */
function ownNumberOf(cred, number) {
  const d = digitsOf(number);
  if (!d) return null;
  return ownNumbers(cred).find((n) => digitsOf(n) === d) || null;
}

/** The number stored on the contact (string) or "". */
function storedNumber(contact) {
  const v = contact?.[FIELD];
  return v && typeof v === "object" ? String(v.number || "") : "";
}

/** The contact's conversation number when it is still one of the sub-account's numbers, else null. */
function conversationSenderFor(cred, contact) {
  const stored = storedNumber(contact);
  return stored ? ownNumberOf(cred, stored) : null;
}

/**
 * Pure: the Contact patch for one event, or null when it changes nothing (an older event than the stored one, a
 * number that is not the sub-account's own, or the same number and source again within the same second).
 */
function conversationNumberPatch(contact, { cred, number, source, at = new Date().toISOString() }) {
  if (!SOURCES.includes(source)) return null;
  const own = ownNumberOf(cred, number);
  if (!own) return null;
  const cur = contact?.[FIELD] && typeof contact[FIELD] === "object" ? contact[FIELD] : null;
  if (cur?.at && String(cur.at) > String(at)) return null; // a later event already set it (e.g. a recovered old text)
  if (cur && digitsOf(cur.number) === digitsOf(own) && cur.source === source && String(cur.at || "").slice(0, 19) === String(at).slice(0, 19)) return null;
  return { [FIELD]: { number: own, source, at } };
}

/**
 * Records the event on the contact (only a contact of `cred.sub_account_id`). Never throws: a failure here must not
 * fail the text / call it came with. Returns the patch written, or null.
 */
async function recordConversationNumber(db, { contactId, cred, number, source, at }) {
  if (!contactId || !cred?.sub_account_id) return null;
  try {
    const ref = db.collection("Contact").doc(String(contactId));
    const snap = await ref.get();
    if (!snap.exists || snap.data().sub_account_id !== cred.sub_account_id) return null;
    const patch = conversationNumberPatch(snap.data(), { cred, number, source, at: at || new Date().toISOString() });
    if (patch) await ref.set(patch, { merge: true });
    return patch;
  } catch (err) {
    console.warn(`[conversationNumber] not recorded for contact ${contactId}:`, err?.message);
    return null;
  }
}

/** Is `v` a "the person chose this number by hand" flag as sent by the app (true / "1" / "true")? */
const isManualFlag = (v) => v === true || v === "1" || v === "true";

module.exports = {
  FIELD, SOURCES, digitsOf, ownNumbers, ownNumberOf, storedNumber, conversationSenderFor, conversationNumberPatch,
  recordConversationNumber, isManualFlag,
};
