import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { fieldGroups } from "@/lib/contactImportModel";
import { cn } from "@/lib/utils";

/**
 * The "Field" picker of an import's mapping step (GoHighLevel style): a searchable list with "Do not import" on top,
 * "Standard fields", then custom fields under their folder, each with its type. Type to filter (label, folder or type).
 *
 * fields:     [{ key, label, group, typeLabel, custom? }] (contactImportFields / the opportunity import's fields)
 * usedBy:     Map(fieldKey -> name of the column that already uses it)
 * stealUsed:  false (default) = a used field is disabled; true = picking it moves it here (the old column is cleared
 *             by the caller) and it reads "now: <column>"
 * footer:     extra content under the list (e.g. "Create custom field" / "Refresh fields")
 */
export default function FieldPicker({
  value = "", onChange, fields = [], usedBy = new Map(), stealUsed = false, ariaLabel = "Field", noneLabel = "Do not import",
  placeholder = "Please select", footer = null, className,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef(null);
  const selected = fields.find((f) => f.key === value) || null;

  const groups = useMemo(() => fieldGroups(fields, query), [fields, query]);
  // The options in screen order, "Do not import" first (hidden while searching).
  const options = useMemo(() => {
    const out = query.trim() ? [] : [{ key: "", label: noneLabel, none: true }];
    for (const g of groups) for (const f of g.fields) out.push(f);
    return out;
  }, [groups, query, noneLabel]);
  const isDisabled = (f) => !f.none && !stealUsed && f.key !== value && usedBy.has(f.key);
  const disabledRef = useRef(isDisabled);
  disabledRef.current = isDisabled;

  useEffect(() => {
    if (open) setQuery("");
  }, [open]);
  // The highlighted option: the current field when the list opens, else the first one that can be picked.
  useEffect(() => {
    const ok = (f) => !disabledRef.current(f);
    const current = options.findIndex((f) => f.key === value && ok(f));
    setActive(current >= 0 ? current : Math.max(0, options.findIndex(ok)));
  }, [options, open, value]);
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, open]);

  const choose = (f) => {
    if (!f || isDisabled(f)) return;
    onChange?.(f.key);
    setOpen(false);
  };
  const move = (dir) => {
    if (!options.length) return;
    let i = active;
    for (let n = 0; n < options.length; n++) {
      i = (i + dir + options.length) % options.length;
      if (!isDisabled(options[i])) break;
    }
    setActive(i);
  };
  const onKeyDown = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Enter") { e.preventDefault(); choose(options[active]); }
  };

  const listId = `fp${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  let index = query.trim() ? 0 : 1;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${ariaLabel}: ${selected ? selected.label : placeholder}`}
          aria-haspopup="listbox"
          aria-expanded={open}
          className={cn(
            "flex h-8 w-full items-center justify-between gap-2 rounded-lg border bg-surface-1 px-2.5 text-left text-xs transition-colors",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-500",
            selected ? "border-line-2 font-medium text-ink" : "border-line text-ink-3",
            className
          )}
        >
          <span className="min-w-0 truncate">
            {selected ? selected.label : placeholder}
            {selected?.custom && <span className="font-normal text-ink-4"> · {selected.typeLabel}</span>}
          </span>
          <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={4} className="z-[70] w-[300px] p-0" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="flex items-center gap-2 border-b border-line px-2.5">
          <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-label="Search fields"
            aria-controls={listId}
            aria-expanded="true"
            aria-activedescendant={options[active] ? `${listId}-${active}` : undefined}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search fields"
            className="h-9 w-full bg-transparent text-xs text-ink outline-none placeholder:text-ink-4"
          />
        </div>
        <div ref={listRef} id={listId} role="listbox" aria-label={ariaLabel} className="max-h-72 overflow-y-auto py-1">
          {!query.trim() && (
            <Option id={`${listId}-0`} index={0} active={active === 0} selected={!value} onPick={() => choose(options[0])} onHover={() => setActive(0)}>
              <span className="italic text-ink-3">{noneLabel}</span>
            </Option>
          )}
          {groups.map((g) => (
            <div key={g.label} role="group" aria-label={g.label}>
              <div role="presentation" className="px-3 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-wide text-ink-4">{g.label}</div>
              {g.fields.map((f) => {
                const i = index++;
                const disabled = isDisabled(f);
                const owner = usedBy.get(f.key);
                return (
                  <Option
                    key={f.key}
                    id={`${listId}-${i}`}
                    index={i}
                    active={active === i}
                    selected={f.key === value}
                    disabled={disabled}
                    onPick={() => choose(f)}
                    onHover={() => !disabled && setActive(i)}
                  >
                    <span className="min-w-0 truncate">{f.label}</span>
                    <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 text-[10.5px] text-ink-4">
                      {owner && f.key !== value && <span className="max-w-[90px] truncate" title={owner}>{stealUsed ? `now: ${owner}` : `used: ${owner}`}</span>}
                      <span>{f.typeLabel}</span>
                    </span>
                  </Option>
                );
              })}
            </div>
          ))}
          {!groups.length && <p className="px-3 py-4 text-center text-xs text-ink-3">No field matches “{query.trim()}”.</p>}
        </div>
        {footer && <div className="border-t border-line px-2.5 py-2">{footer}</div>}
      </PopoverContent>
    </Popover>
  );
}

function Option({ id, index, active, selected, disabled = false, onPick, onHover, children }) {
  return (
    <div
      id={id}
      data-index={index}
      role="option"
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => { if (!disabled) onPick(); }}
      onMouseEnter={onHover}
      className={cn(
        "mx-1 flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-ink-2",
        active && !disabled && "bg-surface-2 text-ink",
        disabled && "cursor-not-allowed opacity-45"
      )}
    >
      <Check aria-hidden="true" className={cn("h-3 w-3 shrink-0", selected ? "text-blue-400" : "invisible")} />
      {children}
    </div>
  );
}
