/**
 * The one shell every AI surface uses (docs/vps/AI_ASSIST.md, "In the page"): the conversation toolbar's results, the
 * ✦ menu beside a text box and Ctrl+J. A floating card (Radix popover, portalled to <body>) on the AI layer
 * (AI_LAYER), kept AI_CARD_EDGE px inside the window, no taller than the room on its side; header (title + close),
 * a body that scrolls, a footer whose buttons stay in view. Same open / close everywhere:
 *   - Esc or the close button closes and puts focus back on what opened it;
 *   - a click outside closes, but not while the person is still dragging a selection that started in the card, nor on
 *     the card's own triggers;
 *   - only one AI card is open at a time (aiSurfaces): opening one closes the other, which also aborts its request.
 * Shared states: AiLoading, AiError, AiEmpty.
 */
import React, { useEffect, useId, useRef, useState } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { ArrowLeft, Loader2, RotateCcw, Sparkles, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { AI_CARD_EDGE, AI_CARD_MAX_HEIGHT, AI_LAYER, aiCardWidth, aiLayerFor, aiSurfaces, keepOpenOnOutside } from "@/lib/aiAssistModel";

// English copy of the default footer note (shown translated: ai:assist.card.note).
export const AI_NOTE = "AI suggestions only. Nothing is sent until you click Send.";

const iconBtn = "grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary";

/**
 * Joins the "one AI card at a time" rule while `open`. close(reason) is called when another card opens. Returns
 * focusRef: what onCloseAutoFocus should do ("trigger" by default; "none" after a click outside or another card).
 */
export function useAiSurface(open, close) {
  const id = useId();
  const closeRef = useRef(close);
  closeRef.current = close;
  const focusRef = useRef("trigger");
  useEffect(() => {
    if (!open) return undefined;
    focusRef.current = "trigger";
    aiSurfaces.open(id, () => { focusRef.current = "none"; closeRef.current?.("replaced"); });
    return () => aiSurfaces.release(id);
  }, [open, id]);
  return focusRef;
}

/**
 * The card itself (use inside <Popover> from @radix-ui/react-popover or @/components/ui/popover).
 *   label        accessible name of the card
 *   kind         "composer" (as wide as the composer) | "menu" (360 px)
 *   focusRef     from useAiSurface
 *   returnFocus  () => focus what opened the card (Esc / close / "Use")
 *   isTrigger    (target) => true for the card's own triggers (clicking one switches instead of closing)
 *   outsideFocus after a click outside: "none" (focus stays where the person clicked) | "trigger" (modal cards)
 *   layerFrom    () => the element the card opens from (its button / text box): when that sits in a layer above the AI
 *                layer (a z-[60] panel, the dialer), the card goes one above it instead of opening underneath
 */
export const AiCardContent = React.forwardRef(function AiCardContent(
  { label, kind = "menu", focusRef, returnFocus, isTrigger, outsideFocus = "none", layerFrom, className, style, side = "top", align = "start", children, onInteractOutside, onOpenAutoFocus, onCloseAutoFocus, ...props },
  ref,
) {
  const inner = useRef(null);
  // Worked out once when the card opens (it is mounted only while open).
  const [zIndex] = useState(() => {
    try {
      const el = layerFrom?.();
      return el ? aiLayerFor(el) : AI_LAYER.zIndex;
    } catch { return AI_LAYER.zIndex; }
  });
  const pressedInside = useRef(false); // a press (e.g. selecting text) started in the card and is not released yet
  useEffect(() => {
    const up = () => { pressedInside.current = false; };
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => { window.removeEventListener("pointerup", up, true); window.removeEventListener("pointercancel", up, true); };
  }, []);
  const setRefs = (node) => {
    inner.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  };
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        ref={setRefs}
        aria-label={label}
        data-ai-card=""
        side={side}
        align={align}
        sideOffset={8}
        collisionPadding={AI_CARD_EDGE}
        avoidCollisions
        sticky="always"
        className={cn(
          AI_LAYER.className,
          "flex flex-col overflow-hidden rounded-xl border border-line-2 bg-surface-1 text-ink outline-none",
          "shadow-[0_16px_48px_-12px_var(--shade-70),inset_0_1px_0_var(--edge-2)]",
          "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98] data-[side=top]:slide-in-from-bottom-1 data-[side=bottom]:slide-in-from-top-1",
          className,
        )}
        style={{ width: aiCardWidth(kind), maxHeight: AI_CARD_MAX_HEIGHT, ...(zIndex !== AI_LAYER.zIndex ? { zIndex } : null), ...style }}
        onPointerDownCapture={() => { pressedInside.current = true; }}
        onOpenAutoFocus={(e) => {
          onOpenAutoFocus?.(e);
          if (e.defaultPrevented) return;
          // Start on the card's main action when it marks one; otherwise Radix focuses the first control.
          const first = inner.current?.querySelector("[data-ai-autofocus]:not(:disabled)");
          if (first) { e.preventDefault(); first.focus(); }
        }}
        onInteractOutside={(e) => {
          const target = e.detail?.originalEvent?.target || e.target;
          if (keepOpenOnOutside({ selecting: pressedInside.current, targetIsTrigger: Boolean(target && isTrigger?.(target)) })) {
            e.preventDefault();
            return;
          }
          onInteractOutside?.(e);
          if (!e.defaultPrevented && focusRef) focusRef.current = outsideFocus; // non-modal: the person went elsewhere, leave focus there
        }}
        onCloseAutoFocus={(e) => {
          onCloseAutoFocus?.(e);
          e.preventDefault();
          const where = focusRef?.current || "trigger";
          if (focusRef) focusRef.current = "trigger";
          if (where === "trigger") returnFocus?.();
        }}
        {...props}
      >
        {children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
});

/** Title row: ✦ + title (+ back), close on the right. */
export function AiCardHeader({ title, onClose, onBack, closeLabel: closeLabelProp, titleId }) {
  const { t } = useTranslation("ai");
  const closeLabel = closeLabelProp ?? t("assist.card.close");
  return (
    <div className="flex shrink-0 items-center gap-1.5 border-b border-line px-2.5 py-1.5">
      {onBack ? (
        <button type="button" aria-label={t("assist.card.back")} onClick={onBack} className={iconBtn}>
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
        </button>
      ) : (
        <Sparkles aria-hidden="true" className="ml-1 h-3.5 w-3.5 shrink-0 text-ink-3" />
      )}
      <h2 id={titleId} className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">{title}</h2>
      {onClose ? (
        <button type="button" aria-label={closeLabel} onClick={onClose} className={iconBtn}>
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}

/** The part that scrolls. */
export function AiCardBody({ children, className, busy, ...props }) {
  return (
    <div className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2.5", className)} aria-busy={busy || undefined} {...props}>
      {children}
    </div>
  );
}

/** Buttons (always in view) and the small print. */
export function AiCardFooter({ children, note: noteProp }) {
  const { t } = useTranslation("ai");
  const note = noteProp === undefined ? t("assist.card.note") : noteProp;
  return (
    <div className="shrink-0 border-t border-line px-3 py-2">
      {children ? <div className="flex flex-wrap items-center gap-1.5">{children}</div> : null}
      {note ? <p className={cn("text-[11.5px] leading-snug text-ink-4", children && "mt-1.5")}>{note}</p> : null}
    </div>
  );
}

export function AiLoading({ label: labelProp }) {
  const { t } = useTranslation("ai");
  const label = labelProp ?? t("assist.card.writing");
  return (
    <p role="status" className="flex items-center gap-1.5 py-1 text-[12.5px] text-ink-3">
      <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />{label}
    </p>
  );
}

export function AiError({ message, onRetry }) {
  const { t } = useTranslation("ai");
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
      <p className="min-w-0 flex-1 whitespace-pre-wrap">{message}</p>
      {onRetry ? (
        <button type="button" onClick={onRetry} className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-ink-2 hover:bg-surface-3 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
          <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />{t("assist.try_again")}
        </button>
      ) : null}
    </div>
  );
}

export function AiEmpty({ children }) {
  return <p className="py-1 text-[12.5px] text-ink-3">{children}</p>;
}
