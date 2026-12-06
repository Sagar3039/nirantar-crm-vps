/**
 * Keyboard behaviour for a hand-built dialog or drawer (one that does not use the Radix <Dialog> in components/ui):
 * focus moves into it when it opens, Tab and Shift+Tab stay inside it, Escape closes it, and focus goes back to the
 * control that opened it when it closes. Put the returned ref on the element with role="dialog".
 *
 *   const dialogRef = useDialogKeys(onClose);
 *   <div role="dialog" aria-modal="true" ref={dialogRef}>…</div>
 *
 * New dialogs should use <Dialog>/<FormDialog>, which do this already; this hook is for the older hand-built ones.
 */
import { useEffect, useRef } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusableIn(root) {
  if (!root) return [];
  return [...root.querySelectorAll(FOCUSABLE)].filter((el) => !el.closest("[hidden],[inert]") && el.getClientRects().length > 0);
}

/** What a key press inside the dialog should do: "close", "first", "last" or null (let the browser handle it). */
export function dialogKeyAction(key, shiftKey, active, first, last) {
  if (key === "Escape") return "close";
  if (key !== "Tab" || !first) return null;
  if (shiftKey && (active === first || !active)) return "last";
  if (!shiftKey && active === last) return "first";
  return null;
}

// The last element focused outside any dialog. A dialog with an autoFocus field has already taken focus when the
// effect below runs (React focuses it while committing), so document.activeElement is then inside the dialog and the
// control that opened it would be lost: focus fell to <body> on close (QA round 3, Add Contact on production).
let lastOutside = null;
if (typeof document !== "undefined") {
  document.addEventListener("focusin", (e) => {
    if (!e.target?.closest?.('[role="dialog"]')) lastOutside = e.target;
  }, true);
}

/** The control to give focus back to: the focused element, or the last one outside a dialog when focus is inside. */
export function openerFor(root, active = typeof document !== "undefined" ? document.activeElement : null, outside = lastOutside) {
  if (active && root?.contains?.(active)) return outside || null;
  return active || outside || null;
}

export function useDialogKeys(onClose, { active = true } = {}) {
  const ref = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!active) return undefined;
    const root = ref.current;
    if (!root) return undefined;
    const opener = openerFor(root);
    if (!root.contains(document.activeElement)) {
      const [first] = focusableIn(root);
      if (first) first.focus({ preventScroll: true });
      else {
        if (!root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
        root.focus({ preventScroll: true });
      }
    }
    const onKey = (e) => {
      if (e.defaultPrevented) return;
      // a menu or popover open inside the dialog handles its own Escape
      if (e.key === "Escape" && e.target?.closest?.('[role="menu"],[role="listbox"],[data-radix-popper-content-wrapper]')) return;
      const items = focusableIn(root);
      const action = dialogKeyAction(e.key, e.shiftKey, document.activeElement, items[0], items[items.length - 1]);
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      if (action === "close") closeRef.current?.();
      else if (action === "first") items[0].focus();
      else items[items.length - 1].focus();
    };
    root.addEventListener("keydown", onKey);
    return () => {
      root.removeEventListener("keydown", onKey);
      if (opener && typeof opener.focus === "function" && document.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, [active]);

  return ref;
}
