import { useEffect, useMemo, useRef, useState } from "react";
import { Braces, Briefcase, CalendarClock, Building2, ChevronRight, ExternalLink, KeyRound, Link2, MessageSquare, Search, Sparkles, User, UserCog, Variable } from "lucide-react";
import { vpsList } from "@/lib/vpsRecords"; // the VPS API only (Firebase is sign-in only)
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SkeletonLines } from "@/components/ui/skeleton";
import { buildMergeCatalog, filterMergeCatalog, mergeTagText } from "@/lib/mergeFieldCatalog";
import { mergeValue } from "@/lib/templateRender";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";

const GROUP_ICONS = {
  contact: User, contact_custom: Sparkles, company: Briefcase, user: UserCog, message: MessageSquare, location: Building2,
  right_now: CalendarClock, client_portal: KeyRound,
  custom_values: Variable, trigger_links: Link2, opportunity: Braces, appointment: CalendarClock,
};

/** The sub-account's custom fields, loaded the first time the picker opens (null while loading). */
function useCustomFields(accountId, enabled, given) {
  const [fields, setFields] = useState(given || null);
  useEffect(() => {
    if (given) { setFields(given); return undefined; }
    if (!enabled || !accountId || fields) return undefined;
    let alive = true;
    // Firestore, or the VPS API for a sub-account on the VPS (src/lib/accountDocs.js)
    vpsList(accountId, "CustomField")
      .then((list) => { if (alive) setFields(list); })
      .catch(() => { if (alive) setFields([]); });
    return () => { alive = false; };
  }, [accountId, enabled, given, fields]);
  return fields;
}

/** The sub-account's custom values ([{ key, name, value }]) when the caller does not pass them, loaded on first open. */
function useCustomValues(accountId, enabled, given) {
  const [values, setValues] = useState(given || null);
  useEffect(() => {
    if (given) { setValues(given); return undefined; }
    if (!enabled || !accountId || values) return undefined;
    let alive = true;
    vpsList(accountId, "CustomValue")
      .then((list) => { if (alive) setValues((list || []).map((v) => ({ key: v.key || v.unique_key || "", name: v.name || v.key, value: v.value ?? "" })).filter((v) => v.key)); })
      .catch(() => { if (alive) setValues([]); });
    return () => { alive = false; };
  }, [accountId, enabled, given, values]);
  return values || [];
}

/**
 * "Custom values" button + picker (GHL-style): search on top, categories on the left, the fields on the right with the
 * tag each one inserts. Keyboard: type to search, Up/Down to move, Enter to insert, Esc to close.
 * onInsert(text) gets "{{tag}}".
 * preview: a render context ({ contact, user, location }) - each field then shows its value for this contact (an empty
 * value shows nothing, never the raw tag). customValues: given by the caller, else loaded when the picker opens.
 */
export default function MergeFieldPicker({
  onInsert, accountId, customFields, customValues: givenValues, triggerLinks = [], include = [], disabled = false,
  triggerClassName, align = "start", side = "top", label: labelProp, preview = null,
}) {
  const { t } = useTranslation("bulk");
  const label = labelProp ?? t("merge.button");
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [groupId, setGroupId] = useState("contact");
  const [cursor, setCursor] = useState(0);
  const listRef = useRef(null);
  const fields = useCustomFields(accountId, open, customFields);
  const customValues = useCustomValues(accountId, open, givenValues && givenValues.length ? givenValues : null);

  const catalog = useMemo(
    () => buildMergeCatalog({ customFields: fields || [], customValues, triggerLinks, include }),
    [fields, customValues, triggerLinks, include]
  );
  const searching = search.trim().length > 0;
  const visible = useMemo(() => {
    if (searching) return filterMergeCatalog(catalog, search);
    const g = catalog.find((x) => x.id === groupId) || catalog[0];
    return g ? [g] : [];
  }, [catalog, groupId, search, searching]);
  const flat = useMemo(() => visible.flatMap((g) => g.items), [visible]);

  useEffect(() => { setCursor(0); }, [search, groupId]);
  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-index="${cursor}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [cursor]);

  const insert = (item) => {
    if (!item) return;
    onInsert?.(mergeTagText(item.tag));
    setOpen(false);
    setSearch("");
  };

  const onKeyDown = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(c + 1, Math.max(flat.length - 1, 0))); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); insert(flat[cursor]); }
  };

  const settingsHref = accountId ? `/account/${accountId}/settings-account?tab=custom-values` : null;
  let index = -1;

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setSearch(""); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={label}
          aria-label={label}
          disabled={disabled}
          className={cn(
            triggerClassName || "grid h-7 w-7 place-items-center rounded text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-40",
            open && "bg-surface-3 text-ink"
          )}
        >
          <Braces aria-hidden="true" className="h-4 w-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        side={side}
        sideOffset={6}
        collisionPadding={12}
        className="w-[min(480px,calc(100vw-24px))] overflow-hidden rounded-xl border border-line bg-surface-1 p-0 text-ink shadow-2xl"
        onOpenAutoFocus={(e) => { e.preventDefault(); requestAnimationFrame(() => document.getElementById("merge-field-search")?.focus()); }}
      >
        <div className="flex items-center justify-between gap-3 border-b border-line px-3 pb-2 pt-2.5">
          <div>
            <p className="text-[13px] font-semibold text-ink">{t("merge.title")}</p>
            <p className="text-[11.5px] text-ink-3">{t("merge.subtitle")}</p>
          </div>
          {settingsHref && (
            <a href={settingsHref} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-ink-3 hover:bg-surface-3 hover:text-ink">
              {t("merge.manage")} <ExternalLink aria-hidden="true" className="h-3 w-3" />
            </a>
          )}
        </div>
        <div className="border-b border-line p-2">
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
            <input
              id="merge-field-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={t("merge.search_placeholder")}
              aria-label={t("merge.search_aria")}
              aria-controls="merge-field-list"
              autoComplete="off"
              className="h-8 w-full rounded-md border border-line-2 bg-surface-2 pl-8 pr-2 text-[13px] text-ink placeholder:text-ink-4 focus-visible:border-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25"
            />
          </div>
        </div>

        <div className="flex h-72">
          {!searching && (
            <nav aria-label={t("merge.categories")} className="w-44 shrink-0 overflow-y-auto border-r border-line bg-surface-2/50 p-1.5">
              {catalog.map((g) => {
                const Icon = GROUP_ICONS[g.id] || Braces;
                const on = (visible[0]?.id || "") === g.id;
                return (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setGroupId(g.id)}
                    aria-current={on ? "true" : undefined}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] transition-colors",
                      on ? "bg-surface-3 font-medium text-ink" : "text-ink-2 hover:bg-surface-3/60 hover:text-ink"
                    )}
                  >
                    <Icon aria-hidden="true" className={cn("h-3.5 w-3.5 shrink-0", on ? "text-primary" : "text-ink-3")} />
                    <span className="min-w-0 flex-1 truncate">{g.name}</span>
                    <span className="shrink-0 tabular-nums text-[11px] text-ink-4">{g.items.length}</span>
                    {on && <ChevronRight aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-3" />}
                  </button>
                );
              })}
              {fields === null && <SkeletonLines lines={2} label={t("merge.loading_fields")} className="px-2 py-2" />}
            </nav>
          )}

          <div id="merge-field-list" ref={listRef} role="listbox" aria-label={t("merge.fields")} className="min-w-0 flex-1 overflow-y-auto p-1.5">
            {visible.length === 0 && (
              <div className="grid h-full place-items-center px-4 text-center">
                <p className="text-[12.5px] text-ink-3">{t("merge.no_match", { search: search.trim() })}</p>
              </div>
            )}
            {visible.map((g) => (
              <div key={g.id} className="mb-1">
                {searching && <p className="px-2 pb-1 pt-1.5 text-[10.5px] font-medium uppercase tracking-wide text-ink-4">{g.name}</p>}
                {g.items.map((item) => {
                  index += 1;
                  const i = index;
                  const on = i === cursor;
                  return (
                    <button
                      key={item.tag}
                      type="button"
                      role="option"
                      aria-selected={on}
                      data-index={i}
                      onMouseEnter={() => setCursor(i)}
                      onClick={() => insert(item)}
                      className={cn("flex w-full flex-col items-start gap-0.5 rounded-md px-2.5 py-1.5 text-left transition-colors", on ? "bg-primary/10" : "hover:bg-surface-3/60")}
                    >
                      <span className="flex w-full items-center gap-2">
                        <span className={cn("min-w-0 flex-1 truncate text-[13px]", on ? "text-ink" : "text-ink-2")}>{item.label}</span>
                        {(() => {
                          const value = preview ? mergeValue(preview, item.tag) : null;
                          const shown = value || item.hint;
                          return shown ? <span className={cn("max-w-[45%] shrink-0 truncate text-[11px]", value ? "text-ink-3" : "text-ink-4")} data-merge-preview={value ? "" : undefined}>{shown}</span> : null;
                        })()}
                      </span>
                      <code className="max-w-full truncate font-mono text-[11px] text-ink-4">{mergeTagText(item.tag)}</code>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between border-t border-line bg-surface-2/50 px-3 py-1.5 text-[11px] text-ink-4">
          <span>{t("merge.keys_hint")}</span>
          <span>{t("merge.inserted_at_cursor")}</span>
        </div>
      </PopoverContent>
    </Popover>
  );
}
