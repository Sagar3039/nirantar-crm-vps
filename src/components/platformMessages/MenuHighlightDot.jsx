import { highlightFor } from "@/lib/platformEventsModel";
import { useMenuHighlights } from "./menuHighlights";

/**
 * A "New" mark on a sidebar link that a highlight names (options.menu_path). It clears once the person opens that
 * page (PlatformMessagesHost marks the highlight clicked).
 */
export default function MenuHighlightDot({ path, iconOnly = false }) {
  const h = highlightFor(useMenuHighlights(), path);
  if (!h) return null;
  if (iconOnly) return <span aria-label="New" title={h.title} className="absolute right-1 top-1 h-2 w-2 rounded-full bg-primary" />;
  return (
    <span title={h.title} className="ml-auto rounded-full border border-primary/30 bg-primary/15 px-1.5 text-[10.5px] font-semibold leading-4 text-blue-300">
      New<span className="sr-only">: {h.title}</span>
    </span>
  );
}
