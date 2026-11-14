import { useParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, BarChart, Bar } from "recharts";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Users, GitBranch, DollarSign, LineChart as LineChartIcon, Megaphone } from "lucide-react";
import { Page, PageHeader, Section, StatCard, StatGrid, EmptyState } from "@/components/app/kit";


const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, '==', v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};
const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};
const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};
const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

const STATUS_COLORS = { lead: "#2563eb", prospect: "#93c5fd", customer: "#10b981", churned: "#ef4444" };

export default function AccountReporting() {
  const { accountId } = useParams();
  const [contacts, setContacts] = useState([]);
  const [deals, setDeals] = useState([]);
  const [campaigns, setCampaigns] = useState([]);

  useEffect(() => {
    _getDocs("Contact", { sub_account_id: accountId }).then(res => setContacts(res || [])).catch(() => setContacts([]));
    _getDocs("Deal", { sub_account_id: accountId }).then(res => setDeals(res || [])).catch(() => setDeals([]));
    _getDocs("Campaign", { sub_account_id: accountId }).then(res => setCampaigns(res || [])).catch(() => setCampaigns([]));
  }, [accountId]);

  const contactList = contacts || [];
  const dealList = deals || [];
  const campaignList = campaigns || [];

  const statusData = ["lead","prospect","customer","churned"].map(s => ({
    name: s, value: contactList.filter(c => c.status === s).length
  })).filter(d => d.value > 0);

  const getMonth = (dateString) => {
    if (!dateString) return "Unknown";
    const d = new Date(dateString);
    if (isNaN(d.getTime())) return "Unknown";
    return d.toLocaleString('default', { month: 'short' });
  };

  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  const monthlyDataMap = {};

  contactList.forEach(c => {
    const m = getMonth(c.created_date);
    if (!monthlyDataMap[m]) monthlyDataMap[m] = { month: m, contacts: 0, revenue: 0 };
    monthlyDataMap[m].contacts += 1;
  });

  dealList.forEach(d => {
    const m = getMonth(d.created_date || d.expected_close_date);
    if (!monthlyDataMap[m]) monthlyDataMap[m] = { month: m, contacts: 0, revenue: 0 };
    monthlyDataMap[m].revenue += (d.value || 0);
  });

  const monthlyData = Object.values(monthlyDataMap)
    .filter(d => d.month !== "Unknown")
    .sort((a, b) => months.indexOf(a.month) - months.indexOf(b.month));

  const wonRevenue = dealList.filter(d => d.status === "won").reduce((s, d) => s + (d.value || 0), 0);

  const campaignData = campaignList.map(c => ({
    name: c.name || "Unnamed",
    sent: c.sent || 0,
    opened: c.opened || 0,
    clicked: c.clicked || 0
  }));

  const tick = { fill: "#8a8f98", fontSize: 11 };
  const tooltipProps = {
    contentStyle: { background: "#141516", border: "1px solid #34343a", borderRadius: 8, fontSize: 12, color: "#d0d6e0" },
    labelStyle: { color: "#8a8f98" },
    itemStyle: { color: "#f7f8f8" },
    cursor: { fill: "rgba(255,255,255,0.03)", stroke: "#34343a" },
  };
  const Legend = ({ items }) => (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-3">
      {items.map((it) => (
        <li key={it.label} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: it.color }} />
          {it.label}
        </li>
      ))}
    </ul>
  );

  return (
    <Page>
      <PageHeader title="Reporting" description="Contacts, deals and campaign results for this account." />

      <StatGrid className="lg:grid-cols-3">
        <StatCard label="Contacts" icon={Users} value={contactList.length.toLocaleString()} to={`/account/${accountId}/contacts`} />
        <StatCard label="Deals" icon={GitBranch} value={dealList.length.toLocaleString()} to={`/account/${accountId}/opportunities`} />
        <StatCard label="Revenue Won" icon={DollarSign} value={`$${wonRevenue.toLocaleString()}`} className="col-span-2 lg:col-span-1" />
      </StatGrid>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Section
          className="lg:col-span-2"
          title="Growth by Month"
          description="New contacts and deal value created each month"
          actions={<Legend items={[{ label: "Contacts", color: "#2563eb" }, { label: "Deal value", color: "#8a8f98" }]} />}
        >
          {monthlyData.length > 0 ? (
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={monthlyData} margin={{ top: 8, right: 0, left: -12, bottom: 0 }}>
                <CartesianGrid stroke="#23252a" vertical={false} />
                <XAxis dataKey="month" tick={tick} tickLine={false} axisLine={false} dy={6} />
                <YAxis yAxisId="left" tick={tick} tickLine={false} axisLine={false} allowDecimals={false} />
                <YAxis yAxisId="right" orientation="right" tick={tick} tickLine={false} axisLine={false} />
                <Tooltip {...tooltipProps} />
                <Line yAxisId="left" type="monotone" dataKey="contacts" stroke="#2563eb" strokeWidth={2} dot={monthlyData.length < 3 ? { r: 3, fill: "#2563eb", strokeWidth: 0 } : false} name="Contacts" />
                <Line yAxisId="right" type="monotone" dataKey="revenue" stroke="#8a8f98" strokeWidth={1.5} strokeDasharray="4 4" dot={monthlyData.length < 3 ? { r: 3, fill: "#8a8f98", strokeWidth: 0 } : false} name="Deal value" />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState compact icon={LineChartIcon} title="No monthly data yet" body="Add contacts or deals and this chart fills in by month." />
          )}
        </Section>

        <Section title="Contacts by Status">
          {statusData.length > 0 ? (
            <>
              <ResponsiveContainer width="100%" height={180}>
                <PieChart>
                  <Pie data={statusData} cx="50%" cy="50%" innerRadius={52} outerRadius={72} dataKey="value" paddingAngle={2} stroke="none">
                    {statusData.map((d) => <Cell key={d.name} fill={STATUS_COLORS[d.name] || "#62666d"} />)}
                  </Pie>
                  <Tooltip {...tooltipProps} />
                </PieChart>
              </ResponsiveContainer>
              <ul className="mt-2 divide-y divide-line border-t border-line">
                {statusData.map((d) => (
                  <li key={d.name} className="flex items-center justify-between py-2 text-[13px]">
                    <span className="flex items-center gap-2 capitalize text-ink-2">
                      <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: STATUS_COLORS[d.name] || "#62666d" }} />
                      {d.name}
                    </span>
                    <span className="tabular-nums text-ink">{d.value}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <EmptyState compact icon={Users} title="No contact statuses yet" body="Set a status on contacts to see the split here." />
          )}
        </Section>

        <Section
          className="lg:col-span-3"
          title="Campaign Performance"
          description="Sent, opened and clicked per campaign"
          actions={campaignData.length > 0 ? <Legend items={[{ label: "Sent", color: "#34343a" }, { label: "Opened", color: "#2563eb" }, { label: "Clicked", color: "#93c5fd" }]} /> : null}
        >
          {campaignData.length > 0 ? (
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={campaignData} margin={{ top: 8, right: 0, left: -12, bottom: 0 }} barGap={2}>
                <CartesianGrid stroke="#23252a" vertical={false} />
                <XAxis dataKey="name" tick={tick} tickLine={false} axisLine={false} dy={6} />
                <YAxis tick={tick} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip {...tooltipProps} />
                <Bar dataKey="sent" fill="#34343a" name="Sent" radius={[3, 3, 0, 0]} maxBarSize={28} />
                <Bar dataKey="opened" fill="#2563eb" name="Opened" radius={[3, 3, 0, 0]} maxBarSize={28} />
                <Bar dataKey="clicked" fill="#93c5fd" name="Clicked" radius={[3, 3, 0, 0]} maxBarSize={28} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState compact icon={Megaphone} title="No campaigns yet" body="Send a campaign from Marketing and its results show up here." />
          )}
        </Section>
      </div>
    </Page>
  );
}
