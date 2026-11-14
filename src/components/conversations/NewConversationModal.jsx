import { useState, useEffect } from "react";
import { X, Search, Building2 } from "lucide-react";

export default function NewConversationModal({ contacts = [], onPick, onClose }) {
  const [q, setQ] = useState("");
  const list = contacts.filter(c => {
    const corpus = `${c.first_name || ""} ${c.last_name || ""} ${c.phone || ""} ${c.email || ""} ${c.company || ""} ${c.business_name || ""}`.toLowerCase();
    return corpus.includes(q.trim().toLowerCase());
  }).slice(0, 50);

  useEffect(() => {
    const handleEsc = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="new-conv-title" className="flex max-h-[75vh] w-[440px] max-w-full flex-col overflow-hidden rounded-xl border border-line-2 bg-surface-1 shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div>
            <h3 id="new-conv-title" className="text-[15px] font-semibold text-ink">New Conversation</h3>
            <p className="text-[12.5px] text-ink-3">Pick a contact to open a thread with them.</p>
          </div>
          <button aria-label="Close" type="button" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg text-ink-3 hover:bg-surface-3 hover:text-ink">
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>
        <div className="border-b border-line px-5 py-3">
          <div className="flex h-9 items-center gap-2 rounded-lg border border-line-2 bg-surface-2 px-3 focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/30">
            <Search aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
            <input
              autoFocus
              aria-label="Search contacts"
              value={q}
              onChange={e => setQ(e.target.value)}
              placeholder="Search name, phone or company…"
              className="flex-1 bg-transparent text-[13px] text-ink placeholder:text-ink-4 focus-visible:outline-none"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-1.5">
          {list.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-ink-3">No contacts match your search.</p>
          ) : list.map(c => {
            const bName = c.company || c.business_name;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => { onPick(c); onClose(); }}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-surface-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="truncate text-[13px] font-medium text-ink">
                      {`${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "Unnamed Contact"}
                    </p>
                    {bName && (
                      <span className="inline-flex max-w-[130px] items-center gap-1 truncate text-[12px] text-ink-4">
                        <Building2 aria-hidden="true" className="h-3 w-3 flex-shrink-0" />
                        <span className="truncate">{bName}</span>
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[12px] text-ink-3 tabular-nums">
                    {c.phone || c.email || "No direct phone"}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}