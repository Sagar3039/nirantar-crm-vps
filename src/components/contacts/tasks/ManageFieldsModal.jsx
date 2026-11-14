import React from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SlidersHorizontal } from "lucide-react";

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
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-sm bg-surface-1 rounded-xl shadow-xl border-line">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold text-ink flex items-center gap-2">
            <SlidersHorizontal aria-hidden="true" className="w-4 h-4 text-blue-400" />
            Manage Table Columns
          </DialogTitle>
        </DialogHeader>

        <p className="text-xs text-ink-3">
          Select which columns you want to display in the tasks table.
        </p>

        <div className="space-y-2.5 py-2">
          {ALL_COLUMNS.map(col => {
            const isChecked = visibleColumns.includes(col.id);
            return (
              <label
                key={col.id}
                className="flex items-center justify-between p-2 rounded-lg hover:bg-surface-2 cursor-pointer border border-transparent hover:border-line transition-colors"
              >
                <span className="text-xs font-semibold text-ink-2">
                  {col.label}
                  {col.alwaysVisible && <span className="text-[11px] text-ink-3 font-normal ml-1.5">(Required)</span>}
                </span>
                <Checkbox
                  checked={isChecked}
                  disabled={col.alwaysVisible}
                  onCheckedChange={() => toggleColumn(col.id)}
                  className="data-[state=checked]:bg-primary"
                />
              </label>
            );
          })}
        </div>

        <DialogFooter className="flex items-center justify-between sm:justify-between pt-2 border-t border-line">
          <Button
            type="button"
            variant="ghost"
            onClick={resetDefaults}
            className="text-xs text-ink-3 hover:text-ink h-8 px-2"
          >
            Reset
          </Button>
          <Button
            type="button"
            onClick={onClose}
            className="bg-primary text-white hover:bg-[#3b76f6] text-xs h-8 px-4"
          >
            Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
