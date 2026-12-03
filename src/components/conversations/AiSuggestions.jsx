import { useEffect, useState } from "react";
import AiSuggestionCard from "@/components/marketing/ai/AiSuggestionCard";
import { loadPendingSuggestions } from "@/lib/appsLists";
import { watchLive } from "@/lib/liveUpdates";

/**
 * Pending Conversation AI drafts for one contact (AISuggestion docs written by functions/src/growth/aiAgents.js),
 * shown at the end of the conversation thread with Send / Edit / Dismiss. Sending or dismissing goes through the
 * aiSuggestionSend / aiSuggestionDismiss callables; the doc then leaves "pending" and disappears from this list.
 */
export default function AiSuggestions({ accountId, contactId }) {
  const [items, setItems] = useState([]);

  useEffect(() => {
    setItems([]);
    if (!accountId || !contactId) return undefined;
    // the live-update stream says when a suggestion changed, then the drafts are re-read
    let alive = true;
    const tick = () => loadPendingSuggestions(accountId, contactId).then((rows) => alive && setItems(rows)).catch(() => alive && setItems([]));
    tick();
    const off = watchLive(accountId, "ai", tick, { match: (ev) => ev.type === "resync" || ev.entity_type === "ai_suggestion" });
    return () => { alive = false; off(); };
  }, [accountId, contactId]);

  if (!items.length) return null;
  return (
    <div className="mt-3 space-y-2" data-testid="ai-suggestions">
      {items.map((s) => (
        <AiSuggestionCard
          key={s.id}
          accountId={accountId}
          suggestion={s}
          onDone={() => setItems((prev) => prev.filter((x) => x.id !== s.id))}
        />
      ))}
    </div>
  );
}
