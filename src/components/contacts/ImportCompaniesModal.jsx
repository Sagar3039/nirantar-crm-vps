import { useState, useMemo } from "react";
import { FileText, Download, Clock, Upload, Info } from "lucide-react";
import { downloadCompanySampleCsv } from "@/utils/csvHelper";
import { Button } from "@/components/ui/button";
import { EmptyState, FormDialog, NativeSelect, StatusPill } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";

const STATUS_TONES = { completed: "green", failed: "red", in_progress: "amber" };

function initials(name = "") {
  return name.trim().split(/\s+/).map((n) => n[0]).filter(Boolean).join("").slice(0, 2).toUpperCase() || "U";
}

function fmt(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "—";
  return formatDateTime(d, {
    month: "short", day: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit"
  });
}

export default function ImportCompaniesModal({
  open,
  onClose,
  onStartCsv,
  history = []
}) {
  const { t } = useTranslation("contacts");
  const [dateFilter, setDateFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");

  const filteredHistory = useMemo(() => {
    return (history || []).filter((h) => {
      if (statusFilter !== "all" && h.status !== statusFilter) return false;
      return true;
    });
  }, [history, statusFilter]);


  const columns = ["Phone", "Email", "Website", "Industry", "Address", "City", "State", "Postal Code", "Country"];

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!v) onClose(); }}
      title={t("companies.import_modal.title")}
      description={t("companies.import_modal.description")}
      cancelText={t("common:actions.close")}
      size="xl"
      className="max-w-3xl"
    >
      <div className="space-y-6">
        {/* Method */}
        <section aria-labelledby="company-import-method" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <h3 id="company-import-method" className="sr-only">{t("companies.import_modal.method")}</h3>
          <div className="flex flex-col gap-2 rounded-xl border border-line bg-surface-1 p-4">
            <div className="flex items-center gap-2">
              <FileText aria-hidden="true" className="h-4 w-4 text-ink-3" />
              <p className="text-[13.5px] font-semibold text-ink">{t("companies.import_modal.from_csv")}</p>
            </div>
            <p className="text-[12.5px] leading-5 text-ink-3">
              {t("companies.import_modal.from_csv_hint")}
            </p>
            <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
              <Button type="button" size="sm" onClick={() => onStartCsv?.()}>
                <Upload aria-hidden="true" />
                {t("companies.import_modal.start")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => downloadCompanySampleCsv()}
                title={t("companies.import_modal.template_hint")}
              >
                <Download aria-hidden="true" />
                {t("companies.import_modal.template")}
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-xl border border-line bg-surface-1 p-4">
            <div className="flex items-center gap-2">
              <Info aria-hidden="true" className="h-4 w-4 text-ink-3" />
              <p className="text-[13.5px] font-semibold text-ink">{t("companies.import_modal.columns_title")}</p>
            </div>
            <p className="text-[12.5px] leading-5 text-ink-3">{t("companies.import_modal.columns_hint")}</p>
            <ul className="flex flex-wrap gap-1" aria-label={t("companies.import_modal.columns_aria")}>
              <li className="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-[12px] font-medium text-blue-300">
                {/* i18n-ignore: the CSV column header to use, matched in English */}
                Company Name <span className="font-normal text-ink-3">{t("companies.import_modal.required")}</span>
              </li>
              {columns.map((c) => (
                <li key={c} className="rounded-md border border-line bg-surface-2 px-2 py-0.5 text-[12px] text-ink-2">{c}</li>
              ))}
            </ul>
            <p className="mt-auto text-[12px] text-ink-3">
              {t("companies.import_modal.link_note")}
            </p>
          </div>
        </section>

        {/* History */}
        <section aria-labelledby="company-import-history" className="border-t border-line pt-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h3 id="company-import-history" className="text-[14px] font-semibold text-ink">{t("companies.import_modal.history_title")}</h3>
              <p className="mt-0.5 text-[12.5px] text-ink-3">{t("companies.import_modal.history_hint")}</p>
            </div>
            <NativeSelect size="sm" aria-label={t("companies.import_modal.filter_status")} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">{t("companies.import_modal.status_all")}</option>
              <option value="completed">{t("companies.status.completed")}</option>
              <option value="failed">{t("companies.status.failed")}</option>
            </NativeSelect>
          </div>

          <div className="mt-3 overflow-hidden rounded-xl border border-line">
            {filteredHistory.length === 0 ? (
              <EmptyState compact icon={Clock} title={t("companies.import_modal.empty_title")} body={t("companies.import_modal.empty_body")} />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead className="border-b border-line bg-surface-2 text-[12px] text-ink-3">
                    <tr>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("companies.import_modal.cols.source")}</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("companies.import_modal.cols.imported_by")}</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("companies.import_modal.cols.status")}</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">{t("companies.import_modal.cols.records")}</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">{t("companies.import_modal.cols.updated")}</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">{t("companies.import_modal.cols.skipped")}</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{t("companies.import_modal.cols.date")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {filteredHistory.map((h) => (
                      <tr key={h.id} className="transition-colors hover:bg-surface-2">
                        <td className="whitespace-nowrap px-3 py-2 font-medium text-ink">{h.source || t("companies.import_modal.csv_file")}</td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <div className="flex items-center gap-2">
                            <span aria-hidden="true" className="grid h-6 w-6 place-items-center rounded-full bg-surface-4 text-[11px] font-medium text-ink-2">
                              {initials(h.importedBy)}
                            </span>
                            <span className="max-w-[120px] truncate text-ink-2">{h.importedBy || t("companies.import_modal.you")}</span>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <StatusPill tone={STATUS_TONES[h.status] || "green"}>{STATUS_TONES[h.status] ? t(`companies.status.${h.status}`) : h.status}</StatusPill>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums text-ink">{h.records || 0}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-ink-3">{h.updated || 0}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-ink-3">{h.skippedDuplicates || 0}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-ink-3">{fmt(h.completedAt || h.startedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>
    </FormDialog>
  );
}
