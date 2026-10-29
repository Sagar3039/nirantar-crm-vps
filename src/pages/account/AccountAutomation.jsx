import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { addDoc, collection, deleteDoc, doc, getDocs, limit, orderBy, query, updateDoc, where } from "firebase/firestore";
import { ChevronDown, ChevronRight, ChevronUp, Clock, Copy, Filter, Folder, FolderInput, FolderPlus, List, Loader2, MoreVertical, Plus, RotateCcw, Search, Trash2, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { auth, db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { canPerform } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { NativeSelect, StatusPill, TextInput, formatDateTime } from "@/components/automation/ui";
import { useWorkflowLookups } from "@/components/automation/useWorkflowLookups";
import { WORKFLOW_TEMPLATES } from "@/components/automation/workflowTemplates";
import {
  TRIGGER_BY_TYPE, TRIGGER_CATALOG, defaultSettings, activeEnrolled, cloneStep, emptyWorkflow, isPublished, statusLabel, totalEnrolled, triggerTypesOf,
  upgradeLegacyWorkflow, validateWorkflow, newId, newWebhookSecret,
} from "@/components/automation/workflowModel";

const PAGE_SIZES = [10, 20, 50];
const th = "px-4 py-3 text-left text-xs font-semibold text-slate-500";

export default function AccountAutomation() {
  const { accountId } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const lookups = useWorkflowLookups(accountId);
  const canCreate = canPerform(user, "automation", "create");
  const canEdit = canPerform(user, "automation", "edit");
  const canDelete = canPerform(user, "automation", "delete");

  const section = params.get("view") === "overview" ? "overview" : "workflows";
  const [workflows, setWorkflows] = useState([]);
  const [folders, setFolders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const [listTab, setListTab] = useState("all"); // all | review | deleted
  const [folderId, setFolderId] = useState(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sort, setSort] = useState({ key: "updated_at", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [adv, setAdv] = useState({ trigger: "", from: "", to: "" });
  const [flat, setFlat] = useState(false); // list every workflow, ignoring folders

  const [createMenu, setCreateMenu] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [folderDialog, setFolderDialog] = useState(null); // { mode: "create" } | { mode: "rename", folder }
  const [moveDialog, setMoveDialog] = useState(null); // array of workflow ids
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!accountId) return;
    try {
      const [wSnap, fSnap] = await Promise.all([
        getDocs(query(collection(db, "Automation"), where("sub_account_id", "==", accountId))),
        getDocs(query(collection(db, "Folder"), where("sub_account_id", "==", accountId))),
      ]);
      setWorkflows(wSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
      setFolders(fSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((f) => f.folder_type === "workflow"));
      setLoadError(false);
    } catch (err) {
      console.error("Failed to load workflows:", err);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => { setLoading(true); load(); }, [load]);
  // counts and statuses are updated by the backend as contacts move through
  useEffect(() => { const t = setInterval(load, 30000); return () => clearInterval(t); }, [load]);
  useEffect(() => { setPage(1); setSelectedIds(new Set()); }, [listTab, folderId, search, statusFilter, pageSize, section, adv, flat]);

  const checkCtx = useMemo(() => ({
    emailTemplateIds: new Set(lookups.emailTemplates.map((t) => t.id)),
    smsTemplateIds: new Set(lookups.smsTemplates.map((t) => t.id)),
    pipelines: lookups.pipelines,
    triggerLinkIds: new Set(lookups.triggerLinks.map((l) => l.id)),
    workflowIds: new Set(lookups.workflows.map((w) => w.id)),
    staffEmails: lookups.staff.length ? new Set(lookups.staff.map((m) => m.email)) : undefined,
  }), [lookups]);

  const withIssues = useMemo(() => {
    if (lookups.loading) return new Set();
    return new Set(workflows.filter((w) => !w.deleted_at && isPublished(w) && validateWorkflow(upgradeLegacyWorkflow(w), checkCtx).length).map((w) => w.id));
  }, [workflows, lookups.loading, checkCtx]);

  const live = useMemo(() => workflows.filter((w) => !w.deleted_at), [workflows]);
  const advActive = Boolean(adv.trigger || adv.from || adv.to);
  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    let list = listTab === "deleted" ? workflows.filter((w) => w.deleted_at) : listTab === "review" ? live.filter((w) => withIssues.has(w.id)) : live;
    if (listTab === "all" && !needle && !flat && !advActive) list = list.filter((w) => (w.folder_id || null) === folderId);
    if (adv.trigger) list = list.filter((w) => (Array.isArray(w.triggers) && w.triggers.length ? w.triggers : w.trigger ? [w.trigger] : []).some((t) => t.type === adv.trigger));
    if (adv.from) list = list.filter((w) => String(w.created_at || "").slice(0, 10) >= adv.from);
    if (adv.to) list = list.filter((w) => String(w.created_at || "").slice(0, 10) <= adv.to);
    if (needle) list = list.filter((w) => (w.name || "").toLowerCase().includes(needle));
    if (statusFilter !== "all") list = list.filter((w) => (statusFilter === "published" ? isPublished(w) : !isPublished(w)));
    const val = (w) => (sort.key === "name" ? String(w.name || "").toLowerCase() : sort.key === "enrolled_total" ? totalEnrolled(w) : sort.key === "enrolled_active" ? activeEnrolled(w) : sort.key === "status" ? (isPublished(w) ? 1 : 0) : String(w[sort.key] || ""));
    return [...list].sort((a, b) => (val(a) < val(b) ? -1 : val(a) > val(b) ? 1 : 0) * (sort.dir === "asc" ? 1 : -1));
  }, [workflows, live, listTab, folderId, search, statusFilter, sort, withIssues, adv, advActive, flat]);

  const subFolders = listTab === "all" && !search.trim() && !folderId && !flat && !advActive ? folders : [];
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const pageRows = rows.slice((page - 1) * pageSize, page * pageSize);
  const currentFolder = folders.find((f) => f.id === folderId);

  // ---- actions --------------------------------------------------------------
  const guard = (fn) => async (...args) => {
    setBusy(true);
    try { await fn(...args); } catch (err) { console.error(err); toast.error(err?.code === "permission-denied" ? "You don't have permission to do that." : "Something went wrong. Please try again."); } finally { setBusy(false); }
  };

  const createWorkflow = guard(async (template) => {
    const base = emptyWorkflow({ name: template?.name || `New Workflow : ${Date.now()}`, subAccountId: accountId, ownerUid: auth.currentUser?.uid, folderId });
    const body = template ? template.build() : {};
    const full = { ...base, ...body, ...(template?.settings ? { settings: { ...defaultSettings(), ...template.settings } } : {}), description: template?.desc || "" };
    full.trigger_types = triggerTypesOf(full);
    const ref = await addDoc(collection(db, "Automation"), full);
    navigate(`/account/${accountId}/automation/${ref.id}`);
  });

  const setStatus = guard(async (w, status) => {
    if (status === "active") {
      const issues = validateWorkflow(upgradeLegacyWorkflow(w), checkCtx);
      if (issues.length) { toast.error(`Can't publish "${w.name}"`, { description: issues[0].message }); return; }
      if (!Array.isArray(w.steps)) {
        // legacy workflow: publish in the new shape so the builder and engine agree
        const up = upgradeLegacyWorkflow(w);
        await updateDoc(doc(db, "Automation", w.id), { triggers: up.triggers, steps: up.steps, trigger_types: up.trigger_types, trigger: null, actions: [], conditions: [], condition_match: "all", settings: up.settings });
      }
    }
    await updateDoc(doc(db, "Automation", w.id), { status, updated_at: new Date().toISOString(), ...(status === "active" ? { published_at: new Date().toISOString() } : {}) });
    toast.success(status === "active" ? `"${w.name}" published` : `"${w.name}" unpublished`);
    await load();
  });

  const duplicate = guard(async (w) => {
    const up = upgradeLegacyWorkflow(w);
    const copy = {
      ...emptyWorkflow({ name: `${w.name || "Workflow"} (Copy)`, subAccountId: accountId, ownerUid: auth.currentUser?.uid, folderId: w.folder_id || null }),
      description: w.description || "", settings: up.settings,
      // a copy gets its own webhook secret - two workflows must never share one URL secret
      triggers: up.triggers.map((t) => ({ ...t, id: newId("trg"), config: { ...t.config, ...(t.config?.webhook_secret ? { webhook_secret: newWebhookSecret() } : {}) } })),
      steps: up.steps.map(cloneStep),
    };
    copy.trigger_types = triggerTypesOf(copy);
    await addDoc(collection(db, "Automation"), copy);
    toast.success("Workflow duplicated (as a draft)");
    await load();
  });

  const softDelete = guard(async (ids) => {
    if (!window.confirm(ids.length === 1 ? "Move this workflow to Deleted? It stops running immediately; contacts waiting in it are removed." : `Move ${ids.length} workflows to Deleted? They stop running immediately.`)) return;
    await Promise.all(ids.map((id) => updateDoc(doc(db, "Automation", id), { deleted_at: new Date().toISOString(), status: "draft", updated_at: new Date().toISOString() })));
    setSelectedIds(new Set());
    toast.success("Moved to Deleted");
    await load();
  });

  const restore = guard(async (w) => {
    await updateDoc(doc(db, "Automation", w.id), { deleted_at: null, status: "draft", updated_at: new Date().toISOString() });
    toast.success("Restored as a draft");
    await load();
  });

  const hardDelete = guard(async (w) => {
    if (!window.confirm(`Permanently delete "${w.name}"? This can't be undone.`)) return;
    await deleteDoc(doc(db, "Automation", w.id));
    toast.success("Deleted permanently");
    await load();
  });

  const moveTo = guard(async (ids, target) => {
    await Promise.all(ids.map((id) => updateDoc(doc(db, "Automation", id), { folder_id: target, updated_at: new Date().toISOString() })));
    setMoveDialog(null); setSelectedIds(new Set());
    toast.success("Moved");
    await load();
  });

  const saveFolder = guard(async (name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    if (folderDialog.mode === "rename") await updateDoc(doc(db, "Folder", folderDialog.folder.id), { name: trimmed });
    else await addDoc(collection(db, "Folder"), { name: trimmed, folder_type: "workflow", sub_account_id: accountId, created_at: new Date().toISOString() });
    setFolderDialog(null);
    await load();
  });

  const deleteFolder = guard(async (f) => {
    const inside = workflows.filter((w) => w.folder_id === f.id);
    if (!window.confirm(inside.length ? `Delete folder "${f.name}"? Its ${inside.length} workflow(s) move back to Home.` : `Delete folder "${f.name}"?`)) return;
    await Promise.all(inside.map((w) => updateDoc(doc(db, "Automation", w.id), { folder_id: null })));
    await deleteDoc(doc(db, "Folder", f.id));
    if (folderId === f.id) setFolderId(null);
    await load();
  });

  const toggleSort = (key) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "name" ? "asc" : "desc" }));
  const allOnPage = pageRows.length > 0 && pageRows.every((w) => selectedIds.has(w.id));

  return (
    <div className="min-h-full bg-white">
      <div className="flex items-center gap-6 border-b border-slate-200 px-8 pt-5">
        <h1 className="pb-3 text-xl font-semibold text-slate-900">Automation</h1>
        {[["workflows", "Workflows"], ["overview", "Overview"]].map(([id, label]) => (
          <button key={id} type="button" onClick={() => setParams(id === "workflows" ? {} : { view: id })} aria-current={section === id ? "page" : undefined} className={cn("border-b-2 px-1 pb-3 text-sm font-medium", section === id ? "border-blue-600 text-blue-600" : "border-transparent text-slate-600 hover:text-slate-900")}>{label}</button>
        ))}
      </div>

      {section === "overview" ? <Overview accountId={accountId} workflows={live} /> : (
        <div className="mx-auto max-w-[1400px] px-8 py-6">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-3xl font-semibold text-slate-900">Workflows list</h2>
            <div className="flex items-center gap-2">
              <button type="button" disabled={!canCreate} onClick={() => setFolderDialog({ mode: "create" })} className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"><FolderPlus className="h-4 w-4" /> Create folder</button>
              <div className="relative">
                <button type="button" disabled={!canCreate || busy} onClick={() => setCreateMenu((v) => !v)} aria-haspopup="menu" aria-expanded={createMenu} className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
                  <Plus className="h-4 w-4" /> Create workflow
                </button>
                {createMenu && (
                  <Menu onClose={() => setCreateMenu(false)} className="right-0 top-full mt-2 w-60">
                    <MenuItem icon={<Plus className="h-4 w-4" />} onClick={() => { setCreateMenu(false); createWorkflow(null); }}>Start from scratch</MenuItem>
                    <MenuItem icon={<Zap className="h-4 w-4" />} onClick={() => { setCreateMenu(false); setTemplatesOpen(true); }}>Select from template</MenuItem>
                  </Menu>
                )}
              </div>
            </div>
          </div>

          <div className="mb-4 flex flex-wrap items-center gap-x-6 border-b border-slate-200">
            {[["all", "All workflows"], ["review", `Needs review (${withIssues.size})`], ["deleted", "Deleted"]].map(([id, label]) => (
              <button key={id} type="button" onClick={() => { setListTab(id); setFolderId(null); }} aria-current={listTab === id ? "page" : undefined} className={cn("border-b-2 px-1 pb-3 text-sm font-medium", listTab === id ? "border-blue-600 text-blue-600" : "border-transparent text-slate-600 hover:text-slate-900")}>{label}</button>
            ))}
            <div className="ml-auto flex items-center gap-2 pb-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <TextInput className="!w-64 pl-9" placeholder="Search workflows" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search workflows" />
              </div>
              <NativeSelect className="!w-36" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Status filter">
                <option value="all">All statuses</option><option value="published">Published</option><option value="draft">Draft</option>
              </NativeSelect>
              <button type="button" title="Sort by recently updated" aria-label="Sort by recently updated" onClick={() => setSort({ key: "updated_at", dir: "desc" })} className={cn("rounded-md border p-2", sort.key === "updated_at" && sort.dir === "desc" ? "border-blue-500 bg-blue-50 text-blue-600" : "border-slate-300 text-slate-600 hover:bg-slate-50")}><Clock className="h-4 w-4" /></button>
              <button type="button" title={flat ? "Show folders" : "Show all workflows in one list"} aria-label="Toggle flat list" aria-pressed={flat} onClick={() => setFlat((v) => !v)} className={cn("rounded-md border p-2", flat ? "border-blue-500 bg-blue-50 text-blue-600" : "border-slate-300 text-slate-600 hover:bg-slate-50")}><List className="h-4 w-4" /></button>
            </div>
          </div>

          <div className="relative mb-3">
            <button type="button" onClick={() => setFiltersOpen((v) => !v)} aria-expanded={filtersOpen} className={cn("inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm", advActive ? "border-blue-500 bg-blue-50 text-blue-700" : "border-slate-300 text-slate-700 hover:bg-slate-50")}>
              <Filter className="h-4 w-4" /> Advanced filters{advActive ? " (on)" : ""}
            </button>
            {advActive && <button type="button" onClick={() => setAdv({ trigger: "", from: "", to: "" })} className="ml-2 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><X className="h-3.5 w-3.5" /> Clear</button>}
            {filtersOpen && (
              <Menu onClose={() => setFiltersOpen(false)} className="left-0 top-full mt-2 w-80 space-y-3 p-4">
                <label className="block text-[13px] font-medium text-slate-700">Trigger
                  <NativeSelect className="mt-1" value={adv.trigger} onChange={(e) => setAdv({ ...adv, trigger: e.target.value })}>
                    <option value="">Any trigger</option>
                    {TRIGGER_CATALOG.flatMap((g) => g.items).map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
                  </NativeSelect>
                </label>
                <div className="flex gap-2">
                  <label className="block flex-1 text-[13px] font-medium text-slate-700">Created from<TextInput type="date" className="mt-1" value={adv.from} onChange={(e) => setAdv({ ...adv, from: e.target.value })} /></label>
                  <label className="block flex-1 text-[13px] font-medium text-slate-700">to<TextInput type="date" className="mt-1" value={adv.to} onChange={(e) => setAdv({ ...adv, to: e.target.value })} /></label>
                </div>
                <p className="text-xs text-slate-500">Filters search across all folders.</p>
              </Menu>
            )}
          </div>

          {selectedIds.size > 0 && (
            <div className="mb-3 flex items-center gap-3 rounded-lg bg-blue-50 px-4 py-2 text-sm text-blue-900">
              {selectedIds.size} selected
              {listTab !== "deleted" && <>
                <button type="button" disabled={!canEdit} onClick={() => setMoveDialog([...selectedIds])} className="font-medium hover:underline disabled:opacity-50">Move to folder</button>
                <button type="button" disabled={!canDelete} onClick={() => softDelete([...selectedIds])} className="font-medium text-rose-700 hover:underline disabled:opacity-50">Delete</button>
              </>}
              <button type="button" onClick={() => setSelectedIds(new Set())} className="ml-auto hover:underline">Clear</button>
            </div>
          )}

          {listTab === "all" && (
            <nav className="mb-2 flex items-center gap-1 text-sm text-slate-600" aria-label="Folder path">
              <button type="button" onClick={() => setFolderId(null)} className={cn("hover:text-blue-600", !folderId && "font-medium text-slate-900")}>Home</button>
              {currentFolder && <><ChevronRight className="h-4 w-4 text-slate-400" /><span className="font-medium text-slate-900">{currentFolder.name}</span></>}
            </nav>
          )}

          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[960px]">
              <thead className="border-b border-slate-200 bg-slate-50/70">
                <tr>
                  <th className="w-12 px-4 py-3"><input type="checkbox" aria-label="Select all on page" checked={allOnPage} onChange={() => setSelectedIds(allOnPage ? new Set() : new Set(pageRows.map((w) => w.id)))} /></th>
                  <SortTh label="Name" k="name" sort={sort} onSort={toggleSort} className="w-[30%]" />
                  <SortTh label="Status" k="status" sort={sort} onSort={toggleSort} />
                  <SortTh label="Total enrolled" k="enrolled_total" sort={sort} onSort={toggleSort} />
                  <SortTh label="Active enrolled" k="enrolled_active" sort={sort} onSort={toggleSort} />
                  <SortTh label="Last updated" k="updated_at" sort={sort} onSort={toggleSort} />
                  <SortTh label="Created on" k="created_at" sort={sort} onSort={toggleSort} />
                  <th className="w-12" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && <tr><td colSpan={8} className="py-16 text-center text-sm text-slate-500"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></td></tr>}
                {!loading && loadError && <tr><td colSpan={8} className="py-16 text-center text-sm text-rose-600">Couldn't load workflows. <button type="button" className="font-medium underline" onClick={load}>Try again</button></td></tr>}
                {!loading && !loadError && subFolders.map((f) => (
                  <tr key={f.id} className="hover:bg-slate-50/60">
                    <td className="px-4 py-3" />
                    <td className="px-4 py-3" colSpan={6}>
                      <button type="button" onClick={() => setFolderId(f.id)} className="inline-flex items-center gap-2 text-sm font-medium text-slate-900 hover:text-blue-600"><Folder className="h-4 w-4 text-amber-500" /> {f.name}<span className="font-normal text-slate-500">({live.filter((w) => w.folder_id === f.id).length})</span></button>
                    </td>
                    <td className="px-2 py-3 text-right">
                      <RowMenu>
                        <MenuItem onClick={() => setFolderDialog({ mode: "rename", folder: f })} disabled={!canEdit}>Rename</MenuItem>
                        <MenuItem onClick={() => deleteFolder(f)} danger disabled={!canDelete}>Delete folder</MenuItem>
                      </RowMenu>
                    </td>
                  </tr>
                ))}
                {!loading && !loadError && pageRows.map((w) => {
                  const trig = (Array.isArray(w.triggers) && w.triggers.length ? w.triggers : w.trigger ? [w.trigger] : []);
                  const issue = withIssues.has(w.id);
                  return (
                    <tr key={w.id} className="hover:bg-slate-50/60">
                      <td className="px-4 py-3"><input type="checkbox" aria-label={`Select ${w.name}`} checked={selectedIds.has(w.id)} onChange={() => setSelectedIds((s) => { const n = new Set(s); n.has(w.id) ? n.delete(w.id) : n.add(w.id); return n; })} /></td>
                      <td className="px-4 py-3">
                        {w.deleted_at ? <span className="text-sm font-medium text-slate-500">{w.name}</span> : (
                          <button type="button" onClick={() => navigate(`/account/${accountId}/automation/${w.id}`)} className="text-left text-sm font-medium text-slate-900 hover:text-blue-600">{w.name || "Untitled workflow"}</button>
                        )}
                        <span className="block text-xs text-slate-500">{trig.length ? trig.map((t) => TRIGGER_BY_TYPE[t.type]?.label || t.type).join(", ") : "No trigger yet"}</span>
                        {issue && <span className="mt-0.5 block text-xs font-medium text-amber-600">Needs review - a step is incomplete</span>}
                      </td>
                      <td className="px-4 py-3"><StatusPill status={isPublished(w) ? "published" : "draft"}>{statusLabel(w)}</StatusPill></td>
                      <td className="px-4 py-3 text-sm text-slate-700">{totalEnrolled(w)}</td>
                      <td className="px-4 py-3 text-sm text-slate-700">{activeEnrolled(w)}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-sm text-slate-600">{formatDateTime(w.deleted_at || w.updated_at)}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-sm text-slate-600">{formatDateTime(w.created_at)}</td>
                      <td className="px-2 py-3 text-right">
                        <RowMenu>
                          {w.deleted_at ? (<>
                            <MenuItem icon={<RotateCcw className="h-4 w-4" />} onClick={() => restore(w)} disabled={!canEdit}>Restore</MenuItem>
                            <MenuItem icon={<Trash2 className="h-4 w-4" />} onClick={() => hardDelete(w)} danger disabled={!canDelete}>Delete permanently</MenuItem>
                          </>) : (<>
                            <MenuItem onClick={() => navigate(`/account/${accountId}/automation/${w.id}`)}>Edit</MenuItem>
                            <MenuItem onClick={() => setStatus(w, isPublished(w) ? "draft" : "active")} disabled={!canEdit}>{isPublished(w) ? "Unpublish" : "Publish"}</MenuItem>
                            <MenuItem icon={<Copy className="h-4 w-4" />} onClick={() => duplicate(w)} disabled={!canCreate}>Duplicate</MenuItem>
                            <MenuItem icon={<FolderInput className="h-4 w-4" />} onClick={() => setMoveDialog([w.id])} disabled={!canEdit}>Move to folder</MenuItem>
                            <MenuItem icon={<Trash2 className="h-4 w-4" />} onClick={() => softDelete([w.id])} danger disabled={!canDelete}>Delete</MenuItem>
                          </>)}
                        </RowMenu>
                      </td>
                    </tr>
                  );
                })}
                {!loading && !loadError && !pageRows.length && !subFolders.length && (
                  <tr><td colSpan={8} className="py-16 text-center text-sm text-slate-500">
                    {search ? `No workflows match “${search}”.` : listTab === "deleted" ? "Nothing deleted." : listTab === "review" ? "All published workflows look healthy." : "No workflows yet. Create one to start automating."}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="mt-4 flex items-center justify-between text-sm text-slate-600">
            <span>{rows.length} workflow{rows.length === 1 ? "" : "s"}</span>
            <div className="flex items-center gap-2">
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="rounded-md border border-slate-300 px-3 py-1.5 disabled:opacity-40">Previous</button>
              <span className="rounded-md border border-blue-500 px-3 py-1.5 text-blue-600">{page}</span>
              <button type="button" disabled={page >= pageCount} onClick={() => setPage((p) => p + 1)} className="rounded-md border border-slate-300 px-3 py-1.5 disabled:opacity-40">Next</button>
              <NativeSelect className="!w-28" value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} aria-label="Rows per page">{PAGE_SIZES.map((n) => <option key={n} value={n}>{n} / page</option>)}</NativeSelect>
            </div>
          </div>
        </div>
      )}

      {templatesOpen && (
        <Modal title="Select from template" onClose={() => setTemplatesOpen(false)}>
          <ul className="space-y-2">
            {WORKFLOW_TEMPLATES.map((t) => (
              <li key={t.id}>
                <button type="button" disabled={busy} onClick={() => { setTemplatesOpen(false); createWorkflow(t); }} className="w-full rounded-lg border border-slate-200 p-3 text-left hover:border-blue-400 hover:bg-blue-50/40">
                  <span className="block text-sm font-semibold text-slate-900">{t.name}</span>
                  <span className="block text-sm text-slate-600">{t.desc}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-slate-500">Templates start as drafts. Pick your own SMS / email content in the builder, then publish.</p>
        </Modal>
      )}
      {folderDialog && <FolderDialog dialog={folderDialog} onClose={() => setFolderDialog(null)} onSave={saveFolder} />}
      {moveDialog && (
        <Modal title="Move to folder" onClose={() => setMoveDialog(null)}>
          <ul className="space-y-1">
            <li><button type="button" onClick={() => moveTo(moveDialog, null)} className="w-full rounded-md px-3 py-2 text-left text-sm hover:bg-slate-100">Home (no folder)</button></li>
            {folders.map((f) => <li key={f.id}><button type="button" onClick={() => moveTo(moveDialog, f.id)} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-slate-100"><Folder className="h-4 w-4 text-amber-500" />{f.name}</button></li>)}
          </ul>
          {!folders.length && <p className="mt-2 text-sm text-slate-500">No folders yet - create one with “Create folder”.</p>}
        </Modal>
      )}
    </div>
  );
}

// ---- small pieces ----------------------------------------------------------

function SortTh({ label, k, sort, onSort, className }) {
  const active = sort.key === k;
  return (
    <th className={cn(th, className)} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => onSort(k)} className="inline-flex items-center gap-1 hover:text-slate-900">
        {label}{active && (sort.dir === "asc" ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />)}
      </button>
    </th>
  );
}

function Menu({ children, onClose, className }) {
  const ref = useRef(null);
  useEffect(() => {
    const away = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
    const esc = (e) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [onClose]);
  return <div ref={ref} role="menu" className={cn("absolute z-30 rounded-lg border border-slate-200 bg-white py-1 shadow-lg", className)}>{children}</div>;
}

function MenuItem({ children, icon, onClick, danger, disabled }) {
  return (
    <button type="button" role="menuitem" disabled={disabled} onClick={onClick} className={cn("flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40", danger ? "text-rose-600" : "text-slate-700")}>
      {icon}{children}
    </button>
  );
}

function RowMenu({ children }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <div className="relative inline-block text-left">
      <button type="button" aria-label="Row actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100"><MoreVertical className="h-4 w-4" /></button>
      {open && <div onClick={close}><Menu onClose={close} className="right-0 top-full mt-1 w-52">{children}</Menu></div>}
    </div>
  );
}

function Modal({ title, children, onClose }) {
  useEffect(() => { const esc = (e) => e.key === "Escape" && onClose(); document.addEventListener("keydown", esc); return () => document.removeEventListener("keydown", esc); }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 p-4" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-5 shadow-xl">
        <h2 className="mb-4 text-lg font-semibold text-slate-900">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function FolderDialog({ dialog, onClose, onSave }) {
  const [name, setName] = useState(dialog.folder?.name || "");
  return (
    <Modal title={dialog.mode === "rename" ? "Rename folder" : "Create folder"} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSave(name); }} className="space-y-4">
        <TextInput autoFocus placeholder="Folder name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100">Cancel</button>
          <button type="submit" disabled={!name.trim()} className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">Save</button>
        </div>
      </form>
    </Modal>
  );
}

/** Real numbers from AutomationRun - last 500 runs in this sub-account. */
function Overview({ accountId, workflows }) {
  const [runs, setRuns] = useState(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    getDocs(query(collection(db, "AutomationRun"), where("sub_account_id", "==", accountId), orderBy("created_at", "desc"), limit(500)))
      .catch(() => getDocs(query(collection(db, "AutomationRun"), where("sub_account_id", "==", accountId), limit(500))))
      .then((s) => setRuns(s.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => !r.is_test)))
      .catch(() => setError(true));
  }, [accountId]);

  if (error) return <p className="py-20 text-center text-sm text-rose-600">Couldn't load activity.</p>;
  if (!runs) return <div className="py-20 text-center"><Loader2 className="mx-auto h-5 w-5 animate-spin text-slate-400" /></div>;

  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
  const recent = runs.filter((r) => (r.created_at || "") >= weekAgo);
  const failed = recent.filter((r) => r.status === "failed" || r.status === "partial");
  const cards = [
    ["Published workflows", workflows.filter(isPublished).length],
    ["Contacts waiting now", workflows.reduce((n, w) => n + activeEnrolled(w), 0)],
    ["Enrollments, last 7 days", recent.length],
    ["With failed steps, last 7 days", failed.length],
  ];
  return (
    <div className="mx-auto max-w-5xl px-8 py-8">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {cards.map(([label, value]) => (
          <div key={label} className="rounded-xl border border-slate-200 p-4"><p className="text-3xl font-semibold text-slate-900">{value}</p><p className="mt-1 text-sm text-slate-500">{label}</p></div>
        ))}
      </div>
      <h3 className="mb-3 mt-8 text-base font-semibold text-slate-900">Recent problems</h3>
      {failed.length === 0 ? <p className="text-sm text-slate-500">No failed steps in the last 7 days.</p> : (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          {failed.slice(0, 15).map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
              <span className="font-medium text-slate-900">{r.automation_name || "Workflow"}</span>
              <span className="text-slate-600">{r.contact_name || "—"}</span>
              <span className="min-w-0 flex-1 truncate text-slate-500">{(r.steps || []).filter((s) => s.status === "failed").map((s) => s.message).join(" · ")}</span>
              <span className="text-xs text-slate-400">{formatDateTime(r.created_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
