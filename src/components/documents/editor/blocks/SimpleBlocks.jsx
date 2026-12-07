/** Heading (inline editable, level 1-3), Divider and Page break blocks. */
import { useRef } from "react";
import { Segmented } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import MergeTagPicker from "../MergeTagPicker";
import { AutoGrowTextarea, SettingsBar } from "../editorUi";

const HEADING_SIZE = {
  1: "text-[28px] leading-[1.25] font-bold tracking-[-0.02em]",
  2: "text-[22px] leading-[1.3] font-semibold tracking-[-0.015em]",
  3: "text-[17px] leading-[1.4] font-semibold",
};

export function HeadingBlock({ block, selected, readOnly, onChange }) {
  const { t } = useTranslation("documents");
  const ref = useRef(null);
  const level = [1, 2, 3].includes(Number(block.level)) ? Number(block.level) : 2;
  const Tag = `h${level}`;

  const insertTag = (tag) => {
    const el = ref.current;
    const text = `{{${tag}}}`;
    const v = String(block.text || "");
    const start = el?.selectionStart ?? v.length;
    const end = el?.selectionEnd ?? v.length;
    onChange({ text: v.slice(0, start) + text + v.slice(end) });
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(start + text.length, start + text.length);
    });
  };

  if (readOnly) {
    return (
      <div data-block-content>
        <Tag className={cn("text-zinc-900", HEADING_SIZE[level])}>{block.text || <span className="text-zinc-400">{t("editor.heading.untitled")}</span>}</Tag>
      </div>
    );
  }
  return (
    <>
      <div data-block-content>
        <AutoGrowTextarea
          ref={ref}
          value={block.text || ""}
          aria-label={t("editor.heading.level", { level })}
          placeholder={t("editor.model.menu.heading")}
          spellCheck
          onChange={(e) => onChange({ text: e.target.value.replace(/\r?\n/g, " ") }, { typing: true })}
          onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
          className={cn("w-full bg-transparent p-0 text-zinc-900 placeholder:text-zinc-300 focus-visible:outline-none", HEADING_SIZE[level])}
        />
      </div>
      {selected ? (
        <SettingsBar label={t("editor.heading.options")} className="flex flex-wrap items-center gap-3">
          <span className="text-[12.5px] font-medium text-ink-2">{t("editor.heading.size")}</span>
          <Segmented
            aria-label={t("editor.heading.levelLabel")}
            items={[{ key: "1", label: "H1" }, { key: "2", label: "H2" }, { key: "3", label: "H3" }]}
            value={String(level)}
            onChange={(k) => onChange({ level: Number(k) })}
          />
          <MergeTagPicker onPick={insertTag} className="ml-auto" />
        </SettingsBar>
      ) : null}
    </>
  );
}

export function DividerBlock() {
  return (
    <div data-block-content className="py-2">
      <hr className="border-0 border-t border-zinc-300" />
    </div>
  );
}

export function PageBreakBlock() {
  const { t } = useTranslation("documents");
  return (
    <div data-block-content className="flex items-center gap-3 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-zinc-400">
      <span aria-hidden="true" className="h-0 flex-1 border-t-2 border-dashed border-zinc-300" />
      {t("editor.model.menu.page_break")}
      <span aria-hidden="true" className="h-0 flex-1 border-t-2 border-dashed border-zinc-300" />
    </div>
  );
}
