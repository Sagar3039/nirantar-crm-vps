import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckSquare, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, Field, NativeSelect, Segmented, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { assigneeLabel } from "@/lib/assignees";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { contactDisplayName, sortTasks, taskIsDone, toDateInput } from "./opportunityForm";
import { listWhere, addRecord, updateRecord, deleteRecord } from "./records";
import { TabLoading, TabError, NoContactState, errorText } from "./shared";

const today = () => toDateInput(new Date());

/**
 * The contact's tasks, the same ones the contact page and Tasks page show: Activity docs with type "task" (created
 * here) plus docs in the older Task collection. assigned_to holds the assignee's uid.
 */
export default function TasksTab({ idBase, accountId, agencyId, contact, deal, user, people = [] }) {
  const { t } = useTranslation("pipeline");
  const contactId = contact?.id || null;
  const [tasks, setTasks] = useState(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("open");
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [assignee, setAssignee] = useState(user?.uid || "");
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    if (!contactId || !accountId) return;
    setError("");
    setTasks(null);
    try {
      const [acts, direct] = await Promise.all([
        listWhere("Activity", { contact_id: contactId, sub_account_id: accountId, type: "task" }),
        listWhere("Task", { contact_id: contactId, sub_account_id: accountId }).catch(() => []),
      ]);
      setTasks([...acts.map((x) => ({ ...x, _coll: "Activity" })), ...direct.map((x) => ({ ...x, _coll: "Task" }))]);
    } catch (err) {
      setTasks([]);
      setError(errorText(err, t("modal.tasks.load_failed")));
    }
  }, [contactId, accountId, t]);

  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => {
    const list = tasks || [];
    const done = list.filter(taskIsDone).length;
    return { open: list.length - done, done, all: list.length };
  }, [tasks]);

  const visible = useMemo(() => {
    const list = sortTasks(tasks || []);
    if (filter === "open") return list.filter((x) => !taskIsDone(x));
    if (filter === "done") return list.filter(taskIsDone);
    return list;
  }, [tasks, filter]);

  if (!contactId) return <NoContactState what={t("modal.tasks.what")} />;

  const people2 = people.some((p) => p.id === user?.uid) || !user?.uid
    ? people
    : [{ id: user.uid, name: user.displayName || user.email || "Me" /* i18n-ignore: stored assignee name (data) */, email: user.email }, ...people];

  const addTask = async () => {
    const name = title.trim();
    if (!name || adding) return;
    setAdding(true);
    try {
      const now = new Date().toISOString();
      const person = people2.find((p) => p.id === assignee);
      const created = await addRecord(accountId, "Activity", {
        type: "task",
        title: name,
        description: "",
        contact_id: contactId,
        contact_name: contactDisplayName(contact),
        opportunity_id: deal?.id || undefined,
        sub_account_id: accountId,
        agency_id: agencyId || undefined,
        due_date: due || "",
        status: "pending",
        completed: false,
        assigned_to: assignee || null,
        assignee_id: assignee || null,
        assignee_name: person?.name || (assignee ? "Team member" : "Unassigned"), // i18n-ignore: stored assignee name (data)
        created_by: user?.uid || undefined,
        created_date: now,
        created_at: now,
      });
      setTasks((prev) => [{ ...created, _coll: "Activity" }, ...(prev || [])]);
      setTitle("");
      setDue("");
      setFilter((f) => (f === "done" ? "open" : f));
      toast.success(t("modal.tasks.created"));
    } catch (err) {
      toast.error(errorText(err, t("modal.tasks.create_failed")));
    } finally {
      setAdding(false);
    }
  };

  const toggle = async (task) => {
    const done = !taskIsDone(task);
    const patch = { status: done ? "completed" : "pending", completed: done, updated_at: new Date().toISOString() };
    setBusyId(task.id);
    setTasks((prev) => prev.map((x) => (x.id === task.id ? { ...x, ...patch } : x)));
    try {
      await updateRecord(accountId, task._coll, task.id, patch);
    } catch (err) {
      setTasks((prev) => prev.map((x) => (x.id === task.id ? task : x)));
      toast.error(errorText(err, t("modal.tasks.update_failed")));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (task) => {
    if (!(await confirmAction({ title: t("modal.tasks.delete_title"), description: t("modal.tasks.delete_body"), confirmText: t("modal.tasks.delete_confirm") }))) return;
    setBusyId(task.id);
    try {
      await deleteRecord(accountId, task._coll, task.id);
      setTasks((prev) => prev.filter((x) => x.id !== task.id));
      toast.success(t("modal.tasks.deleted"));
    } catch (err) {
      toast.error(errorText(err, t("modal.tasks.delete_failed")));
    } finally {
      setBusyId(null);
    }
  };

  const todayStr = today();

  return (
    <div className="space-y-4">
      <form
        className="rounded-xl border border-line bg-surface-1 p-3"
        onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); addTask(); }}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_150px_180px]">
          <Field label={t("modal.tasks.new")} required>
            <Input id={`${idBase}-task-title`} autoComplete="off" placeholder={t("modal.tasks.placeholder")} value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label={t("modal.tasks.due_date")}>
            <Input id={`${idBase}-task-due`} type="date" value={due} onChange={(e) => setDue(e.target.value)} className="tabular-nums" />
          </Field>
          <Field label={t("modal.tasks.assign_to")}>
            <NativeSelect id={`${idBase}-task-assignee`} value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">{t("modal.tasks.unassigned")}</option>
              {people2.map((p) => <option key={p.id} value={p.id}>{p.id === user?.uid ? t("modal.tasks.me", { name: p.name }) : p.name}</option>)}
            </NativeSelect>
          </Field>
        </div>
        <div className="mt-3 flex justify-end">
          <Button type="submit" size="sm" disabled={!title.trim() || adding}>{adding ? t("modal.tasks.adding") : t("modal.tasks.add")}</Button>
        </div>
      </form>

      <div className="flex items-center justify-between gap-3">
        <Segmented
          aria-label={t("modal.tasks.show")}
          value={filter}
          onChange={setFilter}
          items={[
            { key: "open", label: tasks ? t("modal.tasks.open_count", { count: counts.open }) : t("modal.tasks.open") },
            { key: "done", label: tasks ? t("modal.tasks.done_count", { count: counts.done }) : t("modal.tasks.done") },
            { key: "all", label: t("modal.tasks.all") },
          ]}
        />
      </div>

      {error && <TabError message={error} onRetry={load} />}
      {tasks === null ? (
        <TabLoading label={t("modal.tasks.loading")} />
      ) : visible.length === 0 ? (
        !error && (
          <EmptyState
            compact
            icon={CheckSquare}
            title={filter === "done" ? t("modal.tasks.empty_done") : filter === "open" ? t("modal.tasks.empty_open") : t("modal.tasks.empty_all")}
            body={filter === "done" ? t("modal.tasks.empty_done_body") : t("modal.tasks.empty_body")}
          />
        )
      ) : (
        <ul className="space-y-2" aria-label={t("modal.tasks.list_label")}>
          {visible.map((x) => {
            const done = taskIsDone(x);
            const dueStr = toDateInput(x.due_date);
            const overdue = !done && dueStr && dueStr < todayStr;
            const dueToday = !done && dueStr && dueStr === todayStr;
            const who = x.assigned_to || x.assignee_id;
            const checkboxId = `${idBase}-task-${x.id}`;
            return (
              <li key={x.id} className={cn("flex items-start gap-3 rounded-xl border border-line bg-surface-1 p-3", done && "bg-surface-2")}>
                <input
                  id={checkboxId}
                  type="checkbox"
                  checked={done}
                  disabled={busyId === x.id}
                  onChange={() => toggle(x)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[#2563eb]"
                />
                <div className="min-w-0 flex-1">
                  <label htmlFor={checkboxId} className={cn("block cursor-pointer text-[13px] font-medium text-ink", done && "text-ink-3 line-through")}>
                    {x.title || t("modal.tasks.untitled")}
                  </label>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-ink-3">
                    {dueStr && (
                      overdue ? <StatusPill tone="red">{t("modal.tasks.overdue", { date: dueStr })}</StatusPill>
                        : dueToday ? <StatusPill tone="amber">{t("modal.tasks.due_today")}</StatusPill>
                          : <span className="tabular-nums">{t("modal.tasks.due", { date: dueStr })}</span>
                    )}
                    <span>{who ? assigneeLabel(who, people2, t("modal.tasks.team_member")) : x.assignee_name || t("modal.tasks.unassigned")}</span>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label={t("modal.tasks.delete_label", { title: x.title || "" }).trim()}
                  disabled={busyId === x.id}
                  onClick={() => remove(x)}
                  className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-red-500/10 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
