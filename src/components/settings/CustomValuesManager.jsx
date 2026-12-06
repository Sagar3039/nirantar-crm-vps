/**
 * Settings > Custom Values. No duplicates (src/lib/customFieldNames.js): the name is checked against the loaded list
 * while it is typed, and again by the server when it is saved (src/lib/customSchema.js), which is also the only way to
 * create or rename a value. Values that were duplicates before can still be edited and deleted.
 */
import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { useParams } from "react-router-dom";
import { cn } from "@/lib/utils";
import { PageHeader, PageTabs } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { saveCustomValue, isDuplicateError, isGoneError, listValueRecords, deleteValueRecord } from "@/lib/customSchema";
import { cleanName, customValueKey, findFolderNameDuplicate,findValueDuplicate, sameName, valueKeyOf } from "@/lib/customFieldNames";
import { userErrorMessage } from "@/lib/errorMessage";
import UniqueNameField from "@/components/settings/UniqueNameField";
import useRefusedName from "@/components/settings/useRefusedName";
import {
  Plus, Search, Copy, Trash2, ChevronDown,
  X, Check, Edit2, Folder as FolderIcon, Tag, Key, Type,
  FolderPlus
} from "lucide-react";
import { confirmAction } from "@/components/app/confirm";

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

const EMPTY_FORM = { name: "", value: "", folder: "" };

/** The merge tag a stored value answers to ("" for older values whose name makes no key). */
const keyOf = (v) => v.unique_key || (valueKeyOf(v) ? `{{custom_values.${valueKeyOf(v)}}}` : "");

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
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef(null);
  const refused = useRefusedName();

  const [showFolderModal, setShowFolderModal] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [editingFolder, setEditingFolder] = useState(null);
  const folderNameRef = useRef(null);
  const refusedFolder = useRefusedName();

  const [copied, setCopied] = useState(null);

  const loadValues = useCallback(
    async () => ((await listValueRecords(accountId)) || []).filter(v => !v.sub_account_id || v.sub_account_id === accountId),
    [accountId]
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const list = await loadValues();
        if (!cancelled) setValues(list);
      } catch (err) {
        console.error(err);
        toast.error("Failed to load custom values");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [loadValues]);

  /** Re-reads the list (a teammate or another tab may have added a value). A failed read keeps what is shown. */
  const refresh = useCallback(async () => {
    try {
      const list = await loadValues();
      if (list.length) setValues(list);
    } catch (err) {
      console.warn("Custom values could not be refreshed:", err?.code || err);
    }
  }, [loadValues]);

  // The error under the name while it is typed: a duplicate in the list, or the one the server refused.
  const clash = useMemo(
    () => (showValueModal ? findValueDuplicate({ values, id: editingValue?.id || null, name: form.name, previous: editingValue }) : null),
    [showValueModal, values, editingValue, form.name]
  );
  const nameError = clash?.message || refused.messageFor(form.name);
  const formKey = editingValue && sameName(editingValue.name, form.name) && keyOf(editingValue)
    ? keyOf(editingValue)
    : form.name.trim() ? customValueKey(form.name) : "—";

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
        const hay = `${v.name || ""} ${v.value || ""} ${v.folder || ""} ${keyOf(v)}`.toLowerCase();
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
    setForm(EMPTY_FORM);
    refused.clear();
    setShowValueModal(true);
    refresh();
  };
  const openEditValue = (v) => {
    setEditingValue(v);
    setForm({ name: v.name || "", value: v.value || "", folder: v.folder || "" });
    refused.clear();
    setShowValueModal(true);
    refresh();
  };
  const closeValueModal = () => {
    setShowValueModal(false);
    setEditingValue(null);
    setForm(EMPTY_FORM);
    refused.clear();
  };
  const saveValue = async () => {
    if (saving) return;
    if (!form.name.trim()) {
      refused.refuse("Name is required.", form.name);
      nameRef.current?.focus();
      return;
    }
    if (nameError) { nameRef.current?.focus(); return; }
    setSaving(true);
    try {
      const record = await saveCustomValue({ accountId, id: editingValue?.id || null, data: form });
      if (editingValue) {
        setValues(p => p.map(v => v.id === record.id ? { ...v, ...record } : v));
        toast.success("Custom value updated");
      } else {
        setValues(p => [record, ...p.filter(v => v.id !== record.id)]);
        toast.success("Custom value added");
      }
      closeValueModal();
    } catch (err) {
      if (isDuplicateError(err)) {
        refused.refuse(err.message, form.name);
        nameRef.current?.focus();
        refresh();
      } else {
        console.error(err);
        toast.error(userErrorMessage(err, "Failed to save custom value"));
        if (isGoneError(err)) refresh();
      }
    } finally {
      setSaving(false);
    }
  };
  const deleteValue = async (v) => {
    if (!(await confirmAction({ title: `Delete "${v.name}"?`, description: "The custom value is deleted. Anything that uses it will show it blank.", confirmText: "Delete Value" }))) return;
    try {
      await deleteValueRecord(accountId, v.id);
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
    refusedFolder.clear();
    setShowFolderModal(true);
    refresh();
  };
  const saveFolder = () => {
    if (!folderName.trim()) {
      refusedFolder.refuse("Folder name is required.", folderName);
      folderNameRef.current?.focus();
      return;
    }
    if (folderError) { folderNameRef.current?.focus(); return; }
    setEmptyFolders(p => [...p, cleanName(folderName)]);
    toast.success("Folder created");
    setShowFolderModal(false);
    setFolderName("");
  };
  const deleteFolder = async (name) => {
    const count = values.filter(v => v.folder === name).length;
    if (count > 0) { toast.error(`Cannot delete folder with ${count} value(s). Move or delete values first.`); return; }
    if (!(await confirmAction({ title: `Delete folder "${name}"?`, description: "The empty folder is removed.", confirmText: "Delete Folder" }))) return;
    setEmptyFolders(p => p.filter(f => f !== name));
    toast.success("Folder deleted");
  };

  const allFolders = useMemo(() => {
    const names = new Set(folderList.map(f => f.name));
    emptyFolders.forEach(n => names.add(n));
    return Array.from(names);
  }, [folderList, emptyFolders]);
  const folderError = (showFolderModal && findFolderNameDuplicate(allFolders, folderName)?.message) || refusedFolder.messageFor(folderName);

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
      <PageHeader
        className="pb-6"
        title="Custom Values"
        description="Reusable values such as your address or booking link. Insert them anywhere with their key."
        actions={
          <>
            <Button type="button" variant="outline" size="sm" onClick={openCreateFolder}>
              <FolderPlus aria-hidden="true" className="w-4 h-4" /> Add Folder
            </Button>
            <Button type="button" size="sm" onClick={openCreateValue}>
              <Plus aria-hidden="true" className="w-4 h-4" /> Add Custom Value
            </Button>
          </>
        }
      >
        <PageTabs
          value={viewMode}
          onChange={setViewMode}
          items={[{ key: "values", label: "All Values" }, { key: "folders", label: "Folders" }]}
        />
      </PageHeader>

      {/* White card */}
      <div className="flex-1 flex flex-col panel min-h-0 overflow-hidden">
        {/* Toolbar */}
        <div className="flex items-center justify-end px-4 py-3 border-b border-line flex-shrink-0">
          <div className="flex items-center gap-2 h-8 border border-line rounded-lg px-3 bg-surface-1 w-full sm:w-64 transition-colors hover:border-line-2 focus-within:ring-2 focus-within:ring-primary/60">
            <Search aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 flex-shrink-0" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search values"
              type="search" aria-label="Search" className="text-[13px] text-ink outline-none bg-transparent flex-1 placeholder:text-ink-4"
            />
            {search && (
              <button aria-label="Clear search" type="button" onClick={() => setSearch("")} className="text-ink-3 hover:text-ink">
                <X aria-hidden="true" className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {/* Table */}
        <div className="flex-1 overflow-auto min-h-0">
          {viewMode === "values" ? (
            <table className="w-full text-[13px] border-collapse">
              <thead className="bg-surface-1 border-b border-line sticky top-0 z-10">
                <tr>
                  <th className="w-10 px-4 py-2.5 text-center">
                    <input type="checkbox" checked={paginated.length > 0 && selected.length === paginated.length} onChange={toggleAll} className="rounded accent-primary h-4 w-4" />
                  </th>
                  <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><Tag aria-hidden="true" className="w-3 h-3" /> Name</div>
                  </th>
                  <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><FolderIcon aria-hidden="true" className="w-3 h-3" /> Folder</div>
                  </th>
                  <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><Key aria-hidden="true" className="w-3 h-3" /> Key</div>
                  </th>
                  <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><Type aria-hidden="true" className="w-3 h-3" /> Value</div>
                  </th>
                  <th className="w-10 px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {loading ? (
                  <tr><td colSpan={6} className="text-center py-16">
                    <div className="flex flex-col items-center gap-2">
                      <div aria-hidden="true" className="w-5 h-5 border-2 border-ink-4 border-t-transparent rounded-full animate-spin" />
                      <p className="text-xs text-ink-3">Loading values…</p>
                    </div>
                  </td></tr>
                ) : paginated.length === 0 ? (
                  <tr><td colSpan={6} className="text-center py-16">
                    <div className="flex flex-col items-center gap-2 text-ink-3">
                      <div className="mb-1 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2"><Type aria-hidden="true" className="w-[18px] h-[18px] text-ink-3" /></div>
                      <p className="text-[14px] font-semibold text-ink">No custom values yet</p>
                      <p className="text-[13px] text-ink-3">Add a custom value to reuse the same text across messages, pages and workflows.</p>
                    </div>
                  </td></tr>
                ) : paginated.map(v => {
                  const key = keyOf(v);
                  return (
                    <tr key={v.id} className="hover:bg-surface-2 transition-colors group">
                      <td className="px-4 py-2.5 text-center">
                        <input type="checkbox" checked={selected.includes(v.id)} onChange={() => toggleOne(v.id)} className="rounded accent-primary h-4 w-4" />
                      </td>
                      <td className="px-3 py-2.5 text-[13px] font-medium text-ink">{v.name}</td>
                      <td className="px-3 py-2.5">
                        {v.folder ? (
                          <span className="inline-flex items-center gap-1 text-[11.5px] bg-surface-3 text-ink-2 border border-line-2 px-2 py-0.5 rounded-full font-medium">
                            <FolderIcon aria-hidden="true" className="w-3 h-3" /> {v.folder}
                          </span>
                        ) : <span className="text-ink-4 text-xs">—</span>}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <code className="text-xs text-ink-3 truncate max-w-[220px]">{key || "—"}</code>
                          <button type="button" onClick={() => copyKey(key, v.id)} disabled={!key} className="p-1 rounded hover:bg-surface-3 text-ink-3 hover:text-ink disabled:opacity-30" title="Copy key">
                            {copied === v.id ? <Check aria-hidden="true" className="w-3 h-3 text-emerald-400" /> : <Copy aria-hidden="true" className="w-3 h-3" />}
                          </button>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-sm text-ink">{v.value || <span className="text-ink-4 text-xs">—</span>}</td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button aria-label="Edit" type="button" onClick={() => openEditValue(v)} className="p-1.5 rounded text-ink-3 hover:text-primary hover:bg-surface-3" title="Edit">
                            <Edit2 aria-hidden="true" className="w-3.5 h-3.5" />
                          </button>
                          <button aria-label="Delete" type="button" onClick={() => deleteValue(v)} className="p-1.5 rounded text-ink-3 hover:text-red-400 hover:bg-red-500/10" title="Delete">
                            <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-[13px] border-collapse">
              <thead className="bg-surface-1 border-b border-line sticky top-0 z-10">
                <tr>
                  <th className="w-10 px-4 py-2.5 text-center">
                    <input type="checkbox" checked={false} readOnly className="rounded accent-primary h-4 w-4" />
                  </th>
                  <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><FolderIcon aria-hidden="true" className="w-3 h-3" /> Name</div>
                  </th>
                  <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><Type aria-hidden="true" className="w-3 h-3" /> Custom values</div>
                  </th>
                  <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><Edit2 aria-hidden="true" className="w-3 h-3" /> Created on</div>
                  </th>
                  <th className="w-10 px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {loading ? (
                  <tr><td colSpan={5} className="text-center py-16 text-xs text-ink-3">Loading folders…</td></tr>
                ) : foldersForView.length === 0 ? (
                  <tr><td colSpan={5} className="text-center py-20">
                    <div className="flex flex-col items-center gap-3 text-ink-3">
                      <div className="w-14 h-14 rounded-full bg-surface-3 flex items-center justify-center">
                        <FolderIcon aria-hidden="true" className="w-7 h-7 text-ink-4" />
                      </div>
                      <div>
                        <p className="text-[13px] font-medium text-ink">No custom value folders to show yet</p>
                        <p className="text-xs mt-0.5">No custom value folders to show yet</p>
                      </div>
                      <button type="button" onClick={openCreateFolder} className="mt-1 inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90">
                        <FolderPlus aria-hidden="true" className="w-3.5 h-3.5" /> Add folder
                      </button>
                    </div>
                  </td></tr>
                ) : foldersForView.map(f => (
                  <tr key={f.name} className="hover:bg-blue-500/5 transition-colors">
                    <td className="px-4 py-2.5 text-center">
                      <input type="checkbox" className="rounded accent-primary h-4 w-4" />
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-blue-500/10 text-blue-400">
                          <FolderIcon aria-hidden="true" className="w-3.5 h-3.5" />
                        </span>
                        <span className="text-[13px] font-medium text-ink">{f.name}</span>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-sm text-ink font-medium">{f.count}</td>
                    <td className="px-3 py-2.5 text-xs text-ink-3 whitespace-nowrap">{formatDate(f.created)}</td>
                    <td className="px-4 py-2.5 text-right">
                      <button aria-label="Delete folder" type="button" onClick={() => deleteFolder(f.name)} className="p-1.5 rounded text-ink-3 hover:text-red-400 hover:bg-red-500/10" title="Delete folder">
                        <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between px-4 py-2.5 border-t border-line text-xs gap-2 flex-shrink-0">
          <span className="text-ink-3 font-medium">
            {paginated.length === 0 ? "0" : `${(page - 1) * pageSize + 1} - ${Math.min(page * pageSize, viewMode === "values" ? filteredValues.length : filteredFolders.length)}`} of {viewMode === "values" ? filteredValues.length : filteredFolders.length}
          </span>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5">
              <label htmlFor="custom-values-page-size" className="text-ink-3">Rows per page</label>
              <div className="relative">
                <select
                  id="custom-values-page-size"
                  value={pageSize}
                  onChange={e => setPageSize(Number(e.target.value))}
                  className="appearance-none border border-line rounded-lg pl-2.5 pr-7 py-1 text-xs bg-surface-1 outline-none font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  {PAGE_SIZE_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
                <ChevronDown aria-hidden="true" className="w-3 h-3 text-ink-3 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>
            <button type="button" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} className="px-2.5 py-1 border border-line rounded-lg hover:bg-surface-3 disabled:opacity-40 font-medium">Previous</button>
            <span className={cn("w-7 h-7 flex items-center justify-center rounded text-xs font-medium border", "bg-primary text-white border-primary")}>{page}</span>
            <button type="button" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="px-2.5 py-1 border border-line rounded-lg hover:bg-surface-3 disabled:opacity-40 font-medium">Next</button>
          </div>
        </div>
      </div>

      {/* Value Modal */}
      {showValueModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-surface-1 rounded-xl w-full max-w-sm shadow-lg border border-line animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-line">
              <h2 className="text-[13.5px] font-semibold text-ink">{editingValue ? "Edit custom value" : "Add custom value"}</h2>
              <button aria-label="Close" type="button" onClick={closeValueModal} className="p-1 rounded-md text-ink-3 hover:text-ink hover:bg-surface-3">
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <div className="px-5 py-4 space-y-3.5">
              <UniqueNameField
                ref={nameRef}
                label="Name"
                placeholder="e.g. Support email"
                value={form.name}
                onChange={v => setForm(p => ({ ...p, name: v }))}
                error={nameError}
              />
              <div>
                <label className="text-xs font-semibold mb-1 block text-ink">Value</label>
                <input
                  placeholder="e.g. support@company.com"
                  value={form.value}
                  onChange={e => setForm(p => ({ ...p, value: e.target.value }))}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary"
                />
              </div>
              <div>
                <label className="text-xs font-semibold mb-1 block text-ink">Folder</label>
                <select
                  value={form.folder}
                  onChange={e => setForm(p => ({ ...p, folder: e.target.value }))}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1"
                >
                  <option value="">No folder</option>
                  {allFolders.map(f => <option key={f} value={f}>{f}</option>)}
                </select>
              </div>
              <div className="bg-surface-2 rounded-lg px-3 py-2 text-xs text-ink-3">
                <span className="font-semibold">Key:</span> <code className="text-ink">{formKey}</code>
              </div>
            </div>
            <div className="px-5 py-3 border-t border-line flex items-center justify-end gap-2">
              <button type="button" onClick={closeValueModal} className="px-3.5 py-1.5 text-xs font-medium border border-line rounded-lg hover:bg-surface-3">Cancel</button>
              <button type="button" onClick={saveValue} disabled={saving || Boolean(nameError)} className="px-4 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed">{saving ? "Saving…" : editingValue ? "Save changes" : "Add value"}</button>
            </div>
          </div>
        </div>
      )}

      {/* Folder Modal */}
      {showFolderModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-surface-1 rounded-xl w-full max-w-sm shadow-lg border border-line animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-line">
              <h2 className="text-[13.5px] font-semibold text-ink">{editingFolder ? "Edit folder" : "Add folder"}</h2>
              <button aria-label="Close" type="button" onClick={() => { setShowFolderModal(false); setEditingFolder(null); }} className="p-1 rounded-md text-ink-3 hover:text-ink hover:bg-surface-3">
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <div className="px-5 py-4 space-y-3.5">
              <UniqueNameField
                ref={folderNameRef}
                label="Folder name"
                placeholder="e.g. Company info"
                value={folderName}
                onChange={setFolderName}
                error={folderError}
              />
            </div>
            <div className="px-5 py-3 border-t border-line flex items-center justify-end gap-2">
              <button type="button" onClick={() => { setShowFolderModal(false); setEditingFolder(null); }} className="px-3.5 py-1.5 text-xs font-medium border border-line rounded-lg hover:bg-surface-3">Cancel</button>
              <button type="button" onClick={saveFolder} disabled={Boolean(folderError)} className="px-4 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed">{editingFolder ? "Save changes" : "Create folder"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}