import React, { useState } from "react";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { FormDialog, Field, NativeSelect } from "@/components/app/kit";

export default function AddListModal({
  isOpen,
  onClose,
  onAddList
}) {
  const [listName, setListName] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dueDateFilter, setDueDateFilter] = useState("any");

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!listName.trim()) {
      return toast.error("List name is required");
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
    toast.success("List created");
  };

  return (
    <FormDialog
      open={isOpen}
      onOpenChange={(o) => !o && onClose()}
      title="Create Task List"
      description="Save a filtered view of your tasks as a list."
      onSubmit={handleSubmit}
      submitText="Create List"
      size="sm"
    >
      <div className="space-y-4">
        <Field label="List Name" required>
          <Input
            value={listName}
            onChange={e => setListName(e.target.value)}
            placeholder="e.g. My Urgent Tasks"
            autoComplete="off"
            autoFocus
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Status">
            <NativeSelect
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
            >
              <option value="all">All statuses</option>
              <option value="pending">Incomplete / Pending</option>
              <option value="completed">Completed</option>
            </NativeSelect>
          </Field>

          <Field label="Due Date">
            <NativeSelect
              value={dueDateFilter}
              onChange={e => setDueDateFilter(e.target.value)}
            >
              <option value="any">Any date</option>
              <option value="today">Due Today</option>
              <option value="overdue">Overdue</option>
              <option value="upcoming">Upcoming</option>
            </NativeSelect>
          </Field>
        </div>
      </div>
    </FormDialog>
  );
}
