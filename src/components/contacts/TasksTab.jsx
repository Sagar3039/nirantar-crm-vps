import { useState, useEffect } from "react";
import { Plus, Trash2, CheckCircle2, Circle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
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

export default function TasksTab() {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      const data = await _listDocs("Task", "-created_at", 500);
      setTasks(data || []);
    } catch (err) {
      toast.error("Failed to load tasks");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const handleSave = async () => {
    if (!title.trim()) return toast.error("Title is required");
    try {
      await _addDoc("Task", { title, description: desc, completed: false, created_at: new Date().toISOString() });
      toast.success("Task created");
      setShowAdd(false);
      load();
    } catch (err) {
      toast.error("Failed to create task");
    }
  };

  const handleToggle = async (id, current) => {
    try {
      await _updateDoc("Task", id, { completed: !current });
      load();
    } catch (err) {
      toast.error("Failed to update task");
    }
  };

  const handleDelete = async (id) => {
    if (!confirm("Are you sure?")) return;
    try {
      await _deleteDoc("Task", id);
      toast.success("Task deleted");
      load();
    } catch (err) {
      toast.error("Failed to delete task");
    }
  };

  return (
    <div className="flex flex-col bg-white min-h-[500px]">
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
        <h2 className="text-xl font-bold text-slate-800">Tasks</h2>
        <Button onClick={() => { setTitle(""); setDesc(""); setShowAdd(true); }} className="h-9 px-4 bg-[#188bf6] hover:bg-blue-600 text-white font-medium rounded-md">
          <Plus className="w-4 h-4 mr-1.5" /> Add Task
        </Button>
      </div>

      <div className="p-6">
        {loading ? (
          <div className="flex justify-center py-10"><div className="w-6 h-6 border-2 border-[#188bf6]/30 border-t-[#188bf6] rounded-full animate-spin" /></div>
        ) : tasks.length === 0 ? (
          <div className="text-center py-20 text-slate-500">No tasks found.</div>
        ) : (
          <div className="space-y-3">
            {tasks.map(task => (
              <div key={task.id} className="flex items-start justify-between p-4 border border-slate-200 rounded-lg bg-slate-50 hover:bg-slate-100 transition-colors">
                <div className="flex items-start gap-3">
                  <button onClick={() => handleToggle(task.id, task.completed)} className="mt-0.5">
                    {task.completed ? <CheckCircle2 className="w-5 h-5 text-emerald-500" /> : <Circle className="w-5 h-5 text-slate-400" />}
                  </button>
                  <div>
                    <h3 className={`font-semibold ${task.completed ? 'text-slate-400 line-through' : 'text-slate-800'}`}>{task.title}</h3>
                    {task.description && <p className="text-sm text-slate-500 mt-1">{task.description}</p>}
                  </div>
                </div>
                <Button variant="ghost" size="icon" onClick={() => handleDelete(task.id)} className="text-red-500 hover:text-red-600 hover:bg-red-50 shrink-0">
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent className="max-w-md rounded-xl bg-white border-slate-100 shadow-xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold text-slate-800">Add Task</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div>
              <Label className="text-sm font-semibold text-slate-700">Task Title</Label>
              <Input value={title} onChange={e => setTitle(e.target.value)} className="mt-1.5 border-slate-300" />
            </div>
            <div>
              <Label className="text-sm font-semibold text-slate-700">Description</Label>
              <Input value={desc} onChange={e => setDesc(e.target.value)} className="mt-1.5 border-slate-300" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
            <Button onClick={handleSave} className="bg-[#188bf6] text-white hover:bg-blue-600">Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
