/**
 * "Merge tag" button + searchable list. onPick(tag) receives the bare tag ("contact.first_name"); the caller inserts
 * "{{contact.first_name}}" where the cursor was. Focus is left to the caller after a pick (it puts the cursor back).
 */
import { useMemo, useRef, useState } from "react";
import { Braces } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SearchInput } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { documentMergeTags } from "./editorModel";

export default function MergeTagPicker({ onPick, className, label }) {
  const { t } = useTranslation("documents");
  label = label || t("editor.tags.button");
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const picked = useRef(false);
  const groups = useMemo(() => documentMergeTags(q), [q]);

  const pick = (tag) => {
    picked.current = true;
    setOpen(false);
    setQ("");
    onPick?.(tag);
  };

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ(""); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("editor.tags.insert")}
          className={cn(
            "doc-mergetag-btn inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-4 hover:text-ink data-[state=open]:bg-surface-4 [&_svg]:h-3.5 [&_svg]:w-3.5",
            className
          )}
        >
          <Braces aria-hidden="true" />
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[300px] p-0"
        onCloseAutoFocus={(e) => { if (picked.current) { e.preventDefault(); picked.current = false; } }}
      >
        <div className="border-b border-line p-2">
          <SearchInput value={q} onChange={setQ} placeholder={t("editor.tags.searchHint")} aria-label={t("editor.tags.search")} autoFocus />
        </div>
        <div className="max-h-[300px] overflow-y-auto p-1">
          {groups.map((g) => (
            <div key={g.group} role="group" aria-label={g.group}>
              <p className="eyebrow px-2 pb-1 pt-2">{g.group}</p>
              {g.tags.map((mt) => (
                <button
                  key={mt.tag}
                  type="button"
                  onClick={() => pick(mt.tag)}
                  className="flex w-full flex-col items-start rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-3 focus-visible:bg-surface-3"
                >
                  <span className="text-[13px] text-ink">{mt.label}</span>
                  <span className="font-mono text-[11.5px] text-ink-3">{`{{${mt.tag}}}`}</span>
                </button>
              ))}
            </div>
          ))}
          {!groups.length ? <p className="px-2 py-6 text-center text-[12.5px] text-ink-3">{t("editor.tags.none", { q })}</p> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
