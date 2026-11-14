import { useState, useEffect, useMemo } from "react";
import { Check, Trash2, Play, ChevronDown, Search, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { _getDocs, _updateDoc, _deleteDoc } from "@/lib/firestoreCrud";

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
    <div className="flex-1 overflow-auto bg-surface-2">
      <div className="max-w-6xl mx-auto p-6 space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-foreground">Manual Actions</h1>
            <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
              Manual Actions are tasks that require you to manually place calls or send SMS messages to contacts.
            </p>
          </div>
          <button
            type="button"
            onClick={() => toast.message("Start a new manual action from a contact or workflow.")}
            className="flex items-center gap-1.5 px-4 py-2 border border-border bg-surface-1 rounded-lg text-sm font-medium text-foreground hover:bg-muted transition-colors shadow-sm"
          >
            <Play aria-hidden="true" className="w-3.5 h-3.5 text-emerald-400" /> Let's Start
          </button>
        </div>

        {/* Filter bar */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <select
              value={workflowFilter}
              onChange={e => setWorkflowFilter(e.target.value)}
              className="appearance-none border border-border bg-surface-1 rounded-lg pl-8 pr-8 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary min-w-[170px]"
            >
              <option value="all">Select Workflow</option>
            </select>
            <Search aria-hidden="true" className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <ChevronDown aria-hidden="true" className="w-3.5 h-3.5 text-muted-foreground absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>

          <div className="relative">
            <select
              value={assigneeFilter}
              onChange={e => { setAssigneeFilter(e.target.value); setPage(1); }}
              className="appearance-none border border-border bg-surface-1 rounded-lg pl-8 pr-8 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary min-w-[170px]"
            >
              <option value="all">Select Assignee</option>
              {assignees.map(a => <option key={a} value={a}>{a}</option>)}
            </select>
            <Search aria-hidden="true" className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <ChevronDown aria-hidden="true" className="w-3.5 h-3.5 text-muted-foreground absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>
        </div>

        {/* Table */}
        <div className="border border-border rounded-xl bg-surface-1 overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-surface-2 text-xs font-semibold text-muted-foreground">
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
                <tr><td colSpan={8} className="text-center py-10 text-xs text-muted-foreground">Loading…</td></tr>
              ) : paginated.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-16">
                    <div className="flex flex-col items-center text-center gap-2">
                      <div className="w-14 h-14 rounded-full bg-emerald-500/10 flex items-center justify-center">
                        <CheckCircle2 aria-hidden="true" className="w-7 h-7 text-emerald-400" />
                      </div>
                      <p className="text-sm font-semibold text-foreground">Good Work!</p>
                      <p className="text-xs text-muted-foreground">You have no pending tasks</p>
                    </div>
                  </td>
                </tr>
              ) : paginated.map(t => (
                <tr key={t.id} className="hover:bg-surface-2/60">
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
                    <span className="text-xs bg-amber-500/10 text-amber-300 border border-amber-500/30 px-2 py-0.5 rounded capitalize">{t.status || "pending"}</span>
                  </td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">
                    {new Date(t.created_date?.seconds ? t.created_date.seconds * 1000 : t.created_date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex items-center justify-end gap-1">
                      <button aria-label="Mark done" type="button" onClick={() => complete(t)} title="Mark done" className="p-1.5 text-emerald-400 hover:bg-emerald-500/10 rounded-lg">
                        <Check aria-hidden="true" className="w-4 h-4" />
                      </button>
                      <button aria-label="Delete" type="button" onClick={() => remove(t)} title="Delete" className="p-1.5 text-muted-foreground hover:text-red-400 rounded-lg">
                        <Trash2 aria-hidden="true" className="w-4 h-4" />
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
          <span className="px-3 py-1.5 border border-primary/40 bg-primary/10 text-primary rounded-lg text-xs font-semibold">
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