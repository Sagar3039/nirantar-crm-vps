import { useState, useEffect } from "react";
import { Users, DollarSign, Target, BarChart2 } from "lucide-react";
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, Legend } from "recharts";
import { format, subMonths } from "date-fns";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { listScoped } from "@/lib/tenantScope";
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
const _listDocs = async (coll, sortField, limitNum) => {
  let results = await listScoped(coll);
  if (sortField) {
    const desc = sortField.startsWith('-');
    const field = desc ? sortField.slice(1) : sortField;
    results.sort((a, b) => {
      const aVal = a[field] || '';
      const bVal = b[field] || '';
      return desc ? (bVal > aVal ? 1 : -1) : (aVal > bVal ? 1 : -1);
    });
  }
  if (limitNum) {
    results = results.slice(0, limitNum);
  }
  return results;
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

const COLORS = ["#7c3aed", "#3b82f6", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6"];

export default function Reports() {
  const [contacts, setContacts] = useState([]);
  const [deals, setDeals] = useState([]);
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    Promise.all([
      _listDocs("Contact", "-created_date", 500).catch((err) => ({ __error: err })),
      _listDocs("Deal", "-created_date", 500).catch((err) => ({ __error: err })),
      _listDocs("Campaign", "-created_date", 100).catch((err) => ({ __error: err })),
    ]).then(([c, d, camp]) => {
      const errors = [c, d, camp].filter((r) => r && r.__error);
      if (errors.length) {
        console.error("Reports load failed:", errors[0].__error);
        setLoadError("Some report data could not be loaded. Showing what is available.");
      }
      setContacts(Array.isArray(c) ? c : []);
      setDeals(Array.isArray(d) ? d : []);
      setCampaigns(Array.isArray(camp) ? camp : []);
      setLoading(false);
    });
  }, []);

  const contactList = contacts || [];
  const dealList = deals || [];
  const campaignList = campaigns || [];

  // Monthly new contacts for last 6 months
  const monthlyContacts = Array.from({ length: 6 }).map((_, i) => {
    const month = subMonths(new Date(), 5 - i);
    const label = format(month, "MMM");
    const count = contactList.filter(c => {
      if (!c.created_date) return false;
      const d = new Date(c.created_date);
      return d.getMonth() === month.getMonth() && d.getFullYear() === month.getFullYear();
    }).length;
    return { month: label, contacts: count };
  });

  // Deal funnel by stage
  const stageGroups = {};
  dealList.forEach(d => { if (d.stage) stageGroups[d.stage] = (stageGroups[d.stage] || 0) + 1; });
  const stageData = Object.entries(stageGroups).map(([stage, count]) => ({ stage, count }));

  // Revenue by month
  const monthlyRevenue = Array.from({ length: 6 }).map((_, i) => {
    const month = subMonths(new Date(), 5 - i);
    const label = format(month, "MMM");
    const rev = dealList.filter(d => {
      if (d.status !== "won" || !d.updated_date) return false;
      const ud = new Date(d.updated_date);
      return ud.getMonth() === month.getMonth() && ud.getFullYear() === month.getFullYear();
    }).reduce((s, d) => s + (Number(d.value) || 0), 0);
    return { month: label, revenue: rev };
  });

  // Contact source breakdown
  const sourceGroups = {};
  contactList.forEach(c => { if (c.source) sourceGroups[c.source] = (sourceGroups[c.source] || 0) + 1; });
  const sourceData = Object.entries(sourceGroups).map(([source, value]) => ({ source: source.replace("_", " "), value }));

  const kpis = [
    { label: "Total Contacts", value: contactList.length, icon: Users, color: "text-primary bg-primary/10" },
    { label: "Total Deals", value: dealList.length, icon: Target, color: "text-blue-600 bg-blue-100" },
    { label: "Revenue Won", value: `$${dealList.filter(d => d.status === "won").reduce((s, d) => s + (Number(d.value) || 0), 0).toLocaleString()}`, icon: DollarSign, color: "text-green-600 bg-green-100" },
    { label: "Campaigns Sent", value: campaignList.filter(c => c.status === "completed" || c.status === "active").length, icon: BarChart2, color: "text-orange-600 bg-orange-100" },
  ];

  if (loading) return (
    <div className="flex items-center justify-center h-full">
      <div className="w-8 h-8 border-4 border-primary/30 border-t-primary rounded-full animate-spin" />
    </div>
  );

  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Reports & Analytics</h1>
        <p className="text-sm text-muted-foreground mt-0.5">Business performance at a glance</p>
      </div>

      {loadError && (
        <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {loadError}
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
        {kpis.map(k => (
          <div key={k.label} className="bg-card border border-border rounded-2xl p-5 flex items-center gap-4">
            <div className={`w-12 h-12 rounded-xl flex items-center justify-center flex-shrink-0 ${k.color}`}>
              <k.icon className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground font-medium">{k.label}</p>
              <p className="text-2xl font-bold text-foreground">{k.value}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Monthly Contacts */}
        <div className="bg-card border border-border rounded-2xl p-6">
          <h3 className="font-semibold text-foreground mb-4 text-sm">New Contacts (6 Months)</h3>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={monthlyContacts}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
              <XAxis dataKey="month" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} />
              <Tooltip />
              <Bar dataKey="contacts" fill="#7c3aed" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>

        {/* Monthly Revenue */}
        <div className="bg-card border border-border rounded-2xl p-6">
          <h3 className="font-semibold text-foreground mb-4 text-sm">Revenue Won (6 Months)</h3>
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={monthlyRevenue}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
              <XAxis dataKey="month" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} />
              <Tooltip />
              <Line type="monotone" dataKey="revenue" stroke="#10b981" strokeWidth={2.5} dot={{ fill: "#10b981", r: 4 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>

        {/* Deal Funnel */}
        <div className="bg-card border border-border rounded-2xl p-6">
          <h3 className="font-semibold text-foreground mb-4 text-sm">Deals by Stage</h3>
          {stageData.length > 0 ? (
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={stageData} layout="vertical">
                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                <XAxis type="number" tick={{ fontSize: 11 }} />
                <YAxis dataKey="stage" type="category" tick={{ fontSize: 11 }} width={100} />
                <Tooltip />
                <Bar dataKey="count" fill="#3b82f6" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : <div className="flex items-center justify-center h-40 text-muted-foreground text-sm">No deals yet</div>}
        </div>

        {/* Source Breakdown */}
        <div className="bg-card border border-border rounded-2xl p-6">
          <h3 className="font-semibold text-foreground mb-4 text-sm">Contacts by Source</h3>
          {sourceData.length > 0 ? (
            <ResponsiveContainer width="100%" height={220}>
              <PieChart>
                <Pie data={sourceData} cx="50%" cy="50%" outerRadius={80} dataKey="value" nameKey="source" paddingAngle={3}>
                  {sourceData.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                </Pie>
                <Tooltip />
                <Legend iconSize={8} />
              </PieChart>
            </ResponsiveContainer>
          ) : <div className="flex items-center justify-center h-40 text-muted-foreground text-sm">No source data yet</div>}
        </div>
      </div>
    </div>
  );
}