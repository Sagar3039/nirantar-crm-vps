import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import BasicDetailsTab from "@/components/settings/BasicDetailsTab";
import TasksNotesPanel from "@/components/settings/TasksNotesPanel";
import { ArrowLeft, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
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

const TABS = [
  { id: "basic", label: "Basic Details" },
  { id: "features", label: "Features and Limits" },
  { id: "reselling", label: "Reselling" },
  { id: "marketplace", label: "Marketplace" },
  { id: "advanced", label: "Advanced Settings" },
  { id: "calendar", label: "Calendar Settings" }
];

function PlaceholderTab({ label }) {
  return (
    <div className="bg-white border border-border rounded-xl p-12 text-center">
      <p className="font-semibold text-foreground">{label}</p>
      <p className="text-sm text-muted-foreground mt-1">Configuration options will appear here.</p>
    </div>
  );
}

export default function SubAccountConfig() {
  const { accountId } = useParams();
  const navigate = useNavigate();
  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState("basic");

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const res = await _getDoc("SubAccount", accountId);
        if (mounted) setAccount(res || null);
      } catch (e) { /* ignore */ }
      finally { if (mounted) setLoading(false); }
    })();
    return () => { mounted = false; };
  }, [accountId]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="p-6 lg:p-8 bg-[#F8F9FA] min-h-full">
      {/* Header */}
      <div className="flex items-center gap-3 mb-5">
        <button
          onClick={() => navigate(-1)}
          className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <h1 className="text-xl font-bold text-foreground">{account?.name || "Sub Account"}</h1>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-border mb-6 overflow-x-auto">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              "px-4 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap",
              tab === t.id
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Content */}
      {tab === "basic" ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2">
            <BasicDetailsTab accountId={accountId} />
          </div>
          <div className="lg:col-span-1">
            <TasksNotesPanel accountId={accountId} />
          </div>
        </div>
      ) : (
        <PlaceholderTab label={TABS.find((t) => t.id === tab)?.label} />
      )}
    </div>
  );
}