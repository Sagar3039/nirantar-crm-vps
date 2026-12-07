/**
 * Small shared pieces of the document editor: the dark settings bar under a selected block (app chrome on the paper),
 * icon buttons, role chips, an auto-growing textarea, and the icon for every block / field kind.
 */
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from "react";
import {
  Calendar, CalendarCheck, CaseSensitive, Heading, Image as ImageIcon, Minus, Pilcrow, Receipt, ScissorsLineDashed,
  Signature, SquareCheck, Table2, TextCursorInput,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { hexAlpha } from "./editorModel";

export const FIELD_ICONS = {
  signature: Signature, initials: CaseSensitive, date_signed: CalendarCheck, text: TextCursorInput, date: Calendar, checkbox: SquareCheck,
};

export const MENU_ICONS = {
  heading: Heading, text: Pilcrow, image: ImageIcon, table: Table2, pricing: Receipt,
  "field:signature": Signature, "field:initials": CaseSensitive, "field:date_signed": CalendarCheck, "field:text": TextCursorInput,
  "field:date": Calendar, "field:checkbox": SquareCheck, divider: Minus, page_break: ScissorsLineDashed,
};

export const blockIcon = (block) => (block?.type === "field" ? FIELD_ICONS[block.field?.kind] : MENU_ICONS[block?.type]) || Pilcrow;

/** Text inputs drawn on the paper: look like the document's text until hovered / focused. */
export const paperInputClass =
  "w-full rounded-[4px] border border-transparent bg-transparent px-1 py-0.5 text-zinc-900 placeholder:text-zinc-400 transition-colors hover:border-zinc-200 focus:border-blue-400 focus:bg-blue-50/40 focus-visible:outline-none";

/** The dark settings strip under a selected block. */
export function SettingsBar({ label, children, className }) {
  return (
    <div role="group" aria-label={label} className={cn("doc-settings mt-3 rounded-lg border border-line bg-surface-2 p-3 text-[13px] text-ink shadow-[0_8px_24px_rgba(0,0,0,0.25)]", className)}>
      {children}
    </div>
  );
}

/** Square icon button for the dark chrome. Always pass an aria-label. */
export const ToolButton = forwardRef(function ToolButton({ className, children, tone, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        "grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-2 transition-colors hover:bg-surface-4 hover:text-ink disabled:pointer-events-none disabled:opacity-35 [&_svg]:h-3.5 [&_svg]:w-3.5",
        tone === "danger" && "hover:bg-red-500/15 hover:text-red-300",
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
});

/** Role chip on the white paper: tinted with the role colour, dark text for contrast. */
export function PaperRoleChip({ role, className }) {
  const { t } = useTranslation("documents");
  if (!role) {
    return (
      <span className={cn("inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11.5px] font-medium text-amber-800", className)}>
        {t("editor.noRole")}
      </span>
    );
  }
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11.5px] font-medium text-zinc-700", className)}
      style={{ borderColor: hexAlpha(role.color, 0.45), backgroundColor: hexAlpha(role.color, 0.1) }}
    >
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: role.color }} />
      {role.label || t("editor.unnamedRole")}
    </span>
  );
}

/** A coloured dot + label for the dark side panel. */
export function RoleDot({ color, className }) {
  return <span aria-hidden="true" className={cn("inline-block h-2.5 w-2.5 shrink-0 rounded-full", className)} style={{ backgroundColor: color || "#71717a" }} />;
}

/** One-line-at-a-time textarea that grows with its content. */
export const AutoGrowTextarea = forwardRef(function AutoGrowTextarea({ value, className, ...props }, ref) {
  const inner = useRef(null);
  useImperativeHandle(ref, () => inner.current);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value, className]);
  return <textarea ref={inner} rows={1} value={value} className={cn("block resize-none overflow-hidden", className)} {...props} />;
});
