/**
 * Internal notes of the contact (the old "Notes" tab of the Conversations panel, moved here unchanged).
 * The rail shows it until src/components/conversations/railPanels/NotesPanel.jsx exists.
 */
import { useEffect, useState } from "react";
import { StickyNote, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { auth } from "@/lib/firebase";
import { addNote as pgAddNote, deleteNote as pgDeleteNote, listNotes as pgListNotes } from "@/lib/conversationsApi";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";

export default function NotesFallbackPanel({ accountId, contact }) {
  const { t } = useTranslation("conversations");
  const [notes, setNotes] = useState([]);
  const [newNote, setNewNote] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);

  useEffect(() => {
    if (!contact?.id || !accountId) return undefined;
    let alive = true;
    pgListNotes(accountId, contact.id)
      .then((list) => { if (alive) setNotes(list || []); })
      .catch((err) => console.warn("Failed to load notes:", err));
    return () => { alive = false; };
  }, [accountId, contact?.id]);

  const addNote = async () => {
    if (!newNote.trim() || noteSaving) return;
    setNoteSaving(true);
    try {
      const u = auth.currentUser;
      const noteDoc = {
        type: "note",
        title: "Internal Note", // i18n-ignore (record data)
        description: newNote.trim(),
        contact_id: contact.id,
        contact_name: `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.phone || "",
        sub_account_id: accountId,
        owner_email: u?.email || "",
        visibility: "internal",
        direction: "internal",
        status: "completed",
        created_date: new Date().toISOString(),
      };
      const saved = await pgAddNote(accountId, contact.id, noteDoc.description);
      setNotes(prev => [saved, ...prev]);
      setNewNote("");
      toast.success(t("context.toasts.note_added"));
    } catch {
      toast.error(t("context.toasts.add_note_failed"));
    } finally {
      setNoteSaving(false);
    }
  };

  const deleteNote = async (noteId) => {
    try {
      await pgDeleteNote(accountId, noteId);
      setNotes(prev => prev.filter(n => n.id !== noteId));
      toast.success(t("context.toasts.note_deleted"));
    } catch {
      toast.error(t("context.toasts.delete_note_failed"));
    }
  };

  if (!contact) return null;
  return (
    <div className="space-y-3 p-3" data-testid="notes-panel">
          <>
            <div className="space-y-2">
              <textarea
                value={newNote}
                onChange={e => setNewNote(e.target.value)}
                placeholder={t("context.notes.placeholder")}
                rows={3}
                className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-amber-400 bg-amber-500/5 dark:bg-amber-950/20 text-foreground placeholder:text-muted-foreground resize-none"
              />
              <button
                type="button"
                onClick={addNote}
                disabled={!newNote.trim() || noteSaving}
                className="w-full py-2 rounded-xl bg-amber-500 text-white text-xs font-semibold hover:bg-amber-600 disabled:opacity-40 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <StickyNote aria-hidden="true" className="w-3.5 h-3.5" />
                {noteSaving ? t("common:status.saving") : t("context.notes.add")}
              </button>
            </div>

            {notes.length === 0 ? (
              <div className="text-center py-6">
                <StickyNote aria-hidden="true" className="w-8 h-8 text-muted-foreground/30 mx-auto mb-2" />
                <p className="text-xs text-muted-foreground">{t("context.notes.empty")}</p>
              </div>
            ) : (
              <div className="space-y-2">
                {notes.map(note => (
                  <div key={note.id} className="p-2.5 rounded-xl border border-amber-500/30 dark:border-amber-800 bg-amber-500/5 dark:bg-amber-950/20 space-y-1.5">
                    <p className="text-xs text-foreground whitespace-pre-wrap">{note.description}</p>
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-muted-foreground">
                        {note.owner_email?.split("@")[0] || t("context.notes.team")} • {note.created_date ? formatDateTime(note.created_date, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : ""}
                      </span>
                      <button aria-label={t("context.notes.delete")} type="button" onClick={() => deleteNote(note.id)} className="p-0.5 text-muted-foreground hover:text-red-500">
                        <Trash2 aria-hidden="true" className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
    </div>
  );
}
