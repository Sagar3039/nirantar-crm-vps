/**
 * List shell for the bookable-resource sub-tabs (service menus, rooms, equipment):
 * Section + Toolbar (search left, create right) + dense table + empty state.
 */
import { useMemo } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, Toolbar, SearchInput, EmptyState, StatusPill } from "@/components/app/kit";
import { DataTable, Th, IconAction, theadClass, tdClass } from "./parts";

export default function ResourceList({
  title,
  description,
  rows,
  search,
  onSearchChange,
  searchPlaceholder,
  addLabel,
  onAdd,
  columns,
  emptyIcon,
  emptyTitle,
  emptyBody,
  deleteLabel,
  onDelete
}) {
  const visible = useMemo(() => {
    const q = (search || "").trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => (r.name || "").toLowerCase().includes(q));
  }, [rows, search]);

  const addButton = (
    <Button size="sm" onClick={onAdd}>
      <Plus aria-hidden="true" />
      {addLabel}
    </Button>
  );

  return (
    <Section flush title={title} description={description}>
      <Toolbar className="justify-between border-y border-line px-5 py-3">
        <SearchInput value={search} onChange={onSearchChange} placeholder={searchPlaceholder} className="w-full sm:w-64" />
        {addButton}
      </Toolbar>

      {rows.length === 0 ? (
        <EmptyState icon={emptyIcon} title={emptyTitle} body={emptyBody} action={addButton} />
      ) : visible.length === 0 ? (
        <EmptyState compact title={`No results for “${search.trim()}”`} body="Check the spelling or clear the search." />
      ) : (
        <DataTable>
          <thead className={theadClass}>
            <tr>
              {columns.map((c) => (
                <Th key={c.key} align={c.align}>{c.label}</Th>
              ))}
              <Th align="right"><span className="sr-only">Actions</span></Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {visible.map((row) => (
              <tr key={row.id} className="transition-colors hover:bg-surface-2">
                {columns.map((c) => (
                  <td key={c.key} className={`${tdClass} ${c.align === "right" ? "text-right" : ""} ${c.className || "text-ink-3"}`}>
                    {c.render ? c.render(row) : row[c.key]}
                  </td>
                ))}
                <td className={`${tdClass} text-right`}>
                  <IconAction label={deleteLabel(row)} icon={Trash2} tone="danger" onClick={() => onDelete(row)} className="ml-auto" />
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
    </Section>
  );
}

/** Shared status cell. */
export function statusCell(row) {
  return <StatusPill tone={row.status === "Active" ? "green" : "neutral"}>{row.status}</StatusPill>;
}
