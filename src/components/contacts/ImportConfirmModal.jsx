import { useMemo } from "react";
import { Check, FileText } from "lucide-react";
import { cn } from "@/lib/utils";
import { FormDialog, StatusPill } from "@/components/app/kit";
import useAbandonGuard from "@/components/import/useAbandonGuard";

const STATUS_LABELS = {
  lead: "Lead",
  prospect: "Prospect",
  customer: "Customer",
  churned: "Churned",
  unqualified: "Unqualified"
};

const STEPS = ["Upload File", "Review", "Import"];

function fullName(c) {
  return `${c.first_name || ""} ${c.last_name || ""}`.trim() || "Unnamed";
}

/** Compact numbered stepper. `current` is the 0-based active step. */
function ImportStepper({ steps, current }) {
  return (
    <ol className="flex flex-wrap items-center gap-2" aria-label="Import progress">
      {steps.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li key={label} className="flex items-center gap-2" aria-current={active ? "step" : undefined}>
            {i > 0 && <span aria-hidden="true" className="h-px w-5 bg-line" />}
            <span
              aria-hidden="true"
              className={cn(
                "grid h-5 w-5 place-items-center rounded-full text-[11px] font-medium tabular-nums",
                active ? "bg-primary text-white" : done ? "bg-surface-4 text-ink-2" : "border border-line text-ink-3"
              )}
            >
              {done ? <Check className="h-3 w-3" /> : i + 1}
            </span>
            <span className={cn("text-[12px]", active ? "font-medium text-ink" : "text-ink-3")}>
              {label}
              {done && <span className="sr-only"> (done)</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export default function ImportConfirmModal({ open, contacts, fileName, onConfirm, onCancel, importing }) {
  const total = contacts.length;
  const { withEmail, withPhone, withCompany } = useMemo(() => ({
    withEmail: contacts.filter(c => c.email).length,
    withPhone: contacts.filter(c => c.phone).length,
    withCompany: contacts.filter(c => c.company).length,
  }), [contacts]);
  const { confirmLeave } = useAbandonGuard({
    active: Boolean(open) && total > 0,
    running: Boolean(importing),
    description: `Nothing has been imported yet. “${fileName || "The file"}” (${total.toLocaleString("en-US")} row${total !== 1 ? "s" : ""}) will be discarded.`,
    cancelText: "Keep Reviewing",
  });
  if (!open) return null;

  const preview = contacts.slice(0, 5);
  const stats = [
    ["Total Contacts", total],
    ["With Email", withEmail],
    ["With Phone", withPhone],
    ["With Company", withCompany],
  ];

  return (
    <FormDialog
      open={open}
      onOpenChange={async (v) => { if (!v && !importing && await confirmLeave()) onCancel?.(); }}
      title="Review Contact Import"
      description="Check the preview below before adding these records."
      onSubmit={onConfirm}
      submitText={importing ? "Importing…" : `Import ${total} Contact${total !== 1 ? "s" : ""}`}
      submitting={importing}
      size="lg"
      footerStart={
        <p className="text-[12px] text-ink-3">
          <span className="tabular-nums">{total}</span> record{total !== 1 ? "s" : ""} will be added to this account.
        </p>
      }
    >
      <div className="space-y-4">
        <ImportStepper steps={STEPS} current={1} />

        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-4">
          {stats.map(([label, value]) => (
            <div key={label} className="bg-surface-1 px-3.5 py-2.5">
              <dt className="text-[12px] text-ink-3">{label}</dt>
              <dd className="mt-0.5 text-[18px] font-semibold leading-6 tabular-nums text-ink">{value}</dd>
            </div>
          ))}
        </dl>

        {fileName && (
          <p className="flex items-center gap-2 text-[12.5px] text-ink-3">
            <FileText aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
            <span className="truncate font-medium text-ink-2">{fileName}</span>
          </p>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-[12.5px] font-medium text-ink-2">Preview</p>
            <p className="text-[12px] tabular-nums text-ink-3">Showing {preview.length} of {total}</p>
          </div>
          <div className="overflow-hidden rounded-xl border border-line">
            <div className="max-h-64 overflow-auto">
              <table className="w-full text-[13px]">
                <thead className="sticky top-0 border-b border-line bg-surface-2 text-[12px] text-ink-3">
                  <tr>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Name</th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Email</th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Phone</th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Company</th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {preview.map((c, i) => (
                    <tr key={i}>
                      <td className="whitespace-nowrap px-3 py-2 font-medium text-ink">{fullName(c)}</td>
                      <td className="max-w-[180px] truncate whitespace-nowrap px-3 py-2 text-ink-3">{c.email || "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ink-3">{c.phone || "—"}</td>
                      <td className="max-w-[140px] truncate whitespace-nowrap px-3 py-2 text-ink-3">{c.company || "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <StatusPill dot={false} className="capitalize">
                          {STATUS_LABELS[c.status] || c.status || "lead"}
                        </StatusPill>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </FormDialog>
  );
}
