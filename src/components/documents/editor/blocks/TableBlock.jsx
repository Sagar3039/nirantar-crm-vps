/** Table block: inline cells, add / remove rows and columns, optional header row. */
import { Columns3, Rows3, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { addTableColumn, addTableRow, normalizeRows, removeTableColumn, removeTableRow, setTableCell } from "../editorModel";
import { AutoGrowTextarea, SettingsBar } from "../editorUi";

const cellInput = "w-full bg-transparent px-2.5 py-1.5 text-[14px] leading-[1.45] text-zinc-800 placeholder:text-zinc-300 focus:bg-blue-50/60 focus-visible:outline-none";

export default function TableBlock({ block, selected, readOnly, onChange }) {
  const { t } = useTranslation("documents");
  const rows = normalizeRows(block.rows);
  const header = Boolean(block.header);
  const width = rows[0].length;
  const editing = selected && !readOnly;
  const set = (next, typing = false) => onChange({ rows: next }, { typing });

  const head = header ? rows[0] : null;
  const body = header ? rows.slice(1) : rows;
  const colName = (c) => (head && String(head[c] || "").trim() ? `"${String(head[c]).trim()}"` : `${c + 1}`);
  const rowLabel = (r) => (header ? (r === 0 ? t("editor.table.header") : t("editor.table.row", { n: r })) : t("editor.table.row", { n: r + 1 }));

  const cell = (r, c, value, isHead) => {
    const Cell = isHead ? "th" : "td";
    return (
      <Cell
        key={c}
        scope={isHead ? "col" : undefined}
        className={cn("border border-zinc-300 p-0 text-left align-top", isHead && "bg-zinc-100 font-semibold")}
      >
        {readOnly ? (
          <div className="whitespace-pre-wrap px-2.5 py-1.5 text-[14px] leading-[1.45] text-zinc-800">{value}</div>
        ) : (
          <AutoGrowTextarea
            value={value}
            aria-label={t("editor.table.cell", { row: rowLabel(r), n: c + 1 })}
            className={cn(cellInput, isHead && "font-semibold text-zinc-900")}
            onChange={(e) => set(setTableCell(rows, r, c, e.target.value), true)}
          />
        )}
      </Cell>
    );
  };

  const removeRowCell = (r) => (editing ? (
    <td className="w-8 border-0 pl-1 align-middle">
      <button
        type="button"
        aria-label={t("editor.table.removeRow", { row: rowLabel(r).toLowerCase() })}
        disabled={rows.length <= 1}
        onClick={() => set(removeTableRow(rows, r))}
        className="grid h-6 w-6 place-items-center rounded text-zinc-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30"
      >
        <X aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    </td>
  ) : null);

  return (
    <>
      <div data-block-content className="overflow-x-auto">
        <table className="w-full border-collapse">
          {head ? (
            <thead>
              <tr>
                {head.map((v, c) => cell(0, c, v, true))}
                {removeRowCell(0)}
              </tr>
            </thead>
          ) : null}
          <tbody>
            {body.map((row, i) => {
              const r = header ? i + 1 : i;
              return (
                <tr key={r}>
                  {row.map((v, c) => cell(r, c, v, false))}
                  {removeRowCell(r)}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {editing ? (
        <SettingsBar label={t("editor.table.options")} className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => set(addTableRow(rows))}>
            <Rows3 aria-hidden="true" /> {t("editor.table.addRow")}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => set(addTableColumn(rows))}>
            <Columns3 aria-hidden="true" /> {t("editor.table.addColumn")}
          </Button>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="outline" disabled={width <= 1}>
                <Trash2 aria-hidden="true" /> {t("editor.table.removeColumn")}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-52">
              {rows[0].map((_, c) => (
                <DropdownMenuItem key={c} onSelect={() => set(removeTableColumn(rows, c))} className="text-[13px]">
                  {t("editor.table.column", { name: colName(c) })}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <label className="ml-auto flex items-center gap-2 text-[12.5px] font-medium text-ink-2">
            <Switch checked={header} onCheckedChange={(v) => onChange({ header: Boolean(v) })} aria-label={t("editor.table.header")} />
            {t("editor.table.header")}
          </label>
          <p className="w-full text-[11.5px] tabular-nums text-ink-3" aria-live="polite">
            {rows.length} {rows.length === 1 ? "row" : "rows"} × {width} {width === 1 ? "column" : "columns"}
          </p>
        </SettingsBar>
      ) : null}
    </>
  );
}
