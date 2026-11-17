/**
 * The "add a block" menu (Heading, Text, Image, Table, Pricing table, the fillable fields, Divider, Page break), used
 * by the "+" between blocks, the "Add block" button at the end, and the empty document.
 *   <BlockMenu trigger={<button …/>} onPick={(key) => …} />   key = a BLOCK_MENU key ("text", "field:signature", …)
 * After a pick, focus is left to the editor (it moves into the new block).
 */
import { Fragment, useRef } from "react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { BLOCK_GROUPS, BLOCK_MENU } from "./editorModel";
import { MENU_ICONS } from "./editorUi";

export default function BlockMenu({ trigger, onPick, align = "center", side = "bottom" }) {
  const picked = useRef(false);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        side={side}
        className="max-h-[min(440px,var(--radix-dropdown-menu-content-available-height))] w-60 overflow-y-auto"
        onCloseAutoFocus={(e) => { if (picked.current) { e.preventDefault(); picked.current = false; } }}
      >
        {BLOCK_GROUPS.map((g, gi) => (
          <Fragment key={g.key}>
            {gi > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel className="eyebrow pb-1 pt-2">{g.label}</DropdownMenuLabel>
            {BLOCK_MENU.filter((m) => m.group === g.key).map((m) => {
              const Icon = MENU_ICONS[m.key];
              return (
                <DropdownMenuItem key={m.key} onSelect={() => { picked.current = true; onPick?.(m.key); }} className="text-[13px]">
                  {Icon ? <Icon aria-hidden="true" className="text-ink-3" /> : null}
                  {m.label}
                </DropdownMenuItem>
              );
            })}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
