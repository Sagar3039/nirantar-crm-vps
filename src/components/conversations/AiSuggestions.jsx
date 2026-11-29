import { useEffect, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import AiSuggestionCard from "@/components/marketing/ai/AiSuggestionCard";
import { listsOnVps, loadPendingSuggestions } from "@/lib/appsLists";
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
    if (listsOnVps("ai", accountId)) {
      // VPS: no Firestore listener; the live-update stream says when a suggestion changed, then the drafts are re-read.
      let alive = true;
      const tick = () => loadPendingSuggestions(accountId, contactId).then((rows) => alive && setItems(rows)).catch(() => alive && setItems([]));
      tick();
      const off = watchLive(accountId, "ai", tick, { match: (ev) => ev.type === "resync" || ev.entity_type === "ai_suggestion" });
      return () => { alive = false; off(); };
    }
    const q = query(
      collection(db, "AISuggestion"),
      where("sub_account_id", "==", accountId),
      where("contact_id", "==", contactId),
      where("status", "==", "pending"),
    );
    return onSnapshot(
      q,
      (snap) => {
        const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        rows.sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
        setItems(rows);
      },
      () => setItems([]), // no access / not deployed yet: show nothing
    );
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
