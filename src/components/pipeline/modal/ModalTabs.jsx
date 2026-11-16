import { useEffect, useRef } from "react";
import { Lock } from "lucide-react";
import { PageTabs } from "@/components/app/kit";

export const tabId = (base, key) => `${base}-tab-${key}`;
export const panelId = (base, key) => `${base}-panel-${key}`;

/**
 * The kit's PageTabs with the keyboard and ARIA pieces of the tabs pattern added: Left / Right / Home / End move
 * between tabs, only the active tab is in the Tab order, each tab names the panel it controls, and disabled tabs
 * (items[].disabled) show a lock, are announced as unavailable and call onBlocked(item) instead of switching.
 * Render each panel with id={panelId(idBase, key)} and aria-labelledby={tabId(idBase, key)}.
 */
export default function ModalTabs({ items, value, onChange, onBlocked, label, idBase, className }) {
  const ref = useRef(null);

  // PageTabs has no props for these attributes, so they are set on its buttons after every render.
  useEffect(() => {
    const list = ref.current?.querySelector('[role="tablist"]');
    if (!list) return;
    if (label) list.setAttribute("aria-label", label);
    list.querySelectorAll('[role="tab"]').forEach((el, i) => {
      const it = items[i];
      if (!it) return;
      el.id = tabId(idBase, it.key);
      el.setAttribute("aria-controls", panelId(idBase, it.key));
      el.tabIndex = it.key === value ? 0 : -1;
      if (it.disabled) {
        el.setAttribute("aria-disabled", "true");
        if (it.hint) el.title = it.hint;
      } else {
        el.removeAttribute("aria-disabled");
        el.removeAttribute("title");
      }
    });
  });

  const enabled = items.filter((it) => !it.disabled);

  const onKeyDown = (e) => {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key) || !enabled.length) return;
    if (!e.target.closest?.('[role="tab"]')) return;
    e.preventDefault();
    const idx = enabled.findIndex((it) => it.key === value);
    let next;
    if (e.key === "Home") next = enabled[0];
    else if (e.key === "End") next = enabled[enabled.length - 1];
    else next = enabled[(Math.max(0, idx) + (e.key === "ArrowRight" ? 1 : -1) + enabled.length) % enabled.length];
    if (next.key !== value) onChange(next.key);
    requestAnimationFrame(() => document.getElementById(tabId(idBase, next.key))?.focus());
  };

  return (
    <div ref={ref} onKeyDown={onKeyDown} className={className}>
      <PageTabs
        size="sm"
        value={value}
        items={items.map((it) => ({ key: it.key, label: it.label, count: it.count, icon: it.disabled ? Lock : it.icon }))}
        onChange={(key) => {
          const it = items.find((x) => x.key === key);
          if (it?.disabled) onBlocked?.(it);
          else if (key !== value) onChange(key);
        }}
      />
    </div>
  );
}
