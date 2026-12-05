import { useState, useEffect } from "react";
import { Trash2, X, AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Trans, useTranslation } from "@/i18n/react";

export default function BulkDeleteModal({
  open,
  onClose,
  selectedCount,
  onConfirm,
  deleting,
}) {
  const { t } = useTranslation("contacts");
  const [confirmText, setConfirmText] = useState("");

  useEffect(() => {
    if (open) setConfirmText("");
  }, [open]);

  if (!open) return null;

  const requiresTyping = selectedCount > 1;
  const canConfirm = !requiresTyping || confirmText.trim() === "DELETE";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div role="alertdialog" aria-modal="true" aria-labelledby="bulk-delete-title" className="bg-surface-1 rounded-xl w-full max-w-md shadow-[0_24px_64px_var(--shade-50)] border border-line-2 p-5 animate-in zoom-in-95 duration-150 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl border border-line bg-surface-2 text-ink-3 flex items-center justify-center">
              <Trash2 aria-hidden="true" className="w-5 h-5" />
            </div>
            <div>
              <h3 id="bulk-delete-title" className="text-[15px] font-semibold text-ink">{t("bulk.delete.title")}</h3>
              <p className="text-[12.5px] text-ink-3">{t("bulk.delete.recycle_note")}</p>
            </div>
          </div>
          <button aria-label={t("common:actions.close")}
            type="button"
            onClick={onClose}
            disabled={deleting}
            className="grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
          >
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2 p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-[13px] text-red-300">
          <div className="flex items-start gap-2.5">
            <AlertTriangle aria-hidden="true" className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">
                {t("bulk.delete.question", { count: selectedCount })}
              </p>
              <p className="text-[12px] text-red-300/80 mt-0.5">
                {t("bulk.delete.warning")}
              </p>
            </div>
          </div>
        </div>

        {requiresTyping && (
          <div className="space-y-1.5 pt-1">
            <label htmlFor="confirm-delete-input" className="text-[12.5px] font-medium text-ink-2">
              <Trans t={t} i18nKey="bulk.delete.type_to_confirm" values={{ word: "DELETE" }} components={{ word: <span className="font-mono font-semibold text-red-400" /> }} />
            </label>
            <Input
              id="confirm-delete-input"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder="DELETE"
              className="font-mono text-[13px]"
              autoComplete="off"
            />
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-line">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={deleting}>
            {t("common:actions.cancel")}
          </Button>
          <Button
            type="button"
            onClick={onConfirm}
            disabled={deleting || !canConfirm}
            variant="destructive"
            size="sm"
          >
            {deleting ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />}
            {deleting ? t("common:status.deleting") : t("bulk.delete.confirm", { count: selectedCount })}
          </Button>
        </div>
      </div>
    </div>
  );
}
