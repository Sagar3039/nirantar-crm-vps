import { useMemo, useRef, useState } from "react";
import { Clock, Search, Smile } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { EMOJI_CATEGORIES, emojiName, loadRecentEmojis, rememberEmoji, searchEmojis } from "@/lib/emojiData";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";

/**
 * Emoji button + picker. The panel is portaled (Radix Popover), so it isn't clipped by an overflow-hidden message box
 * and works inside dialogs. Search, recently used, categories; the picker stays open for several picks (Esc closes).
 */
export default function EmojiPickerDropdown({ onSelect, className, triggerClassName, disabled = false, align = "start", side = "top" }) {
  const { t } = useTranslation("snippets");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [hover, setHover] = useState(null);
  const [recent, setRecent] = useState(() => loadRecentEmojis());
  const [active, setActive] = useState(recent.length ? "recent" : EMOJI_CATEGORIES[0].id);
  const scrollRef = useRef(null);
  const sectionRefs = useRef({});

  const sections = useMemo(() => {
    if (query.trim()) return [{ id: "search", name: "Search results", emojis: searchEmojis(query) }];
    const base = EMOJI_CATEGORIES.map((c) => ({ id: c.id, name: c.name, emojis: c.emojis }));
    return recent.length ? [{ id: "recent", name: "Recently used", emojis: recent.map((e) => [e, emojiName(e)]) }, ...base] : base;
  }, [query, recent]);

  const pick = (emoji) => {
    onSelect?.(emoji);
    setRecent(rememberEmoji(emoji));
  };

  const jump = (id) => {
    setQuery("");
    setActive(id);
    requestAnimationFrame(() => {
      const el = sectionRefs.current[id];
      if (el && scrollRef.current) scrollRef.current.scrollTop = el.offsetTop - scrollRef.current.offsetTop;
    });
  };

  const onScroll = () => {
    if (query.trim() || !scrollRef.current) return;
    const top = scrollRef.current.scrollTop + scrollRef.current.offsetTop + 8;
    let current = sections[0]?.id;
    for (const s of sections) {
      const el = sectionRefs.current[s.id];
      if (el && el.offsetTop <= top) current = s.id;
    }
    if (current && current !== active) setActive(current);
  };

  const tabs = [...(recent.length ? [{ id: "recent", name: "Recently used", icon: null }] : []), ...EMOJI_CATEGORIES.map((c) => ({ id: c.id, name: c.name, icon: c.icon }))];

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setQuery(""); setHover(null); } }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("emoji.insert")}
          title={t("emoji.insert")}
          disabled={disabled}
          className={cn(
            triggerClassName || "grid h-7 w-7 place-items-center rounded text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-40",
            open && "bg-surface-3 text-ink",
            className
          )}
        >
          <Smile aria-hidden="true" className="h-4 w-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        side={side}
        sideOffset={6}
        collisionPadding={12}
        className="w-[336px] overflow-hidden rounded-xl border border-line bg-surface-1 p-0 text-ink shadow-2xl"
        onOpenAutoFocus={(e) => { e.preventDefault(); requestAnimationFrame(() => document.getElementById("emoji-picker-search")?.focus()); }}
      >
        <div className="border-b border-line p-2">
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
            <input
              id="emoji-picker-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("emoji.search")}
              aria-label={t("emoji.search")}
              autoComplete="off"
              className="h-8 w-full rounded-md border border-line-2 bg-surface-2 pl-8 pr-2 text-[13px] text-ink placeholder:text-ink-4 focus-visible:border-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25"
            />
          </div>
        </div>

        <div role="tablist" aria-label={t("emoji.categories")} className="flex items-center gap-0.5 border-b border-line bg-surface-2/60 px-1.5 py-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={!query && active === t.id}
              title={t.name}
              aria-label={t.name}
              onClick={() => jump(t.id)}
              className={cn(
                "grid h-7 w-7 place-items-center rounded-md text-[15px] transition-colors",
                !query && active === t.id ? "bg-surface-3 ring-1 ring-line-2" : "opacity-70 hover:bg-surface-3 hover:opacity-100"
              )}
            >
              {t.icon || <Clock aria-hidden="true" className="h-3.5 w-3.5 text-ink-2" />}
            </button>
          ))}
        </div>

        <div ref={scrollRef} onScroll={onScroll} className="relative h-64 overflow-y-auto px-2 pb-2">
          {sections.map((s) => (
            <section key={s.id} ref={(el) => { sectionRefs.current[s.id] = el; }} aria-label={s.name}>
              <p className="sticky top-0 z-10 bg-surface-1/95 px-1 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-ink-3 backdrop-blur">{s.name}</p>
              {s.emojis.length ? (
                <div className="grid grid-cols-8 gap-0.5">
                  {s.emojis.map(([char, names]) => (
                    <button
                      key={`${s.id}-${char}`}
                      type="button"
                      title={names || char}
                      aria-label={names || char}
                      onMouseEnter={() => setHover([char, names])}
                      onFocus={() => setHover([char, names])}
                      onClick={() => pick(char)}
                      className="grid h-9 w-9 place-items-center rounded-md text-[20px] leading-none transition-transform hover:bg-surface-3 focus-visible:bg-surface-3 focus-visible:outline-none active:scale-90"
                    >
                      {char}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="px-1 py-6 text-center text-[12.5px] text-ink-3">{t("emoji.noMatch", { q: query.trim() })}</p>
              )}
            </section>
          ))}
        </div>

        <div className="flex h-11 items-center gap-2.5 border-t border-line bg-surface-2/60 px-3" aria-hidden="true">
          {hover ? (
            <>
              <span className="text-[24px] leading-none">{hover[0]}</span>
              <span className="min-w-0 truncate text-[12.5px] capitalize text-ink-2">{hover[1] || ""}</span>
            </>
          ) : (
            <span className="text-[12px] text-ink-4">{t("emoji.hint")}</span>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
