import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { toast } from "sonner";
import { Search, Plus, CheckSquare, StickyNote, Loader2 } from "lucide-react";
import { auth } from "@/lib/firebase";
import { _addDoc } from "@/lib/firestoreCrud";
import { loadOfType } from "@/lib/accountStats";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatDate, formatNumber } from "@/i18n/format";

/** The widgets list at most this many tasks / notes (the newest). */
const LIST_MAX = 1000;
const NONE = { items: [], complete: true, total: 0 };

function Widget({ title, addLabel, emptyLabel, icon: Icon, items, note, loading, search, setSearch, onCreate, placeholder, renderTitle }) {
  const { t } = useTranslation("settings");
  return (
    <section className="panel p-5 flex flex-col">
      <div className="flex items-center gap-2 mb-3">
        <Icon aria-hidden="true" className="w-4 h-4 text-ink-4" />
        <h2 className="text-[14px] font-semibold text-ink">{title}</h2>
        {note && <span className="text-[12px] tabular-nums text-ink-3">{note}</span>}
      </div>
      <div className="flex items-center gap-2 mb-3">
        <div className="flex items-center gap-2 flex-1 border border-line rounded-lg px-2.5 h-8 bg-surface-1 transition-colors hover:border-line-2 focus-within:ring-2 focus-within:ring-primary/60">
          <Search aria-hidden="true" className="w-3.5 h-3.5 text-ink-4" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            type="search"
            aria-label={placeholder}
            placeholder={placeholder}
            className="flex-1 text-[13px] text-ink bg-transparent outline-none placeholder:text-ink-4"
          />
        </div>
        <Button size="sm" variant="outline" onClick={onCreate}>
          <Plus aria-hidden="true" className="w-3.5 h-3.5" /> {addLabel}
        </Button>
      </div>
      <div className="flex-1 min-h-[160px]">
        {loading ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin text-ink-4" />
          </div>
        ) : items.length === 0 ? (
          <p className="py-10 text-center text-[13px] text-ink-3">{emptyLabel}</p>
        ) : (
          <div className="space-y-2">
            {items.map((it) => (
              <div key={it.id} className="border border-line rounded-lg bg-surface-2 p-3 space-y-1">
                <p className="text-[13px] font-medium text-ink truncate">{renderTitle(it)}</p>
                {it.description && <p className="text-[12.5px] text-ink-3 line-clamp-2">{it.description}</p>}
                {(it.owner_name || it.owner_email || it.created_date) && (
                  <p className="text-[11.5px] text-ink-4 pt-1.5 mt-1 border-t border-line flex items-center justify-between">
                    <span>{t("tasksNotes.created_by")} <strong className="text-ink-2 font-medium">{it.owner_name || it.owner_email || t("tasksNotes.team_member")}</strong></span>
                    {it.created_date && <span>{formatDate(it.created_date, { year: "numeric", month: "numeric", day: "numeric" })}</span>}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

const cutNote = (r) => (r.complete ? "" : r.total
  ? tr("settings:tasksNotes.newest_of", { shown: formatNumber(r.items.length), total: formatNumber(r.total) })
  : tr("settings:tasksNotes.newest", { shown: formatNumber(r.items.length) }));

export default function TasksNotesPanel({ accountId }) {
  const { t } = useTranslation("settings");
  const [tasks, setTasks] = useState([]);
  const [notes, setNotes] = useState([]);
  const [cut, setCut] = useState({ tasks: "", notes: "" });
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
        loadOfType(accountId, "task", { max: LIST_MAX }).catch(() => NONE),
        loadOfType(accountId, "note", { max: LIST_MAX }).catch(() => NONE)
      ]);
      setTasks(t.items);
      setNotes(n.items);
      setCut({ tasks: cutNote(t), notes: cutNote(n) });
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
        created_date: new Date().toISOString(),
        status: "pending"
      });
      setTaskForm({ title: "", description: "" });
      setShowTask(false);
      toast.success(t("tasksNotes.toasts.task_created"));
      load();
    } catch (e) {
      toast.error(e.message || t("tasksNotes.toasts.task_failed"));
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
      toast.success(t("tasksNotes.toasts.note_created"));
      load();
    } catch (e) {
      toast.error(e.message || t("tasksNotes.toasts.note_failed"));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <Widget
        title={t("tasksNotes.tasks.title")}
        addLabel={t("tasksNotes.tasks.add")}
        emptyLabel={t("tasksNotes.tasks.empty")}
        icon={CheckSquare}
        items={filteredTasks}
        note={cut.tasks}
        loading={loading}
        search={taskSearch}
        setSearch={setTaskSearch}
        onCreate={() => setShowTask(true)}
        placeholder={t("tasksNotes.tasks.search")}
        renderTitle={(it) => it.title}
      />
      <Widget
        title={t("tasksNotes.notes.title")}
        addLabel={t("tasksNotes.notes.add")}
        emptyLabel={t("tasksNotes.notes.empty")}
        icon={StickyNote}
        items={filteredNotes}
        note={cut.notes}
        loading={loading}
        search={noteSearch}
        setSearch={setNoteSearch}
        onCreate={() => setShowNote(true)}
        placeholder={t("tasksNotes.notes.search")}
        renderTitle={(it) => it.title}
      />

      <Dialog open={showTask} onOpenChange={setShowTask}>
        <DialogContent className="max-w-md rounded-xl">
          <DialogHeader><DialogTitle>{t("tasksNotes.tasks.create_title")}</DialogTitle></DialogHeader>
          <div className="space-y-3 py-1">
            <div>
              <Label htmlFor="task-title" className="text-[12.5px] font-medium">{t("tasksNotes.form.title")}</Label>
              <Input id="task-title" value={taskForm.title} onChange={(e) => setTaskForm((f) => ({ ...f, title: e.target.value }))} className="mt-1" />
            </div>
            <div>
              <Label htmlFor="task-description" className="text-[12.5px] font-medium">{t("tasksNotes.form.description")}</Label>
              <Textarea id="task-description" value={taskForm.description} onChange={(e) => setTaskForm((f) => ({ ...f, description: e.target.value }))} className="mt-1" rows={3} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowTask(false)}>{t("common:actions.cancel")}</Button>
            <Button onClick={createTask} disabled={creating || !taskForm.title.trim()}>
              {creating ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" /> : null}
              {t("common:actions.create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showNote} onOpenChange={setShowNote}>
        <DialogContent className="max-w-md rounded-xl">
          <DialogHeader><DialogTitle>{t("tasksNotes.notes.create_title")}</DialogTitle></DialogHeader>
          <div className="space-y-3 py-1">
            <div>
              <Label htmlFor="note-title" className="text-[12.5px] font-medium">{t("tasksNotes.form.title")}</Label>
              <Input id="note-title" value={noteForm.title} onChange={(e) => setNoteForm((f) => ({ ...f, title: e.target.value }))} className="mt-1" />
            </div>
            <div>
              <Label htmlFor="note-description" className="text-[12.5px] font-medium">{t("tasksNotes.form.description")}</Label>
              <Textarea id="note-description" value={noteForm.description} onChange={(e) => setNoteForm((f) => ({ ...f, description: e.target.value }))} className="mt-1" rows={3} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowNote(false)}>{t("common:actions.cancel")}</Button>
            <Button onClick={createNote} disabled={creating || !noteForm.title.trim()}>
              {creating ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" /> : null}
              {t("common:actions.create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}