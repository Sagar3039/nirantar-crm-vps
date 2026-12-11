import { useState } from "react";
import { X } from "lucide-react";
import { useContactPicker } from "@/hooks/useContactPicker";
import { useTranslation } from "@/i18n/react";
import { SkeletonList } from "@/components/ui/skeleton";

const contactLabel = (c) =>
  `${c?.first_name || ""} ${c?.last_name || ""}`.trim() || c?.name || c?.email || c?.phone || c?.label || "Contact";

const MIN_CHARS = 2;
const matchesText = (c, text) => {
  const lower = text.toLowerCase();
  return (c.first_name || "").toLowerCase().includes(lower) ||
    (c.last_name || "").toLowerCase().includes(lower) ||
    `${c.first_name || ""} ${c.last_name || ""}`.toLowerCase().includes(lower) ||
    (c.email || "").toLowerCase().includes(lower) ||
    (c.phone || "").includes(lower);
};

/**
 * Multi-select contact search. Controlled when `selected` is passed (the parent's list is the
 * source of truth and every change goes through `onChange`); otherwise it keeps its own list.
 */
export default function AsyncContactPicker({ accountId, onChange, selected }) {
  const { t } = useTranslation("marketing");
  const [q, setQ] = useState("");
  const [internalSel, setInternalSel] = useState(() => (Array.isArray(selected) ? selected : []));
  // A small sub-account's whole list (loaded once someone types), a Firestore search in a large one.
  const picker = useContactPicker(accountId, { query: q, minChars: MIN_CHARS, preload: false, max: 20, match: matchesText });
  const matches = picker.options;
  const loading = picker.loading || picker.searching;

  const isControlled = selected !== undefined;
  const sel = isControlled ? (Array.isArray(selected) ? selected : []) : internalSel;

  const sync = (list) => {
    if (!isControlled) setInternalSel(list);
    onChange?.(list);
  };

  const toggle = (c) => {
    const next = sel.some((x) => x.id === c.id) ? sel.filter((x) => x.id !== c.id) : [...sel, c];
    sync(next);
  };

  const show = q.trim().length >= MIN_CHARS;

  return (
    <div className="space-y-2">
      <input
        type="text"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t("pickers.contacts.placeholder")}
        aria-label={t("pickers.contacts.search")}
        className="w-full border border-line rounded-lg px-3 py-1.5 text-xs bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 text-ink"
      />
      {show && (
        <div className="border border-line rounded-lg max-h-40 overflow-y-auto bg-surface-1">
          {loading ? (
            <SkeletonList rows={3} dense avatar={false} trailing={false} divided={false} label={t("pickers.contacts.searching")} />
          ) : matches.length === 0 ? (
            <p className="text-xs text-ink-3 p-2">{t("pickers.contacts.none")}</p>
          ) : (
            matches.map((c) => {
              const isSel = sel.some((x) => x.id === c.id);
              return (
                <label key={c.id} className="flex items-center gap-2 px-3 py-1.5 hover:bg-surface-2 cursor-pointer text-xs">
                  <input type="checkbox" checked={isSel} onChange={() => toggle(c)} className="rounded text-primary h-3.5 w-3.5" />
                  <span className="text-ink">{c.first_name} {c.last_name}</span>
                  <span className="text-ink-3">{c.email || c.phone}</span>
                  {c.tags?.length > 0 && (
                    <span className="text-ink-3 bg-surface-3 px-1 rounded">{c.tags[0]}</span>
                  )}
                </label>
              );
            })
          )}
        </div>
      )}
      {sel.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs text-ink-3">{t("pickers.contacts.selected", { count: sel.length })}</p>
          <div className="flex flex-wrap gap-1.5">
            {sel.map((c) => (
              <span key={c.id} className="inline-flex items-center gap-1 rounded-md bg-surface-3 px-1.5 py-0.5 text-xs text-ink-2">
                {contactLabel(c)}
                <button
                  type="button"
                  onClick={() => toggle(c)}
                  aria-label={t("pickers.contacts.remove", { name: contactLabel(c) })}
                  className="text-ink-4 hover:text-ink"
                >
                  <X aria-hidden="true" className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
