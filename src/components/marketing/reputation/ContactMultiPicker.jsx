import { useState } from "react";
import { X } from "lucide-react";
import { SearchInput } from "@/components/app/kit";
import { useContactPicker } from "@/hooks/useContactPicker";

const nameOf = (c) => `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || c.phone || "Contact";
const matchesText = (c, text) => {
  const needle = text.toLowerCase();
  return [c.first_name, c.last_name, `${c.first_name || ""} ${c.last_name || ""}`, c.email, c.phone].some((v) => String(v || "").toLowerCase().includes(needle));
};

/** Controlled multi-select of the sub-account's contacts. `value` is an array of contact objects. */
export default function ContactMultiPicker({ accountId, value, onChange, channel }) {
  const [q, setQ] = useState("");
  const { options: matches, loading, searching } = useContactPicker(accountId, { query: q, minChars: 2, preload: false, max: 25, match: matchesText });
  const needle = q.trim();
  const selectedIds = new Set(value.map((c) => c.id));
  const toggle = (c) => onChange(selectedIds.has(c.id) ? value.filter((x) => x.id !== c.id) : [...value, c]);
  const unreachable = (c) => (channel === "email" ? !c.email : !c.phone) || c.dnd_settings?.all || c.dnd_settings?.[channel];

  return (
    <div className="space-y-2">
      <SearchInput value={q} onChange={setQ} placeholder="Search contacts by name, email or phone…" />
      {needle.length >= 2 ? (
        <ul className="max-h-48 overflow-y-auto rounded-lg border border-line bg-surface-1">
          {loading || searching ? (
            <li className="px-3 py-2 text-[12.5px] text-ink-3">Searching…</li>
          ) : matches.length === 0 ? (
            <li className="px-3 py-2 text-[12.5px] text-ink-3">No contacts match “{q}”.</li>
          ) : matches.map((c) => (
            <li key={c.id}>
              <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-[13px] hover:bg-surface-2">
                <input type="checkbox" checked={selectedIds.has(c.id)} onChange={() => toggle(c)} className="h-3.5 w-3.5" />
                <span className="text-ink">{nameOf(c)}</span>
                <span className="truncate text-ink-3">{channel === "email" ? c.email || "no email" : c.phone || "no phone"}</span>
                {unreachable(c) ? <span className="ml-auto text-[11.5px] text-amber-300">will be skipped</span> : null}
              </label>
            </li>
          ))}
        </ul>
      ) : null}
      {value.length ? (
        <ul className="flex flex-wrap gap-1.5" aria-label="Selected contacts">
          {value.map((c) => (
            <li key={c.id} className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-3 py-0.5 pl-2.5 pr-1 text-[12px] text-ink-2">
              {nameOf(c)}
              <button type="button" onClick={() => toggle(c)} aria-label={`Remove ${nameOf(c)}`} className="grid h-5 w-5 place-items-center rounded-full text-ink-3 hover:bg-surface-4 hover:text-ink">
                <X aria-hidden="true" className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[12px] text-ink-3">Type at least 2 letters to find contacts.</p>
      )}
    </div>
  );
}
