import { useState, useEffect, useRef } from "react";
import { StickyNote, X, Trash2, Edit3, Check, Plus, Copy, Search, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";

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
      if (panelRef.current && !panelRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKey = (e) => {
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
      toast.error("Failed to save note");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await _deleteDoc("QuickNote", id);
      setNotes(prev => prev.filter(n => n.id !== id));
      toast.success("Note removed");
    } catch (err) {
      toast.error("Failed to delete note");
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
      toast.error("Failed to update note");
    }
  };

  const copyNote = (note) => {
    navigator.clipboard.writeText(note.text);
    setCopiedId(note.id);
    toast.success("Copied to clipboard!");
    setTimeout(() => setCopiedId(null), 2000);
  };

  if (!uid) return null;

  const filteredNotes = notes.filter(n =>
    searchQuery ? n.text.toLowerCase().includes(searchQuery.toLowerCase()) : true
  );

  return (
    <div className="relative" ref={panelRef}>
      {/* Navbar Trigger Button */}
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        title="Quick Notes (Private Scratchpad)"
        className={cn(
          "w-9 h-9 rounded-xl border border-slate-200/80 bg-white hover:bg-slate-50 flex items-center justify-center transition-all shadow-2xs cursor-pointer relative",
          open
            ? "border-amber-400 bg-amber-50/80 text-amber-600 ring-2 ring-amber-400/20"
            : "text-slate-500 hover:text-slate-800"
        )}
      >
        <StickyNote className={cn("w-4 h-4", open ? "text-amber-600" : "text-slate-600")} />
        {notes.length > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-white text-[9px] font-bold flex items-center justify-center shadow-xs ring-1 ring-white">
            {notes.length > 9 ? "9+" : notes.length}
          </span>
        )}
      </button>

      {/* Popover Dropdown Panel */}
      {open && (
        <div
          className="absolute right-0 top-full mt-2 w-80 sm:w-96 max-h-[32rem] bg-white border border-slate-200 rounded-2xl shadow-2xl flex flex-col overflow-hidden animate-in fade-in slide-in-from-top-2 duration-150 z-50"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200/80 bg-slate-50/60 flex-shrink-0">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center">
                <StickyNote className="w-3.5 h-3.5" />
              </div>
              <div>
                <h3 className="text-xs font-bold text-slate-900 leading-none">Quick Notes</h3>
                <p className="text-[10px] text-slate-400 mt-0.5">
                  {notes.length} note{notes.length !== 1 ? "s" : ""} • Private scratchpad
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Composer */}
          <div className="p-3 border-b border-slate-200/70 bg-white flex-shrink-0 space-y-2">
            <textarea
              ref={textareaRef}
              value={newText}
              onChange={e => setNewText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  handleAdd();
                }
              }}
              placeholder="Jot down a quick thought, phone number, deal note..."
              rows={2}
              className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-400 resize-none bg-slate-50/50 hover:bg-white focus:bg-white transition-all text-slate-800 placeholder:text-slate-400"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-slate-400">
                Press <kbd className="font-mono bg-slate-100 border border-slate-200 px-1 py-0.5 rounded text-[9px]">Ctrl+Enter</kbd> to save
              </span>
              <button
                type="button"
                onClick={handleAdd}
                disabled={!newText.trim() || saving}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs disabled:opacity-50 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{saving ? "Saving..." : "Add Note"}</span>
              </button>
            </div>
          </div>

          {/* Search bar if multiple notes */}
          {notes.length > 2 && (
            <div className="px-3 pt-2 pb-1 border-b border-slate-100 bg-slate-50/40">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                <input
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Filter notes..."
                  className="w-full pl-8 pr-3 py-1 text-[11px] bg-white border border-slate-200 rounded-lg outline-none focus:border-amber-400 text-slate-700 placeholder:text-slate-400"
                />
              </div>
            </div>
          )}

          {/* Notes List */}
          <div className="flex-1 overflow-y-auto p-3 space-y-2 max-h-64">
            {loading ? (
              <div className="py-8 text-center text-xs text-slate-400">Loading notes...</div>
            ) : filteredNotes.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400 space-y-1">
                <StickyNote className="w-6 h-6 text-slate-300 mx-auto mb-1" />
                <p className="font-semibold text-slate-600">
                  {searchQuery ? "No matching notes found" : "No quick notes yet"}
                </p>
                <p className="text-[10px] text-slate-400">
                  {searchQuery ? "Try a different search term" : "Your notes are private and follow you on every page"}
                </p>
              </div>
            ) : (
              filteredNotes.map(n => (
                <div
                  key={n.id}
                  className="border border-slate-200/90 border-l-4 border-l-amber-400 rounded-xl p-2.5 bg-white hover:bg-amber-50/20 transition-all shadow-2xs space-y-1 group"
                >
                  {editingId === n.id ? (
                    <div className="space-y-1.5">
                      <textarea
                        value={editingText}
                        onChange={e => setEditingText(e.target.value)}
                        rows={2}
                        autoFocus
                        className="w-full border border-amber-300 rounded-lg p-2 text-xs outline-none focus:ring-1 focus:ring-amber-500 resize-none bg-white text-slate-800"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="px-2.5 py-1 text-[11px] border border-slate-200 rounded-lg hover:bg-slate-50 font-medium text-slate-600"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => saveEdit(n.id)}
                          className="flex items-center gap-1 px-2.5 py-1 text-[11px] bg-amber-500 hover:bg-amber-600 text-white rounded-lg font-bold shadow-2xs"
                        >
                          <Check className="w-3 h-3" /> Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs text-slate-800 whitespace-pre-wrap leading-relaxed flex-1 break-words">
                          {n.text}
                        </p>
                        <div className="flex items-center gap-0.5 flex-shrink-0 opacity-80 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={() => copyNote(n)}
                            className="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md transition-colors cursor-pointer"
                            title="Copy to clipboard"
                          >
                            {copiedId === n.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => startEdit(n)}
                            className="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md transition-colors cursor-pointer"
                            title="Edit note"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(n.id)}
                            className="p-1 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors cursor-pointer"
                            title="Delete note"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      {n.created_date && (
                        <span className="text-[10px] text-slate-400 block">
                          {new Date(n.created_date).toLocaleDateString([], {
                            month: "short",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      )}
                    </>
                  )}
                </div>
              ))
            )}
          </div>

          {/* Footer note */}
          <div className="px-3 py-2 bg-slate-50 border-t border-slate-200/80 text-[10px] text-slate-400 text-center flex items-center justify-center gap-1">
            <Sparkles className="w-3 h-3 text-amber-500" />
            <span>Private to your account • Synced across all pages</span>
          </div>
        </div>
      )}
    </div>
  );
}
