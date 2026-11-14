import React from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormDialog } from "@/components/app/kit";

export const ALL_COLUMNS = [
  { id: "status", label: "Status", alwaysVisible: true },
  { id: "title", label: "Title", alwaysVisible: true },
  { id: "description", label: "Description" },
  { id: "associated", label: "Associated Contacts / Objects" },
  { id: "assignee", label: "Assignee" },
  { id: "due_date", label: "Due Date" },
  { id: "actions", label: "Actions", alwaysVisible: true }
];

export default function ManageFieldsModal({
  isOpen,
  onClose,
  visibleColumns,
  onChangeVisibleColumns
}) {
  const toggleColumn = (colId) => {
    if (visibleColumns.includes(colId)) {
      if (visibleColumns.length > 2) {
        onChangeVisibleColumns(visibleColumns.filter(id => id !== colId));
      }
    } else {
      onChangeVisibleColumns([...visibleColumns, colId]);
    }
  };

  const resetDefaults = () => {
    onChangeVisibleColumns(["status", "title", "description", "associated", "assignee", "due_date", "actions"]);
  };

  return (
    <FormDialog
      open={isOpen}
      onOpenChange={(o) => !o && onClose()}
      title="Manage Table Columns"
      description="Choose which columns appear in the tasks table."
      onSubmit={() => onClose()}
      submitText="Apply Columns"
      size="sm"
      footerStart={
        <Button type="button" variant="ghost" onClick={resetDefaults}>
          Reset to Default
        </Button>
      }
    >
      <ul className="-mx-2 divide-y divide-line">
        {ALL_COLUMNS.map(col => {
          const isChecked = visibleColumns.includes(col.id);
          const checkboxId = `task-col-${col.id}`;
          return (
            <li key={col.id}>
              <label
                htmlFor={checkboxId}
                className={`flex h-10 items-center justify-between gap-3 rounded-lg px-2 transition-colors ${col.alwaysVisible ? "cursor-not-allowed" : "cursor-pointer hover:bg-surface-2"}`}
              >
                <span className="text-[13px] text-ink-2">
                  {col.label}
                  {col.alwaysVisible && <span className="ml-1.5 text-[12px] text-ink-4">Required</span>}
                </span>
                <Checkbox
                  id={checkboxId}
                  checked={isChecked}
                  disabled={col.alwaysVisible}
                  onCheckedChange={() => toggleColumn(col.id)}
                />
              </label>
            </li>
          );
        })}
      </ul>
    </FormDialog>
  );
}
