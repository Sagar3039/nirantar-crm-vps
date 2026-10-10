import { useEffect, useState, useMemo } from "react";
import { useParams } from "react-router-dom";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { listScoped } from "@/lib/tenantScope";
import { db } from "@/lib/firebase";
import {
  Plus, Search, Copy, Trash2, ChevronDown,
  X, Check, Edit2, Folder as FolderIcon, Tag, Key, Type,
  FolderPlus
} from "lucide-react";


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

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

function toKey(name) {
  const slug = name.toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
  return `{{custom_values.${slug}}}`;
}

function formatDate(str) {
  if (!str) return "";
  const d = new Date(str);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" }) +
    " " + d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
}

export default function CustomValuesManager() {
  const { accountId } = useParams();

  const [values, setValues] = useState([]);
  const [folders, setFolders] = useState([]);
  const [loading, setLoading] = useState(true);

  const [viewMode, setViewMode] = useState("values"); // "values" | "folders"
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selected, setSelected] = useState([]);

  const [showValueModal, setShowValueModal] = useState(false);
  const [editingValue, setEditingValue] = useState(null);
  const [form, setForm] = useState({ name: "", value: "", folder: "" });

  const [showFolderModal, setShowFolderModal] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [editingFolder, setEditingFolder] = useState(null);

  const [copied, setCopied] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await _listDocs("CustomValue", );
        if (!cancelled) setValues((res || []).filter(v => !v.sub_account_id || v.sub_account_id === accountId));
      } catch (err) {
        console.error(err);
        toast.error("Failed to load custom values");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [accountId]);

  // Derive folders from values
  const folderList = useMemo(() => {
    const map = new Map();
    values.forEach(v => {
      if (!v.folder) return;
      if (!map.has(v.folder)) map.set(v.folder, { name: v.folder, count: 0, created: v.created_date });
      const entry = map.get(v.folder);
      entry.count++;
      if (v.created_date && (!entry.created || new Date(v.created_date) < new Date(entry.created))) entry.created = v.created_date;
    });
    return Array.from(map.values()).sort((a, b) => new Date(b.created) - new Date(a.created));
  }, [values]);

  const filteredValues = useMemo(() => {
    return values.filter(v => {
      if (search.trim()) {
        const q = search.toLowerCase();
        const hay = `${v.name || ""} ${v.value || ""} ${v.folder || ""} ${v.unique_key || toKey(v.name)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [values, search]);

  const filteredFolders = useMemo(() => {
    return folderList.filter(f => !search.trim() || f.name.toLowerCase().includes(search.toLowerCase()));
  }, [folderList, search]);

  const totalPages = Math.max(1, Math.ceil((viewMode === "values" ? filteredValues : filteredFolders).length / pageSize));
  const paginated = (viewMode === "values" ? filteredValues : filteredFolders).slice((page - 1) * pageSize, page * pageSize);

  useEffect(() => { setPage(1); setSelected([]); }, [viewMode, search, pageSize]);

  const toggleAll = () => {
    if (viewMode !== "values") return;
    if (selected.length === paginated.length) setSelected([]);
    else setSelected(paginated.map(v => v.id));
  };
  const toggleOne = (id) => setSelected(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id]);

  const copyKey = (key, id) => {
    navigator.clipboard.writeText(key);
    setCopied(id);
    setTimeout(() => setCopied(null), 1500);
  };

  // Value CRUD
  const openCreateValue = () => {
    setEditingValue(null);
    setForm({ name: "", value: "", folder: "" });
    setShowValueModal(true);
  };
  const openEditValue = (v) => {
    setEditingValue(v);
    setForm({ name: v.name || "", value: v.value || "", folder: v.folder || "" });
    setShowValueModal(true);
  };
  const saveValue = async () => {
    if (!form.name.trim()) { toast.error("Name is required"); return; }
    try {
      if (editingValue) {
        const updated = await _updateDoc("CustomValue", editingValue.id, { ...form });
        setValues(p => p.map(v => v.id === editingValue.id ? updated : v));
        toast.success("Custom value updated");
      } else {
        const created = await _addDoc("CustomValue", { ...form, sub_account_id: accountId });
        setValues(p => [created, ...p]);
        toast.success("Custom value added");
      }
      setShowValueModal(false);
      setEditingValue(null);
      setForm({ name: "", value: "", folder: "" });
    } catch (err) {
      console.error(err);
      toast.error("Failed to save custom value");
    }
  };
  const deleteValue = async (v) => {
    if (!window.confirm(`Delete "${v.name}"?`)) return;
    try {
      await _deleteDoc("CustomValue", v.id);
      setValues(p => p.filter(x => x.id !== v.id));
      toast.success("Custom value deleted");
    } catch (err) {
      toast.error("Failed to delete");
    }
  };

  // Folder CRUD (folders are virtual; creating a folder just pre-creates an empty grouping via a placeholder value is avoided — instead we store folder names by creating a value later. For empty folders, we keep them in local state.)
  const [emptyFolders, setEmptyFolders] = useState([]);
  const openCreateFolder = () => {
    setEditingFolder(null);
    setFolderName("");
    setShowFolderModal(true);
  };
  const saveFolder = () => {
    if (!folderName.trim()) { toast.error("Folder name is required"); return; }
    if (folderList.some(f => f.name === folderName.trim()) || emptyFolders.includes(folderName.trim())) {
      toast.error("Folder already exists");
      return;
    }
    setEmptyFolders(p => [...p, folderName.trim()]);
    toast.success("Folder created");
    setShowFolderModal(false);
    setFolderName("");
  };
  const deleteFolder = (name) => {
    const count = values.filter(v => v.folder === name).length;
    if (count > 0) { toast.error(`Cannot delete folder with ${count} value(s). Move or delete values first.`); return; }
    if (!window.confirm(`Delete folder "${name}"?`)) return;
    setEmptyFolders(p => p.filter(f => f !== name));
    toast.success("Folder deleted");
  };

  const allFolders = useMemo(() => {
    const names = new Set(folderList.map(f => f.name));
    emptyFolders.forEach(n => names.add(n));
    return Array.from(names);
  }, [folderList, emptyFolders]);

  const foldersForView = useMemo(() => {
    const list = [];
    allFolders.forEach(name => {
      const existing = folderList.find(f => f.name === name);
      list.push({
        name,
        count: existing ? existing.count : 0,
        created: existing ? existing.created : null
      });
    });
    return list.sort((a, b) => {
      if (!a.created) return 1;
      if (!b.created) return -1;
      return new Date(b.created) - new Date(a.created);
    }).filter(f => !search.trim() || f.name.toLowerCase().includes(search.toLowerCase()));
  }, [allFolders, folderList, search]);

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 gap-3 flex-shrink-0">
        <div>
          <h1 className="text-xl font-bold text-foreground tracking-tight">Custom values</h1>
          <p className="text-xs text-muted-foreground mt-0.5">Add, edit and delete your custom values.</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={openCreateFolder}
            className="flex items-center gap-1.5 px-3 py-1.5 border border-border rounded-lg text-xs font-medium text-foreground hover:bg-muted transition-colors"
          >
            <FolderPlus className="w-3.5 h-3.5" /> Add folder
          </button>
          <button
            type="button"
            onClick={openCreateValue}
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 transition-colors shadow-sm"
          >
            <Plus className="w-3.5 h-3.5" /> Add custom value
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-5 border-b border-border mb-3 flex-shrink-0">
        <button
          type="button"
          onClick={() => setViewMode("values")}
          className={cn(
            "px-1 py-2 text-sm font-semibold border-b-2 transition-colors -mb-px",
            viewMode === "values" ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
          )}
        >
          All values
        </button>
        <button
          type="button"
          onClick={() => setViewMode("folders")}
          className={cn(
            "px-1 py-2 text-sm font-semibold border-b-2 transition-colors -mb-px",
            viewMode === "folders" ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
          )}
        >
          Folders
        </button>
      </div>

      {/* White card */}
      <div className="flex-1 flex flex-col bg-white border border-border rounded-xl shadow-sm min-h-0 overflow-hidden">
        {/* Toolbar */}
        <div className="flex items-center justify-end px-4 py-3 border-b border-border flex-shrink-0">
          <div className="flex items-center gap-2 border border-border rounded-lg px-3 py-1.5 bg-white w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search values"
              className="text-xs outline-none bg-transparent flex-1 placeholder:text-muted-foreground"
            />
            {search && (
              <button type="button" onClick={() => setSearch("")} className="text-muted-foreground hover:text-foreground">
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {/* Table */}
        <div className="flex-1 overflow-auto min-h-0">
          {viewMode === "values" ? (
            <table className="w-full text-sm border-collapse">
              <thead className="bg-muted/30 border-b border-border sticky top-0 z-10">
                <tr>
                  <th className="w-10 px-4 py-2.5 text-center">
                    <input type="checkbox" checked={paginated.length > 0 && selected.length === paginated.length} onChange={toggleAll} className="rounded text-primary h-4 w-4" />
                  </th>
                  <th className="text-left px-3 py-2.5 text-xs font-bold text-muted-foreground whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><Tag className="w-3 h-3" /> Name</div>
                  </th>
                  <th className="text-left px-3 py-2.5 text-xs font-bold text-muted-foreground whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><FolderIcon className="w-3 h-3" /> Folder</div>
                  </th>
                  <th className="text-left px-3 py-2.5 text-xs font-bold text-muted-foreground whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><Key className="w-3 h-3" /> Key</div>
                  </th>
                  <th className="text-left px-3 py-2.5 text-xs font-bold text-muted-foreground whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><Type className="w-3 h-3" /> Value</div>
                  </th>
                  <th className="w-10 px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {loading ? (
                  <tr><td colSpan={6} className="text-center py-16">
                    <div className="flex flex-col items-center gap-2">
                      <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                      <p className="text-xs text-muted-foreground">Loading values...</p>
                    </div>
                  </td></tr>
                ) : paginated.length === 0 ? (
                  <tr><td colSpan={6} className="text-center py-16">
                    <div className="flex flex-col items-center gap-2 text-muted-foreground">
                      <Type className="w-8 h-8 opacity-30" />
                      <p className="text-sm font-medium text-foreground">No custom values yet</p>
                      <p className="text-xs">Click "Add custom value" to create one.</p>
                    </div>
                  </td></tr>
                ) : paginated.map(v => {
                  const key = v.unique_key || toKey(v.name);
                  return (
                    <tr key={v.id} className="hover:bg-blue-50/40 transition-colors group">
                      <td className="px-4 py-2.5 text-center">
                        <input type="checkbox" checked={selected.includes(v.id)} onChange={() => toggleOne(v.id)} className="rounded text-primary h-4 w-4" />
                      </td>
                      <td className="px-3 py-2.5 text-sm font-semibold text-foreground">{v.name}</td>
                      <td className="px-3 py-2.5">
                        {v.folder ? (
                          <span className="inline-flex items-center gap-1 text-xs bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-full font-medium">
                            <FolderIcon className="w-3 h-3" /> {v.folder}
                          </span>
                        ) : <span className="text-muted-foreground/40 text-xs">—</span>}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <code className="text-xs text-muted-foreground truncate max-w-[220px]">{key}</code>
                          <button type="button" onClick={() => copyKey(key, v.id)} className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-primary" title="Copy key">
                            {copied === v.id ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                          </button>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-sm text-foreground">{v.value || <span className="text-muted-foreground/40 text-xs">—</span>}</td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button type="button" onClick={() => openEditValue(v)} className="p-1.5 rounded text-muted-foreground hover:text-primary hover:bg-muted" title="Edit">
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button type="button" onClick={() => deleteValue(v)} className="p-1.5 rounded text-muted-foreground hover:text-red-600 hover:bg-red-50" title="Delete">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-sm border-collapse">
              <thead className="bg-muted/30 border-b border-border sticky top-0 z-10">
                <tr>
                  <th className="w-10 px-4 py-2.5 text-center">
                    <input type="checkbox" checked={false} readOnly className="rounded text-primary h-4 w-4" />
                  </th>
                  <th className="text-left px-3 py-2.5 text-xs font-bold text-muted-foreground whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><FolderIcon className="w-3 h-3" /> Name</div>
                  </th>
                  <th className="text-left px-3 py-2.5 text-xs font-bold text-muted-foreground whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><Type className="w-3 h-3" /> Custom values</div>
                  </th>
                  <th className="text-left px-3 py-2.5 text-xs font-bold text-muted-foreground whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><Edit2 className="w-3 h-3" /> Created on</div>
                  </th>
                  <th className="w-10 px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {loading ? (
                  <tr><td colSpan={5} className="text-center py-16 text-xs text-muted-foreground">Loading folders...</td></tr>
                ) : foldersForView.length === 0 ? (
                  <tr><td colSpan={5} className="text-center py-20">
                    <div className="flex flex-col items-center gap-3 text-muted-foreground">
                      <div className="w-14 h-14 rounded-full bg-muted flex items-center justify-center">
                        <FolderIcon className="w-7 h-7 text-muted-foreground/50" />
                      </div>
                      <div>
                        <p className="text-sm font-semibold text-foreground">No custom value folders to show yet</p>
                        <p className="text-xs mt-0.5">No custom value folders to show yet</p>
                      </div>
                      <button type="button" onClick={openCreateFolder} className="mt-1 inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90">
                        <FolderPlus className="w-3.5 h-3.5" /> Add folder
                      </button>
                    </div>
                  </td></tr>
                ) : foldersForView.map(f => (
                  <tr key={f.name} className="hover:bg-blue-50/40 transition-colors">
                    <td className="px-4 py-2.5 text-center">
                      <input type="checkbox" className="rounded text-primary h-4 w-4" />
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-blue-50 text-blue-600">
                          <FolderIcon className="w-3.5 h-3.5" />
                        </span>
                        <span className="text-sm font-semibold text-foreground">{f.name}</span>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-sm text-foreground font-medium">{f.count}</td>
                    <td className="px-3 py-2.5 text-xs text-muted-foreground whitespace-nowrap">{formatDate(f.created)}</td>
                    <td className="px-4 py-2.5 text-right">
                      <button type="button" onClick={() => deleteFolder(f.name)} className="p-1.5 rounded text-muted-foreground hover:text-red-600 hover:bg-red-50" title="Delete folder">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between px-4 py-2.5 border-t border-border text-xs gap-2 flex-shrink-0">
          <span className="text-muted-foreground font-medium">
            {paginated.length === 0 ? "0" : `${(page - 1) * pageSize + 1} - ${Math.min(page * pageSize, viewMode === "values" ? filteredValues.length : filteredFolders.length)}`} of {viewMode === "values" ? filteredValues.length : filteredFolders.length}
          </span>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground">Rows per page</span>
              <div className="relative">
                <select
                  value={pageSize}
                  onChange={e => setPageSize(Number(e.target.value))}
                  className="appearance-none border border-border rounded-lg pl-2.5 pr-7 py-1 text-xs bg-white outline-none font-medium"
                >
                  {PAGE_SIZE_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
                <ChevronDown className="w-3 h-3 text-muted-foreground absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>
            <button type="button" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} className="px-2.5 py-1 border border-border rounded-lg hover:bg-muted disabled:opacity-40 font-medium">Previous</button>
            <span className={cn("w-7 h-7 flex items-center justify-center rounded text-xs font-medium border", "bg-primary text-white border-primary")}>{page}</span>
            <button type="button" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="px-2.5 py-1 border border-border rounded-lg hover:bg-muted disabled:opacity-40 font-medium">Next</button>
          </div>
        </div>
      </div>

      {/* Value Modal */}
      {showValueModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-sm shadow-2xl border border-border animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
              <h2 className="text-sm font-bold text-foreground">{editingValue ? "Edit custom value" : "Add custom value"}</h2>
              <button type="button" onClick={() => { setShowValueModal(false); setEditingValue(null); }} className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="px-5 py-4 space-y-3.5">
              <div>
                <label className="text-xs font-semibold mb-1 block text-foreground">Name <span className="text-red-500">*</span></label>
                <input
                  placeholder="e.g. Support email"
                  value={form.name}
                  onChange={e => setForm(p => ({ ...p, name: e.target.value }))}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
              <div>
                <label className="text-xs font-semibold mb-1 block text-foreground">Value</label>
                <input
                  placeholder="e.g. support@company.com"
                  value={form.value}
                  onChange={e => setForm(p => ({ ...p, value: e.target.value }))}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
              <div>
                <label className="text-xs font-semibold mb-1 block text-foreground">Folder</label>
                <select
                  value={form.folder}
                  onChange={e => setForm(p => ({ ...p, folder: e.target.value }))}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white"
                >
                  <option value="">No folder</option>
                  {allFolders.map(f => <option key={f} value={f}>{f}</option>)}
                </select>
              </div>
              <div className="bg-muted/40 rounded-lg px-3 py-2 text-xs text-muted-foreground">
                <span className="font-semibold">Key:</span> <code className="text-foreground">{form.name ? toKey(form.name) : "—"}</code>
              </div>
            </div>
            <div className="px-5 py-3 border-t border-border flex items-center justify-end gap-2">
              <button type="button" onClick={() => { setShowValueModal(false); setEditingValue(null); }} className="px-3.5 py-1.5 text-xs font-medium border border-border rounded-lg hover:bg-muted">Cancel</button>
              <button type="button" onClick={saveValue} className="px-4 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90">{editingValue ? "Save changes" : "Add value"}</button>
            </div>
          </div>
        </div>
      )}

      {/* Folder Modal */}
      {showFolderModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-sm shadow-2xl border border-border animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
              <h2 className="text-sm font-bold text-foreground">{editingFolder ? "Edit folder" : "Add folder"}</h2>
              <button type="button" onClick={() => { setShowFolderModal(false); setEditingFolder(null); }} className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="px-5 py-4 space-y-3.5">
              <div>
                <label className="text-xs font-semibold mb-1 block text-foreground">Folder name <span className="text-red-500">*</span></label>
                <input
                  placeholder="e.g. Company info"
                  value={folderName}
                  onChange={e => setFolderName(e.target.value)}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
            </div>
            <div className="px-5 py-3 border-t border-border flex items-center justify-end gap-2">
              <button type="button" onClick={() => { setShowFolderModal(false); setEditingFolder(null); }} className="px-3.5 py-1.5 text-xs font-medium border border-border rounded-lg hover:bg-muted">Cancel</button>
              <button type="button" onClick={saveFolder} className="px-4 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90">{editingFolder ? "Save changes" : "Create folder"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}