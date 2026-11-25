/**
 * Which saved messages the Conversations inbox holds (pure: no React, no Firebase; unit-tested in
 * tests/conversation-inbox-window.test.js). The hook that feeds it is components/conversations/useInboxMessages.js.
 *
 * A sub-account can have hundreds of thousands of messages, so the inbox never holds "all of them". It holds:
 *   window   live: the newest INBOX_WINDOW messages of the sub-account
 *   inbound  live: the newest INBOX_INBOUND messages customers sent (only while the window is full), so a bulk campaign
 *            that writes thousands of outbound messages cannot push the customers' replies out of the inbox
 *   older    pages read with "Load older conversations" (and messages newer ones pushed out of the window since)
 *   thread:… live: the newest messages of the conversation that is open (THREAD_PAGE at a time)
 *   tails    the last few messages of conversations listed for another reason (starred, an old customer message that may
 *            be unread)
 * The same message may be in several of them; groups() returns each one once.
 *
 * "inbound" leaves holes (the answers to those messages are not in it), so what is read or unread, and what an open
 * conversation shows, only goes by the part of a conversation that has none: everything newer than its floor
 * (conversationFloor).
 */
export const INBOX_WINDOW = 1500;
export const INBOX_INBOUND = 500;
export const THREAD_PAGE = 200;
export const TAIL_SIZE = 15;

/** The raw conversation a message belongs to: its contact, else the other party's number (null: nowhere to show it). */
export function messageKey(m) {
  if (!m) return null;
  const party = m.isIncoming ? (m.from_number || m.to_number) : (m.to_number || m.from_number);
  return m.contact_id || party || null;
}

const STATIC = ["older", "tails"]; // copies nothing keeps up to date: live sources win over them
const dateOf = (a) => String(a?.created_date || "");

export function createInboxStore(toMessage) {
  const sources = new Map(); // name -> Map(message id -> message)
  let cache = null;
  let last = Object.create(null);

  const source = (name) => {
    let s = sources.get(name);
    if (!s) { s = new Map(); sources.set(name, s); }
    return s;
  };
  const drop = (id) => sources.forEach((s) => s.delete(id));

  return {
    /**
     * Applies a snapshot of a live "newest `max`" query.
     *   ordered   newest first (false: the index is missing, so the documents are in no useful order)
     *   keep      (message) => the source that keeps a message newer ones pushed out of the list (null: forgotten)
     *   accept    which documents count (null: all)
     *   fresh     first snapshot of a new subscription: compare with everything held, not just with what changed
     */
    live(name, snap, { max, ordered = true, keep = null, accept = null, fresh = false } = {}) {
      const known = sources.has(name);
      const cur = source(name);
      cache = null;
      const put = (d) => {
        const a = { id: d.id, ...d.data() };
        if (accept && !accept(a)) { cur.delete(d.id); return; }
        cur.set(d.id, toMessage(a));
      };
      const gone = [];
      const changes = known && !fresh && typeof snap.docChanges === "function" ? snap.docChanges() : [];
      if (changes.length) {
        for (const c of changes) {
          if (c.type !== "removed") { put(c.doc); continue; }
          const m = cur.get(c.doc.id);
          if (m) { gone.push(m); cur.delete(c.doc.id); }
        }
      } else {
        const ids = new Set();
        for (const d of snap.docs) { ids.add(d.id); put(d); }
        // From this browser's cache only: more is on its way, so nothing is missing yet.
        if (!snap.metadata?.fromCache) {
          for (const [id, m] of cur) if (!ids.has(id)) { gone.push(m); cur.delete(id); }
        }
      }
      if (!gone.length) return;
      // Gone from a full "newest N" list: pushed out by newer messages when it is older than the list's last one,
      // otherwise it was deleted.
      const full = snap.docs.length >= max;
      const edge = full && ordered ? dateOf(snap.docs[snap.docs.length - 1].data()) : null;
      for (const m of gone) {
        if (full && (!ordered || dateOf({ created_date: m.rawDate }) <= edge)) {
          const to = ordered && keep ? keep(m) : null;
          if (to) source(to).set(m.id, m);
        } else {
          drop(m.id);
        }
      }
    },

    /** Adds documents that were read once. */
    add(name, docs) {
      const s = source(name);
      for (const d of docs) s.set(d.id, toMessage({ id: d.id, ...d.data() }));
      cache = null;
    },

    /** The server's complete list of one contact's messages newer than `edge` (null: of all of them): older copies of deleted ones go. */
    confirm(contactId, ids, edge = null) {
      for (const name of STATIC) {
        const s = sources.get(name);
        if (!s) continue;
        for (const [id, m] of s) {
          if (m.contact_id !== contactId || ids.has(id)) continue;
          if (edge === null || dateOf({ created_date: m.rawDate }) > edge) { s.delete(id); cache = null; }
        }
      }
    },

    /** Every copy gets the fields that were just saved (copies no listener keeps up to date would never hear of it). */
    patch(id, fields) {
      for (const s of sources.values()) {
        const m = s.get(id);
        if (m) { s.set(id, { ...m, ...fields }); cache = null; }
      }
    },

    forget(ids) { for (const id of ids) drop(id); cache = null; },
    clear(name) { if (sources.delete(name)) cache = null; },
    size(name) { return sources.get(name)?.size || 0; },

    /** { raw conversation key: messages, oldest first }. A conversation that did not change keeps its array. */
    groups() {
      if (cache) return cache;
      const byId = new Map();
      const live = ["inbound", "window"]; // last, so they win over threads that are no longer open
      const names = [...STATIC, ...[...sources.keys()].filter((n) => !STATIC.includes(n) && !live.includes(n)), ...live];
      for (const name of names) for (const [id, m] of sources.get(name) || []) byId.set(id, m);
      const out = Object.create(null);
      for (const m of byId.values()) {
        const k = messageKey(m);
        if (!k) continue;
        if (out[k]) out[k].push(m); else out[k] = [m];
      }
      for (const k of Object.keys(out)) {
        out[k].sort((a, b) => a.timestamp - b.timestamp);
        const was = last[k];
        if (was && was.length === out[k].length && was.every((m, i) => m === out[k][i])) out[k] = was;
      }
      cache = out;
      last = out;
      return out;
    },
  };
}

/**
 * The time from which a conversation is loaded without holes (0: from its beginning).
 *   contactIds  its contact records (none: an unsaved number, taken as it is)
 *   windowFloor every message newer than this is loaded (0: every message is)
 *   held        Map(contact id -> time from which that contact's messages are loaded)
 */
export function conversationFloor(contactIds, windowFloor, held) {
  if (!windowFloor || !contactIds?.length) return 0;
  return Math.max(...contactIds.map((id) => Math.min(windowFloor, held.has(id) ? held.get(id) : windowFloor)));
}

/** The messages from `floor` on (unsent bubbles always count). The same array when that is all of them. */
export function messagesFrom(thread, floor) {
  if (!floor || !thread?.length || !(thread[0].timestamp < floor)) return thread || [];
  return thread.filter((m) => typeof m.id !== "string" || m.timestamp >= floor);
}

/* ---- the open conversation --------------------------------------------------------------------------------------- */

const uniq = (list) => [...new Set(list.filter(Boolean))];

/**
 * What to read for one conversation's full history: the messages of its contact records and - for messages saved
 * without a contact - those of its phone number, in the spellings numbers are stored in.
 *   contact        the conversation's contact (merged duplicates in _allIds) or a stand-in for an unsaved number
 *   thread         its messages that are loaded already
 *   saved          is it a saved contact?
 *   phoneVariants  (phone) => spellings
 */
export function threadTarget(contact, thread = [], { saved = true, phoneVariants = (p) => [p] } = {}) {
  if (!contact?.id) return null;
  const usable = (id) => typeof id === "string" && id && !id.includes("/");
  const contactIds = uniq([...(contact._allIds || []), contact.id, ...thread.map((m) => m.contact_id)]).filter(usable).slice(0, 10).sort();
  const seen = uniq(thread.filter((m) => !m.contact_id).map(messageKey)).slice(0, 10);
  const plain = uniq([contact.phone, ...seen].map((n) => String(n || "").trim().replace(/^whatsapp:/i, ""))).slice(0, 3);
  const spelled = uniq(plain.flatMap((n) => [n, ...phoneVariants(n)])).filter((n) => n.replace(/\D/g, "").length >= 5);
  const numbers = uniq([...seen, ...spelled, ...spelled.filter((n) => n.startsWith("+")).map((n) => `whatsapp:${n}`)]).slice(0, 30).sort();
  return { id: contact.id, contactIds, numbers, unassignedOnly: saved };
}
