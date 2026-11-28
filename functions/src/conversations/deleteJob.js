/**
 * Conversations > Delete conversation / bulk Delete as a server job (bulkJobs.js processJob: lease, time budget, resume,
 * cancel). The inbox used to find every message of the selected conversations and delete them 100 at a time from the
 * browser, so closing the tab left conversations half deleted. Now:
 *
 *   bulkJobs({ action: "conversation_delete_job", accountId, conversations: [{ contactIds: [...], numbers: [...] }] })
 *     -> { actionId, total, title }
 *   One conversation is what the inbox reads for its whole history (src/lib/inboxWindow.js threadTarget): its contact
 *   records (contactIds, at most 10) and, for messages saved without a contact, its phone numbers (at most 30).
 *
 * What is deleted is what the browser deleted (src/components/conversations/useInboxMessages.js allThreadMessageIds):
 * the Activity documents of the inbox's message types (INBOX_MESSAGE_TYPES) of those contacts, and the ones without a
 * contact sent from / to those numbers. Contacts, ConversationState, notes of other types and attachments' files are
 * kept, as before; conversations never went to the Recycle Bin. Needs My Staff > General "delete" (an explicit grant,
 * what firestore.rules asks to delete an Activity) and the sub-account not locked.
 *
 * Messages are never read all at once: each conversation has its own sweep chunk { target, q, after } at seq
 * conv * SEQ_STRIDE; a chunk reads SWEEP_SIZE documents of query q (one per contact id, then from / to number) in
 * document order after `after`, deletes them and writes the next sweep chunk in the same batch that marks it done, so
 * a retried chunk finds nothing left to delete twice and never counts a message twice.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { FieldPath } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");

const TYPE = "conversations_delete";
const JOB_OP = "conversations_delete";
/** src/lib/conversationChannels.js INBOX_MESSAGE_TYPES (tests check they match). */
const INBOX_MESSAGE_TYPES = ["sms", "whatsapp", "email", "call", "note", "live_chat", "facebook", "instagram"];
const MAX_CONVERSATIONS = 500;
const MAX_CONTACT_IDS = 10;
const MAX_NUMBERS = 30;
const SWEEP_SIZE = 200;
const SEQ_STRIDE = 100000; // pages one conversation may take before it would reach the next one's chunk
const MAX_COUNT_QUERIES = 1500; // above this the total is not counted up front (it is what was deleted at the end)
const isConversationJob = (job) => job?.params?.op === JOB_OP;

const usableId = (id) => typeof id === "string" && id.trim() && !id.includes("/") && id.length <= 128;

/** One selected conversation, cleaned: { contactIds, numbers } or null when it names nothing. */
function cleanTarget(raw) {
  if (!raw || typeof raw !== "object") return null;
  const contactIds = [...new Set((Array.isArray(raw.contactIds) ? raw.contactIds : []).filter(usableId).map((s) => s.trim()))].slice(0, MAX_CONTACT_IDS).sort();
  const numbers = [...new Set((Array.isArray(raw.numbers) ? raw.numbers : []).map((n) => String(n ?? "").trim().slice(0, 40)).filter((n) => n.replace(/\D/g, "").length >= 5))].slice(0, MAX_NUMBERS).sort();
  return contactIds.length || numbers.length ? { contactIds, numbers } : null;
}

/** The queries that find a conversation's messages, in order: [{ field, op, value }]. */
function queriesOf(target) {
  const out = (target.contactIds || []).map((cid) => ({ field: "contact_id", op: "==", value: cid }));
  if ((target.numbers || []).length) for (const field of ["from_number", "to_number"]) out.push({ field, op: "in", value: target.numbers });
  return out;
}

function queryRef(accountId, q) {
  let ref = db.collection("Activity").where("sub_account_id", "==", accountId);
  if (q.field === "contact_id") ref = ref.where("contact_id", "==", q.value).where("type", "in", INBOX_MESSAGE_TYPES);
  else ref = ref.where("contact_id", "==", null).where(q.field, "in", q.value);
  return ref;
}

/** True when this Activity is one of the conversation's messages that the job deletes. */
function isConversationMessage(a, accountId, q) {
  if (!a || a.sub_account_id !== accountId || !INBOX_MESSAGE_TYPES.includes(a.type)) return false;
  if (q.field === "contact_id") return a.contact_id === q.value;
  return (a.contact_id === null || a.contact_id === undefined) && q.value.includes(a[q.field]);
}

async function countMessages(accountId, targets) {
  const qs = targets.flatMap((t) => queriesOf(t));
  if (qs.length > MAX_COUNT_QUERIES) return 0;
  let total = 0;
  for (let i = 0; i < qs.length; i += 25) {
    const counts = await Promise.all(qs.slice(i, i + 25).map(async (q) => {
      try {
        return Number((await queryRef(accountId, q).count().get()).data().count) || 0;
      } catch {
        return 0;
      }
    }));
    total += counts.reduce((a, b) => a + b, 0);
  }
  return total;
}

/** deps: { guard, rateLimit, launchJob } (bulkJobs.js). */
async function startConversationDeleteJob(request, data = {}, { guard, rateLimit, launchJob }) {
  const accountId = await guard.requireAccountAccess(request, data.accountId);
  if (guard.isAgencyDefaultKey && guard.isAgencyDefaultKey(accountId)) throw new HttpsError("invalid-argument", "Choose a sub-account.");
  const raw = Array.isArray(data.conversations) ? data.conversations : [];
  if (raw.length > MAX_CONVERSATIONS) throw new HttpsError("invalid-argument", `Delete at most ${MAX_CONVERSATIONS} conversations at a time.`);
  const caller = await guard.requirePermission(request, accountId, "general", "delete");
  await require("../billing/hooks").checkNotLocked(accountId);
  await rateLimit("bulk_jobs", caller.uid || request.auth?.uid || "anon", 30);
  const seen = new Set();
  const targets = [];
  for (const r of raw) {
    const t = cleanTarget(r);
    if (!t) continue;
    const key = JSON.stringify(t);
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push(t);
  }
  if (!targets.length) throw new HttpsError("invalid-argument", "Select at least one conversation.");
  const sub = await guard.loadSubAccount(accountId);
  const total = await countMessages(accountId, targets);
  const n = targets.length;
  return launchJob({
    accountId, sub, caller, tokenEmail: request.auth?.token?.email || "", type: TYPE,
    title: `Delete ${n} ${n === 1 ? "conversation" : "conversations"}`, total, module: "contacts",
    params: { op: JOB_OP, conversations: n }, extraStats: { deleted: 0 },
    groups: targets.map((target, i) => ({ ids: [], seq: i * SEQ_STRIDE, sweep: { conv: i, target, q: 0, after: null } })),
    sweep: true,
  });
}

/** One sweep chunk. kit (bulkJobs.js): { finishChunk(batch, outcomes, { next }) }. */
async function runDeleteChunk(job, chunkSnap, ctx, kit) {
  const s = chunkSnap.data().sweep || {};
  const target = s.target || { contactIds: [], numbers: [] };
  const qs = queriesOf(target);
  const qi = Number(s.q) || 0;
  const q = qs[qi];
  const batch = db.batch();
  const outcomes = [];
  let next = null;
  if (q) {
    let ref = queryRef(job.sub_account_id, q).orderBy(FieldPath.documentId());
    if (s.after) ref = ref.startAfter(s.after);
    const snap = await ref.limit(SWEEP_SIZE).get();
    for (const d of snap.docs) {
      if (!isConversationMessage(d.data(), job.sub_account_id, q)) continue;
      batch.delete(d.ref);
      outcomes.push({ id: d.id, outcome: "succeeded", counter: "deleted" });
    }
    if (snap.docs.length === SWEEP_SIZE) next = { ...s, after: snap.docs[snap.docs.length - 1].id };
    else if (qi + 1 < qs.length) next = { ...s, q: qi + 1, after: null };
  }
  const result = kit.finishChunk(batch, outcomes, { next });
  await batch.commit();
  return result;
}

module.exports = {
  TYPE, JOB_OP, INBOX_MESSAGE_TYPES, SWEEP_SIZE, SEQ_STRIDE, MAX_CONVERSATIONS,
  isConversationJob, cleanTarget, queriesOf, startConversationDeleteJob, runDeleteChunk,
};
