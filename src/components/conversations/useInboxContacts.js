/**
 * The inbox's contacts. A small sub-account (lib/contactsData SMALL_ACCOUNT_MAX) gets all of them, as always. A large
 * one only gets the contacts its loaded messages point at, plus the ones asked for by id (deep links, stars) or found
 * by a search - never the whole list.
 *
 *   const book = useInboxContacts(accountId, messages, { messagesLoaded, wantIds });
 *   book.contacts / setContacts   the loaded contacts        book.complete  that is every contact of the sub-account
 *   book.total                    how many contacts there are (null: unknown)
 *   book.recent                   large sub-accounts: the newest contacts, to start pickers with
 *   book.ready                    the contacts of the newest conversations are here (names and merges are right)
 *   book.add(list)                adds contacts found elsewhere
 *   book.missing(id)              the contact was looked for and not found
 *   book.reload()                 reads the list again (large sub-accounts: nothing, they hold no list)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { findContactsByKeys, getContactsByIds, loadAccountContacts } from "@/lib/contactsData";

/** An id that is not found is looked for again: a message can arrive a moment before its new contact does. */
const RETRY_MS = [1500, 5000];
const ID_BATCH = 240;
const NUMBER_BATCH = 40;
const PICKER_PREVIEW = 50;

const isContactId = (id) => typeof id === "string" && id.length > 0 && !id.includes("/") && !id.startsWith("phone_");
const partyNumber = (m) => String((m.isIncoming ? m.from_number || m.to_number : m.to_number || m.from_number) || "").replace(/^whatsapp:/i, "").trim();

/** What one sub-account's lookups know: ids here / tried, numbers tried, and the run in progress. */
const newJob = (accountId) => ({
  accountId, known: new Set(), tries: new Map(), keysTried: new Set(), complete: false,
  messages: {}, wantIds: [], started: false, running: false, again: false, soon: null, timer: null, dead: false,
});

/** Contact ids to look up now (newest conversation first) and when the next retry is due. */
function dueIds(job) {
  const newest = new Map(); // contact id -> time of its newest message
  for (const thread of Object.values(job.messages)) {
    const m = thread[thread.length - 1];
    if (isContactId(m?.contact_id)) newest.set(m.contact_id, m.timestamp || 0);
  }
  for (const id of job.wantIds) if (isContactId(id) && !newest.has(id)) newest.set(id, 0);
  const now = Date.now();
  const due = [];
  let nextTry = Infinity;
  for (const [id, at] of newest) {
    if (job.known.has(id)) continue;
    const t = job.tries.get(id);
    if (!t || t.nextAt <= now) due.push([id, at]);
    else nextTry = Math.min(nextTry, t.nextAt);
  }
  due.sort((x, y) => y[1] - x[1]);
  return { ids: due.slice(0, ID_BATCH).map(([id]) => id), nextTry };
}

/** Numbers / emails of messages saved without a contact (or whose contact is gone), not looked up yet. */
function dueKeys(job) {
  const phones = [];
  const emails = [];
  for (const thread of Object.values(job.messages)) {
    if (phones.length + emails.length >= NUMBER_BATCH) break;
    const m = thread[thread.length - 1];
    if (!m || (m.contact_id && (job.known.has(m.contact_id) || !job.tries.has(m.contact_id)))) continue;
    const phone = partyNumber(m);
    const email = String(m.contact_email || "").trim();
    if (phone && !job.keysTried.has(phone)) { job.keysTried.add(phone); phones.push(phone); }
    if (email.includes("@") && !email.includes(",") && !job.keysTried.has(email)) { job.keysTried.add(email); emails.push(email); }
  }
  return { phones, emails };
}

export default function useInboxContacts(accountId, messages, { messagesLoaded = false, wantIds = [] } = {}) {
  const [contacts, setContacts] = useState([]);
  const [meta, setMeta] = useState({ accountId: null, complete: false, total: null, recent: [] });
  const [readyFor, setReadyFor] = useState(null);
  const [, setMisses] = useState(0);
  const jobRef = useRef(null);

  const add = useCallback((list) => {
    const job = jobRef.current;
    const fresh = (list || []).filter((c) => c?.id && job && !job.known.has(c.id));
    if (!fresh.length) return;
    fresh.forEach((c) => job.known.add(c.id));
    setContacts((prev) => {
      const have = new Set(prev.map((c) => c.id));
      return [...prev, ...fresh.filter((c) => !have.has(c.id))];
    });
  }, []);

  const load = useCallback(async (job) => {
    let res = { contacts: [], total: null, complete: false };
    try {
      res = await loadAccountContacts(job.accountId, { preview: PICKER_PREVIEW });
    } catch (err) {
      // The inbox still works: contacts are looked up by the messages they belong to.
      console.warn("Failed to load contacts:", err);
      if (job.complete) return;
    }
    if (job.dead) return;
    job.complete = res.complete;
    if (res.complete) {
      res.contacts.forEach((c) => job.known.add(c.id));
      setContacts(res.contacts);
    }
    setMeta({ accountId: job.accountId, complete: res.complete, total: res.total, recent: res.complete ? [] : res.contacts });
  }, []);

  useEffect(() => {
    const job = newJob(accountId);
    jobRef.current = job;
    setContacts([]);
    if (accountId) load(job);
    return () => {
      job.dead = true;
      clearTimeout(job.timer);
      clearTimeout(job.soon);
    };
  }, [accountId, load]);

  /** Looks up what the messages refer to and is not here yet: by contact id, then by number / email. */
  const resolve = useCallback(async (job) => {
    if (job.running) { job.again = true; return; }
    job.running = true;
    clearTimeout(job.timer);
    let nextTry = Infinity;
    try {
      do {
        job.again = false;
        const due = dueIds(job);
        nextTry = due.nextTry;
        if (due.ids.length) {
          const found = await getContactsByIds(job.accountId, due.ids);
          if (job.dead) return;
          const lost = due.ids.filter((id) => !found.has(id));
          for (const id of lost) {
            const n = (job.tries.get(id)?.n || 0) + 1;
            job.tries.set(id, { n, nextAt: n <= RETRY_MS.length ? Date.now() + RETRY_MS[n - 1] : Infinity });
          }
          add([...found.values()]);
          if (lost.length) setMisses((n) => n + 1);
          setReadyFor(job.accountId);
          job.again = true; // the next batch
          continue;
        }
        const keys = job.complete ? { phones: [], emails: [] } : dueKeys(job);
        if (keys.phones.length || keys.emails.length) {
          const found = await findContactsByKeys(job.accountId, keys);
          if (job.dead) return;
          add(found);
          job.again = true;
        }
      } while (job.again);
    } catch (err) {
      console.warn("Inbox contacts:", err?.code || err?.message);
    } finally {
      job.running = false;
    }
    if (job.dead) return;
    setReadyFor(job.accountId);
    if (Number.isFinite(nextTry)) job.timer = setTimeout(() => resolve(job), Math.max(50, nextTry - Date.now()));
  }, [add]);

  const loaded = meta.accountId === accountId;
  const wantKey = wantIds.join("|");
  useEffect(() => {
    if (!accountId || !loaded || !messagesLoaded) return;
    const job = jobRef.current;
    job.messages = messages;
    job.wantIds = wantKey ? wantKey.split("|") : [];
    if (!job.started) {
      job.started = true;
      resolve(job);
    } else if (!job.soon) {
      // During a bulk send messages come in many times a second: look their contacts up together.
      job.soon = setTimeout(() => { job.soon = null; resolve(job); }, 200);
    }
  }, [accountId, messages, messagesLoaded, loaded, wantKey, resolve]);

  const missing = useCallback((id) => Boolean(jobRef.current && !jobRef.current.known.has(id) && jobRef.current.tries.has(id)), []);
  const reload = useCallback(() => (jobRef.current?.complete ? load(jobRef.current) : Promise.resolve()), [load]);

  return useMemo(() => ({
    contacts, setContacts, add, missing, reload, loaded,
    complete: loaded && meta.complete,
    total: loaded ? meta.total : null,
    recent: loaded ? meta.recent : [],
    ready: readyFor !== null && readyFor === accountId,
  }), [contacts, add, missing, reload, loaded, meta, readyFor, accountId]);
}
