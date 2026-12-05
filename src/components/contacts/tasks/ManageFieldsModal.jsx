import React from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormDialog } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";

// The English labels are the fallback; what is shown is t("tasks.columns.<id>").
export const ALL_COLUMNS = [
  { id: "status", label: "Status", alwaysVisible: true }, // i18n-ignore
  { id: "title", label: "Title", alwaysVisible: true }, // i18n-ignore
  { id: "description", label: "Description" }, // i18n-ignore
  { id: "associated", label: "Associated Contacts / Objects" }, // i18n-ignore
  { id: "assignee", label: "Assignee" }, // i18n-ignore
  { id: "due_date", label: "Due Date" }, // i18n-ignore
  { id: "actions", label: "Actions", alwaysVisible: true } // i18n-ignore
];

export default function ManageFieldsModal({
  isOpen,
  onClose,
  visibleColumns,
  onChangeVisibleColumns
}) {
  const { t } = useTranslation("contacts");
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
      title={t("tasks.columns_modal.title")}
      description={t("tasks.columns_modal.description")}
      onSubmit={() => onClose()}
      submitText={t("tasks.columns_modal.apply")}
      size="sm"
      footerStart={
        <Button type="button" variant="ghost" onClick={resetDefaults}>
          {t("tasks.columns_modal.reset")}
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
                  {t(`tasks.columns.${col.id}`, { defaultValue: col.label })}
                  {col.alwaysVisible && <span className="ml-1.5 text-[12px] text-ink-4">{t("common:status.required")}</span>}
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
