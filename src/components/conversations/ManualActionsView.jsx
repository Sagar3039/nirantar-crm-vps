import { useState, useEffect, useMemo } from "react";
import { Check, Trash2, Play, ChevronDown, Search, CheckCircle2 } from "lucide-react";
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

const PAGE_SIZE = 10;

export default function ManualActionsView({ accountId }) {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);

  // Filters
  const [workflowFilter, setWorkflowFilter] = useState("all");
  const [assigneeFilter, setAssigneeFilter] = useState("all");

  const load = async () => {
    setLoading(true);
    const acts = await _getDocs("Activity", { sub_account_id: accountId, type: "task", status: "pending" });
    setTasks((acts || []).sort((a, b) => new Date((a.due_date || a.created_date)?.seconds ? (a.due_date || a.created_date).seconds * 1000 : (a.due_date || a.created_date)) - new Date((b.due_date || b.created_date)?.seconds ? (b.due_date || b.created_date).seconds * 1000 : (b.due_date || b.created_date))));
    setLoading(false);
  };

  useEffect(() => { load(); }, [accountId]);

  const assignees = useMemo(
    () => Array.from(new Set(tasks.map(t => t.owner_email).filter(Boolean))),
    [tasks]
  );

  const filtered = useMemo(() => {
    return tasks.filter(t => {
      if (assigneeFilter !== "all" && t.owner_email !== assigneeFilter) return false;
      return true;
    });
  }, [tasks, assigneeFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const complete = async (t) => {
    await _updateDoc("Activity", t.id, { status: "completed" });
    setTasks(p => p.filter(x => x.id !== t.id));
    toast.success("Action completed");
  };

  const remove = async (t) => {
    await _deleteDoc("Activity", t.id);
    setTasks(p => p.filter(x => x.id !== t.id));
  };

  return (
    <div className="flex-1 overflow-auto bg-slate-50">
      <div className="max-w-6xl mx-auto p-6 space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-foreground">Manual Actions</h1>
            <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
              Manual Actions are tasks that require you to manually place calls or send SMS messages to contacts.
            </p>
          </div>
          <button
            type="button"
            onClick={() => toast.message("Start a new manual action from a contact or workflow.")}
            className="flex items-center gap-1.5 px-4 py-2 border border-border bg-white rounded-lg text-sm font-medium text-foreground hover:bg-muted transition-colors shadow-sm"
          >
            <Play className="w-3.5 h-3.5 text-emerald-600" /> Let's Start
          </button>
        </div>

        {/* Filter bar */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <select
              value={workflowFilter}
              onChange={e => setWorkflowFilter(e.target.value)}
              className="appearance-none border border-border bg-white rounded-lg pl-8 pr-8 py-2 text-sm outline-none focus:ring-1 focus:ring-primary min-w-[170px]"
            >
              <option value="all">Select Workflow</option>
            </select>
            <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <ChevronDown className="w-3.5 h-3.5 text-muted-foreground absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>

          <div className="relative">
            <select
              value={assigneeFilter}
              onChange={e => { setAssigneeFilter(e.target.value); setPage(1); }}
              className="appearance-none border border-border bg-white rounded-lg pl-8 pr-8 py-2 text-sm outline-none focus:ring-1 focus:ring-primary min-w-[170px]"
            >
              <option value="all">Select Assignee</option>
              {assignees.map(a => <option key={a} value={a}>{a}</option>)}
            </select>
            <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <ChevronDown className="w-3.5 h-3.5 text-muted-foreground absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>
        </div>

        {/* Table */}
        <div className="border border-border rounded-xl bg-white overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs font-bold text-muted-foreground">
              <tr>
                <th className="w-10 px-4 py-3 text-center">
                  <input type="checkbox" className="rounded text-primary h-3.5 w-3.5" />
                </th>
                <th className="text-left px-4 py-3">Contacts</th>
                <th className="text-left px-4 py-3">Workflow</th>
                <th className="text-left px-4 py-3">Assigned To</th>
                <th className="text-left px-4 py-3">Type</th>
                <th className="text-left px-4 py-3">Status</th>
                <th className="text-left px-4 py-3">Date Added</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {loading ? (
                <tr><td colSpan={8} className="text-center py-10 text-xs text-muted-foreground">Loading...</td></tr>
              ) : paginated.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-16">
                    <div className="flex flex-col items-center text-center gap-2">
                      <div className="w-14 h-14 rounded-full bg-emerald-50 flex items-center justify-center">
                        <CheckCircle2 className="w-7 h-7 text-emerald-600" />
                      </div>
                      <p className="text-sm font-bold text-foreground">Good Work!</p>
                      <p className="text-xs text-muted-foreground">You have no pending tasks</p>
                    </div>
                  </td>
                </tr>
              ) : paginated.map(t => (
                <tr key={t.id} className="hover:bg-slate-50/60">
                  <td className="px-4 py-3 text-center">
                    <input type="checkbox" className="rounded text-primary h-3.5 w-3.5" />
                  </td>
                  <td className="px-4 py-3 font-medium text-foreground">{t.contact_name || "—"}</td>
                  <td className="px-4 py-3 text-muted-foreground">{t.title?.includes(":") ? t.title.split(":")[0] : "Manual"}</td>
                  <td className="px-4 py-3 text-muted-foreground">{t.owner_email || "Unassigned"}</td>
                  <td className="px-4 py-3">
                    <span className="text-xs bg-muted px-2 py-0.5 rounded capitalize">{t.title?.toLowerCase().includes("call") ? "Call" : "SMS"}</span>
                  </td>
                  <td className="px-4 py-3">
                    <span className="text-xs bg-amber-50 text-amber-700 border border-amber-200 px-2 py-0.5 rounded capitalize">{t.status || "pending"}</span>
                  </td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">
                    {new Date(t.created_date?.seconds ? t.created_date.seconds * 1000 : t.created_date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex items-center justify-end gap-1">
                      <button type="button" onClick={() => complete(t)} title="Mark done" className="p-1.5 text-emerald-600 hover:bg-emerald-50 rounded-lg">
                        <Check className="w-4 h-4" />
                      </button>
                      <button type="button" onClick={() => remove(t)} title="Delete" className="p-1.5 text-muted-foreground hover:text-red-600 rounded-lg">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setPage(p => Math.max(1, p - 1))}
            disabled={page === 1}
            className="px-3 py-1.5 border border-border rounded-lg text-xs font-medium text-foreground hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Previous
          </button>
          <span className="px-3 py-1.5 border border-primary/40 bg-primary/10 text-primary rounded-lg text-xs font-bold">
            {page} / {totalPages}
          </span>
          <button
            type="button"
            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            disabled={page === totalPages}
            className="px-3 py-1.5 border border-border rounded-lg text-xs font-medium text-foreground hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}