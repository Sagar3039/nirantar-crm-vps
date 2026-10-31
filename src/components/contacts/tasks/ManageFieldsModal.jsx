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
      <DialogContent className="max-w-sm bg-white rounded-xl shadow-xl border-slate-200">
        <DialogHeader>
          <DialogTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-[#188bf6]" />
            Manage Table Columns
          </DialogTitle>
        </DialogHeader>

        <p className="text-xs text-slate-500">
          Select which columns you want to display in the tasks table.
        </p>

        <div className="space-y-2.5 py-2">
          {ALL_COLUMNS.map(col => {
            const isChecked = visibleColumns.includes(col.id);
            return (
              <label
                key={col.id}
                className="flex items-center justify-between p-2 rounded-lg hover:bg-slate-50 cursor-pointer border border-transparent hover:border-slate-100 transition-colors"
              >
                <span className="text-xs font-semibold text-slate-700">
                  {col.label}
                  {col.alwaysVisible && <span className="text-[10px] text-slate-400 font-normal ml-1.5">(Required)</span>}
                </span>
                <Checkbox
                  checked={isChecked}
                  disabled={col.alwaysVisible}
                  onCheckedChange={() => toggleColumn(col.id)}
                  className="data-[state=checked]:bg-[#188bf6]"
                />
              </label>
            );
          })}
        </div>

        <DialogFooter className="flex items-center justify-between sm:justify-between pt-2 border-t border-slate-100">
          <Button
            type="button"
            variant="ghost"
            onClick={resetDefaults}
            className="text-xs text-slate-500 hover:text-slate-800 h-8 px-2"
          >
            Reset
          </Button>
          <Button
            type="button"
            onClick={onClose}
            className="bg-[#188bf6] text-white hover:bg-blue-600 text-xs h-8 px-4"
          >
            Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
