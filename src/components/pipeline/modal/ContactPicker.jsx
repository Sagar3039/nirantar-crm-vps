import { useEffect, useMemo, useRef, useState } from "react";
import { Search, Plus, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { fieldClass } from "@/components/app/kit";
import { contactDisplayName, contactMatches, rankContacts } from "./opportunityForm";
import { searchContacts, firstContacts } from "./records";
import { useTranslation } from "@/i18n/react";

const MAX = 8;

/**
 * Contact search box (ARIA combobox). Searches the sub-account's contacts on the server as you type (name, email or
 * phone). A parent that already loaded every contact can pass them as `contacts` and they are filtered locally
 * instead; `extraContacts` (created in this window) are always included. The typed text is the controlled `term`, so
 * it can double as the name of a new contact. onPick(contact); onCreate(term) for "Create a new contact".
 */
export default function ContactPicker({
  id,
  accountId,
  contacts = [],
  extraContacts = [],
  term,
  onTermChange,
  onPick,
  onCreate,
  invalid = false,
  describedBy,
  placeholder,
}) {
  const { t } = useTranslation("pipeline");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [remote, setRemote] = useState([]);
  const [initial, setInitial] = useState(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const requestRef = useRef(0);
  const listId = `${id}-listbox`;
  const optionId = (i) => `${id}-option-${i}`;

  const local = useMemo(() => {
    const seen = new Set();
    return [...extraContacts, ...contacts].filter((c) => c?.id && !seen.has(c.id) && seen.add(c.id));
  }, [contacts, extraContacts]);

  const q = String(term || "").trim();
  const localMatches = useMemo(() => (q ? rankContacts(local.filter((c) => contactMatches(c, q)), q) : local), [local, q]);
  // A parent that passes `contacts` has the whole list already; otherwise search the server.
  const needRemote = Boolean(q) && Boolean(accountId) && contacts.length === 0;

  // Server search, debounced; a newer search supersedes an older one.
  useEffect(() => {
    const req = ++requestRef.current;
    if (!needRemote || !open) {
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    setFailed(false);
    const t = setTimeout(() => {
      searchContacts(accountId, q, { max: MAX })
        .then((list) => { if (req === requestRef.current) setRemote(list); })
        .catch(() => { if (req === requestRef.current) { setRemote([]); setFailed(true); } })
        .finally(() => { if (req === requestRef.current) setLoading(false); });
    }, 250);
    return () => clearTimeout(t);
  }, [needRemote, open, accountId, q]);

  // A few contacts to show before anything is typed, when the parent passed none.
  useEffect(() => {
    if (!open || q || local.length || initial !== null || !accountId) return;
    let cancelled = false;
    firstContacts(accountId, 6).then((list) => { if (!cancelled) setInitial(list); }).catch(() => { if (!cancelled) setInitial([]); });
    return () => { cancelled = true; };
  }, [open, q, local.length, initial, accountId]);

  const results = useMemo(() => {
    if (!q) return (local.length ? local : initial || []).slice(0, 6);
    const seen = new Set();
    const merged = [...localMatches, ...(needRemote ? remote.filter((c) => contactMatches(c, q)) : [])]
      .filter((c) => !seen.has(c.id) && seen.add(c.id));
    return rankContacts(merged, q).slice(0, MAX);
  }, [q, local, initial, localMatches, remote, needRemote]);

  const options = q && onCreate ? [...results, { _create: true }] : results;

  useEffect(() => { setActive(-1); }, [q, open]);

  const choose = (opt) => {
    if (!opt) return;
    setOpen(false);
    if (opt._create) onCreate?.(q);
    else onPick?.(opt);
  };

  const onKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      setActive((i) => (options.length ? (i + 1) % options.length : -1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      setActive((i) => (options.length ? (i <= 0 ? options.length - 1 : i - 1) : -1));
    } else if (e.key === "Enter") {
      if (open && active >= 0) {
        e.preventDefault();
        choose(options[active]);
      }
    } else if (e.key === "Escape") {
      // The dialog ignores this Escape while the list is open (see OpportunityModal onEscapeKeyDown).
      if (open) setOpen(false);
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  useEffect(() => {
    if (active >= 0) document.getElementById(optionId(active))?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const status = !open ? "" : loading ? t("modal.picker.searching") : failed ? t("modal.picker.unavailable") : q && !results.length ? t("modal.picker.no_match") : "";

  return (
    <div className="relative">
      <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
      <input
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder || t("modal.picker.placeholder")}
        value={term}
        onChange={(e) => { onTermChange?.(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        className={cn(fieldClass, "h-9 pl-8 pr-8", invalid && "border-red-500/60")}
      />
      {loading && <Loader2 aria-hidden="true" className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-ink-4" />}
      <p className="sr-only" role="status" aria-live="polite">{status || (open && q ? t("modal.picker.found", { count: results.length }) : "")}</p>

      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label={t("modal.picker.list_label")}
          // Keep focus in the input while clicking an option.
          onMouseDown={(e) => e.preventDefault()}
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-xl border border-line-2 bg-surface-2 p-1.5 shadow-xl"
        >
          {!q && !results.length && (
            <li role="presentation" className="px-2 py-3 text-center text-[12.5px] text-ink-4">{t("modal.picker.hint")}</li>
          )}
          {status && q && !results.length && (
            <li role="presentation" className="px-2 py-3 text-center text-[12.5px] text-ink-4">{status}</li>
          )}
          {options.map((opt, i) =>
            opt._create ? (
              <li
                key="__create"
                id={optionId(i)}
                role="option"
                aria-selected={active === i}
                onClick={() => choose(opt)}
                className={cn(
                  "mt-1 flex cursor-pointer items-center gap-2 rounded-md border-t border-line px-2 py-1.5 text-[13px] text-ink-2",
                  active === i ? "bg-surface-3 text-ink" : "hover:bg-surface-3 hover:text-ink"
                )}
              >
                <Plus aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                {t("modal.picker.create", { term: q })}
              </li>
            ) : (
              <li
                key={opt.id}
                id={optionId(i)}
                role="option"
                aria-selected={active === i}
                onClick={() => choose(opt)}
                className={cn(
                  "flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5",
                  active === i ? "bg-surface-3" : "hover:bg-surface-3"
                )}
              >
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-medium text-ink">{contactDisplayName(opt)}</span>
                  {(opt.email || opt.phone) && <span className="block truncate text-[12px] text-ink-3">{opt.email || opt.phone}</span>}
                </span>
                {opt.company && <span className="shrink-0 text-[12px] text-ink-4">{opt.company}</span>}
              </li>
            )
          )}
        </ul>
      )}
    </div>
  );
}
