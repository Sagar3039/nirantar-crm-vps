/**
 * The icon column at the far right of Conversations (GHL): Contact, Associations, Opportunities, Tasks, Notes,
 * Appointments, Documents, Payments, Agent logs. A click opens that panel; a click on the open one closes the panel.
 * Keyboard: a toolbar with one tab stop; the arrow keys (Up / Down, or Left / Right when horizontal), Home and End move
 * between the icons; Enter / Space opens.
 */
import { useRef } from "react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { RAIL_IDS } from "./panelModel";
import { RAIL_ICONS } from "./railRegistry";

/** views: the icons to show (the contact page leaves "contact" out: its details are always on the left). */
export default function RightRail({ view, open, onPick, orientation = "vertical", className, views = RAIL_IDS }) {
  const { t } = useTranslation("conversations");
  const refs = useRef({});
  const current = open ? view : null;
  const focusable = views.includes(current) ? current : views[0];

  const keys = (e) => {
    const prev = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
    const next = orientation === "vertical" ? "ArrowDown" : "ArrowRight";
    const i = views.indexOf(document.activeElement?.dataset?.rail);
    let j = null;
    if (e.key === next) j = (i + 1) % views.length;
    if (e.key === prev) j = (i - 1 + views.length) % views.length;
    if (e.key === "Home") j = 0;
    if (e.key === "End") j = views.length - 1;
    if (j === null) return;
    e.preventDefault();
    refs.current[views[j]]?.focus();
  };

  return (
    <div
      role="toolbar"
      aria-label={t("panel.rail.label")}
      aria-orientation={orientation}
      onKeyDown={keys}
      data-testid="right-rail"
      className={cn(
        orientation === "vertical"
          ? "flex w-12 flex-shrink-0 flex-col items-center gap-1 border-l border-line bg-canvas py-2"
          : "flex flex-shrink-0 items-center gap-1 overflow-x-auto border-b border-line px-2 py-1.5",
        className,
      )}
    >
      {views.map((id) => {
        const Icon = RAIL_ICONS[id];
        const active = current === id;
        const label = t(`panel.rail.${id}`);
        return (
          <button
            key={id}
            ref={(el) => { refs.current[id] = el; }}
            type="button"
            data-rail={id}
            aria-pressed={active}
            aria-label={label}
            title={label}
            tabIndex={id === focusable ? 0 : -1}
            onClick={() => onPick(id)}
            className={cn(
              "grid h-9 w-9 flex-shrink-0 place-items-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
              active ? "bg-primary/15 text-primary" : "text-ink-3 hover:bg-surface-3 hover:text-ink",
            )}
          >
            <Icon aria-hidden="true" className="h-[18px] w-[18px]" />
          </button>
        );
      })}
    </div>
  );
}
