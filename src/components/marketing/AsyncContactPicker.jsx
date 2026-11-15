import { useState, useEffect, useRef } from "react";
import { X } from "lucide-react";
import { collection, query, where, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";

const contactLabel = (c) =>
  `${c?.first_name || ""} ${c?.last_name || ""}`.trim() || c?.name || c?.email || c?.phone || c?.label || "Contact";

/**
 * Multi-select contact search. Controlled when `selected` is passed (the parent's list is the
 * source of truth and every change goes through `onChange`); otherwise it keeps its own list.
 */
export default function AsyncContactPicker({ accountId, onChange, selected }) {
  const [q, setQ] = useState("");
  const [matches, setMatches] = useState([]);
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef(null);
  const requestRef = useRef(0);
  const [internalSel, setInternalSel] = useState(() => (Array.isArray(selected) ? selected : []));

  const isControlled = selected !== undefined;
  const sel = isControlled ? (Array.isArray(selected) ? selected : []) : internalSel;

  const sync = (list) => {
    if (!isControlled) setInternalSel(list);
    onChange?.(list);
  };

  const toggle = (c) => {
    const next = sel.some((x) => x.id === c.id) ? sel.filter((x) => x.id !== c.id) : [...sel, c];
    sync(next);
  };

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const val = q.trim();
    const requestId = ++requestRef.current;
    if (val.length < 2 || !accountId) {
      setMatches([]);
      setLoading(false);
      return undefined;
    }
    debounceRef.current = setTimeout(async () => {
      setLoading(true);
      try {
        const snap = await getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId)));
        if (requestId !== requestRef.current) return; // a newer search superseded this one
        const lower = val.toLowerCase();
        setMatches(
          snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((c) =>
            (c.first_name || "").toLowerCase().includes(lower) ||
            (c.last_name || "").toLowerCase().includes(lower) ||
            `${c.first_name || ""} ${c.last_name || ""}`.toLowerCase().includes(lower) ||
            (c.email || "").toLowerCase().includes(lower) ||
            (c.phone || "").includes(lower)
          ).slice(0, 20)
        );
      } catch (err) {
        if (requestId === requestRef.current) setMatches([]);
        console.warn("AsyncContactPicker: search query failed:", err);
      } finally {
        if (requestId === requestRef.current) setLoading(false);
      }
    }, 300);
    return () => clearTimeout(debounceRef.current);
  }, [q, accountId]);

  const show = q.trim().length >= 2;

  return (
    <div className="space-y-2">
      <input
        type="text"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search contacts by name, email, or phone…"
        aria-label="Search contacts"
        className="w-full border border-line rounded-lg px-3 py-1.5 text-xs bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 text-ink"
      />
      {show && (
        <div className="border border-line rounded-lg max-h-40 overflow-y-auto bg-surface-1">
          {loading ? (
            <p className="text-xs text-ink-3 p-2">Searching…</p>
          ) : matches.length === 0 ? (
            <p className="text-xs text-ink-3 p-2">No contacts found</p>
          ) : (
            matches.map((c) => {
              const isSel = sel.some((x) => x.id === c.id);
              return (
                <label key={c.id} className="flex items-center gap-2 px-3 py-1.5 hover:bg-surface-2 cursor-pointer text-xs">
                  <input type="checkbox" checked={isSel} onChange={() => toggle(c)} className="rounded text-primary h-3.5 w-3.5" />
                  <span className="text-ink">{c.first_name} {c.last_name}</span>
                  <span className="text-ink-3">{c.email || c.phone}</span>
                  {c.tags?.length > 0 && (
                    <span className="text-ink-3 bg-surface-3 px-1 rounded">{c.tags[0]}</span>
                  )}
                </label>
              );
            })
          )}
        </div>
      )}
      {sel.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs text-ink-3">{sel.length} contact{sel.length > 1 ? "s" : ""} selected</p>
          <div className="flex flex-wrap gap-1.5">
            {sel.map((c) => (
              <span key={c.id} className="inline-flex items-center gap-1 rounded-md bg-surface-3 px-1.5 py-0.5 text-xs text-ink-2">
                {contactLabel(c)}
                <button
                  type="button"
                  onClick={() => toggle(c)}
                  aria-label={`Remove ${contactLabel(c)}`}
                  className="text-ink-4 hover:text-ink"
                >
                  <X aria-hidden="true" className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
