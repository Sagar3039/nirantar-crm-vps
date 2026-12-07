import { useId, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { LIMITS, addTags, normalizeTag, tagSuggestions } from "@/lib/suggestionModel";
import { useTranslation } from "@/i18n/react";
import { TagChip } from "./parts";

/**
 * Keyword chips: type and press Enter or a comma, or pick one of the popular keywords offered below (arrow keys work).
 * `popular`: [{ tag, count }].
 */
export default function TagInput({ id, value, onChange, popular = [], max = LIMITS.tags, "aria-describedby": describedBy }) {
  const { t } = useTranslation("suggestions");
  const listId = useId();
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [cursor, setCursor] = useState(-1);
  const full = value.length >= max;
  const options = useMemo(() => (full ? [] : tagSuggestions(popular, text, value)), [full, popular, text, value]);
  const open = focused && options.length > 0;

  const add = (raw) => {
    const next = addTags(value, raw);
    if (next.length !== value.length) onChange(next);
    setText("");
    setCursor(-1);
  };
  const onKeyDown = (e) => {
    if (e.key === "ArrowDown" && options.length) { e.preventDefault(); setCursor((c) => (c + 1) % options.length); return; }
    if (e.key === "ArrowUp" && options.length) { e.preventDefault(); setCursor((c) => (c <= 0 ? options.length - 1 : c - 1)); return; }
    if (e.key === "Escape" && open && cursor >= 0) { e.stopPropagation(); setCursor(-1); return; }
    if (e.key === "Enter" || e.key === ",") {
      // Never submits the form around it.
      if (e.key === "Enter" || text.trim()) e.preventDefault();
      if (cursor >= 0 && options[cursor]) add(options[cursor].tag);
      else if (normalizeTag(text)) add(text);
      return;
    }
    if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
  };

  return (
    <div className="space-y-2">
      <div className={cn("flex min-h-9 flex-wrap items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-2 py-1.5 transition-[border-color,box-shadow]", focused && "border-primary/70 ring-2 ring-primary/25")}>
        {value.map((tag) => <TagChip key={tag} tag={tag} onRemove={() => onChange(value.filter((x) => x !== tag))} />)}
        <input
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && cursor >= 0 ? `${listId}-${cursor}` : undefined}
          aria-describedby={describedBy}
          value={text}
          disabled={full}
          autoComplete="off"
          maxLength={LIMITS.tagMax + 5}
          onChange={(e) => { if (/[,;]/.test(e.target.value)) add(e.target.value); else { setText(e.target.value); setCursor(-1); } }}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => { setFocused(false); if (normalizeTag(text)) add(text); }}
          placeholder={full ? t("shared.tag_input.at_most", { max }) : value.length ? t("shared.tag_input.add_another") : t("shared.tag_input.example")}
          className="h-6 min-w-[120px] flex-1 bg-transparent px-1 text-[13px] text-ink outline-none placeholder:text-ink-4 disabled:cursor-not-allowed"
        />
      </div>
      <ul id={listId} role="listbox" aria-label={t("shared.tag_input.popular")} className={cn("flex flex-wrap gap-1.5", !options.length && "hidden")}>
        {options.map((o, i) => (
          <li
            key={o.tag}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === cursor}
            // Before the input loses focus, so the typed text is not added as well.
            onMouseDown={(e) => { e.preventDefault(); add(o.tag); }}
            onClick={(e) => { if (e.detail === 0) add(o.tag); }}
            className={cn("inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border border-dashed px-2 text-[11.5px] text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink", i === cursor ? "border-primary/60 text-ink" : "border-line-2")}
          >
            + {o.tag} <span className="tabular-nums text-ink-4">{o.count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
