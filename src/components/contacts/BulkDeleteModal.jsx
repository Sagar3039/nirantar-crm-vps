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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div role="alertdialog" aria-modal="true" aria-labelledby="bulk-delete-title" className="bg-surface-1 rounded-xl w-full max-w-md shadow-[0_24px_64px_rgba(0,0,0,0.5)] border border-line-2 p-5 animate-in zoom-in-95 duration-150 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl border border-line bg-surface-2 text-ink-3 flex items-center justify-center">
              <Trash2 aria-hidden="true" className="w-5 h-5" />
            </div>
            <div>
              <h3 id="bulk-delete-title" className="text-[15px] font-semibold text-ink">Delete Contacts</h3>
              <p className="text-[12.5px] text-ink-3">This cannot be undone.</p>
            </div>
          </div>
          <button aria-label="Close"
            type="button"
            onClick={onClose}
            disabled={deleting}
            className="grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
          >
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-start gap-2.5 p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-[13px] text-red-300">
          <AlertTriangle aria-hidden="true" className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">
              Are you sure you want to delete {selectedCount} contact{selectedCount !== 1 ? "s" : ""}?
            </p>
            <p className="text-[12px] text-red-300/80 mt-0.5">
              Their activity history will no longer be linked to a contact.
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-line">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={deleting}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={onConfirm}
            disabled={deleting}
            variant="destructive"
            size="sm"
          >
            {deleting ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />}
            {deleting ? "Deleting…" : `Delete ${selectedCount} Contact${selectedCount !== 1 ? "s" : ""}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
