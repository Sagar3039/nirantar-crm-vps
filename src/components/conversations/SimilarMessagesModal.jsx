import { Sparkles, X, MessageSquareQuote } from "lucide-react";

/**
 * "Same question" groups: conversations whose latest customer message asks the same thing. Picking a group ticks all
 * of its conversations in the inbox so the bulk bar (SMS, email, tag, workflow…) can act on them together.
 */
export default function SimilarMessagesModal({ open, onClose, groups = [], onSelectGroup }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label="Group by question">
      <div className="bg-card border border-border rounded-xl w-full max-w-lg max-h-[80vh] flex flex-col shadow-2xl animate-in zoom-in-95 duration-150" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div className="flex items-center gap-2">
            <Sparkles aria-hidden="true" className="w-4 h-4 text-primary" />
            <div>
              <h3 className="text-sm font-semibold text-foreground">Group by question</h3>
              <p className="text-[11px] text-muted-foreground">Contacts whose latest message asks the same thing</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-muted-foreground hover:text-foreground cursor-pointer"><X aria-hidden="true" className="w-4 h-4" /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {groups.length === 0 ? (
            <div className="text-center py-10 space-y-2 text-muted-foreground">
              <MessageSquareQuote aria-hidden="true" className="w-8 h-8 mx-auto opacity-30" />
              <p className="text-sm font-semibold text-foreground">No repeated questions yet</p>
              <p className="text-xs">When two or more contacts ask the same thing, they show up here.</p>
            </div>
          ) : groups.map((g) => (
            <div key={g.id} className="rounded-xl border border-border p-3.5 space-y-2 hover:border-primary/40 transition-colors">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <p className="text-xs font-semibold text-foreground capitalize truncate">{g.label || "Similar messages"}</p>
                  <p className="text-xs text-muted-foreground line-clamp-2">“{g.sample}”</p>
                </div>
                <span className="flex-shrink-0 text-[11px] font-semibold bg-primary/10 text-primary rounded-full px-2 py-0.5">{g.size} contacts</span>
              </div>
              <div className="flex justify-end">
                <button type="button" onClick={() => onSelectGroup(g)} className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 cursor-pointer">
                  Select these {g.size}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
