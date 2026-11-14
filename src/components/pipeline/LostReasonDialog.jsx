import { useEffect, useState } from "react";
import { FormDialog, Field, NativeSelect, fieldClass } from "@/components/app/kit";

/**
 * Asks why an opportunity was lost. `reasons` comes from the pipeline (lost_reasons) or the
 * sub-account, else the default list. onSubmit({ reason, note }).
 */
export default function LostReasonDialog({ open, onOpenChange, dealTitle, reasons = [], initialReason = "", onSubmit }) {
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setReason(initialReason && reasons.includes(initialReason) ? initialReason : reasons[0] || "");
      setNote("");
      setSaving(false);
    }
  }, [open, initialReason, reasons]);

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!saving) onOpenChange(v); }}
      size="sm"
      title="Mark Opportunity as Lost?"
      description={dealTitle ? `Record why "${dealTitle}" was lost. The reason shows on the card and in reports.` : "Record why this opportunity was lost."}
      submitText="Mark as Lost"
      submitting={saving}
      danger
      onSubmit={async () => {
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
        <Field label="Lost Reason" required>
          <NativeSelect id="lost-reason" value={reason} onChange={(e) => setReason(e.target.value)} required>
            {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Note" hint="Optional. Saved with the opportunity.">
          <textarea
            id="lost-note"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className={`${fieldClass} py-2 leading-5`}
            placeholder="e.g. Went with a cheaper local provider"
          />
        </Field>
      </div>
    </FormDialog>
  );
}
