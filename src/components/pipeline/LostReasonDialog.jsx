import { useEffect, useState } from "react";
import { FormDialog, Field, NativeSelect, fieldClass } from "@/components/app/kit";

/**
 * Asks why an opportunity was lost. `reasons` comes from lostReasonsFor(pipeline, subAccount) in src/lib/crmModel.js
 * (the pipeline's list, else the sub-account's, else the default list). The reason starts blank: nothing is picked
 * for the person, and "Mark as Lost" stays off until they choose one. `initialReason` preselects only when the caller
 * passes one that is in the list. onSubmit({ reason, note }).
 */
export default function LostReasonDialog({ open, onOpenChange, dealTitle, reasons = [], initialReason = "", onSubmit }) {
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
      title="Mark Opportunity as Lost?"
      description={dealTitle ? `Record why ${/^\d+ selected/.test(dealTitle) ? dealTitle : `"${dealTitle}"`} ${/^\d+ selected/.test(dealTitle) ? "were" : "was"} lost. The reason shows on the card and in reports.` : "Record why this opportunity was lost."}
      submitText="Mark as Lost"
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
        <Field label="Lost Reason" required hint={reason ? undefined : "Pick the reason that fits best."}>
          <NativeSelect id="lost-reason" value={reason} onChange={(e) => setReason(e.target.value)} required>
            <option value="" disabled>Pick a reason</option>
            {options.map((r) => <option key={r} value={r}>{r}</option>)}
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
