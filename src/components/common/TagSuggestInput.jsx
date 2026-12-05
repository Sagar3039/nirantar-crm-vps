import { forwardRef, useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { canonicalTagText, existingTag, tagKey, tagSuggestions } from "@/lib/tagNames";
import { getTagColorStyle } from "@/utils/tagColors";
import { accountOfTags, rememberAccountTags } from "@/hooks/useAccountTags";
import { useTranslation } from "@/i18n/react";

/**
 * The one tag box: type a tag and press Enter (or a comma) to add it - as before - while the sub-account's existing
 * tags that START with what is typed are listed under the box (then those that only contain it). Click one, or move
 * with the arrow keys and press Enter, to pick it. Typing an existing tag in another case or with extra spaces
 * ("lead ", "LEAD") and pressing Enter picks the existing "Lead" instead of making a near-duplicate.
 *
 * An ARIA 1.2 combobox: the input is role="combobox" with aria-expanded / aria-controls / aria-activedescendant, the
 * list is a listbox of options; Escape closes the list (without closing the dialog around it), Tab leaves.
 *
 * Props
 *   value, onChange(text)       the text in the box (controlled)
 *   onCommit(text)              a tag (or "a, b" typed with commas) to add, written as the existing tags are
 *   suggestions                 the sub-account's tags: strings or { name, color?, parent_name? } (useAccountTags)
 *   accountId                   whose tags they are (optional: known by itself when `suggestions` is what
 *                               useAccountTags returned). A tag added here is then suggested at once in every tag box
 *                               of that sub-account in this tab (rememberAccountTags), before the server lists it.
 *   exclude                     tags not to offer (the ones already on the record)
 *   onKeyDown                   other keys (Backspace to remove the last chip, ...) go to the caller
 *   commaCommits                a comma adds the tag too (default true)
 *   showAllWhenEmpty            list every tag while the box is empty and focused (single-tag fields)
 *   inputClassName / className  the input / the wrapper (the wrapper is `relative`; the list opens under it)
 *   as                          the input component (default a plain <input>; e.g. the ui Input)
 * Anything else (id, aria-label, placeholder, autoFocus, disabled, onBlur, onPaste ...) goes to the input.
 */
const TagSuggestInput = forwardRef(function TagSuggestInput({
  value = "", onChange, onCommit, suggestions = [], exclude = [], onKeyDown, commaCommits = true, accountId = null,
  showAllWhenEmpty = false, limit = 50, className, inputClassName, listClassName, onFocus, onBlur, as: Field = "input", ...inputProps
}, ref) {
  const { t } = useTranslation("common");
  const listId = `${useId()}-tags`;
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(-1);
  const listRef = useRef(null);
  const wrapRef = useRef(null);
  const text = String(value ?? "");
  const options = useMemo(
    () => tagSuggestions(suggestions, text, { exclude, limit, showAllWhenEmpty }),
    [suggestions, text, exclude, limit, showAllWhenEmpty],
  );
  const open = focused && !dismissed && options.length > 0;
  const activeId = open && active >= 0 && active < options.length ? `${listId}-${active}` : undefined;
  const isNew = Boolean(tagKey(text)) && !existingTag(suggestions, text) && !text.includes(",");

  useEffect(() => { setActive(-1); }, [text]);
  // Escape while the list is open closes the list only. Dialogs (Radix) listen for Escape on the document in the
  // capture phase - before the input sees it - so it is caught one step earlier, on the window.
  useEffect(() => {
    if (!open) return undefined;
    const onEscape = (e) => {
      if (e.key !== "Escape" || !wrapRef.current?.contains(e.target)) return;
      e.stopPropagation();
      e.preventDefault();
      setDismissed(true);
      setActive(-1);
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [open]);
  useEffect(() => {
    if (!activeId) return;
    const el = listRef.current?.querySelector(`[id="${activeId}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  const commit = (raw) => {
    const out = canonicalTagText(raw, suggestions);
    setActive(-1);
    if (!out) return;
    onCommit?.(out);
    rememberAccountTags(accountId || accountOfTags(suggestions), out.split(", "));
  };

  const handleKeyDown = (e) => {
    const n = options.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!n) { onKeyDown?.(e); return; }
      e.preventDefault();
      setDismissed(false);
      if (!open) { setActive(e.key === "ArrowDown" ? 0 : n - 1); return; }
      setActive((a) => (e.key === "ArrowDown" ? (a + 1) % n : a <= 0 ? n - 1 : a - 1));
      return;
    }
    if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setDismissed(true);
      setActive(-1);
      return;
    }
    if (e.key === "Enter" && !e.nativeEvent?.isComposing) {
      if (open && active >= 0 && options[active]) { e.preventDefault(); commit(options[active].name); return; }
      if (text.trim()) { e.preventDefault(); commit(text); return; }
    }
    if (e.key === "," && commaCommits && text.trim()) { e.preventDefault(); commit(text); return; }
    if (e.key === "Tab") setDismissed(true);
    onKeyDown?.(e);
  };

  const q = tagKey(text);
  return (
    <div ref={wrapRef} className={cn("relative", className)}>
      <Field
        ref={ref}
        type="text"
        autoComplete="off"
        spellCheck={false}
        {...inputProps}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={activeId}
        value={text}
        onChange={(e) => { setDismissed(false); onChange?.(e.target.value); }}
        onKeyDown={handleKeyDown}
        onFocus={(e) => { setFocused(true); setDismissed(false); onFocus?.(e); }}
        onBlur={(e) => { setFocused(false); setActive(-1); onBlur?.(e); }}
        className={inputClassName}
      />
      <ul
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={t("tags.existing")}
        hidden={!open}
        className={cn(
          "absolute left-0 right-0 top-full z-50 mt-1 max-h-56 overflow-y-auto rounded-xl border border-line-2 bg-surface-2 p-1 text-left shadow-[0_12px_32px_var(--shade-45)]",
          listClassName,
        )}
      >
        {open && options.map((o, i) => {
          const key = tagKey(o.name);
          const cut = q && key.startsWith(q) ? q.length : 0;
          return (
            <li
              key={key}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              // mousedown, before the input blurs: the typed text is not committed as well.
              onMouseDown={(e) => { e.preventDefault(); commit(o.name); }}
              onMouseEnter={() => setActive(i)}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] text-ink-2",
                i === active ? "bg-surface-4 text-ink" : "hover:bg-surface-3",
              )}
            >
              <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: getTagColorStyle(o.color || "#64748B").dotColor }} />
              <span className="min-w-0 flex-1 truncate">
                {cut ? <><strong className="font-semibold text-ink">{o.name.slice(0, cut)}</strong>{o.name.slice(cut)}</> : o.name}
              </span>
              {o.parent_name ? <span className="shrink-0 text-[11px] text-ink-4">{t("tags.in_parent", { parent: o.parent_name })}</span> : null}
            </li>
          );
        })}
        {open && isNew && (
          <li role="presentation" className="border-t border-line-1 px-2 pb-1 pt-1.5 text-[11.5px] text-ink-4">
            {t("tags.press_enter", { name: text.trim() })}
          </li>
        )}
      </ul>
    </div>
  );
});

/**
 * A field that holds ONE tag (workflow tag steps and triggers, scoring rules, a campaign's audience): the same
 * suggestions, every tag listed while empty, and a tag typed in another case is saved the way it exists.
 */
export function SingleTagInput({ value, onChange, tags = [], onBlur, ...props }) {
  const text = value || "";
  return (
    <TagSuggestInput
      {...props}
      value={text}
      onChange={onChange}
      onCommit={onChange}
      suggestions={tags}
      commaCommits={false}
      showAllWhenEmpty
      onBlur={(e) => { const known = existingTag(tags, text); if (known && known !== text) onChange(known); onBlur?.(e); }}
    />
  );
}

export default TagSuggestInput;
