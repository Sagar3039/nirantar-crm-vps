import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { toast } from "sonner";
import { Search, Plus, CheckSquare, StickyNote, Loader2 } from "lucide-react";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db, auth } from "@/lib/firebase";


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

function Widget({ title, icon: Icon, items, loading, search, setSearch, onCreate, placeholder, renderTitle }) {
  return (
    <div className="bg-white border border-border rounded-xl p-5 flex flex-col">
      <div className="flex items-center gap-2 mb-3">
        <Icon className="w-4 h-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      </div>
      <div className="flex items-center gap-2 mb-3">
        <div className="flex items-center gap-2 flex-1 border border-input rounded-md px-2.5 h-9 bg-white">
          <Search className="w-3.5 h-3.5 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={placeholder}
            className="flex-1 text-sm bg-transparent outline-none placeholder:text-muted-foreground"
          />
        </div>
        <Button size="sm" className="gap-1.5 h-9" onClick={onCreate}>
          <Plus className="w-3.5 h-3.5" /> Create
        </Button>
      </div>
      <div className="flex-1 min-h-[160px]">
        {loading ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
          </div>
        ) : items.length === 0 ? (
          <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">No Data</div>
        ) : (
          <div className="space-y-2">
            {items.map((it) => (
              <div key={it.id} className="border border-border rounded-lg p-2.5 space-y-1">
                <p className="text-sm font-medium text-foreground truncate">{renderTitle(it)}</p>
                {it.description && <p className="text-xs text-muted-foreground line-clamp-2">{it.description}</p>}
                {(it.owner_name || it.owner_email || it.created_date) && (
                  <p className="text-[10px] text-muted-foreground/80 pt-1 border-t border-border/40 flex items-center justify-between">
                    <span>Created by: <strong className="text-foreground font-medium">{it.owner_name || it.owner_email || "Team Member"}</strong></span>
                    {it.created_date && <span>{new Date(it.created_date).toLocaleDateString()}</span>}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function TasksNotesPanel({ accountId }) {
  const [tasks, setTasks] = useState([]);
  const [notes, setNotes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [taskSearch, setTaskSearch] = useState("");
  const [noteSearch, setNoteSearch] = useState("");
  const [showTask, setShowTask] = useState(false);
  const [showNote, setShowNote] = useState(false);
  const [taskForm, setTaskForm] = useState({ title: "", description: "" });
  const [noteForm, setNoteForm] = useState({ title: "", description: "" });
  const [creating, setCreating] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const [t, n] = await Promise.all([
        _getDocs("Activity", { sub_account_id: accountId, type: "task" }, "-created_date", 100).catch(() => []),
        _getDocs("Activity", { sub_account_id: accountId, type: "note" }, "-created_date", 100).catch(() => [])
      ]);
      setTasks(t || []);
      setNotes(n || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [accountId]);

  const filteredTasks = tasks.filter((t) =>
    !taskSearch.trim() || (t.title || "").toLowerCase().includes(taskSearch.toLowerCase())
  );
  const filteredNotes = notes.filter((n) =>
    !noteSearch.trim() || (n.title || "").toLowerCase().includes(noteSearch.toLowerCase())
  );

  const createTask = async () => {
    if (!taskForm.title.trim()) return;
    setCreating(true);
    try {
      await _addDoc("Activity", {
        type: "task",
        title: taskForm.title,
        description: taskForm.description,
        sub_account_id: accountId,
        status: "pending"
      });
      setTaskForm({ title: "", description: "" });
      setShowTask(false);
      toast.success("Task created");
      load();
    } catch (e) {
      toast.error(e.message || "Failed to create task");
    } finally {
      setCreating(false);
    }
  };

  const createNote = async () => {
    if (!noteForm.title.trim()) return;
    setCreating(true);
    try {
      await _addDoc("Activity", {
        type: "note",
        title: noteForm.title,
        description: noteForm.description,
        sub_account_id: accountId,
        owner_email: auth.currentUser?.email || "",
        owner_name: auth.currentUser?.displayName || auth.currentUser?.email || "Team Member",
        owner_uid: auth.currentUser?.uid || "",
        created_date: new Date().toISOString(),
        status: "completed"
      });
      setNoteForm({ title: "", description: "" });
      setShowNote(false);
      toast.success("Note created");
      load();
    } catch (e) {
      toast.error(e.message || "Failed to create note");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-5">
      <Widget
        title="Tasks"
        icon={CheckSquare}
        items={filteredTasks}
        loading={loading}
        search={taskSearch}
        setSearch={setTaskSearch}
        onCreate={() => setShowTask(true)}
        placeholder="Search tasks"
        renderTitle={(it) => it.title}
      />
      <Widget
        title="Notes"
        icon={StickyNote}
        items={filteredNotes}
        loading={loading}
        search={noteSearch}
        setSearch={setNoteSearch}
        onCreate={() => setShowNote(true)}
        placeholder="Search notes"
        renderTitle={(it) => it.title}
      />

      <Dialog open={showTask} onOpenChange={setShowTask}>
        <DialogContent className="max-w-md rounded-xl">
          <DialogHeader><DialogTitle>Create Task</DialogTitle></DialogHeader>
          <div className="space-y-3 py-1">
            <div>
              <Label className="text-xs font-medium">Title</Label>
              <Input value={taskForm.title} onChange={(e) => setTaskForm((f) => ({ ...f, title: e.target.value }))} className="mt-1" />
            </div>
            <div>
              <Label className="text-xs font-medium">Description</Label>
              <Textarea value={taskForm.description} onChange={(e) => setTaskForm((f) => ({ ...f, description: e.target.value }))} className="mt-1" rows={3} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowTask(false)}>Cancel</Button>
            <Button onClick={createTask} disabled={creating || !taskForm.title.trim()}>
              {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showNote} onOpenChange={setShowNote}>
        <DialogContent className="max-w-md rounded-xl">
          <DialogHeader><DialogTitle>Create Note</DialogTitle></DialogHeader>
          <div className="space-y-3 py-1">
            <div>
              <Label className="text-xs font-medium">Title</Label>
              <Input value={noteForm.title} onChange={(e) => setNoteForm((f) => ({ ...f, title: e.target.value }))} className="mt-1" />
            </div>
            <div>
              <Label className="text-xs font-medium">Description</Label>
              <Textarea value={noteForm.description} onChange={(e) => setNoteForm((f) => ({ ...f, description: e.target.value }))} className="mt-1" rows={3} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowNote(false)}>Cancel</Button>
            <Button onClick={createNote} disabled={creating || !noteForm.title.trim()}>
              {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}