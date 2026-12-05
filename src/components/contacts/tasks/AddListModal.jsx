import React, { useState } from "react";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { FormDialog, Field, NativeSelect } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";

export default function AddListModal({
  isOpen,
  onClose,
  onAddList
}) {
  const { t } = useTranslation("contacts");
  const [listName, setListName] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dueDateFilter, setDueDateFilter] = useState("any");

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!listName.trim()) {
      return toast.error(t("tasks.lists.name_required"));
    }

    onAddList({
      id: "custom_" + Date.now(),
      name: listName.trim(),
      status: statusFilter,
      dueDate: dueDateFilter
    });

    setListName("");
    setStatusFilter("all");
    setDueDateFilter("any");
    onClose();
    toast.success(t("tasks.lists.created"));
  };

  return (
    <FormDialog
      open={isOpen}
      onOpenChange={(o) => !o && onClose()}
      title={t("tasks.lists.create_title")}
      description={t("tasks.lists.create_description")}
      onSubmit={handleSubmit}
      submitText={t("tasks.lists.create_submit")}
      size="sm"
    >
      <div className="space-y-4">
        <Field label={t("tasks.lists.name")} required>
          <Input
            value={listName}
            onChange={e => setListName(e.target.value)}
            placeholder={t("tasks.lists.name_placeholder")}
            autoComplete="off"
            autoFocus
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label={t("tasks.fields.status")}>
            <NativeSelect
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
            >
              <option value="all">{t("tasks.filters.all_statuses")}</option>
              <option value="pending">{t("tasks.filters.incomplete_pending")}</option>
              <option value="completed">{t("tasks.status.completed")}</option>
            </NativeSelect>
          </Field>

          <Field label={t("tasks.fields.due_date")}>
            <NativeSelect
              value={dueDateFilter}
              onChange={e => setDueDateFilter(e.target.value)}
            >
              <option value="any">{t("tasks.filters.any_date")}</option>
              <option value="today">{t("tasks.filters.due_today")}</option>
              <option value="overdue">{t("tasks.filters.overdue")}</option>
              <option value="upcoming">{t("tasks.filters.upcoming")}</option>
            </NativeSelect>
          </Field>
        </div>
      </div>
    </FormDialog>
  );
}
