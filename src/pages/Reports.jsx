import { useEffect, useState } from "react";
import { Building2 } from "lucide-react";
import { listScoped } from "@/lib/tenantScope";
import { useAuth } from "@/lib/AuthContext";
import { Page, PageHeader, PageTabs, Section, NativeSelect, EmptyState } from "@/components/app/kit";
import { REPORT_TABS, RangePicker, ReportBody, ReportSkeleton, useReportState, ExportButton, DataTable } from "@/components/marketing/reporting/ReportViews";
import { fmtCurrency } from "@/components/marketing/reporting/reportData";
import { loadReport, reportErrorMessage } from "@/components/marketing/reporting/reportApi";
import { useTranslation } from "@/i18n/react";

/**
 * Agency Reports: the same report as a sub-account's Reporting page, over every sub-account in scope (or one chosen
 * one), plus a per-sub-account table. The figures are worked out on the server (reportSummary), which checks that the
 * person can reach every sub-account asked for.
 */
export default function Reports() {
  const { t } = useTranslation("pages");
  const { user } = useAuth();
  const uid = user?.uid || null;
  const state = useReportState();
  const { range } = state;
  const accountFilter = state.params.get("account") || "all";
  const [subAccounts, setSubAccounts] = useState(null);
  const [report, setReport] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    listScoped("SubAccount")
      .then((rows) => setSubAccounts(rows.filter((s) => !s.deleted_at).sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))))
      .catch((err) => { console.error("Reports: sub-accounts failed:", err); setSubAccounts([]); });
  }, []);

  useEffect(() => {
    if (!subAccounts) return;
    let alive = true;
    setReport(null);
    setFailed(false);
    const ids = accountFilter === "all" ? subAccounts.map((s) => s.id) : subAccounts.some((s) => s.id === accountFilter) ? [accountFilter] : [];
    loadReport({ scope: "agency", accountIds: ids, perAccount: accountFilter === "all", range, viewer: `${uid}|${user?.restrict_assigned_data === true}` })
      .then((r) => {
        if (!alive) return;
        setLoadError(r.loadError || "");
        setReport(r);
      })
      .catch((err) => {
        console.warn("Reports load failed:", err);
        if (!alive) return;
        setLoadError(reportErrorMessage(err));
        setFailed(true);
      });
    return () => { alive = false; };
    // Reload when the person or their access changes, not on every new profile object.
  }, [subAccounts, accountFilter, uid, user?.restrict_assigned_data, range]);

  // Per-sub-account comparison (overview, all sub-accounts), worked out by the server for the same range.
  const perAccount = report && accountFilter === "all" ? report.perAccount || [] : [];

  const accountCols = [
    { key: "name", label: t("agency.reports.col_name") },
    { key: "contacts", label: t("agency.reports.col_contacts"), num: true },
    { key: "opportunities", label: t("agency.reports.col_opportunities"), num: true },
    { key: "won", label: t("agency.reports.col_won"), num: true, format: (v, row) => fmtCurrency(v, row.currency) },
    { key: "appointments", label: t("agency.reports.col_appointments"), num: true },
    { key: "calls", label: t("agency.reports.col_calls"), num: true },
    { key: "campaignSent", label: t("agency.reports.col_campaign"), num: true },
  ];

  return (
    <Page>
      <PageHeader
        title={t("agency.reports.title")}
        description={t("agency.reports.desc")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect size="sm" aria-label={t("agency.reports.account")} className="w-52" value={accountFilter} onChange={(e) => state.set({ account: e.target.value === "all" ? null : e.target.value })}>
              <option value="all">{t("agency.reports.all")}</option>
              {(subAccounts || []).map((s) => <option key={s.id} value={s.id}>{s.name || s.id}</option>)}
            </NativeSelect>
            <RangePicker state={state} />
          </div>
        }
      >
        <PageTabs items={REPORT_TABS} value={state.tab} onChange={(tab) => state.set({ tab })} />
      </PageHeader>

      {loadError && (
        <div role="alert" className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-300">{loadError}</div>
      )}

      {subAccounts && subAccounts.length === 0 ? (
        <Section>
          <EmptyState icon={Building2} title={t("agency.reports.none")} body={t("agency.reports.none_body")} />
        </Section>
      ) : report ? (
        <>
          <ReportBody tab={state.tab} report={report} prefix={accountFilter === "all" ? "agency-report" : `report-${accountFilter}`} />
          {state.tab === "overview" && accountFilter === "all" && (
            <Section title={t("agency.reports.by_account")} description={t("agency.reports.by_account_desc")} flush actions={<ExportButton filename={`agency-subaccounts-${new Date().toISOString().slice(0, 10)}.csv`} rows={perAccount} columns={accountCols} />}>
              <DataTable columns={accountCols} rows={perAccount} empty={null} />
            </Section>
          )}
        </>
      ) : failed ? null : (
        <ReportSkeleton />
      )}
    </Page>
  );
}
