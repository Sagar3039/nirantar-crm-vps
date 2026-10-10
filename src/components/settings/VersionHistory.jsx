import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import {
  listSnapshots,
  restoreSettingsSnapshot,
  restoreContactsSnapshot,
  captureSettingsSnapshot,
  captureContactsSnapshot
} from "@/utils/versionHistory";
import { toast } from "sonner";
import {
  History, RotateCcw, Plus, Trash2, Settings as SettingsIcon,
  Users, Loader2
} from "lucide-react";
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

function fmt(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-US", {
    month: "short", day: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit"
  });
}

export default function VersionHistory() {
  const { accountId } = useParams();
  const [scope, setScope] = useState("settings");
  const [snapshots, setSnapshots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(null); // snapshot id being restored
  const [creating, setCreating] = useState(false);

  const load = async () => {
    setLoading(true);
    const list = await listSnapshots(accountId, scope);
    setSnapshots(list);
    setLoading(false);
  };

  useEffect(() => {
    load();
     
  }, [accountId, scope]);

  const handleRestore = async (snap) => {
    const label = scope === "settings" ? "settings" : "contacts";
    if (!window.confirm(`Restore this ${label} snapshot from ${fmt(snap.created_date)}? This will overwrite the current state.`)) return;
    setBusy(snap.id);
    try {
      if (scope === "settings") {
        await restoreSettingsSnapshot(accountId, snap);
        toast.success("Settings restored from snapshot");
      } else {
        const n = await restoreContactsSnapshot(snap);
        toast.success(`Restored ${n} contact${n !== 1 ? "s" : ""} from snapshot`);
      }
    } catch (e) {
      console.error(e);
      toast.error("Restore failed");
    } finally {
      setBusy(null);
    }
  };

  const handleCreateManual = async () => {
    setCreating(true);
    try {
      if (scope === "settings") {
        await captureSettingsSnapshot(accountId, "Manual settings snapshot");
        toast.success("Settings snapshot captured");
      } else {
        const res = await _getDocs("Contact", { sub_account_id: accountId });
        await captureContactsSnapshot(accountId, res || [], `Manual snapshot (${(res || []).length} contacts)`);
        toast.success("Contacts snapshot captured");
      }
      await load();
    } catch (e) {
      console.error(e);
      toast.error("Failed to create snapshot");
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (snap) => {
    if (!window.confirm("Delete this snapshot? This cannot be undone.")) return;
    try {
      await _deleteDoc("VersionSnapshot", snap.id);
      setSnapshots(prev => prev.filter(s => s.id !== snap.id));
      toast.success("Snapshot deleted");
    } catch (e) {
      toast.error("Failed to delete snapshot");
    }
  };

  return (
    <div>
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <History className="w-5 h-5 text-primary" /> Version History
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Snapshots are captured automatically before settings changes and bulk contact actions. Restore any snapshot to roll back.
          </p>
        </div>
        <button
          type="button"
          onClick={handleCreateManual}
          disabled={creating}
          className="flex items-center gap-1.5 px-3.5 py-2 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 disabled:opacity-60 flex-shrink-0"
        >
          {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
          Capture snapshot
        </button>
      </div>

      {/* Scope tabs */}
      <div className="flex items-center gap-1 mb-4 border-b border-border">
        {[
          { id: "settings", label: "Account Settings", icon: SettingsIcon },
          { id: "contacts", label: "Contacts Data", icon: Users }
        ].map(t => (
          <button
            key={t.id}
            type="button"
            onClick={() => setScope(t.id)}
            className={cn(
              "flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors",
              scope === t.id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            <t.icon className="w-3.5 h-3.5" /> {t.label}
          </button>
        ))}
      </div>

      {/* Snapshot list */}
      <div className="space-y-2.5">
        {loading ? (
          <div className="flex items-center justify-center py-16 text-muted-foreground">
            <Loader2 className="w-5 h-5 animate-spin" />
          </div>
        ) : snapshots.length === 0 ? (
          <div className="text-center py-16 border border-dashed border-border rounded-2xl">
            <History className="w-10 h-10 mx-auto mb-3 opacity-20" />
            <p className="font-medium text-foreground text-sm">No snapshots yet</p>
            <p className="text-xs text-muted-foreground mt-1">
              Snapshots will appear here automatically as you make changes, or capture one manually.
            </p>
          </div>
        ) : (
          snapshots.map(snap => (
            <div
              key={snap.id}
              className="flex items-center justify-between gap-3 p-3.5 border border-border rounded-xl bg-card hover:shadow-sm transition-shadow"
            >
              <div className="min-w-0 flex items-center gap-3">
                <div className={cn(
                  "w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0",
                  scope === "settings" ? "bg-blue-50 text-blue-600" : "bg-emerald-50 text-emerald-600"
                )}>
                  {scope === "settings" ? <SettingsIcon className="w-4 h-4" /> : <Users className="w-4 h-4" />}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-foreground truncate">{snap.summary || (scope === "settings" ? "Settings snapshot" : "Contacts snapshot")}</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    {fmt(snap.created_date)} · by {snap.created_by_name || "System"}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => handleRestore(snap)}
                  disabled={busy === snap.id}
                  className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-primary hover:bg-primary/10 rounded-lg transition-colors disabled:opacity-60"
                  title="Restore this snapshot"
                >
                  {busy === snap.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                  Restore
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(snap)}
                  className="p-1.5 text-muted-foreground hover:text-destructive hover:bg-muted rounded-lg transition-colors"
                  title="Delete snapshot"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}