import { Trash2, X, AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function BulkDeleteModal({
  open,
  onClose,
  selectedCount,
  onConfirm,
  deleting,
}) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
      <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl border border-border p-6 animate-in zoom-in-95 duration-150 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-red-100 text-red-600 flex items-center justify-center">
              <Trash2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-foreground">Delete Contacts</h3>
              <p className="text-xs text-muted-foreground">Permanent deletion confirmation</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={deleting}
            className="p-1 rounded-lg text-muted-foreground hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-start gap-2.5 p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800">
          <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">
              Are you sure you want to delete {selectedCount} contact{selectedCount !== 1 ? "s" : ""}?
            </p>
            <p className="text-[11px] text-red-700 mt-0.5">
              This action cannot be undone. Associated activities will no longer be linked to these contacts.
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            disabled={deleting}
            className="px-4 py-2 text-xs font-medium border border-border rounded-xl hover:bg-slate-50"
          >
            Cancel
          </button>
          <Button
            type="button"
            onClick={onConfirm}
            disabled={deleting}
            className="rounded-xl text-xs gap-1.5 bg-red-600 hover:bg-red-700 text-white font-semibold"
          >
            {deleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
            {deleting ? "Deleting..." : `Delete ${selectedCount} Contact${selectedCount !== 1 ? "s" : ""}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
