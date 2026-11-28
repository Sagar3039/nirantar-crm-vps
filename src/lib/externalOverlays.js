/**
 * Windows that other services draw on top of our page (today: the Google Drive picker). They are added straight to
 * <body>, outside our dialogs, so an open modal dialog would otherwise
 *  - leave them unclickable (the dialog turns pointer events off on <body>, and that is inherited), and
 *  - treat a click inside them as a click "outside" and close itself (and the bulk dialog under it).
 * index.css turns pointer events back on for these selectors; the dialog / sheet components call
 * `keepOpenForExternalOverlay` from their outside-click handlers.
 */
export const EXTERNAL_OVERLAY_SELECTOR = ".picker-dialog, .picker-dialog-bg, [data-external-overlay]";

/** True when the event happened inside a window drawn by another service. */
export function isExternalOverlayTarget(target) {
  if (!target || typeof target.closest !== "function") return false;
  return Boolean(target.closest(EXTERNAL_OVERLAY_SELECTOR));
}

/**
 * Wraps a Radix outside-interaction handler (onPointerDownOutside / onInteractOutside / onFocusOutside): an
 * interaction inside an external window never dismisses the dialog; anything else goes to the caller's handler.
 */
export function keepOpenForExternalOverlay(handler) {
  return (event) => {
    const target = event?.detail?.originalEvent?.target || event?.target;
    if (isExternalOverlayTarget(target)) {
      event.preventDefault();
      return;
    }
    handler?.(event);
  };
}
