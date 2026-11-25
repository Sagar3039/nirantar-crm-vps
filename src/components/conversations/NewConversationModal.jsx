import { useState } from "react";
import { Building2, Users } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { SearchInput, EmptyState } from "@/components/app/kit";
import useContactSearch from "@/components/conversations/useContactSearch";

/** `contactsComplete` false: `contacts` are only the newest of many - the server finds the others as you type. */
export default function NewConversationModal({ accountId, contacts = [], contactsComplete = true, onPick, onClose }) {
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const { results, searching } = useContactSearch(accountId, q, { enabled: !contactsComplete, max: 50 });
  const matches = contacts.filter(c => {
    const corpus = `${c.first_name || ""} ${c.last_name || ""} ${c.phone || ""} ${c.email || ""} ${c.company || ""} ${c.business_name || ""}`.toLowerCase();
    return corpus.includes(term);
  });
  const list = [...new Map([...results, ...matches].map((c) => [c.id, c])).values()].slice(0, 50);

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] max-w-md flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">Start Conversation</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">Pick a contact to open a thread with them.</DialogDescription>
        </div>
        <div className="border-b border-line px-5 py-3">
          <SearchInput
            autoFocus
            size="md"
            value={q}
            onChange={setQ}
            placeholder="Search name, phone or company…"
            aria-label="Search contacts"
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {list.length === 0 && searching ? (
            <p role="status" className="py-8 text-center text-[12.5px] text-ink-3">Searching contacts…</p>
          ) : list.length === 0 ? (
            <EmptyState
              compact
              icon={Users}
              title={q.trim() ? "No contacts match your search" : "No contacts yet"}
              body={q.trim() ? "Try a different name, phone number or company." : "Add a contact first, then start a conversation with them here."}
            />
          ) : list.map(c => {
            const bName = c.company || c.business_name;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => { onPick(c); onClose(); }}
                className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-surface-3 focus-visible:bg-surface-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="truncate text-[13px] font-medium text-ink">
                      {`${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "Unnamed Contact"}
                    </p>
                    {bName && (
                      <span className="inline-flex max-w-[130px] items-center gap-1 truncate text-[12px] text-ink-4">
                        <Building2 aria-hidden="true" className="h-3 w-3 shrink-0" />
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
        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          <p className="mr-auto text-[12px] text-ink-3 tabular-nums">
            {!contactsComplete && !term ? "Newest contacts. Type to find any other."
              : list.length === 50 ? "Showing first 50 matches" : `${list.length} contact${list.length === 1 ? "" : "s"}`}
          </p>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
