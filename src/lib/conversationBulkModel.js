/**
 * Conversations bulk actions - pure logic (no Firebase / React imports, so it is unit-tested in
 * tests/conversation-bulk.test.js).
 *
 *  - selectionToContacts: turns the ticked inbox rows into real Contact records for the bulk SMS / email / workflow actions
 *  - planMarkUnread: which Activity docs to write so the conversations show as unread
 *  - groupSimilarMessages: finds conversations whose latest customer message asks the same thing
 *    ("What is the franchise?", "tell me about the franchise") so they can be selected and handled together
 */

import { buildMarkUnreadWrites } from "./conversationReadModel.js";

const isInbound = (m) => Boolean(m && (m.isIncoming || m.from === "contact" || m.direction === "inbound"));

// ---- selection -> contacts ------------------------------------------------------------------

/**
 * `checkedIds` are canonical inbox ids. Returns the matching real Contact records plus the ids that have no Contact
 * record (a number that texted in but was never saved) - those cannot be bulk messaged, tagged or enrolled.
 */
export function selectionToContacts(checkedIds, canonicalContacts, rawContacts) {
  const realIds = new Set((rawContacts || []).map((c) => c.id));
  const byId = new Map((canonicalContacts || []).map((c) => [c.id, c]));
  const contacts = [];
  const unsaved = [];
  const seen = new Set();
  for (const id of checkedIds || []) {
    if (seen.has(id)) continue;
    seen.add(id);
    const c = byId.get(id);
    if (c && realIds.has(c.id)) contacts.push(c);
    else unsaved.push(id);
  }
  return { contacts, unsaved };
}

// ---- mark as unread ---------------------------------------------------------------------------

/**
 * Which Activity docs to write so the ticked conversations show as unread (see conversationReadModel for the model).
 * Works whoever sent the last message. Only conversations with no saved message at all cannot be flagged (`skipped`).
 * `receiptIds` are every id (merged contact docs included) whose local "opened at" receipt must be dropped.
 */
export function planMarkUnread(checkedIds, canonicalContacts, canonicalMessages, nowMs = Date.now()) {
  const writes = [];
  const receiptIds = [];
  const done = [];
  const skipped = [];
  for (const id of checkedIds || []) {
    const w = buildMarkUnreadWrites(canonicalMessages?.[id], nowMs);
    if (!w.length) { skipped.push(id); continue; }
    done.push(id);
    writes.push(...w.map((x) => ({ ...x, conversationId: id })));
    const contact = (canonicalContacts || []).find((c) => c.id === id);
    receiptIds.push(...(contact?._allIds?.length ? contact._allIds : [id]), id);
  }
  return { writes, receiptIds: Array.from(new Set(receiptIds)), done, skipped };
}

// ---- "same question" grouping -------------------------------------------------------------------

// Words that carry no intent. English plus the Hindi / Bengali-in-Latin-script filler that is common in Indian SMS.
const STOPWORDS = new Set((
  "a an the is are was were be been am do does did done can could would should will shall may might must " +
  "i me my mine we us our you your yours he she it they them their this that these those there here " +
  "of to in on at for from with about into over by as and or but if so than then too very just also " +
  "what whats which who whom whose when where why how any some tell give want need know please pls plz kindly " +
  "hi hello hey hii dear sir madam mam team thanks thank thx ok okay yes no yeah yep sure " +
  "get got have has had want wanna like let lets more info information details detail regarding " +
  "hai hain h ka ki ke ko se me mein mai main kya kyu kyun kaise kitna kitni aap aapka aapki hum humko mujhe mera meri " +
  "ki ek bhi toh to na nahi hoga hogi karo kare kar do dena bataye batao bataiye " +
  "ami amar apni ki keno kothay kemon ache achhe"
).split(/\s+/).filter(Boolean));

const MIN_WORD_LENGTH = 2;

/**
 * Different words for the same ask, folded into one. Deliberately small and unambiguous: this is a word list, not
 * understanding, so a wrong merge here puts unrelated people in one group. Add a line only when two words mean the
 * same thing in a customer message. Keys are the written words (before stemming).
 */
const SYNONYMS = {
  cost: "price", costs: "price", pricing: "price", prices: "price", fee: "price", fees: "price", charge: "price", charges: "price", rate: "price", rates: "price",
  address: "location", branch: "location", branches: "location", locations: "location",
  timing: "hours", timings: "hours", schedule: "hours",
  cancellation: "cancel", cancelling: "cancel", canceled: "cancel", cancelled: "cancel",
  purchase: "buy", purchasing: "buy", buying: "buy",
  discounts: "discount", offer: "discount", offers: "discount", coupon: "discount", promo: "discount",
  bill: "invoice", bills: "invoice", receipt: "invoice", invoices: "invoice",
  refunds: "refund", reimbursement: "refund",
};

/** Light stemming so "franchises" / "franchising" / "franchise" meet. Deliberately simple and language-neutral. */
function stem(word) {
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith("es")) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  if (word.length > 4 && word.endsWith("e")) return word.slice(0, -1); // franchise -> franchis, franchising -> franchis
  return word;
}

/** stem -> the word as written, for every meaningful word of a message (links, e-mails, filler words and 1-letter tokens dropped). */
function intentWords(text) {
  const cleaned = String(text ?? "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\S+@\S+\.\S+/g, " ");
  const words = cleaned.match(/[\p{L}\p{M}][\p{L}\p{M}\p{N}'’]*/gu) || [];
  const out = new Map();
  for (const raw of words) {
    const written = raw.replace(/['’]s$/, "").replace(/['’]/g, "");
    if (written.length < MIN_WORD_LENGTH || STOPWORDS.has(written)) continue;
    const w = SYNONYMS[written] || written;
    const s = stem(w);
    if (s.length >= MIN_WORD_LENGTH && !out.has(s)) out.set(s, w);
  }
  return out;
}

/** The meaningful word stems of a message as a Set. */
export function intentTokens(text) {
  return new Set(intentWords(text).keys());
}

function overlap(a, b) {
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  const union = a.size + b.size - inter;
  return { inter, jaccard: union ? inter / union : 0, contain: Math.min(a.size, b.size) ? inter / Math.min(a.size, b.size) : 0 };
}

/** Two messages ask the same thing when they share most of their meaningful words. */
export function isSameIntent(a, b) {
  if (!a.size || !b.size) return false;
  const { inter, jaccard, contain } = overlap(a, b);
  if (!inter) return false;
  return jaccard >= 0.5 || (inter >= 2 && contain >= 0.8);
}

/** The customer's most recent message in a thread (notes and our own messages are ignored). */
export function latestCustomerMessage(thread) {
  const list = (thread || []).filter((m) => m.type !== "note" && isInbound(m) && String(m.text || "").trim());
  return list[list.length - 1] || null;
}

/**
 * Cluster conversations by what the customer last asked.
 * `rows`: the inbox rows ({ contact }) to look at; `threads`: canonical id -> messages.
 * Returns groups of at least `minSize` conversations, biggest first:
 *   { id, label, keywords, size, contactIds, sample, members: [{ contactId, text }] }
 * Only the latest customer message of each conversation is used, so one chatty contact counts once.
 */
export function groupSimilarMessages(rows, threads, { minSize = 2, maxGroups = 30 } = {}) {
  const groups = [];
  for (const row of rows || []) {
    const contactId = row?.contact?.id;
    if (!contactId) continue;
    const msg = latestCustomerMessage(threads?.[contactId]);
    if (!msg) continue;
    const words = intentWords(msg.text);
    const tokens = new Set(words.keys());
    if (!tokens.size) continue; // "ok", "thanks", "hi" - nothing to group on

    let best = null;
    let bestScore = 0;
    for (const g of groups) {
      const score = Math.max(overlap(tokens, g.seed).jaccard, overlap(tokens, g.core).jaccard);
      if (isSameIntent(tokens, g.seed) || isSameIntent(tokens, g.core)) {
        if (score > bestScore) { best = g; bestScore = score; }
      }
    }
    if (best) {
      best.members.push({ contactId, text: String(msg.text).trim(), tokens });
      for (const [st, w] of words) if (!best.display.has(st)) best.display.set(st, w);
      for (const t of tokens) best.freq.set(t, (best.freq.get(t) || 0) + 1);
      const need = Math.ceil(best.members.length / 2);
      const core = new Set([...best.freq].filter(([, n]) => n >= need).map(([t]) => t));
      best.core = core.size ? core : best.seed;
    } else {
      groups.push({ seed: tokens, core: tokens, display: new Map(words), freq: new Map([...tokens].map((t) => [t, 1])), members: [{ contactId, text: String(msg.text).trim(), tokens }] });
    }
  }

  return groups
    .filter((g) => g.members.length >= minSize)
    .map((g) => {
      const keywords = [...g.freq].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([t]) => g.display.get(t) || t);
      const shortest = [...g.members].sort((a, b) => a.text.length - b.text.length)[0];
      return {
        id: `${keywords.join("-") || "group"}:${g.members[0].contactId}`,
        label: keywords.join(" · "),
        keywords,
        size: g.members.length,
        contactIds: g.members.map((m) => m.contactId),
        sample: shortest.text,
        members: g.members.map(({ contactId, text }) => ({ contactId, text })),
      };
    })
    .sort((a, b) => b.size - a.size || a.label.localeCompare(b.label))
    .slice(0, maxGroups);
}
