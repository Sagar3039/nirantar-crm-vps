import { useMemo } from "react";
import { Check, FileText } from "lucide-react";
import { cn } from "@/lib/utils";
import { FormDialog, StatusPill } from "@/components/app/kit";
import useAbandonGuard from "@/components/import/useAbandonGuard";
import { Trans, useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

/** Contact status (the saved value) -> its label key in contacts:import.status. */
const STATUS_KEYS = {
  lead: "import.status.lead",
  prospect: "import.status.prospect",
  customer: "import.status.customer",
  churned: "import.status.churned",
  unqualified: "import.status.unqualified"
};

const STEP_KEYS = ["import.steps.upload_file", "import.steps.review", "import.steps.import"];

function fullName(c, t) {
  return `${c.first_name || ""} ${c.last_name || ""}`.trim() || t("import.unnamed");
}

/** Compact numbered stepper. `current` is the 0-based active step. */
function ImportStepper({ steps, current }) {
  const { t } = useTranslation("contacts");
  return (
    <ol className="flex flex-wrap items-center gap-2" aria-label={t("import.progress_label")}>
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
              {done && <span className="sr-only"> {t("import.step_done")}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export default function ImportConfirmModal({ open, contacts, fileName, onConfirm, onCancel, importing }) {
  const { t } = useTranslation("contacts");
  const total = contacts.length;
  const { withEmail, withPhone, withCompany } = useMemo(() => ({
    withEmail: contacts.filter(c => c.email).length,
    withPhone: contacts.filter(c => c.phone).length,
    withCompany: contacts.filter(c => c.company).length,
  }), [contacts]);
  const { confirmLeave } = useAbandonGuard({
    active: Boolean(open) && total > 0,
    running: Boolean(importing),
    description: t("import.discard_rows", { file: fileName || t("import.the_file"), count: total, formatted: formatNumber(total) }),
    cancelText: t("import.keep_reviewing"),
  });
  if (!open) return null;

  const preview = contacts.slice(0, 5);
  const stats = [
    [t("import.review.total_contacts"), total],
    [t("import.review.with_email"), withEmail],
    [t("import.review.with_phone"), withPhone],
    [t("import.review.with_company"), withCompany],
  ];

  return (
    <FormDialog
      open={open}
      onOpenChange={async (v) => { if (!v && !importing && await confirmLeave()) onCancel?.(); }}
      title={t("import.review.title")}
      description={t("import.review.description")}
      onSubmit={onConfirm}
      submitText={importing ? t("import.importing") : t("import.review.submit", { count: total })}
      submitting={importing}
      size="lg"
      footerStart={
        <p className="text-[12px] text-ink-3">
          <Trans t={t} i18nKey="import.review.will_be_added" count={total} values={{ count: total }} components={{ n: <span className="tabular-nums" /> }} />
        </p>
      }
    >
      <div className="space-y-4">
        <ImportStepper steps={STEP_KEYS.map((k) => t(k))} current={1} />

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
            <p className="text-[12.5px] font-medium text-ink-2">{t("import.review.preview")}</p>
            <p className="text-[12px] tabular-nums text-ink-3">{t("import.review.showing", { shown: preview.length, total })}</p>
          </div>
          <div className="overflow-hidden rounded-xl border border-line">
            <div className="max-h-64 overflow-auto">
              <table className="w-full text-[13px]">
                <thead className="sticky top-0 border-b border-line bg-surface-2 text-[12px] text-ink-3">
                  <tr>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("import.columns.name")}</th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("import.columns.email")}</th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("import.columns.phone")}</th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("import.columns.company")}</th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("import.columns.status")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {preview.map((c, i) => (
                    <tr key={i}>
                      <td className="whitespace-nowrap px-3 py-2 font-medium text-ink">{fullName(c, t)}</td>
                      <td className="max-w-[180px] truncate whitespace-nowrap px-3 py-2 text-ink-3">{c.email || "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ink-3">{c.phone || "—"}</td>
                      <td className="max-w-[140px] truncate whitespace-nowrap px-3 py-2 text-ink-3">{c.company || "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <StatusPill dot={false} className="capitalize">
                          {STATUS_KEYS[c.status] ? t(STATUS_KEYS[c.status]) : c.status || t("import.status.lead_fallback")}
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
