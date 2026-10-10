import { useParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, BarChart, Bar } from "recharts";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";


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

const COLORS = ["#6366f1","#22c55e","#f59e0b","#ef4444"];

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

  return (
    <div className="p-6 space-y-6">
      <h1 className="text-xl font-bold">Reporting</h1>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-card border border-border rounded-xl p-4 text-center">
          <p className="text-3xl font-bold text-foreground">{contactList.length}</p>
          <p className="text-xs text-muted-foreground mt-1">Total Contacts</p>
        </div>
        <div className="bg-card border border-border rounded-xl p-4 text-center">
          <p className="text-3xl font-bold text-foreground">{dealList.length}</p>
          <p className="text-xs text-muted-foreground mt-1">Total Deals</p>
        </div>
        <div className="bg-card border border-border rounded-xl p-4 text-center">
          <p className="text-3xl font-bold text-green-600">${wonRevenue.toLocaleString()}</p>
          <p className="text-xs text-muted-foreground mt-1">Revenue Won</p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-card border border-border rounded-xl p-6">
          <h2 className="text-sm font-semibold mb-4">Monthly Growth & Revenue</h2>
          {monthlyData.length > 0 ? (
            <ResponsiveContainer width="100%" height={200}>
              <LineChart data={monthlyData}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                <YAxis yAxisId="left" tick={{ fontSize: 11 }} />
                <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11 }} />
                <Tooltip />
                <Line yAxisId="left" type="monotone" dataKey="contacts" stroke="hsl(var(--primary))" strokeWidth={2} dot={false} name="Contacts" />
                <Line yAxisId="right" type="monotone" dataKey="revenue" stroke="#22c55e" strokeWidth={2} dot={false} name="Revenue" />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <p className="text-center text-muted-foreground text-sm py-16">No data yet</p>
          )}
        </div>

        <div className="bg-card border border-border rounded-xl p-6">
          <h2 className="text-sm font-semibold mb-4">Contact Status</h2>
          {statusData.length > 0 ? (
            <ResponsiveContainer width="100%" height={200}>
              <PieChart>
                <Pie data={statusData} cx="50%" cy="50%" innerRadius={50} outerRadius={80} dataKey="value">
                  {statusData.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          ) : (
            <p className="text-center text-muted-foreground text-sm py-16">No data yet</p>
          )}
        </div>

        <div className="bg-card border border-border rounded-xl p-6 md:col-span-2">
          <h2 className="text-sm font-semibold mb-4">Campaign Performance</h2>
          {campaignData.length > 0 ? (
            <ResponsiveContainer width="100%" height={250}>
              <BarChart data={campaignData}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip cursor={{ fill: 'transparent' }} />
                <Bar dataKey="sent" fill="#6366f1" name="Sent" />
                <Bar dataKey="opened" fill="#22c55e" name="Opened" />
                <Bar dataKey="clicked" fill="#f59e0b" name="Clicked" />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <p className="text-center text-muted-foreground text-sm py-16">No campaign data yet</p>
          )}
        </div>
      </div>
    </div>
  );
}