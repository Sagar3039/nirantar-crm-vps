import { useParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { collection, query, where, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { pay } from "@/lib/billingApi";
import { Page, PageHeader, PageTabs } from "@/components/app/kit";
import { REPORT_TABS, RangePicker, ReportBody, ReportSkeleton, useReportState } from "@/components/marketing/reporting/ReportViews";

const scoped = async (coll, accountId, extra) => {
  let q = query(collection(db, coll), where("sub_account_id", "==", accountId));
  if (extra) q = query(q, extra);
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
};

const nameMap = (rows) => Object.fromEntries((rows || []).map((r) => [r.id, r.name || r.title || "Untitled"]));

export default function AccountReporting() {
  const { accountId } = useParams();
  const state = useReportState();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    let alive = true;
    setData(null);
    const safe = (p) => p.catch((err) => { console.warn("Reporting load failed:", err); return { __error: true }; });
    Promise.all([
      safe(scoped("Contact", accountId)),
      safe(scoped("Deal", accountId)),
      safe(scoped("Campaign", accountId)),
      safe(scoped("Appointment", accountId)),
      safe(scoped("Activity", accountId, where("type", "in", ["call", "email", "sms", "whatsapp"]))),
      safe(scoped("Pipeline", accountId)),
      safe(scoped("BookingCalendar", accountId)),
      safe(pay(accountId, "list", { type: "transaction" }).then((r) => r?.items || [])),
    ]).then(([contacts, deals, campaigns, appointments, activities, pipelines, calendars, transactions]) => {
      if (!alive) return;
      const rows = (v) => (Array.isArray(v) ? v : []);
      const failed = [contacts, deals, campaigns, appointments, activities].some((v) => v?.__error);
      setLoadError(failed ? "Some report data could not be loaded. Showing what is available." : "");
      setData({
        contacts: rows(contacts),
        deals: rows(deals),
        campaigns: rows(campaigns),
        appointments: rows(appointments),
        activities: rows(activities),
        transactions: Array.isArray(transactions) ? transactions : null, // null = no access to payments
        pipelineNames: nameMap(rows(pipelines)),
        calendarNames: nameMap(rows(calendars)),
      });
    });
    return () => { alive = false; };
  }, [accountId]);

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

      {data ? (
        <ReportBody tab={state.tab} range={state.range} data={data} prefix="reporting" linkBase={`/account/${accountId}`} />
      ) : (
        <ReportSkeleton />
      )}
    </Page>
  );
}
