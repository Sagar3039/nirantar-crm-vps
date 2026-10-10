import { useState, useEffect } from "react";
import { Trash2, Plus } from "lucide-react";
import { toast } from "sonner";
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

export default function TasksView({ accountId, contacts }) {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [contactId, setContactId] = useState("");
  const [filter, setFilter] = useState("open");

  const load = async () => {
    setLoading(true);
    const acts = await _getDocs("Activity", { sub_account_id: accountId, type: "task" });
    setTasks((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
    setLoading(false);
  };

  useEffect(() => { load(); }, [accountId]);

  const add = async () => {
    if (!title.trim()) return;
    const contact = contacts.find(c => c.id === contactId);
    await _addDoc("Activity", {
      type: "task",
      title: title.trim(),
      description: title.trim(),
      contact_id: contactId || null,
      contact_name: contact ? `${contact.first_name} ${contact.last_name}` : "",
      sub_account_id: accountId,
      due_date: dueDate || "",
      status: "pending"
    });
    setTitle(""); setDueDate(""); setContactId("");
    toast.success("Task created");
    load();
  };

  const toggle = async (t) => {
    const status = t.status === "completed" ? "pending" : "completed";
    await _updateDoc("Activity", t.id, { status });
    setTasks(p => p.map(x => x.id === t.id ? { ...x, status } : x));
  };

  const remove = async (id) => {
    await _deleteDoc("Activity", id);
    setTasks(p => p.filter(x => x.id !== id));
    toast.success("Task deleted");
  };

  const visible = tasks.filter(t =>
    filter === "all" ? true : filter === "open" ? t.status !== "completed" : t.status === "completed"
  );

  return (
    <div className="flex-1 overflow-auto p-6 bg-background space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-bold text-foreground">Tasks</h2>
        <div className="flex gap-1">
          {["open", "completed", "all"].map(f => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={cn(
                "px-2.5 py-1 text-xs font-semibold rounded-md capitalize",
                filter === f ? "bg-primary text-white" : "text-muted-foreground hover:bg-muted"
              )}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      <div className="border border-border rounded-xl bg-white p-4 flex flex-wrap items-end gap-2">
        <input
          value={title}
          onChange={e => setTitle(e.target.value)}
          placeholder="Task title..."
          className="flex-1 min-w-[200px] border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
        />
        <input
          type="date"
          value={dueDate}
          onChange={e => setDueDate(e.target.value)}
          className="border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
        />
        <select
          value={contactId}
          onChange={e => setContactId(e.target.value)}
          className="border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white max-w-[220px]"
        >
          <option value="">No contact</option>
          {contacts.map(c => (
            <option key={c.id} value={c.id}>{`${c.first_name || ""} ${c.last_name || ""}`.trim()}</option>
          ))}
        </select>
        <button
          type="button"
          onClick={add}
          disabled={!title.trim()}
          className="flex items-center gap-1.5 px-3.5 py-2 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 disabled:opacity-50"
        >
          <Plus className="w-3.5 h-3.5" /> Add Task
        </button>
      </div>

      {loading ? (
        <p className="text-xs text-muted-foreground">Loading tasks...</p>
      ) : visible.length === 0 ? (
        <div className="border border-border rounded-xl bg-white p-10 text-center">
          <p className="text-sm font-semibold text-foreground">No tasks in this view</p>
        </div>
      ) : (
        <div className="border border-border rounded-xl bg-white divide-y divide-border/60">
          {visible.map(t => {
            const completed = t.status === "completed";
            const overdue = t.due_date && !completed && new Date(t.due_date) < new Date();
            return (
              <div key={t.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <label className="flex items-center gap-3 min-w-0 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={completed}
                    onChange={() => toggle(t)}
                    className="rounded text-primary h-4 w-4"
                  />
                  <span className="min-w-0">
                    <span className={cn("block text-sm font-medium text-foreground truncate", completed && "line-through text-muted-foreground")}>
                      {t.title}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {t.contact_name || "Unassigned"}
                      {t.due_date && (
                        <span className={cn("ml-2", overdue && "text-red-600 font-semibold")}>
                          Due {t.due_date}{overdue ? " (overdue)" : ""}
                        </span>
                      )}
                    </span>
                  </span>
                </label>
                <button
                  type="button"
                  onClick={() => remove(t.id)}
                  className="p-1 text-muted-foreground hover:text-red-600 rounded"
                  title="Delete task"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}