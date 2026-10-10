import { useState, useMemo } from "react";
import { Tag, Sparkles, Trash2, Download } from "lucide-react";
import { toast } from "sonner";
import { exportContactsToCsv, downloadCsvFile } from "@/utils/csvHelper";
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
const _bulkUpdate = async (coll, items) => {
  await Promise.all(items.map(({ id, ...data }) => _updateDoc(coll, id, data)));
};
const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

const STATUSES = ["lead", "prospect", "customer", "churned", "unqualified"];

export default function BulkActionsView({ contacts, onDone }) {
  const [targetStatus, setTargetStatus] = useState("all");
  const [tagValue, setTagValue] = useState("");
  const [newStatus, setNewStatus] = useState("customer");
  const [busy, setBusy] = useState(false);

  const targets = useMemo(
    () => targetStatus === "all" ? contacts : contacts.filter(c => c.status === targetStatus),
    [contacts, targetStatus]
  );

  const run = async (fn, msg) => {
    if (targets.length === 0) return toast.error("No contacts match this selection");
    setBusy(true);
    try {
      await fn();
      toast.success(msg);
      await onDone();
    } catch (err) {
      toast.error("Bulk action failed");
    } finally {
      setBusy(false);
    }
  };

  const addTag = () => {
    const tag = tagValue.trim();
    if (!tag) return toast.error("Enter a tag name");
    return run(async () => {
      await _bulkUpdate("Contact",
        targets.map(c => ({
          id: c.id,
          tags: Array.from(new Set([...(c.tags || []), tag]))
        }))
      );
      setTagValue("");
    }, `Tag "${tag}" added to ${targets.length} contacts`);
  };

  const changeStatus = () =>
    run(
      () => _bulkUpdate("Contact", targets.map(c => ({ id: c.id, status: newStatus }))),
      `${targets.length} contacts moved to ${newStatus}`
    );

  const deleteAll = () => {
    if (!confirm(`Permanently delete ${targets.length} contacts?`)) return;
    return run(async () => {
      for (const c of targets) await _deleteDoc("Contact", c.id);
    }, `${targets.length} contacts deleted`);
  };

  const exportCsv = () => {
    if (targets.length === 0) return toast.error("No contacts match this selection");
    downloadCsvFile(exportContactsToCsv(targets), "contacts.csv");
    toast.success(`Exported ${targets.length} contacts`);
  };

  return (
    <div className="flex-1 overflow-auto p-6 bg-background space-y-4">
      <div>
        <h2 className="text-base font-bold text-foreground">Bulk Actions</h2>
        <p className="text-xs text-muted-foreground mt-0.5">Apply an action to every contact matching the selection below.</p>
      </div>

      <div className="border border-border rounded-xl bg-white p-4 flex flex-wrap items-center gap-3">
        <span className="text-xs font-semibold text-foreground">Apply to contacts with status</span>
        <select
          value={targetStatus}
          onChange={e => setTargetStatus(e.target.value)}
          className="border border-input rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-1 focus:ring-primary bg-white capitalize"
        >
          <option value="all">All statuses</option>
          {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <span className="text-xs font-bold text-primary bg-primary/10 border border-primary/20 px-2.5 py-1 rounded-full">
          {targets.length} contacts targeted
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="border border-border rounded-xl bg-white p-4 space-y-2">
          <p className="text-sm font-semibold text-foreground flex items-center gap-1.5"><Tag className="w-4 h-4 text-muted-foreground" /> Add tag</p>
          <input
            value={tagValue}
            onChange={e => setTagValue(e.target.value)}
            placeholder="e.g. newsletter"
            className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
          />
          <button type="button" onClick={addTag} disabled={busy} className="w-full py-2 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 disabled:opacity-50">
            Add tag to {targets.length} contacts
          </button>
        </div>

        <div className="border border-border rounded-xl bg-white p-4 space-y-2">
          <p className="text-sm font-semibold text-foreground flex items-center gap-1.5"><Sparkles className="w-4 h-4 text-muted-foreground" /> Change status</p>
          <select
            value={newStatus}
            onChange={e => setNewStatus(e.target.value)}
            className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white capitalize"
          >
            {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <button type="button" onClick={changeStatus} disabled={busy} className="w-full py-2 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 disabled:opacity-50">
            Update {targets.length} contacts
          </button>
        </div>

        <div className="border border-border rounded-xl bg-white p-4 space-y-2">
          <p className="text-sm font-semibold text-foreground flex items-center gap-1.5"><Download className="w-4 h-4 text-muted-foreground rotate-180" /> Export CSV</p>
          <p className="text-xs text-muted-foreground">Download the targeted contacts as a spreadsheet.</p>
          <button type="button" onClick={exportCsv} className="w-full py-2 border border-border rounded-lg text-xs font-semibold hover:bg-muted">
            Export {targets.length} contacts
          </button>
        </div>

        <div className="border border-red-200 rounded-xl bg-white p-4 space-y-2">
          <p className="text-sm font-semibold text-red-600 flex items-center gap-1.5"><Trash2 className="w-4 h-4" /> Delete contacts</p>
          <p className="text-xs text-muted-foreground">This permanently removes the targeted contacts.</p>
          <button type="button" onClick={deleteAll} disabled={busy} className="w-full py-2 bg-red-600 text-white rounded-lg text-xs font-semibold hover:bg-red-700 disabled:opacity-50">
            Delete {targets.length} contacts
          </button>
        </div>
      </div>
    </div>
  );
}