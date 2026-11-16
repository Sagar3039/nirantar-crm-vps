import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckSquare, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, Field, NativeSelect, Segmented, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { _addDoc, _updateDoc, _deleteDoc } from "@/lib/firestoreCrud";
import { assigneeLabel } from "@/lib/assignees";
import { cn } from "@/lib/utils";
import { contactDisplayName, sortTasks, taskIsDone, toDateInput } from "./opportunityForm";
import { listWhere } from "./records";
import { TabLoading, TabError, NoContactState, errorText } from "./shared";

const today = () => toDateInput(new Date());

/**
 * The contact's tasks, the same ones the contact page and Tasks page show: Activity docs with type "task" (created
 * here) plus docs in the older Task collection. assigned_to holds the assignee's uid.
 */
export default function TasksTab({ idBase, accountId, agencyId, contact, deal, user, people = [] }) {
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
      setTasks([...acts.map((t) => ({ ...t, _coll: "Activity" })), ...direct.map((t) => ({ ...t, _coll: "Task" }))]);
    } catch (err) {
      setTasks([]);
      setError(errorText(err, "Tasks could not be loaded."));
    }
  }, [contactId, accountId]);

  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => {
    const list = tasks || [];
    const done = list.filter(taskIsDone).length;
    return { open: list.length - done, done, all: list.length };
  }, [tasks]);

  const visible = useMemo(() => {
    const list = sortTasks(tasks || []);
    if (filter === "open") return list.filter((t) => !taskIsDone(t));
    if (filter === "done") return list.filter(taskIsDone);
    return list;
  }, [tasks, filter]);

  if (!contactId) return <NoContactState what="Tasks" />;

  const people2 = people.some((p) => p.id === user?.uid) || !user?.uid
    ? people
    : [{ id: user.uid, name: user.displayName || user.email || "Me", email: user.email }, ...people];

  const addTask = async () => {
    const t = title.trim();
    if (!t || adding) return;
    setAdding(true);
    try {
      const now = new Date().toISOString();
      const person = people2.find((p) => p.id === assignee);
      const created = await _addDoc("Activity", {
        type: "task",
        title: t,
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
        assignee_name: person?.name || (assignee ? "Team member" : "Unassigned"),
        created_by: user?.uid || undefined,
        created_date: now,
        created_at: now,
      });
      setTasks((prev) => [{ ...created, _coll: "Activity" }, ...(prev || [])]);
      setTitle("");
      setDue("");
      setFilter((f) => (f === "done" ? "open" : f));
      toast.success("Task created");
    } catch (err) {
      toast.error(errorText(err, "The task could not be created."));
    } finally {
      setAdding(false);
    }
  };

  const toggle = async (task) => {
    const done = !taskIsDone(task);
    const patch = { status: done ? "completed" : "pending", completed: done, updated_at: new Date().toISOString() };
    setBusyId(task.id);
    setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, ...patch } : t)));
    try {
      await _updateDoc(task._coll, task.id, patch);
    } catch (err) {
      setTasks((prev) => prev.map((t) => (t.id === task.id ? task : t)));
      toast.error(errorText(err, "The task could not be updated."));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (task) => {
    if (!(await confirmAction({ title: "Delete this task?", description: "The task is permanently deleted.", confirmText: "Delete Task" }))) return;
    setBusyId(task.id);
    try {
      await _deleteDoc(task._coll, task.id);
      setTasks((prev) => prev.filter((t) => t.id !== task.id));
      toast.success("Task deleted");
    } catch (err) {
      toast.error(errorText(err, "The task could not be deleted."));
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
          <Field label="New task" required>
            <Input id={`${idBase}-task-title`} autoComplete="off" placeholder="e.g. Send the quote" value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Due date">
            <Input id={`${idBase}-task-due`} type="date" value={due} onChange={(e) => setDue(e.target.value)} className="tabular-nums [color-scheme:dark]" />
          </Field>
          <Field label="Assign to">
            <NativeSelect id={`${idBase}-task-assignee`} value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">Unassigned</option>
              {people2.map((p) => <option key={p.id} value={p.id}>{p.id === user?.uid ? `${p.name} (me)` : p.name}</option>)}
            </NativeSelect>
          </Field>
        </div>
        <div className="mt-3 flex justify-end">
          <Button type="submit" size="sm" disabled={!title.trim() || adding}>{adding ? "Adding…" : "Add Task"}</Button>
        </div>
      </form>

      <div className="flex items-center justify-between gap-3">
        <Segmented
          aria-label="Show tasks"
          value={filter}
          onChange={setFilter}
          items={[
            { key: "open", label: `Open${tasks ? ` (${counts.open})` : ""}` },
            { key: "done", label: `Done${tasks ? ` (${counts.done})` : ""}` },
            { key: "all", label: "All" },
          ]}
        />
      </div>

      {error && <TabError message={error} onRetry={load} />}
      {tasks === null ? (
        <TabLoading label="Loading tasks…" />
      ) : visible.length === 0 ? (
        !error && (
          <EmptyState
            compact
            icon={CheckSquare}
            title={filter === "done" ? "No finished tasks" : filter === "open" ? "No open tasks" : "No tasks yet"}
            body={filter === "done" ? "Tasks you tick off show up here." : "Add a task above to plan the next step with this contact."}
          />
        )
      ) : (
        <ul className="space-y-2" aria-label="Tasks">
          {visible.map((t) => {
            const done = taskIsDone(t);
            const dueStr = toDateInput(t.due_date);
            const overdue = !done && dueStr && dueStr < todayStr;
            const dueToday = !done && dueStr && dueStr === todayStr;
            const who = t.assigned_to || t.assignee_id;
            const checkboxId = `${idBase}-task-${t.id}`;
            return (
              <li key={t.id} className={cn("flex items-start gap-3 rounded-xl border border-line bg-surface-1 p-3", done && "bg-surface-2")}>
                <input
                  id={checkboxId}
                  type="checkbox"
                  checked={done}
                  disabled={busyId === t.id}
                  onChange={() => toggle(t)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[#2563eb]"
                />
                <div className="min-w-0 flex-1">
                  <label htmlFor={checkboxId} className={cn("block cursor-pointer text-[13px] font-medium text-ink", done && "text-ink-3 line-through")}>
                    {t.title || "Untitled task"}
                  </label>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-ink-3">
                    {dueStr && (
                      overdue ? <StatusPill tone="red">Overdue · {dueStr}</StatusPill>
                        : dueToday ? <StatusPill tone="amber">Due today</StatusPill>
                          : <span className="tabular-nums">Due {dueStr}</span>
                    )}
                    <span>{who ? assigneeLabel(who, people2, "Team member") : t.assignee_name || "Unassigned"}</span>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label={`Delete task ${t.title || ""}`.trim()}
                  disabled={busyId === t.id}
                  onClick={() => remove(t)}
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
