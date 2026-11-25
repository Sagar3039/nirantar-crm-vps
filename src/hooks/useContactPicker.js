import { useCallback, useEffect, useMemo, useState } from "react";
import { SMALL_ACCOUNT_MAX, getContactsByIds, loadAccountContacts, searchContacts } from "@/lib/contactsData";
import { loadScopedContacts, searchScopedContacts } from "@/lib/scopedContacts";
import { contactMatches } from "@/components/pipeline/modal/opportunityForm";

const EMPTY = { key: null, contacts: [], total: 0, complete: true, failed: false, at: 0, nonce: 0 };
const NONE = [];
const FRESH_MS = 60 * 1000;

/**
 * The contacts of a picker. Small sub-account: the whole list, filtered in the browser (as before). Large one: the newest
 * contacts to start with and a Firestore search as the person types (debounced; an answer that arrives after the text
 * changed is dropped). Without `accountId` the picker covers every sub-account in reach (`everywhere: true`).
 *
 *   query        what is typed
 *   enabled      load only when the picker is open
 *   seed         contacts the parent already has (used as they are when they are the whole list)
 *   selectedIds  chosen contacts: looked up when they are not in the list, so their name always shows
 *   match(contact, text)   how the whole list is filtered (default: name, email, phone, company)
 *   filter(contact)        which contacts may be listed at all (e.g. with a phone)
 *
 * -> { options, contacts, total, complete, loading, searching, failed, byId, remember(contact), reload() }
 *    options = what to list now; contacts = everything loaded; byId = Map of every contact known here
 */
export function useContactPicker(accountId, {
  query = "", enabled = true, seed = null, selectedIds = NONE, match = contactMatches, filter = null, max = 50,
  debounceMs = 250, minChars = 1, everywhere = false, preload = true,
} = {}) {
  const key = accountId || (everywhere ? "*" : null);
  const [base, setBase] = useState(EMPTY);
  const [found, setFound] = useState({ key: null, term: "", contacts: NONE });
  const [extra, setExtra] = useState({ key: null, contacts: NONE });
  const [searching, setSearching] = useState(false);
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  const term = String(query || "").trim();
  const ready = base.key !== null && base.key === key;
  const wanted = Boolean(enabled && key && (preload || term.length >= minChars));

  useEffect(() => {
    if (!wanted) return undefined;
    if (base.key === key && base.nonce === nonce && !base.failed && Date.now() - base.at < FRESH_MS) return undefined;
    let off = false;
    const load = accountId ? loadAccountContacts(accountId) : loadScopedContacts();
    load
      .then((res) => { if (!off) setBase({ key, nonce, failed: false, at: Date.now(), ...res }); })
      .catch((err) => {
        console.warn("Contacts for the picker could not be loaded:", err?.code || err?.message);
        if (!off) setBase({ ...EMPTY, key, nonce, complete: false, failed: true, at: Date.now() });
      });
    return () => { off = true; };
    // Re-read when the picker opens again (wanted), on reload() or when the account changes, not on every answer.
  }, [key, wanted, nonce]);

  const seedIsAll = Boolean(seed?.length && ready && base.total !== null && seed.length >= base.total && base.total <= SMALL_ACCOUNT_MAX);
  const contacts = ready ? (seedIsAll ? seed : base.contacts) : (seed || NONE);
  const complete = ready ? base.complete || seedIsAll : false;
  const live = ready && !complete && term.length >= minChars;

  useEffect(() => {
    if (!enabled || !live) {
      setSearching(false);
      return undefined;
    }
    let off = false;
    setSearching(true);
    const timer = setTimeout(() => {
      const size = filter ? Math.min(100, max * 2) : max;
      const run = accountId ? searchContacts(accountId, term, { max: size }) : searchScopedContacts(term, { max: size });
      run
        .then((list) => { if (!off) setFound({ key, term, contacts: list }); })
        .catch((err) => {
          console.warn("Contact search failed:", err?.code || err?.message);
          if (!off) setFound({ key, term, contacts: NONE });
        })
        .finally(() => { if (!off) setSearching(false); });
    }, debounceMs);
    return () => { off = true; clearTimeout(timer); };
  }, [key, term, live, enabled]);

  const remember = useCallback((contact) => {
    if (!contact?.id) return;
    setExtra((prev) => ({ key, contacts: [...(prev.key === key ? prev.contacts : []).filter((c) => c.id !== contact.id), contact] }));
  }, [key]);

  const byId = useMemo(() => {
    const out = new Map();
    const add = (list) => { for (const c of list || NONE) if (c?.id && !out.has(c.id)) out.set(c.id, c); };
    add(contacts);
    if (found.key === key) add(found.contacts);
    if (extra.key === key) add(extra.contacts);
    return out;
  }, [contacts, found, extra, key]);

  // Chosen contacts that are in none of the lists above (an old contact of a large account): read just those.
  const missing = ready && accountId ? selectedIds.filter((id) => id && !byId.has(id)).join(",") : "";
  useEffect(() => {
    if (!missing || !enabled) return undefined;
    let off = false;
    getContactsByIds(accountId, missing.split(","))
      .then((map) => {
        if (off || !map.size) return;
        setExtra((prev) => ({ key, contacts: [...(prev.key === key ? prev.contacts : []), ...map.values()] }));
      })
      .catch(() => {});
    return () => { off = true; };
  }, [missing, key, enabled]);

  const options = useMemo(() => {
    const keep = (list) => (filter ? list.filter(filter) : list).slice(0, max);
    if (term.length < minChars) return keep(contacts);
    if (complete || !ready) return keep(contacts.filter((c) => match(c, term)));
    return found.key === key && found.term === term ? keep(found.contacts) : NONE;
  }, [contacts, complete, ready, term, found, key, max, minChars]);

  return {
    options, contacts, byId, remember, reload, complete,
    total: ready ? base.total : null,
    loading: wanted && !ready,
    searching: searching || (live && !(found.key === key && found.term === term)),
    failed: ready && base.failed,
  };
}
