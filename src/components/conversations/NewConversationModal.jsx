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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]" onClick={onClose}>
      <div className="bg-card rounded-2xl w-[440px] max-h-[75vh] flex flex-col shadow-2xl border border-border overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border bg-card">
          <h3 className="text-sm font-bold text-foreground">New conversation</h3>
          <button type="button" onClick={onClose} className="p-1 hover:bg-muted rounded text-muted-foreground hover:text-foreground">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-5 py-3 border-b border-border bg-card">
          <div className="flex items-center gap-2 border border-input rounded-xl px-3 py-2 bg-muted/30">
            <Search className="w-3.5 h-3.5 text-muted-foreground" />
            <input
              autoFocus
              value={q}
              onChange={e => setQ(e.target.value)}
              placeholder="Search contacts, phone, or company..."
              className="flex-1 text-xs outline-none bg-transparent text-foreground placeholder:text-muted-foreground"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-border/60">
          {list.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-8">No contacts found</p>
          ) : list.map(c => {
            const bName = c.company || c.business_name;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => { onPick(c); onClose(); }}
                className="w-full text-left px-5 py-2.5 hover:bg-muted/50 transition-colors flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-xs font-semibold text-foreground truncate">
                      {`${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "Unnamed Contact"}
                    </p>
                    {bName && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-medium text-primary bg-primary/10 px-1.5 py-0.2 rounded truncate max-w-[130px]">
                        <Building2 className="w-2.5 h-2.5 flex-shrink-0" />
                        <span className="truncate">{bName}</span>
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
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