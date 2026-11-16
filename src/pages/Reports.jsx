import { useEffect, useMemo, useState } from "react";
import { collection, query, where, getDocs } from "firebase/firestore";
import { Building2 } from "lucide-react";
import { db } from "@/lib/firebase";
import { listScoped } from "@/lib/tenantScope";
import { pay } from "@/lib/billingApi";
import { useAuth } from "@/lib/AuthContext";
import { loadDealsForAccounts, dealLoadMessage } from "@/components/pipeline/forecast/dealReads";
import { Page, PageHeader, PageTabs, Section, NativeSelect, EmptyState } from "@/components/app/kit";
import { REPORT_TABS, RangePicker, ReportBody, ReportSkeleton, useReportState, ExportButton, DataTable } from "@/components/marketing/reporting/ReportViews";
import {
  filterByRange, callReport, campaignReport, isMessageCampaign, fmtCurrency, currencyOf, sharedCurrency, wonValueInRange,
} from "@/components/marketing/reporting/reportData";

const byAccount = async (coll, accountId, extra) => {
  let q = query(collection(db, coll), where("sub_account_id", "==", accountId));
  if (extra) q = query(q, extra);
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
};

/** Loads one collection for every sub-account in scope (one equality query each, so tenant rules apply per account). */
async function loadAll(coll, ids, extra) {
  const parts = await Promise.all(ids.map((id) => byAccount(coll, id, extra).catch((err) => { console.warn(`Reports: ${coll} for ${id} failed:`, err?.code || err?.message); return null; })));
  return { rows: parts.filter(Boolean).flat(), failed: parts.some((p) => p === null) };
}

const nameMap = (rows) => Object.fromEntries((rows || []).map((r) => [r.id, r.name || r.title || "Untitled"]));

export default function Reports() {
  const { user } = useAuth();
  const uid = user?.uid || null;
  const state = useReportState();
  const accountFilter = state.params.get("account") || "all";
  const [subAccounts, setSubAccounts] = useState(null);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    listScoped("SubAccount")
      .then((rows) => setSubAccounts(rows.filter((s) => !s.deleted_at).sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))))
      .catch((err) => { console.error("Reports: sub-accounts failed:", err); setSubAccounts([]); });
  }, []);

  useEffect(() => {
    if (!subAccounts) return;
    let alive = true;
    setData(null);
    const ids = accountFilter === "all" ? subAccounts.map((s) => s.id) : subAccounts.some((s) => s.id === accountFilter) ? [accountFilter] : [];
    const single = ids.length === 1 ? ids[0] : null;
    Promise.all([
      loadAll("Contact", ids),
      // One read per sub-account; staff limited to "only assigned data" get their own / followed deals there.
      loadDealsForAccounts(user, ids),
      loadAll("Campaign", ids),
      loadAll("Appointment", ids),
      loadAll("Activity", ids, where("type", "in", ["call", "email", "sms", "whatsapp"])),
      loadAll("Pipeline", ids),
      loadAll("BookingCalendar", ids),
      single ? pay(single, "list", { type: "transaction" }).then((r) => r?.items || []).catch(() => null) : Promise.resolve(null),
    ]).then(([contacts, deals, campaigns, appointments, activities, pipelines, calendars, transactions]) => {
      if (!alive) return;
      const failed = [contacts, campaigns, appointments, activities].some((p) => p.failed);
      setLoadError(failed ? "Some report data could not be loaded. Showing what is available." : "");
      const inScope = subAccounts.filter((sa) => ids.includes(sa.id));
      setData({
        contacts: contacts.rows,
        deals: deals.rows,
        dealsError: deals.failedIds.length
          ? `Opportunities of ${deals.failedIds.length} of ${ids.length} sub-account${ids.length === 1 ? "" : "s"} could not be loaded, so the opportunity figures leave them out. ${dealLoadMessage(deals.error)}`
          : "",
        currency: sharedCurrency(inScope),
        pipelines: pipelines.rows,
        campaigns: campaigns.rows,
        appointments: appointments.rows,
        activities: activities.rows,
        transactions,
        transactionsHint: single ? "No access to payments" : "Choose one sub-account",
        pipelineNames: nameMap(pipelines.rows),
        calendarNames: nameMap(calendars.rows),
      });
    });
    return () => { alive = false; };
    // Reload when the person or their access changes, not on every new profile object.
  }, [subAccounts, accountFilter, uid, user?.restrict_assigned_data]);

  // Per-sub-account comparison (overview, all sub-accounts).
  const perAccount = useMemo(() => {
    if (!data || !subAccounts || accountFilter !== "all") return [];
    const r = state.range;
    const contacts = filterByRange(data.contacts, r);
    const deals = filterByRange(data.deals, r); // created in the range
    const appts = filterByRange(data.appointments, r, ["start_time", "created_at", "created_date"]);
    const acts = filterByRange(data.activities, r, ["created_date", "created_at", "timestamp"]);
    const camps = filterByRange(data.campaigns.filter(isMessageCampaign), r, ["last_dispatched_at", "created_at", "created_date", "updated_at"]);
    const of = (rows, id) => rows.filter((x) => x.sub_account_id === id);
    return subAccounts.map((s) => ({
      id: s.id,
      name: s.name || "Untitled",
      contacts: of(contacts, s.id).length,
      opportunities: of(deals, s.id).length,
      currency: currencyOf(s),
      won: wonValueInRange(of(data.deals, s.id), r), // by the date they were won, not created
      appointments: of(appts, s.id).length,
      calls: callReport(of(acts, s.id)).total,
      campaignSent: campaignReport(of(camps, s.id)).totals.sent,
    }));
  }, [data, subAccounts, accountFilter, state.range]);

  const accountCols = [
    { key: "name", label: "Sub-account" },
    { key: "contacts", label: "New contacts", num: true },
    { key: "opportunities", label: "Opportunities", num: true },
    { key: "won", label: "Won value", num: true, format: (v, row) => fmtCurrency(v, row.currency) },
    { key: "appointments", label: "Appointments", num: true },
    { key: "calls", label: "Calls", num: true },
    { key: "campaignSent", label: "Campaign messages", num: true },
  ];

  return (
    <Page>
      <PageHeader
        title="Reports"
        description="Attribution, appointments, calls, messaging and sales across your sub-accounts."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect size="sm" aria-label="Sub-account" className="w-52" value={accountFilter} onChange={(e) => state.set({ account: e.target.value === "all" ? null : e.target.value })}>
              <option value="all">All sub-accounts</option>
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
          <EmptyState icon={Building2} title="No sub-accounts yet" body="Create a sub-account and its activity is reported here." />
        </Section>
      ) : data ? (
        <>
          <ReportBody tab={state.tab} range={state.range} data={data} prefix={accountFilter === "all" ? "agency-report" : `report-${accountFilter}`} />
          {state.tab === "overview" && accountFilter === "all" && (
            <Section title="By Sub-account" description="Each sub-account's numbers for the selected range" flush actions={<ExportButton filename={`agency-subaccounts-${new Date().toISOString().slice(0, 10)}.csv`} rows={perAccount} columns={accountCols} />}>
              <DataTable columns={accountCols} rows={perAccount} empty={null} />
            </Section>
          )}
        </>
      ) : (
        <ReportSkeleton />
      )}
    </Page>
  );
}
