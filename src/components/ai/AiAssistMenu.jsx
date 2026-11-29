/**
 * The "AI" button beside a text box (docs/vps/AI_ASSIST.md). Hidden unless VITE_AI_ASSIST=on; greyed out with the
 * reason when AI is not set up / switched off / not in the plan. Opens AiAssistPanel in a popover.
 *
 *   <AiAssistMenu value={text} onChange={setText} surface="campaigns" channel="email" field="subject" subjectSource={body} />
 * `onChange` gets the new full text (never called unless the person picks Replace / Insert).
 */
import React, { useState } from "react";
import { Sparkles } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import AiAssistPanel from "./AiAssistPanel";
import { useAiAssistStatus } from "./useAiAssist";

export default function AiAssistMenu({ accountId, value, onChange, surface = "general", channel, field = "body", subjectSource, conversation, draftAction = null, label = "", className = "", align = "end", disabled = false }) {
  const { flag, accountId: acc, reason } = useAiAssistStatus(accountId);
  const [open, setOpen] = useState(false);
  if (!flag || !acc) return null;
  const title = reason || "AI Assist: rewrite, fix, shorten, translate (Ctrl+J)";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label ? undefined : "AI assist"}
          aria-haspopup="dialog"
          title={title}
          disabled={disabled}
          data-ai-assist-trigger=""
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40",
            reason && "opacity-60",
            className,
          )}
        >
          <Sparkles aria-hidden="true" className="h-4 w-4" />
          {label ? <span>{label}</span> : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align={align} className="w-[min(92vw,360px)] p-0">
        <AiAssistPanel
          accountId={acc}
          value={value}
          onApply={onChange}
          surface={surface}
          channel={channel}
          field={field}
          subjectSource={subjectSource}
          conversation={conversation}
          draftAction={draftAction}
          reason={reason}
          onDone={() => setOpen(false)}
          autoFocus
        />
      </PopoverContent>
    </Popover>
  );
}
