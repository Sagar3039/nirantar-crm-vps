/**
 * The "AI" button beside a text box (docs/vps/AI_ASSIST.md). Hidden unless VITE_AI_ASSIST=on; greyed out with the
 * reason when AI is not set up / switched off / not in the plan. Opens AiAssistPanel in the shared AI card
 * (AiCard.jsx): same layer, edges, Esc / click-outside and "one AI card at a time" as the conversation tools and Ctrl+J.
 *
 *   <AiAssistMenu value={text} onChange={setText} surface="campaigns" channel="email" field="subject" subjectSource={body} />
 * `onChange` gets the new full text (never called unless the person picks Replace / Insert).
 * `resetKey`: when it changes (another contact, another channel) an open card closes and its request stops.
 * `side`: where the card opens ("bottom" by default; "top" for a composer at the bottom of the screen). It flips when
 * there is no room.
 */
import React, { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { Popover, PopoverTrigger } from "@radix-ui/react-popover";
import { cn } from "@/lib/utils";
import AiAssistPanel from "./AiAssistPanel";
import { AiCardContent, useAiSurface } from "./AiCard";
import { useAiAssistStatus } from "./useAiAssist";
import { useTranslation } from "@/i18n/react";

export default function AiAssistMenu({ accountId, value, onChange, surface = "general", channel, field = "body", subjectSource, conversation, draftAction = null, label = "", className = "", align = "end", side = "bottom", resetKey = "", disabled = false }) {
  const { t } = useTranslation("ai");
  const { flag, accountId: acc, reason } = useAiAssistStatus(accountId);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
  // Opened by Ctrl+J from a rich-text editor (AiAssistProvider sets trigger.__aiReturnTo): focus goes back there.
  const returnTo = useRef(null);
  const onOpenChange = (next) => {
    if (next) {
      returnTo.current = triggerRef.current?.__aiReturnTo || null;
      if (triggerRef.current) triggerRef.current.__aiReturnTo = null;
    }
    setOpen(next);
  };
  const returnFocus = () => {
    const to = returnTo.current;
    returnTo.current = null;
    (to?.isConnected ? to : triggerRef.current)?.focus();
  };
  const focusRef = useAiSurface(open, () => setOpen(false));
  useEffect(() => { setOpen(false); }, [resetKey]);
  if (!flag || !acc) return null;
  const title = reason || t("assist.menu.button_title");
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          aria-label={label ? undefined : t("assist.menu.button_label")}
          aria-haspopup="dialog"
          title={title}
          disabled={disabled}
          data-ai-assist-trigger=""
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40",
            open && "bg-surface-3 text-ink",
            reason && "opacity-60",
            className,
          )}
        >
          <Sparkles aria-hidden="true" className="h-4 w-4" />
          {label ? <span>{label}</span> : null}
        </button>
      </PopoverTrigger>
      {open ? (
        <AiCardContent label={t("assist.panel.title")} kind="menu" side={side} align={align} focusRef={focusRef} returnFocus={returnFocus} layerFrom={() => triggerRef.current}>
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
            onDone={() => { focusRef.current = "trigger"; setOpen(false); }}
          />
        </AiCardContent>
      ) : null}
    </Popover>
  );
}
