import { useState, useEffect, useRef } from "react";
import { StickyNote, X, Trash2, Edit3, Check, Plus, Copy, Search, Lock, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { SearchInput, Field, EmptyState } from "@/components/app/kit";
import { toast } from "sonner";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";

import { confirmAction } from "@/components/app/confirm";
const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, "==", v));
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

const iconBtn =
  "grid h-7 w-7 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60";

/**
 * QuickNotesWidget - Navbar-anchored scratchpad
 * Positioned next to the Call / Dialer button in the navbar.
 * Notes are private to the signed-in user and persist across pages and devices.
 */
export default function QuickNotesWidget({ user: propUser }) {
  const { user: contextUser } = useAuth();
  const user = propUser || contextUser;
  const uid = user?.uid;

  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState([]);
  const [loading, setLoading] = useState(false);
  const [newText, setNewText] = useState("");
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editingText, setEditingText] = useState("");
  const [copiedId, setCopiedId] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");
  const panelRef = useRef(null);
  const textareaRef = useRef(null);

  const loadNotes = async () => {
    if (!uid) return;
    setLoading(true);
    try {
      const docs = await _getDocs("QuickNote", { owner_uid: uid });
      setNotes((docs || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
    } catch (err) {
      console.error("Failed to load quick notes:", err);
    } finally {
      setLoading(false);
    }
  };

  // Load count on mount so badge is ready
  useEffect(() => {
    if (uid) loadNotes();
  }, [uid]);

  // Focus textarea when opened
  useEffect(() => {
    if (open) {
      loadNotes();
      setTimeout(() => textareaRef.current?.focus(), 100);
    } else {
      setEditingId(null);
      setSearchQuery("");
    }
  }, [open]);

  // Close on outside click / Escape
  useEffect(() => {
    if (!open) return;
    const onClick = (e) => {
      if (document.querySelector("[data-confirm-host]")) return; // a confirm/prompt dialog is open on top
      if (panelRef.current && !panelRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKey = (e) => {
      if (document.querySelector("[data-confirm-host]")) return; // a confirm/prompt dialog is open on top
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const handleAdd = async () => {
    if (!newText.trim() || !uid || saving) return;
    setSaving(true);
    try {
      const created = await _addDoc("QuickNote", {
        text: newText.trim(),
        owner_uid: uid,
        owner_email: user?.email || "",
        created_date: new Date().toISOString(),
      });
      setNotes(prev => [created, ...prev]);
      setNewText("");
      toast.success("Note saved");
    } catch (err) {
      toast.error("Couldn't save the note. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    if (!(await confirmAction({ title: "Delete this note?", description: "The note is removed for good.", confirmText: "Delete Note" }))) return;
    try {
      await _deleteDoc("QuickNote", id);
      setNotes(prev => prev.filter(n => n.id !== id));
      toast.success("Note deleted");
    } catch (err) {
      toast.error("Couldn't delete the note. Try again.");
    }
  };

  const startEdit = (n) => {
    setEditingId(n.id);
    setEditingText(n.text);
  };

  const saveEdit = async (id) => {
    if (!editingText.trim()) return;
    try {
      await _updateDoc("QuickNote", id, { text: editingText.trim() });
      setNotes(prev => prev.map(n => (n.id === id ? { ...n, text: editingText.trim() } : n)));
      setEditingId(null);
      setEditingText("");
      toast.success("Note updated");
    } catch (err) {
      toast.error("Couldn't update the note. Try again.");
    }
  };

  const copyNote = (note) => {
    navigator.clipboard.writeText(note.text);
    setCopiedId(note.id);
    toast.success("Note copied");
    setTimeout(() => setCopiedId(null), 2000);
  };

  if (!uid) return null;

  const filteredNotes = notes.filter(n =>
    searchQuery ? n.text.toLowerCase().includes(searchQuery.toLowerCase()) : true
  );

  return (
    <div className="relative" ref={panelRef}>
      {/* Top bar trigger: 32px ghost icon button, same as the other top bar actions */}
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-label={notes.length > 0 ? `Quick notes, ${notes.length} saved` : "Quick notes"}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Quick Notes"
        className={cn(
          "relative grid h-8 w-8 place-items-center rounded-lg transition-colors hover:bg-surface-3 hover:text-ink",
          open ? "bg-surface-3 text-ink" : "text-ink-3"
        )}
      >
        <StickyNote aria-hidden="true" className="h-4 w-4" />
        {notes.length > 0 && (
          <span
            aria-hidden="true"
            className="absolute -right-0.5 -top-0.5 grid h-4 min-w-[16px] place-items-center rounded-full bg-surface-4 px-1 text-[10px] font-semibold leading-none tabular-nums text-ink-2 ring-2 ring-canvas"
          >
            {notes.length > 9 ? "9+" : notes.length}
          </span>
        )}
      </button>

      {/* Popover */}
      {open && (
        <div
          role="dialog"
          aria-label="Quick notes"
          className="absolute right-0 top-full z-50 mt-2 flex max-h-[34rem] w-[22rem] flex-col overflow-hidden rounded-xl border border-line-2 bg-surface-1 shadow-[0_24px_64px_-12px_rgb(0_0_0/0.7),inset_0_1px_0_rgb(255_255_255/0.04)] animate-in fade-in slide-in-from-top-1 duration-150 sm:w-96"
        >
          {/* Header */}
          <div className="flex flex-shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-3">
            <div className="min-w-0">
              <h3 className="text-[14px] font-semibold text-ink">Quick Notes</h3>
              <p className="mt-0.5 text-[12px] text-ink-3">
                <span className="tabular-nums">{notes.length}</span> note{notes.length !== 1 ? "s" : ""} · Private to you
              </p>
            </div>
            <button aria-label="Close quick notes" type="button" onClick={() => setOpen(false)} className={iconBtn}>
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Composer */}
          <div className="flex-shrink-0 space-y-2 border-b border-line p-3">
            <Field label="New note" className="[&>label]:sr-only">
              <Textarea
                ref={textareaRef}
                value={newText}
                onChange={e => setNewText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    handleAdd();
                  }
                }}
                placeholder="Jot down a thought, number or deal note…"
                rows={3}
                className="min-h-[72px] resize-none bg-surface-2 text-[13px] md:text-[13px]"
              />
            </Field>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] text-ink-4">
                <kbd className="rounded border border-line bg-surface-3 px-1 py-0.5 font-mono text-[10.5px] text-ink-3">Ctrl</kbd>{" "}
                <kbd className="rounded border border-line bg-surface-3 px-1 py-0.5 font-mono text-[10.5px] text-ink-3">Enter</kbd>{" "}
                to save
              </span>
              <Button type="button" size="sm" onClick={handleAdd} disabled={!newText.trim() || saving}>
                {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Plus aria-hidden="true" />}
                {saving ? "Saving…" : "Save Note"}
              </Button>
            </div>
          </div>

          {/* Search (once there is something to search) */}
          {notes.length > 2 && (
            <div className="flex-shrink-0 border-b border-line px-3 py-2">
              <SearchInput value={searchQuery} onChange={setSearchQuery} placeholder="Search notes…" className="min-w-0" />
            </div>
          )}

          {/* Notes list */}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {loading ? (
              <p role="status" className="py-10 text-center text-[13px] text-ink-3">Loading notes…</p>
            ) : filteredNotes.length === 0 ? (
              <EmptyState
                compact
                icon={searchQuery ? Search : StickyNote}
                title={searchQuery ? "No matching notes" : "No notes yet"}
                body={searchQuery ? "Try a different word, or clear the search." : "Write a note above. Notes are private and follow you on every page."}
              />
            ) : (
              <ul className="divide-y divide-line">
                {filteredNotes.map(n => (
                  <li key={n.id} className="group px-4 py-3 transition-colors hover:bg-surface-2">
                    {editingId === n.id ? (
                      <div className="space-y-2">
                        <Field label="Edit note" className="[&>label]:sr-only">
                          <Textarea
                            value={editingText}
                            onChange={e => setEditingText(e.target.value)}
                            rows={3}
                            autoFocus
                            className="min-h-[72px] resize-none bg-surface-2 text-[13px] md:text-[13px]"
                          />
                        </Field>
                        <div className="flex justify-end gap-1.5">
                          <Button type="button" variant="ghost" size="sm" onClick={() => setEditingId(null)}>
                            Cancel
                          </Button>
                          <Button type="button" size="sm" onClick={() => saveEdit(n.id)}>
                            <Check aria-hidden="true" />
                            Save Changes
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="whitespace-pre-wrap break-words text-[13px] leading-5 text-ink-2">{n.text}</p>
                          {n.created_date && (
                            <time dateTime={n.created_date} className="mt-1 block text-[12px] tabular-nums text-ink-4">
                              {new Date(n.created_date).toLocaleDateString([], {
                                month: "short",
                                day: "numeric",
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </time>
                          )}
                        </div>
                        <div className="flex flex-shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={() => copyNote(n)}
                            aria-label={copiedId === n.id ? "Note copied" : "Copy note"}
                            title="Copy note"
                            className={iconBtn}
                          >
                            {copiedId === n.id ? (
                              <Check aria-hidden="true" className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                            )}
                          </button>
                          <button type="button" onClick={() => startEdit(n)} aria-label="Edit note" title="Edit note" className={iconBtn}>
                            <Edit3 aria-hidden="true" className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(n.id)}
                            aria-label="Delete note"
                            title="Delete note"
                            className={cn(iconBtn, "hover:bg-red-500/10 hover:text-red-400")}
                          >
                            <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Footer */}
          <div className="flex flex-shrink-0 items-center gap-1.5 border-t border-line px-4 py-2 text-[12px] text-ink-4">
            <Lock aria-hidden="true" className="h-3 w-3" />
            <span>Private to your account, synced across devices</span>
          </div>
        </div>
      )}
    </div>
  );
}
