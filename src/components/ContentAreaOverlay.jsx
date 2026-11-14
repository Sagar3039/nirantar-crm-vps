import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/**
 * A full-size overlay that covers only the page content area (right of the sidebar, below the top bar), so the main
 * sidebar stays visible. The agency and sub-account layouts provide the `#content-overlay-slot` element it renders into.
 * Outside a layout there is no slot, so it falls back to covering the whole screen.
 */
export default function ContentAreaOverlay({ children, className }) {
  const slot = typeof document !== "undefined" ? document.getElementById("content-overlay-slot") : null;
  if (slot) {
    return createPortal(<div className={cn("absolute inset-0", className)}>{children}</div>, slot);
  }
  return <div className={cn("fixed inset-0 z-50", className)}>{children}</div>;
}
