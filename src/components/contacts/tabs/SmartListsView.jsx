import { useState, useEffect } from "react";
import { Trash2, LayoutGrid, Plus } from "lucide-react";
import { toast } from "sonner";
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

export default function SmartListsView({ accountId, contacts, onOpenList, onCreate }) {
  const [lists, setLists] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    const data = await _getDocs("SmartList", { sub_account_id: accountId });
    setLists(data || []);
    setLoading(false);
  };

  useEffect(() => { load(); }, [accountId]);

  const countFor = (status) =>
    !status || status === "all" ? contacts.length : contacts.filter(c => c.status === status).length;

  const remove = async (id) => {
    if (!confirm("Delete this smart list?")) return;
    await _deleteDoc("SmartList", id);
    setLists(p => p.filter(l => l.id !== id));
    toast.success("Smart list deleted");
  };

  return (
    <div className="flex-1 overflow-auto p-6 bg-background">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-base font-bold text-foreground">Smart Lists</h2>
        <button
          type="button"
          onClick={onCreate}
          className="flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90"
        >
          <Plus className="w-3.5 h-3.5" /> Add smart list
        </button>
      </div>

      {loading ? (
        <p className="text-xs text-muted-foreground">Loading smart lists...</p>
      ) : lists.length === 0 ? (
        <div className="border border-border rounded-xl bg-white p-10 text-center">
          <p className="text-sm font-semibold text-foreground">No saved smart lists</p>
          <p className="text-xs text-muted-foreground mt-1">Create one to save a reusable contact filter.</p>
        </div>
      ) : (
        <div className="border border-border rounded-xl bg-white overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 text-xs font-bold text-muted-foreground">
              <tr>
                <th className="text-left px-4 py-2.5">Name</th>
                <th className="text-left px-4 py-2.5">Status filter</th>
                <th className="text-left px-4 py-2.5">Contacts</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {lists.map(l => (
                <tr key={l.id} className="hover:bg-muted/30">
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => onOpenList(l.name)}
                      className="flex items-center gap-2 font-semibold text-foreground hover:text-primary text-sm"
                    >
                      <LayoutGrid className="w-3.5 h-3.5 text-muted-foreground" /> {l.name}
                    </button>
                  </td>
                  <td className="px-4 py-2.5 text-xs text-muted-foreground capitalize">{l.status || "all"}</td>
                  <td className="px-4 py-2.5 text-xs font-semibold text-foreground">{countFor(l.status)}</td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => remove(l.id)}
                      className="p-1 text-muted-foreground hover:text-red-600 rounded"
                      title="Delete smart list"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}