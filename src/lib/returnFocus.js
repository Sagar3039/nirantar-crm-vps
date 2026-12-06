/**
 * Focus goes back to the control that opened a Radix Dialog / Sheet.
 *
 * Radix returns focus on close only to its own <DialogTrigger>. The app opens every dialog from a plain button
 * (`open` state), so after Escape, the X or Cancel focus fell to <body> and a keyboard user had to Tab from the top of
 * the page again (found 2026-12-06 when the dialogs moved from useDialogKeys to Radix). These handlers remember what
 * had focus when the dialog opened and put focus back there when it closes, unless something else already took it
 * (a trigger, or a handler of the caller that prevented the default).
 *
 * When the opener is gone by then (a menu item: the menu closed as the dialog opened), focus goes to the last control
 * focused before it that is still on the page (the menu's button).
 */
const HISTORY = 6;
const recent = []; // elements focused outside any dialog, newest first
const inDialog = (el) => Boolean(el?.closest?.('[role="dialog"],[role="alertdialog"]'));

if (typeof document !== "undefined") {
  document.addEventListener("focusin", (e) => {
    const el = e.target;
    if (!el || el === document.body || inDialog(el)) return;
    const at = recent.indexOf(el);
    if (at >= 0) recent.splice(at, 1);
    recent.unshift(el);
    recent.length = Math.min(recent.length, HISTORY);
  }, true);
}

/** Where focus should go back to, best first: what had focus at open, then recent controls outside dialogs. */
export function openerCandidates(active, history = recent, doc = globalThis.document) {
  const out = [];
  if (active && active !== doc?.body) out.push(active); // may sit in another dialog (a confirm opened from a dialog)
  for (const el of history) if (!out.includes(el)) out.push(el);
  return out;
}

/** The first candidate still on the page that can take focus, or null. */
export function pickOpener(candidates) {
  return candidates.find((el) => el?.isConnected && typeof el.focus === "function" && !el.disabled) || null;
}

export function returnFocusHandlers(openerRef, { onOpenAutoFocus, onCloseAutoFocus } = {}, doc = globalThis.document) {
  return {
    onOpenAutoFocus(event) {
      openerRef.current = openerCandidates(doc?.activeElement, recent, doc);
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus(event) {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented) return;
      // Radix skips onOpenAutoFocus when a field with autoFocus already took focus: then the recent controls decide
      // (focus stayed inside the dialog while it was open, so they are the ones from before it opened)
      const candidates = openerRef.current || openerCandidates(null, recent, doc);
      openerRef.current = null;
      // after Radix's own handler (it prevents the default and focuses its trigger, if there is one)
      queueMicrotask(() => {
        const now = doc?.activeElement;
        if (now && now !== doc.body) return;
        pickOpener(candidates)?.focus({ preventScroll: true });
      });
    },
  };
}
