import { useState } from "react";
import { httpsCallable } from "firebase/functions";
import { Bot, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { functions } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { StatusPill } from "@/components/app/kit";

const REASONS = {
  suggest_mode: "Agent is in suggest mode",
  outside_hours: "Outside business hours",
  handoff: "Customer asked for a person",
  dnd: "Contact has Do Not Disturb on",
  daily_cap: "Daily auto-reply limit reached",
};

function reasonText(reason) {
  return String(reason || "")
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => (r.startsWith("send_failed") ? `Auto-send failed: ${r.slice(13)}` : REASONS[r] || r))
    .join(" · ");
}

/**
 * A pending AI reply drafted by Conversation AI (an `AISuggestion` doc). Lets a person send it as-is,
 * edit then send, or dismiss it. Embed in a conversation thread:
 *   <AiSuggestionCard accountId={accountId} suggestion={doc} onDone={(status) => …} />
 * suggestion: { id, text, channel, agent_name, reason, status, created_at }
 */
export default function AiSuggestionCard({ accountId, suggestion, onDone, className = "" }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(suggestion?.text || "");
  const [busy, setBusy] = useState(null);

  if (!suggestion) return null;
  const pending = suggestion.status === "pending";

  const run = async (kind) => {
    setBusy(kind);
    try {
      if (kind === "send") {
        await httpsCallable(functions, "aiSuggestionSend")({ accountId, suggestionId: suggestion.id, ...(editing ? { text } : {}) });
        toast.success("Reply sent.");
        onDone?.("sent");
      } else {
        await httpsCallable(functions, "aiSuggestionDismiss")({ accountId, suggestionId: suggestion.id });
        onDone?.("dismissed");
      }
    } catch (err) {
      toast.error(err?.message || "Something went wrong. Try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`rounded-xl border border-line bg-surface-2 p-4 ${className}`}>
      <div className="flex items-center gap-2">
        <Bot aria-hidden="true" className="h-4 w-4 text-ink-3" />
        <p className="text-[12.5px] font-medium text-ink-2">Suggested reply{suggestion.agent_name ? ` · ${suggestion.agent_name}` : ""}</p>
        <StatusPill tone={pending ? "amber" : suggestion.status === "sent" ? "green" : "neutral"} className="ml-auto capitalize">
          {suggestion.status}
        </StatusPill>
      </div>
      {suggestion.reason ? <p className="mt-1 text-[12px] text-ink-3">{reasonText(suggestion.reason)}</p> : null}
      {editing ? (
        <Textarea
          aria-label="Edit suggested reply"
          className="mt-3 min-h-[96px]"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      ) : (
        <p className="mt-3 whitespace-pre-wrap text-[13.5px] text-ink">{suggestion.sent_text || suggestion.text}</p>
      )}
      {pending ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => run("send")} disabled={Boolean(busy) || (editing && !text.trim())}>
            {busy === "send" ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
            {editing ? "Send Edited Reply" : "Send Reply"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setEditing((v) => !v)} disabled={Boolean(busy)}>
            {editing ? "Cancel Edit" : "Edit"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => run("dismiss")} disabled={Boolean(busy)}>
            {busy === "dismiss" ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
            Dismiss
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export { reasonText };
