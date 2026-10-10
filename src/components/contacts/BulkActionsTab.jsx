import { useState, useEffect } from "react";
import { CheckCircle2, Clock } from "lucide-react";
import { toast } from "sonner";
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

export default function BulkActionsTab() {
  const [actions, setActions] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      try {
        const data = await _listDocs("BulkAction", "-created_at", 500);
        setActions(data || []);
      } catch (err) {
        toast.error("Failed to load bulk actions");
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  return (
    <div className="flex flex-col bg-white min-h-[500px]">
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
        <h2 className="text-xl font-bold text-slate-800">Bulk Actions</h2>
      </div>

      <div className="p-6">
        {loading ? (
          <div className="flex justify-center py-10"><div className="w-6 h-6 border-2 border-[#188bf6]/30 border-t-[#188bf6] rounded-full animate-spin" /></div>
        ) : actions.length === 0 ? (
          <div className="text-center py-20 text-slate-500">No recent bulk actions.</div>
        ) : (
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                <tr>
                  <th className="px-6 py-3">Action Type</th>
                  <th className="px-6 py-3">Status</th>
                  <th className="px-6 py-3">Records Affected</th>
                  <th className="px-6 py-3">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {actions.map(action => (
                  <tr key={action.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-6 py-3 font-medium text-slate-800 capitalize">{action.type?.replace("_", " ")}</td>
                    <td className="px-6 py-3">
                      {action.status === "completed" ? (
                        <span className="flex items-center gap-1.5 text-emerald-600 font-medium">
                          <CheckCircle2 className="w-4 h-4" /> Completed
                        </span>
                      ) : (
                        <span className="flex items-center gap-1.5 text-blue-600 font-medium">
                          <Clock className="w-4 h-4" /> {action.status}
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-3 text-slate-600">{action.count || 0}</td>
                    <td className="px-6 py-3 text-slate-500">{new Date(action.created_at).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
