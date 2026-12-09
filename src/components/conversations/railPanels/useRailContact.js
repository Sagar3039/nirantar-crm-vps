/**
 * The open contact for a right-rail panel: the `contact` the rail already has, else read once from the VPS
 * (GET /contacts/:id). -> { contact, setContact, loading, error }
 */
import { useEffect, useState } from "react";
import { pgGetContact } from "@/lib/contactsApi";

export default function useRailContact(accountId, contactId, given = null) {
  const [state, setState] = useState({ contact: given?.id === contactId ? given : null, loading: !(given?.id === contactId), error: null });
  useEffect(() => {
    if (given?.id === contactId) { setState({ contact: given, loading: false, error: null }); return undefined; }
    if (!accountId || !contactId) { setState({ contact: null, loading: false, error: null }); return undefined; }
    let live = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    pgGetContact(accountId, contactId)
      .then((c) => { if (live) setState({ contact: c || null, loading: false, error: null }); })
      .catch((err) => { if (live) setState({ contact: null, loading: false, error: err }); });
    return () => { live = false; };
  }, [accountId, contactId, given]);
  return { ...state, setContact: (c) => setState((s) => ({ ...s, contact: typeof c === "function" ? c(s.contact) : c })) };
}
