import React, { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ListFilter } from "lucide-react";
import { toast } from "sonner";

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
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-md bg-surface-1 rounded-xl shadow-xl border-line">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold text-ink flex items-center gap-2">
            <ListFilter aria-hidden="true" className="w-4 h-4 text-blue-400" />
            Create New Task List
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold text-ink-2">List Name</Label>
            <Input
              value={listName}
              onChange={e => setListName(e.target.value)}
              placeholder="e.g. My Urgent Tasks"
              className="h-9 text-xs border-line"
              autoFocus
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-ink-2">Status</Label>
              <select
                value={statusFilter}
                onChange={e => setStatusFilter(e.target.value)}
                className="w-full h-9 border border-line rounded-md text-xs px-2.5 bg-surface-1 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
              >
                <option value="all">All statuses</option>
                <option value="pending">Incomplete / Pending</option>
                <option value="completed">Completed</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-ink-2">Due Date</Label>
              <select
                value={dueDateFilter}
                onChange={e => setDueDateFilter(e.target.value)}
                className="w-full h-9 border border-line rounded-md text-xs px-2.5 bg-surface-1 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
              >
                <option value="any">Any date</option>
                <option value="today">Due Today</option>
                <option value="overdue">Overdue</option>
                <option value="upcoming">Upcoming</option>
              </select>
            </div>
          </div>

          <DialogFooter className="pt-3 border-t border-line flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="h-8 text-xs px-3 border-line"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="h-8 text-xs px-4 bg-primary text-white hover:bg-[#3b76f6]"
            >
              Save List
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
