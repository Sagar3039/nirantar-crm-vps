import { useState, useEffect, useMemo } from "react";
import { Check, Trash2, Play, CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { _getDocs, _updateDoc, _deleteDoc } from "@/lib/firestoreCrud";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, Toolbar, NativeSelect, EmptyState, StatusPill, Pagination } from "@/components/app/kit";

const PAGE_SIZE = 10;

const th = "h-9 px-4 text-left text-[12px] font-medium text-ink-3";
const td = "h-11 px-4";
const checkboxClass = "h-3.5 w-3.5 rounded border-line-2 bg-surface-1 accent-primary";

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
    <Page>
      <PageHeader
        as="h2"
        title="Manual Actions"
        description="Tasks that need you to place a call or send an SMS to a contact yourself."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => toast.message("Start a new manual action from a contact or workflow.")}
          >
            <Play aria-hidden="true" /> Start Manual Actions
          </Button>
        }
      />

      <Section flush>
        <Toolbar className="px-5 py-3 border-b border-line">
          <NativeSelect
            size="sm"
            className="min-w-[180px]"
            aria-label="Filter by workflow"
            value={workflowFilter}
            onChange={e => setWorkflowFilter(e.target.value)}
          >
            <option value="all">All Workflows</option>
          </NativeSelect>
          <NativeSelect
            size="sm"
            className="min-w-[180px]"
            aria-label="Filter by assignee"
            value={assigneeFilter}
            onChange={e => { setAssigneeFilter(e.target.value); setPage(1); }}
          >
            <option value="all">All Assignees</option>
            {assignees.map(a => <option key={a} value={a}>{a}</option>)}
          </NativeSelect>
        </Toolbar>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-14 text-[13px] text-ink-3" role="status">
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading manual actions…
          </div>
        ) : paginated.length === 0 ? (
          <EmptyState
            icon={CheckCircle2}
            title="No pending manual actions"
            body="When a workflow or teammate assigns you a call or SMS task, it shows up here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-[13px]">
              <thead className="border-b border-line">
                <tr>
                  <th className="h-9 w-10 px-4 text-center">
                    <input type="checkbox" aria-label="Select all actions" className={checkboxClass} />
                  </th>
                  <th className={th}>Contact</th>
                  <th className={th}>Workflow</th>
                  <th className={th}>Assigned To</th>
                  <th className={th}>Type</th>
                  <th className={th}>Status</th>
                  <th className={th}>Date Added</th>
                  <th className="h-9 px-4"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {paginated.map(t => (
                  <tr key={t.id} className="transition-colors hover:bg-surface-2">
                    <td className={`${td} text-center`}>
                      <input type="checkbox" aria-label={`Select action for ${t.contact_name || "contact"}`} className={checkboxClass} />
                    </td>
                    <td className={`${td} font-medium text-ink`}>{t.contact_name || "—"}</td>
                    <td className={`${td} text-ink-2`}>{t.title?.includes(":") ? t.title.split(":")[0] : "Manual"}</td>
                    <td className={`${td} text-ink-2`}>{t.owner_email || "Unassigned"}</td>
                    <td className={td}>
                      <StatusPill tone="neutral" dot={false}>{t.title?.toLowerCase().includes("call") ? "Call" : "SMS"}</StatusPill>
                    </td>
                    <td className={td}>
                      <StatusPill tone="amber" className="capitalize">{t.status || "pending"}</StatusPill>
                    </td>
                    <td className={`${td} whitespace-nowrap text-[12.5px] text-ink-3 tabular-nums`}>
                      {new Date(t.created_date?.seconds ? t.created_date.seconds * 1000 : t.created_date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                    </td>
                    <td className={`${td} text-right`}>
                      <div className="flex items-center justify-end gap-1">
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-emerald-400" aria-label="Mark done" title="Mark done" onClick={() => complete(t)}>
                          <Check aria-hidden="true" />
                        </Button>
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-red-400" aria-label="Delete action" title="Delete" onClick={() => remove(t)}>
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onPageChange={setPage} />
      </Section>
    </Page>
  );
}
