import { useEffect, useState } from "react";
import { FormDialog, Field, NativeSelect, fieldClass } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";

/**
 * Asks why an opportunity was lost. `reasons` comes from lostReasonsFor(pipeline, subAccount) in src/lib/crmModel.js
 * (the pipeline's list, else the sub-account's, else the default list). The reason starts blank: nothing is picked
 * for the person, and "Mark as Lost" stays off until they choose one. `bulk`: dealTitle names several opportunities. `initialReason` preselects only when the caller
 * passes one that is in the list. onSubmit({ reason, note }).
 */
export default function LostReasonDialog({ open, onOpenChange, dealTitle, bulk = false, reasons = [], initialReason = "", onSubmit }) {
  const { t } = useTranslation("pipeline");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setReason(initialReason && reasons.includes(initialReason) ? initialReason : "");
      setNote("");
      setSaving(false);
    }
    // Reset only when the dialog opens: a new `reasons` array while it is open must not clear the choice.
  }, [open]);

  const options = reason && !reasons.includes(reason) ? [reason, ...reasons] : reasons;

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!saving) onOpenChange(v); }}
      size="sm"
      title={t("dialogs.lost.title")}
      description={dealTitle ? t(bulk || /^\d+ selected/.test(dealTitle) ? "dialogs.lost.desc_bulk" : "dialogs.lost.desc_single", { title: dealTitle }) : t("dialogs.lost.desc_none")}
      submitText={t("dialogs.lost.submit")}
      submitting={saving}
      submitDisabled={!reason}
      danger
      onSubmit={async () => {
        if (!reason) return;
        setSaving(true);
        try {
          await onSubmit?.({ reason, note: note.trim() });
          onOpenChange(false);
        } finally {
          setSaving(false);
        }
      }}
    >
      <div className="space-y-4">
        <Field label={t("dialogs.lost.reason")} required hint={reason ? undefined : t("dialogs.lost.reason_hint")}>
          <NativeSelect id="lost-reason" value={reason} onChange={(e) => setReason(e.target.value)} required>
            <option value="" disabled>{t("dialogs.lost.pick")}</option>
            {options.map((r) => <option key={r} value={r}>{r}</option>)}
          </NativeSelect>
        </Field>
        <Field label={t("dialogs.lost.note")} hint={t("dialogs.lost.note_hint")}>
          <textarea
            id="lost-note"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className={`${fieldClass} py-2 leading-5`}
            placeholder={t("dialogs.lost.note_placeholder")}
          />
        </Field>
      </div>
    </FormDialog>
  );
}
