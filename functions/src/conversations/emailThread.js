/**
 * Email threading: the headers that make our answer land in the same thread of the contact's mail client.
 * Inbound email Activities (inboundEmail.js) carry what is needed: provider_message_id (the Message-ID),
 * email_in_reply_to and email_references.
 */
const { db } = require("../lib/admin");
const { baseSubject, threadHeaders } = require("./helpers");

const LOOK_BACK = 30; // newest emails of the contact, both directions

/**
 * { "In-Reply-To", References } for an email to this contact, or {} when it starts a new conversation: the latest email
 * they sent us with the same subject ("Re:" / "Fwd:" aside). Never throws: an email goes out unthreaded instead.
 */
async function threadHeadersFor(accountId, contactId, subject) {
  const wanted = baseSubject(subject);
  if (!accountId || !contactId || !wanted) return {};
  try {
    const snap = await db.collection("Activity")
      .where("sub_account_id", "==", accountId)
      .where("contact_id", "==", contactId)
      .where("type", "==", "email")
      .orderBy("created_date", "desc")
      .limit(LOOK_BACK)
      .get();
    const answered = snap.docs.map((d) => d.data()).find((a) => a.direction === "inbound" && !a.auto_reply && baseSubject(a.title) === wanted);
    return answered ? threadHeaders(answered) : {};
  } catch (err) {
    console.warn("[emailThread] could not read the thread:", err.message);
    return {};
  }
}

module.exports = { threadHeadersFor };
