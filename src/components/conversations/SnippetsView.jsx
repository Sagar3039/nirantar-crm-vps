import { Plus, FolderPlus, Search, Trash2, Copy, Edit, Folder as FolderIcon, X } from "lucide-react";
import { useState, useEffect, useMemo } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { renderTemplate } from "@/lib/templateRender";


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

const PAGE_SIZE = 20;

export default function SnippetsView({ accountId }) {
  const [snippets, setSnippets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [showModal, setShowModal] = useState(false);
  const [folderModal, setFolderModal] = useState(false);
  const [folders, setFolders] = useState([]);

  const [form, setForm] = useState({ name: "", body: "", folder: "", type: "text" });
  const [folderName, setFolderName] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({ name: "", body: "", folder: "", type: "text" });

  const load = async () => {
    setLoading(true);
    const res = await _getDocs("Snippet", { sub_account_id: accountId });
    setSnippets(res || []);
    setFolders(Array.from(new Set((res || []).map(s => s.folder).filter(Boolean))));
    setLoading(false);
  };

  useEffect(() => { load(); }, [accountId]);

  const filtered = useMemo(() => {
    return snippets.filter(s => {
      if (tab === "folders" && !s.folder) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const corpus = `${s.name || ""} ${s.body || ""} ${s.folder || ""}`.toLowerCase();
        if (!corpus.includes(q)) return false;
      }
      return true;
    });
  }, [snippets, tab, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const add = async () => {
    if (!form.name.trim() || !form.body.trim()) return toast.error("Name and message are required");
    const created = await _addDoc("Snippet", {
      name: form.name.trim(),
      body: form.body.trim(),
      folder: form.folder.trim() || "",
      type: form.type || "text",
      sub_account_id: accountId,
      created_date: new Date().toISOString(),
      updated_date: new Date().toISOString(),
    });
    setSnippets(p => [created, ...p]);
    setForm({ name: "", body: "", folder: "", type: "text" });
    setShowModal(false);
    toast.success("Snippet saved");
  };

  const remove = async (id) => {
    await _deleteDoc("Snippet", id);
    setSnippets(p => p.filter(s => s.id !== id));
    toast.success("Snippet deleted");
  };

  const openEdit = (s) => {
    setEditingId(s.id);
    setEditForm({ name: s.name, body: s.body, folder: s.folder || "", type: s.type || "text" });
  };

  const saveEdit = async () => {
    if (!editForm.name.trim() || !editForm.body.trim()) return toast.error("Name and message are required");
    await _updateDoc("Snippet", editingId, {
      ...editForm,
      folder: editForm.folder.trim() || "",
      updated_date: new Date().toISOString(),
    });
    setSnippets(p => p.map(s => s.id === editingId ? { ...s, ...editForm, updated_date: new Date().toISOString() } : s));
    setEditingId(null);
    toast.success("Snippet updated");
  };

  const addFolder = async () => {
    if (!folderName.trim()) return;
    // Folders are virtual groupings; create a placeholder snippet-less folder by tagging the first snippet is overkill.
    // We'll just track folders locally derived from snippets; here we add to local list.
    setFolders(p => Array.from(new Set([...p, folderName.trim()])));
    setFolderName("");
    setFolderModal(false);
    toast.success("Folder created");
  };

  return (
    <div className="flex-1 overflow-auto bg-slate-50">
      <div className="max-w-6xl mx-auto p-6 space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-foreground">Snippets</h1>
            <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
              Create snippets to quickly insert predefined content into messages for faster, consistent communication.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setFolderModal(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 border border-border bg-white rounded-lg text-sm font-medium text-primary hover:bg-muted transition-colors"
            >
              <FolderPlus className="w-3.5 h-3.5" /> New Folder
            </button>
            <button
              type="button"
              onClick={() => setShowModal(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-primary text-white rounded-lg text-sm font-semibold hover:bg-primary/90 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" /> New Snippet
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-border">
          {[
            { key: "all", label: "All Snippets" },
            { key: "folders", label: "Folders" },
          ].map(t => (
            <button
              key={t.key}
              type="button"
              onClick={() => { setTab(t.key); setPage(1); }}
              className={cn(
                "px-3 py-2 text-sm font-medium border-b-2 transition-colors",
                tab === t.key ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="flex items-center gap-2 border border-border rounded-lg px-3 py-2 bg-white w-72">
          <Search className="w-3.5 h-3.5 text-muted-foreground" />
          <input
            value={search}
            onChange={e => { setSearch(e.target.value); setPage(1); }}
            placeholder="Search"
            className="flex-1 text-sm outline-none bg-transparent"
          />
          {search && <button type="button" onClick={() => setSearch("")}><X className="w-3 h-3 text-muted-foreground" /></button>}
        </div>

        {/* Table */}
        <div className="border border-border rounded-xl bg-white overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-white text-xs font-bold text-muted-foreground border-b border-border">
              <tr>
                <th className="w-10 px-4 py-3 text-center">
                  <input type="checkbox" className="rounded text-primary h-3.5 w-3.5" />
                </th>
                <th className="text-left px-4 py-3">Name</th>
                <th className="text-left px-4 py-3">Body</th>
                <th className="text-left px-4 py-3">Folder</th>
                <th className="text-left px-4 py-3">Type</th>
                <th className="text-left px-4 py-3">Date Updated</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {loading ? (
                <tr><td colSpan={7} className="text-center py-10 text-xs text-muted-foreground">Loading...</td></tr>
              ) : paginated.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-16 text-center">
                    <p className="text-sm font-semibold text-foreground">No snippets yet</p>
                    <p className="text-xs text-muted-foreground mt-1">Create your first snippet to speed up messaging.</p>
                  </td>
                </tr>
              ) : paginated.map(s => (
                <tr key={s.id} className={cn("hover:bg-slate-50/60", editingId === s.id && "bg-blue-50/30")}>
                  <td className="px-4 py-3 text-center">
                    <input type="checkbox" className="rounded text-primary h-3.5 w-3.5" />
                  </td>
                  {editingId === s.id ? (
                    <>
                      <td className="px-2 py-2">
                        <input value={editForm.name} onChange={e => setEditForm(p => ({ ...p, name: e.target.value }))} className="w-full border border-primary rounded px-2 py-1 text-xs" />
                      </td>
                      <td className="px-2 py-2">
                        <textarea value={editForm.body} onChange={e => setEditForm(p => ({ ...p, body: e.target.value }))} rows={2} className="w-full border border-primary rounded px-2 py-1 text-xs resize-none" />
                      </td>
                      <td className="px-2 py-2">
                        <input value={editForm.folder} onChange={e => setEditForm(p => ({ ...p, folder: e.target.value }))} className="w-full border border-primary rounded px-2 py-1 text-xs" />
                      </td>
                      <td className="px-2 py-2">
                        <select value={editForm.type} onChange={e => setEditForm(p => ({ ...p, type: e.target.value }))} className="border border-primary rounded px-2 py-1 text-xs bg-white">
                          <option value="text">Text</option>
                          <option value="email">Email</option>
                        </select>
                      </td>
                      <td colSpan={2} className="px-2 py-2 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button type="button" onClick={saveEdit} className="p-1.5 text-emerald-600 hover:bg-emerald-50 rounded-lg" title="Save">
                            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                          </button>
                          <button type="button" onClick={() => setEditingId(null)} className="p-1.5 text-muted-foreground hover:text-foreground rounded-lg" title="Cancel">
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="px-4 py-3 font-medium text-foreground">{s.name}</td>
                      <td className="px-4 py-3 text-muted-foreground max-w-[280px] truncate">{s.body}</td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {s.folder ? <span className="flex items-center gap-1.5"><FolderIcon className="w-3.5 h-3.5 text-muted-foreground" />{s.folder}</span> : "—"}
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-xs bg-muted px-2 py-0.5 rounded capitalize">{s.type || "text"}</span>
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground">
                        {new Date(s.updated_date || s.created_date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button type="button" onClick={() => { navigator.clipboard.writeText(s.body); toast.success("Copied"); }} className="p-1.5 text-muted-foreground hover:text-primary rounded-lg" title="Copy">
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <button type="button" onClick={() => openEdit(s)} className="p-1.5 text-muted-foreground hover:text-blue-600 rounded-lg" title="Edit">
                            <Edit className="w-3.5 h-3.5" />
                          </button>
                          <button type="button" onClick={() => remove(s.id)} className="p-1.5 text-muted-foreground hover:text-red-600 rounded-lg" title="Delete">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>

          {/* Footer */}
          <div className="flex items-center justify-end gap-3 px-4 py-3 border-t border-border text-xs text-muted-foreground">
            <div className="flex items-center gap-1.5">
              <span>Rows per page:</span>
              <select className="border border-border rounded px-1.5 py-0.5 bg-white">
                <option>{PAGE_SIZE}</option>
              </select>
            </div>
            <span>{filtered.length === 0 ? "0" : `${(page - 1) * PAGE_SIZE + 1} - ${Math.min(page * PAGE_SIZE, filtered.length)}`} of {filtered.length}</span>
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} className="px-2 py-1 border border-border rounded disabled:opacity-40 hover:bg-muted">Previous</button>
              <span className="px-2 py-1 border border-primary/40 bg-primary/10 text-primary rounded font-bold">{page}</span>
              <button type="button" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="px-2 py-1 border border-border rounded disabled:opacity-40 hover:bg-muted">Next</button>
            </div>
          </div>
        </div>
      </div>

      {/* New Snippet Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="bg-white rounded-2xl w-[480px] shadow-2xl border border-border">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
              <h3 className="text-sm font-bold text-foreground">New Snippet</h3>
              <button type="button" onClick={() => setShowModal(false)}><X className="w-4 h-4 text-muted-foreground" /></button>
            </div>
            <div className="px-5 py-4 space-y-3">
              <div>
                <label className="text-xs font-semibold mb-1 block">Name</label>
                <input value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} placeholder="e.g. Follow up" className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary" />
              </div>
              <div>
                <label className="text-xs font-semibold mb-1 block">Message body</label>
                <textarea value={form.body} onChange={e => setForm(p => ({ ...p, body: e.target.value }))} rows={4} placeholder="Hi {{contact.first_name}}, ..." className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary resize-none" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold mb-1 block">Folder</label>
                  <input value={form.folder} onChange={e => setForm(p => ({ ...p, folder: e.target.value }))} placeholder="Optional" list="folder-list" className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary" />
                  <datalist id="folder-list">
                    {folders.map(f => <option key={f} value={f} />)}
                  </datalist>
                </div>
                <div>
                  <label className="text-xs font-semibold mb-1 block">Type</label>
                  <select value={form.type} onChange={e => setForm(p => ({ ...p, type: e.target.value }))} className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white">
                    <option value="text">Text</option>
                    <option value="email">Email</option>
                  </select>
                </div>
              </div>
            </div>
            <div className="px-5 py-3 border-t border-border flex items-center justify-end gap-2">
              <button type="button" onClick={() => setShowModal(false)} className="px-3.5 py-1.5 text-sm font-medium border border-border rounded-lg hover:bg-muted">Cancel</button>
              <button type="button" onClick={add} className="px-4 py-1.5 bg-primary text-white text-sm font-semibold rounded-lg hover:bg-primary/90">Save snippet</button>
            </div>
          </div>
        </div>
      )}

      {/* New Folder Modal */}
      {folderModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="bg-white rounded-2xl w-[360px] shadow-2xl border border-border">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
              <h3 className="text-sm font-bold text-foreground">New Folder</h3>
              <button type="button" onClick={() => setFolderModal(false)}><X className="w-4 h-4 text-muted-foreground" /></button>
            </div>
            <div className="px-5 py-4">
              <label className="text-xs font-semibold mb-1 block">Folder name</label>
              <input value={folderName} onChange={e => setFolderName(e.target.value)} autoFocus placeholder="e.g. Text Snippets from Mike" className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary" />
            </div>
            <div className="px-5 py-3 border-t border-border flex items-center justify-end gap-2">
              <button type="button" onClick={() => setFolderModal(false)} className="px-3.5 py-1.5 text-sm font-medium border border-border rounded-lg hover:bg-muted">Cancel</button>
              <button type="button" onClick={addFolder} className="px-4 py-1.5 bg-primary text-white text-sm font-semibold rounded-lg hover:bg-primary/90">Create</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}