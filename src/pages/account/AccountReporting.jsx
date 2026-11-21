import { useParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { useAuth } from "@/lib/AuthContext";
import { Page, PageHeader, PageTabs } from "@/components/app/kit";
import { REPORT_TABS, RangePicker, ReportBody, ReportSkeleton, useReportState } from "@/components/marketing/reporting/ReportViews";
import { loadReport, reportErrorMessage } from "@/components/marketing/reporting/reportApi";

/**
 * Sub-account Reporting. The figures are worked out on the server for the chosen range (reportSummary): the server
 * checks access to this sub-account, gives staff limited to "only assigned data" their own opportunities, and leaves
 * payments out for people without the Payments permission (the card then says "Not available").
 */
export default function AccountReporting() {
  const { accountId } = useParams();
  const { user } = useAuth();
  const uid = user?.uid || null;
  const state = useReportState();
  const { range } = state;
  const [report, setReport] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setReport(null);
    setFailed(false);
    loadReport({ scope: "account", accountId, range, viewer: `${uid}|${user?.restrict_assigned_data === true}` })
      .then((r) => {
        if (!alive) return;
        setLoadError(r.loadError || "");
        setReport(r);
      })
      .catch((err) => {
        console.warn("Reporting load failed:", err);
        if (!alive) return;
        setLoadError(reportErrorMessage(err));
        setFailed(true);
      });
    return () => { alive = false; };
    // Reload when the person or their access changes, not on every new profile object.
  }, [accountId, uid, user?.restrict_assigned_data, range]);

  return (
    <Page>
      <PageHeader
        title="Reporting"
        description="Attribution, appointments, calls, messaging and sales for this account."
        actions={<RangePicker state={state} />}
      >
        <PageTabs items={REPORT_TABS} value={state.tab} onChange={(tab) => state.set({ tab })} />
      </PageHeader>

      {loadError && (
        <div role="alert" className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-300">{loadError}</div>
      )}

      {report ? (
        <ReportBody tab={state.tab} report={report} prefix="reporting" linkBase={`/account/${accountId}`} />
      ) : failed ? null : (
        <ReportSkeleton />
      )}
    </Page>
  );
}
