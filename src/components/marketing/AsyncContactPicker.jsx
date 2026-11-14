import { useState, useEffect, useRef } from "react";
import { collection, query, where, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";

export default function AsyncContactPicker({ accountId, onChange, selected }) {
  const [q, setQ] = useState("");
  const [matches, setMatches] = useState([]);
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef(null);
  const [sel, setSel] = useState(selected || []);

  const sync = (list) => { if (onChange) onChange(list); else setSel(list); };

  const toggle = (c) => {
    const next = sel.find((x) => x.id === c.id) ? sel.filter((x) => x.id !== c.id) : [...sel, c];
    sync(next);
  };

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const val = q.trim();
    if (val.length < 2) { setMatches([]); return; }
    debounceRef.current = setTimeout(async () => {
      setLoading(true);
      try {
        const snap = await getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId)));
        const lower = val.toLowerCase();
        setMatches(
          snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((c) =>
            (c.first_name || "").toLowerCase().includes(lower) ||
            (c.last_name || "").toLowerCase().includes(lower) ||
            (c.email || "").toLowerCase().includes(lower) ||
            (c.phone || "").includes(lower)
          ).slice(0, 20)
        );
      } catch (err) {
        console.warn("AsyncContactPicker: search query failed:", err);
      }
      setLoading(false);
    }, 300);
    return () => clearTimeout(debounceRef.current);
  }, [q, accountId]);

  const show = q.trim().length >= 2 || matches.length > 0;

  return (
    <div className="space-y-2">
      <input
        type="text"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search contacts by name, email, or phone…"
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
              const isSel = sel.find((x) => x.id === c.id);
              return (
                <label key={c.id} className="flex items-center gap-2 px-3 py-1.5 hover:bg-surface-2 cursor-pointer text-xs">
                  <input type="checkbox" checked={!!isSel} onChange={() => toggle(c)} className="rounded text-primary h-3.5 w-3.5" />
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
        <p className="text-xs text-ink-3">{sel.length} contact{sel.length > 1 ? "s" : ""} selected</p>
      )}
    </div>
  );
}
