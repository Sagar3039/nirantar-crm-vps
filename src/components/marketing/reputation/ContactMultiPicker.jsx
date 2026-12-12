import { useState } from "react";
import { X } from "lucide-react";
import { SearchInput } from "@/components/app/kit";
import { SkeletonList } from "@/components/ui/skeleton";
import { useContactPicker } from "@/hooks/useContactPicker";
import { useTranslation } from "@/i18n/react";

const nameOf = (c) => `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || c.phone || "Contact";
const matchesText = (c, text) => {
  const needle = text.toLowerCase();
  return [c.first_name, c.last_name, `${c.first_name || ""} ${c.last_name || ""}`, c.email, c.phone].some((v) => String(v || "").toLowerCase().includes(needle));
};

/** Controlled multi-select of the sub-account's contacts. `value` is an array of contact objects. */
export default function ContactMultiPicker({ accountId, value, onChange, channel }) {
  const { t } = useTranslation("marketing");
  const [q, setQ] = useState("");
  const { options: matches, loading, searching } = useContactPicker(accountId, { query: q, minChars: 2, preload: false, max: 25, match: matchesText });
  const needle = q.trim();
  const selectedIds = new Set(value.map((c) => c.id));
  const toggle = (c) => onChange(selectedIds.has(c.id) ? value.filter((x) => x.id !== c.id) : [...value, c]);
  const unreachable = (c) => (channel === "email" ? !c.email : !c.phone) || c.dnd_settings?.all || c.dnd_settings?.[channel];

  return (
    <div className="space-y-2">
      <SearchInput value={q} onChange={setQ} placeholder={t("pickers.multi.search")} />
      {needle.length >= 2 ? (
        <ul className="max-h-48 overflow-y-auto rounded-lg border border-line bg-surface-1">
          {loading || searching ? (
            <li><SkeletonList rows={3} dense avatar={false} trailing={false} divided={false} label={t("pickers.multi.searching")} /></li>
          ) : matches.length === 0 ? (
            <li className="px-3 py-2 text-[12.5px] text-ink-3">{t("pickers.multi.noMatch", { q })}</li>
          ) : matches.map((c) => (
            <li key={c.id}>
              <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-[13px] hover:bg-surface-2">
                <input type="checkbox" checked={selectedIds.has(c.id)} onChange={() => toggle(c)} className="h-3.5 w-3.5" />
                <span className="text-ink">{nameOf(c)}</span>
                <span className="truncate text-ink-3">{channel === "email" ? c.email || t("pickers.multi.noEmail") : c.phone || t("pickers.multi.noPhone")}</span>
                {unreachable(c) ? <span className="ml-auto text-[11.5px] text-amber-300">{t("pickers.multi.skipped")}</span> : null}
              </label>
            </li>
          ))}
        </ul>
      ) : null}
      {value.length ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={t("pickers.multi.selected")}>
          {value.map((c) => (
            <li key={c.id} className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-3 py-0.5 pl-2.5 pr-1 text-[12px] text-ink-2">
              {nameOf(c)}
              <button type="button" onClick={() => toggle(c)} aria-label={t("pickers.multi.remove", { name: nameOf(c) })} className="grid h-5 w-5 place-items-center rounded-full text-ink-3 hover:bg-surface-4 hover:text-ink">
                <X aria-hidden="true" className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[12px] text-ink-3">{t("pickers.multi.minChars", { n: 2 })}</p>
      )}
    </div>
  );
}
