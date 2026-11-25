import { useEffect, useState } from "react";
import { searchContacts } from "@/lib/contactsData";

const NONE = [];

/**
 * Contacts matching what is being typed, found by the server (name / email / phone / company prefix), for sub-accounts
 * whose contacts are not all loaded. -> { results, searching }; nothing is read while `enabled` is false.
 */
export default function useContactSearch(accountId, text, { enabled = true, max = 20, delay = 250 } = {}) {
  const term = enabled && accountId ? String(text || "").trim() : "";
  const key = `${accountId}|${term}`;
  const [state, setState] = useState({ key: "", results: NONE });
  useEffect(() => {
    if (!term) return undefined;
    let alive = true;
    const timer = setTimeout(async () => {
      const results = await searchContacts(accountId, term, { max }).catch((err) => {
        console.warn("Contact search:", err?.code || err?.message);
        return NONE;
      });
      if (alive) setState({ key, results });
    }, delay);
    return () => { alive = false; clearTimeout(timer); };
  }, [accountId, term, key, max, delay]);
  const done = Boolean(term) && state.key === key;
  return { results: done ? state.results : NONE, searching: Boolean(term) && !done };
}
