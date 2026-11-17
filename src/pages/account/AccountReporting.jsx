import { useParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { collection, query, where, getDocs, getDoc, doc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { pay } from "@/lib/billingApi";
import { useAuth } from "@/lib/AuthContext";
import { loadAccountDeals, dealLoadMessage } from "@/components/pipeline/forecast/dealReads";
import { currencyOf } from "@/components/marketing/reporting/reportData";
import { Page, PageHeader, PageTabs } from "@/components/app/kit";
import { REPORT_TABS, RangePicker, ReportBody, ReportSkeleton, useReportState } from "@/components/marketing/reporting/ReportViews";

const scoped = async (coll, accountId, extra) => {
  let q = query(collection(db, coll), where("sub_account_id", "==", accountId));
  if (extra) q = query(q, extra);
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
};

const paymentsBlocked = (user, accountId) => {
  // This sub-account's role/permissions win over the account-wide ones (same as the server's check).
  const scoped = user?.subaccount_access?.[accountId];
  const role = scoped?.role || user?.role;
  const pay = ((scoped && scoped.permissions) || user?.permissions || {}).payments;
  return role === "viewer" || (role === "staff" && (pay === false || pay?.enabled === false));
};

const nameMap = (rows) => Object.fromEntries((rows || []).map((r) => [r.id, r.name || r.title || "Untitled"]));

export default function AccountReporting() {
  const { accountId } = useParams();
  const { user } = useAuth();
  const uid = user?.uid || null;
  const state = useReportState();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    let alive = true;
    setData(null);
    const safe = (p) => p.catch((err) => { console.warn("Reporting load failed:", err); return { __error: true }; });
    Promise.all([
      safe(scoped("Contact", accountId)),
      // Staff limited to "only assigned data" can only read the deals they own or follow (firestore.rules).
      loadAccountDeals(user, accountId).catch((err) => { console.warn("Reporting: opportunities failed:", err); return { __error: err }; }),
      safe(scoped("Campaign", accountId)),
      safe(scoped("Appointment", accountId)),
      safe(scoped("Activity", accountId, where("type", "in", ["call", "email", "sms", "whatsapp"]))),
      safe(scoped("Pipeline", accountId)),
      safe(scoped("BookingCalendar", accountId)),
      // Same check as the payments function (functions/src/wave/payments.js): viewers and staff with Payments turned
      // off are refused, so don't ask - the report shows no payment figures for them.
      paymentsBlocked(user, accountId) ? Promise.resolve(null) : safe(pay(accountId, "list", { type: "transaction" }).then((r) => r?.items || [])),
      getDoc(doc(db, "SubAccount", accountId)).then((snap) => (snap.exists() ? snap.data() : null)).catch(() => null),
    ]).then(([contacts, deals, campaigns, appointments, activities, pipelines, calendars, transactions, subAccount]) => {
      if (!alive) return;
      const rows = (v) => (Array.isArray(v) ? v : []);
      const failed = [contacts, campaigns, appointments, activities].some((v) => v?.__error);
      setLoadError(failed ? "Some report data could not be loaded. Showing what is available." : "");
      setData({
        contacts: rows(contacts),
        deals: rows(deals),
        dealsError: deals?.__error ? dealLoadMessage(deals.__error) : "",
        currency: currencyOf(subAccount),
        pipelines: rows(pipelines),
        campaigns: rows(campaigns),
        appointments: rows(appointments),
        activities: rows(activities),
        transactions: Array.isArray(transactions) ? transactions : null, // null = no access to payments
        pipelineNames: nameMap(rows(pipelines)),
        calendarNames: nameMap(rows(calendars)),
      });
    });
    return () => { alive = false; };
    // Reload when the person or their access changes, not on every new profile object.
  }, [accountId, uid, user?.restrict_assigned_data]);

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
