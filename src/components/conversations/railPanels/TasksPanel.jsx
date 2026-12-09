/**
 * Conversations right rail: the open contact's tasks (GHL "Tasks"): "Search by title", Add, a complete checkbox, due
 * date, assignee; clicking a task edits it in the same window as the Tasks page (TaskDrawer).
 * Read from the VPS Tasks API scoped to this contact (GET /tasks?contact_id=&q=, searched and paged by PostgreSQL);
 * complete / reopen go through POST /tasks/batch so a repeating task gets its next occurrence (server/src/records/tasks.js).
 */
import { useEffect, useMemo, useState } from "react";
import { CheckSquare, Trash2, User } from "lucide-react";
import { toast } from "sonner";
import { Segmented } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import TaskDrawer from "@/components/contacts/tasks/TaskDrawer";
import { useAuth } from "@/lib/AuthContext";
import { pgListAssignees } from "@/lib/contactsApi";
import { pgTasksBatch, pgTasksPage } from "@/lib/tasksApi";
import { vpsAdd, vpsDelete, vpsUpdate } from "@/lib/vpsRecords";
import { browserTimeZone } from "@/lib/localeDefaults";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";
import { PanelEmpty, PanelRow, PanelShell, usePanelList } from "./PanelShell";

const isDone = (task) => task.status === "completed" || task.completed === true;
const todayYmd = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** One page of the contact's tasks: status pending | completed | all, title search on the server. */
export async function listContactTasks(accountId, contactId, { status = "pending", q = "", limit = 50 } = {}) {
  const r = await pgTasksPage(accountId, { contact_id: contactId, status, q, sort: "due_date_asc", offset: 0, limit, today: todayYmd(), tz: browserTimeZone() });
  return r.tasks;
}

export default function TasksPanel({ accountId, contactId, contact = null, onClose }) {
  const { t } = useTranslation("conversations");
  const { user } = useAuth();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("pending");
  const [team, setTeam] = useState([]);
  const [drawer, setDrawer] = useState(null); // null | { task } (task without id: new)
  useEffect(() => { const id = setTimeout(() => setQuery(q.trim()), 300); return () => clearTimeout(id); }, [q]);
  const list = usePanelList((limit) => listContactTasks(accountId, contactId, { status, q: query, limit }), [accountId, contactId, status, query], { entities: ["activity", "task"], errorText: t("rail.tasks.load_failed") });

  useEffect(() => {
    let live = true;
    pgListAssignees(accountId).then((u) => { if (live) setTeam(u || []); }).catch(() => {});
    return () => { live = false; };
  }, [accountId]);
  const nameOf = useMemo(() => {
    const byId = new Map(team.flatMap((m) => [[m.id, m], [m.uid, m], [String(m.email || "").toLowerCase(), m]]));
    return (task) => {
      const m = byId.get(task.assignee_id) || byId.get(task.assigned_to) || byId.get(String(task.owner_email || "").toLowerCase());
      return m?.name || m?.full_name || m?.email || (task.assignee_name && task.assignee_name !== "Unassigned" ? task.assignee_name : ""); // i18n-ignore: stored fallback name
    };
  }, [team]);

  const contactName = contact ? [contact.first_name, contact.last_name].filter(Boolean).join(" ") || contact.full_name || contact.email || "" : "";

  const toggle = async (task) => {
    const done = !isDone(task);
    list.setRows((r) => r.map((x) => (x.id === task.id ? { ...x, status: done ? "completed" : "pending", completed: done } : x)));
    try {
      await pgTasksBatch(accountId, done ? "complete" : "reopen", [task.id]);
      toast.success(done ? t("rail.tasks.completed") : t("rail.tasks.reopened"));
      list.reload();
    } catch (err) {
      toast.error(err?.message || t("rail.tasks.update_failed"));
      list.reload();
    }
  };

  const remove = async (task) => {
    if (!(await confirmAction({ title: t("rail.tasks.delete_title"), description: t("rail.tasks.delete_body"), confirmText: t("rail.tasks.delete"), danger: true }))) return;
    try {
      await vpsDelete(accountId, "Activity", task.id);
      list.setRows((r) => r.filter((x) => x.id !== task.id));
      toast.success(t("rail.tasks.deleted"));
    } catch (err) {
      toast.error(err?.message || t("rail.tasks.delete_failed"));
    }
  };

  // TaskDrawer: same save as the Tasks page (GHLTasksView.handleSaveTask); a new task belongs to this contact.
  const save = async (data, editingId) => {
    const now = new Date().toISOString();
    const final = { ...data, type: "task", sub_account_id: accountId, updated_at: now };
    if (editingId) {
      await vpsUpdate(accountId, "Activity", editingId, final);
      toast.success(t("rail.tasks.updated"));
    } else {
      await vpsAdd(accountId, "Activity", { ...final, contact_id: final.contact_id || contactId, contact_name: final.contact_name || contactName, status: "pending", completed: false, created_date: now, created_at: now });
      toast.success(t("rail.tasks.created"));
    }
    list.reload();
  };

  const today = todayYmd();
  const me = user ? [{ id: user.uid, name: user.full_name || user.displayName || user.email || "", email: user.email || "" }] : [];
  const teamMembers = team.length ? team : me;

  return (
    <>
      <PanelShell
        title={t("rail.tasks.title")}
        count={list.loading ? null : list.rows.length}
        onAdd={() => setDrawer({ task: { contact_id: contactId, contact_name: contactName } })}
        onClose={onClose}
        search={q}
        onSearch={setQ}
        searchPlaceholder={t("rail.tasks.search")}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        more={list.hasMore ? list.more : null}
        loadingMore={list.loadingMore}
        toolbar={
          <Segmented
            aria-label={t("rail.tasks.filter")}
            value={status}
            onChange={setStatus}
            items={[{ key: "pending", label: t("rail.tasks.open") }, { key: "completed", label: t("rail.tasks.done") }, { key: "all", label: t("rail.tasks.all") }]}
          />
        }
        empty={!list.rows.length && <PanelEmpty icon={CheckSquare} title={query ? t("rail.common.no_match") : t("rail.tasks.empty")} body={query ? null : t("rail.tasks.empty_body")} />}
      >
        <ul className="space-y-2" aria-label={t("rail.tasks.title")}>
          {list.rows.map((task) => {
            const done = isDone(task);
            const due = String(task.due_date || "").slice(0, 10);
            const overdue = !done && due && due < today;
            const who = nameOf(task);
            return (
              <PanelRow key={task.id} className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                  checked={done}
                  onChange={() => toggle(task)}
                  aria-label={done ? t("rail.tasks.reopen_named", { title: task.title || t("rail.tasks.untitled") }) : t("rail.tasks.complete_named", { title: task.title || t("rail.tasks.untitled") })}
                />
                <div className="min-w-0 flex-1">
                  <button type="button" className={cn("block w-full truncate text-left text-[13px] font-medium text-ink hover:underline", done && "text-ink-3 line-through")} onClick={() => setDrawer({ task })}>
                    {task.title || t("rail.tasks.untitled")}
                  </button>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-ink-3">
                    {due ? <span className={cn(overdue && "font-medium text-red-300")}>{overdue ? t("rail.tasks.overdue", { date: formatDate(due) }) : t("rail.tasks.due", { date: formatDate(due) })}</span> : <span>{t("rail.tasks.no_date")}</span>}
                    <span className="inline-flex items-center gap-1"><User aria-hidden="true" className="h-3 w-3" />{who || t("rail.tasks.unassigned")}</span>
                  </div>
                </div>
                <button type="button" className="grid h-6 w-6 shrink-0 place-items-center rounded text-ink-3 hover:bg-surface-3 hover:text-red-400" aria-label={t("rail.tasks.delete_named", { title: task.title || t("rail.tasks.untitled") })} onClick={() => remove(task)}>
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </PanelRow>
            );
          })}
        </ul>
      </PanelShell>
      {drawer && (
        <TaskDrawer
          isOpen
          onClose={() => setDrawer(null)}
          onSave={save}
          taskToEdit={drawer.task}
          teamMembers={teamMembers}
          accountId={accountId}
        />
      )}
    </>
  );
}
