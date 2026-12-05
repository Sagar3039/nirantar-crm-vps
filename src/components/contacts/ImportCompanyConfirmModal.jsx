import { useState } from "react";
import { Check, FileText } from "lucide-react";
import { cn } from "@/lib/utils";
import { FormDialog, StatusPill } from "@/components/app/kit";
import useAbandonGuard from "@/components/import/useAbandonGuard";
import { Trans, useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const STEPS = ["upload", "review", "import"]; // companies.confirm.steps.<id>

/** Compact numbered stepper. `current` is the 0-based active step. */
function ImportStepper({ steps, current }) {
  const { t } = useTranslation("contacts");
  return (
    <ol className="flex flex-wrap items-center gap-2" aria-label={t("companies.confirm.progress_aria")}>
      {steps.map((id, i) => {
        const label = t(`companies.confirm.steps.${id}`);
        const done = i < current;
        const active = i === current;
        return (
          <li key={id} className="flex items-center gap-2" aria-current={active ? "step" : undefined}>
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
              {done && <span className="sr-only"> {t("companies.confirm.step_done")}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Duplicate strategies; label and hint: companies.confirm.strategies.<id>.label / .hint */
const STRATEGIES = ["skip", "update", "create_all"];

export default function ImportCompanyConfirmModal({
  open,
  companies = [],
  fileName,
  existingCompanies = [],
  onConfirm,
  onCancel,
  importing
}) {
  const { t } = useTranslation("contacts");
  const [duplicateStrategy, setDuplicateStrategy] = useState("skip"); // 'skip' | 'update' | 'create_all'

  const total = companies.length;
  const { confirmLeave } = useAbandonGuard({
    active: Boolean(open) && total > 0,
    running: Boolean(importing),
    description: t("companies.confirm.discard", { count: total, rows: formatNumber(total), file: fileName || t("companies.confirm.the_file") }),
    cancelText: t("companies.confirm.keep_reviewing"),
  });
  if (!open) return null;

  const preview = companies.slice(0, 5);
  const withWebsite = companies.filter((c) => c.website).length;
  const withPhone = companies.filter((c) => c.phone || c.business_phone).length;
  const withEmail = companies.filter((c) => c.email || c.business_email).length;

  // Calculate potential duplicates
  const existingNames = new Set(
    (existingCompanies || []).map((b) => (b.name || b.company || b.business_name || "").toLowerCase().trim()).filter(Boolean)
  );
  const potentialDuplicates = companies.filter((c) => existingNames.has((c.name || "").toLowerCase().trim())).length;

  const stats = [
    [t("companies.confirm.stats.total"), total],
    [t("companies.confirm.stats.with_website"), withWebsite],
    [t("companies.confirm.stats.with_phone"), withPhone],
    [t("companies.confirm.stats.with_email"), withEmail],
  ];

  return (
    <FormDialog
      open={open}
      onOpenChange={async (v) => { if (!v && !importing && await confirmLeave()) onCancel?.(); }}
      title={t("companies.confirm.title")}
      description={t("companies.confirm.description")}
      onSubmit={() => onConfirm(duplicateStrategy)}
      submitText={importing ? t("companies.confirm.importing") : t("companies.confirm.submit", { count: total })}
      submitting={importing}
      size="lg"
      footerStart={
        <p className="text-[12px] text-ink-3">
          <Trans t={t} i18nKey="companies.confirm.ready" count={total} components={{ n: <span className="tabular-nums" /> }} />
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
          <div className="flex items-center justify-between gap-3 text-[12.5px]">
            <p className="flex min-w-0 items-center gap-2 text-ink-3">
              <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
              <span className="truncate font-medium text-ink-2">{fileName}</span>
            </p>
            <span className="shrink-0 text-[12px] tabular-nums text-ink-3">{t("companies.confirm.detected", { count: total })}</span>
          </div>
        )}

        {/* Duplicate handling */}
        <fieldset className="min-w-0">
          <legend className="mb-2 flex w-full items-center justify-between gap-3 text-[12.5px] font-medium text-ink-2">
            {t("companies.confirm.duplicate_handling")}
            {potentialDuplicates > 0 && (
              <StatusPill tone="amber">
                {t("companies.confirm.matching", { count: potentialDuplicates })}
              </StatusPill>
            )}
          </legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t("companies.confirm.duplicate_aria")}>
            {STRATEGIES.map((id) => {
              const label = t(`companies.confirm.strategies.${id}.label`);
              const hint = t(`companies.confirm.strategies.${id}.hint`);
              const active = duplicateStrategy === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setDuplicateStrategy(id)}
                  className={cn(
                    "flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
                    active ? "border-primary/60 bg-primary/10" : "border-line bg-surface-1 hover:border-line-2 hover:bg-surface-2"
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "mt-0.5 grid h-3.5 w-3.5 shrink-0 place-items-center rounded-full border",
                      active ? "border-primary" : "border-line-2"
                    )}
                  >
                    {active && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-ink">{label}</span>
                    <span className="block text-[12px] text-ink-3">{hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>

        {/* Preview table */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-[12.5px] font-medium text-ink-2">{t("companies.confirm.preview")}</p>
            <p className="text-[12px] tabular-nums text-ink-3">{t("companies.confirm.showing", { shown: preview.length, total })}</p>
          </div>
          <div className="overflow-hidden rounded-xl border border-line">
            <div className="max-h-56 overflow-auto">
              <table className="w-full text-[13px]">
                <thead className="sticky top-0 border-b border-line bg-surface-2 text-[12px] text-ink-3">
                  <tr>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("companies.fields.company_name")}</th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("companies.fields.phone")}</th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("companies.fields.email")}</th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("companies.fields.website")}</th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("companies.fields.industry")}</th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("companies.fields.location")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {preview.map((c, i) => (
                    <tr key={i}>
                      <td className="whitespace-nowrap px-3 py-2 font-medium text-ink">
                        {c.name || t("companies.confirm.unnamed")}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ink-3">
                        {c.phone || c.business_phone || "—"}
                      </td>
                      <td className="max-w-[150px] truncate whitespace-nowrap px-3 py-2 text-ink-3">
                        {c.email || c.business_email || "—"}
                      </td>
                      <td className="max-w-[130px] truncate whitespace-nowrap px-3 py-2 text-ink-3">
                        {c.website || "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        {c.industry ? (
                          <StatusPill dot={false}>{c.industry}</StatusPill>
                        ) : (
                          <span className="text-ink-4">—</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-ink-3">
                        {[c.city, c.state, c.country].filter(Boolean).join(", ") || "—"}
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
