import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { addDoc, collection, deleteDoc, doc, getDocs, limit, orderBy, query, updateDoc, where } from "firebase/firestore";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clock, Copy, Filter, Folder, FolderInput, FolderPlus, List, Loader2, MoreVertical, Plus, RotateCcw, Search, Trash2, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { auth, db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { canPerform, getScopedUser, hasSubPermission } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, PageTabs, Segmented, Section, StatCard, StatGrid, EmptyState, Toolbar } from "@/components/app/kit";
import { NativeSelect, StatusPill, TextInput, formatDateTime } from "@/components/automation/ui";
import { useWorkflowLookups } from "@/components/automation/useWorkflowLookups";
import { WORKFLOW_TEMPLATES } from "@/components/automation/workflowTemplates";
import {
  TRIGGER_BY_TYPE, TRIGGER_CATALOG, defaultSettings, activeEnrolled, cloneStep, emptyWorkflow, isPublished, statusLabel, totalEnrolled, triggerTypesOf,
  upgradeLegacyWorkflow, validateWorkflow, newId, newWebhookSecret,
} from "@/components/automation/workflowModel";
import { confirmAction } from "@/components/app/confirm";

const PAGE_SIZES = [10, 20, 50];
const th = "h-9 px-3 text-left text-[12px] font-medium text-ink-3";

export default function AccountAutomation() {
  const { accountId } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const lookups = useWorkflowLookups(accountId);
  // Permissions for THIS sub-account (a person can be staff here and admin elsewhere).
  const scopedUser = getScopedUser(user, accountId);
  const canCreate = canPerform(scopedUser, "automation", "create");
  const canEdit = canPerform(scopedUser, "automation", "edit");
  const canDelete = canPerform(scopedUser, "automation", "delete");
  const canPublish = hasSubPermission(scopedUser, "automation", "publish_workflows");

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
      campaignIds: new Set((lookups.campaigns || []).map((c) => c.id)),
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
    if (status === "active" && !canPublish) { toast.error("You don't have permission to publish workflows. Ask an admin."); return; }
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
    if (!(await confirmAction({ title: ids.length === 1 ? "Delete this workflow?" : `Delete ${ids.length} workflows?`, description: (ids.length === 1 ? "It stops running immediately and contacts waiting in it are removed." : "They stop running immediately and contacts waiting in them are removed.") + " You can restore them from the Deleted tab.", confirmText: "Move to Deleted" }))) return;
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
    if (!(await confirmAction({ title: `Permanently delete "${w.name}"?`, description: "The workflow is gone for good. This cannot be undone.", confirmText: "Delete Forever" }))) return;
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
    if (!(await confirmAction({ title: `Delete folder "${f.name}"?`, description: inside.length ? `Its ${inside.length} workflow(s) move back to Home. No workflows are deleted.` : "The folder is empty and will be removed.", confirmText: "Delete Folder" }))) return;
    await Promise.all(inside.map((w) => updateDoc(doc(db, "Automation", w.id), { folder_id: null })));
    await deleteDoc(doc(db, "Folder", f.id));
    if (folderId === f.id) setFolderId(null);
    await load();
  });

  const toggleSort = (key) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "name" ? "asc" : "desc" }));
  const allOnPage = pageRows.length > 0 && pageRows.every((w) => selectedIds.has(w.id));

  return (
    <Page>
      <PageHeader
        title="Automation"
        description="Workflows that react to triggers and run steps for your contacts."
        actions={section === "workflows" && (
          <>
            <Button variant="outline" size="sm" disabled={!canCreate} onClick={() => setFolderDialog({ mode: "create" })}>
              <FolderPlus aria-hidden="true" /> New Folder
            </Button>
            <div className="relative">
              <Button size="sm" disabled={!canCreate || busy} onClick={() => setCreateMenu((v) => !v)} aria-haspopup="menu" aria-expanded={createMenu}>
                <Plus aria-hidden="true" /> Create Workflow <ChevronDown aria-hidden="true" className="!size-3.5 opacity-70" />
              </Button>
              {createMenu && (
                <Menu onClose={() => setCreateMenu(false)} className="right-0 top-full mt-1.5 w-56">
                  <MenuItem icon={<Plus aria-hidden="true" className="h-4 w-4 text-ink-3" />} onClick={() => { setCreateMenu(false); createWorkflow(null); }}>Start From Scratch</MenuItem>
                  <MenuItem icon={<Zap aria-hidden="true" className="h-4 w-4 text-ink-3" />} onClick={() => { setCreateMenu(false); setTemplatesOpen(true); }}>Use a Template</MenuItem>
                </Menu>
              )}
            </div>
          </>
        )}
      >
        <PageTabs
          items={[
            { key: "workflows", label: "Workflows", count: live.length || null },
            { key: "overview", label: "Overview" },
          ]}
          value={section}
          onChange={(id) => setParams(id === "workflows" ? {} : { view: id })}
        />
      </PageHeader>

      {section === "overview" ? <Overview accountId={accountId} workflows={live} /> : (
        <Section flush className="overflow-visible">
          <Toolbar className="border-b border-line px-4 py-3">
            <Segmented
              items={[
                { key: "all", label: "All" },
                { key: "review", label: `Needs Review${withIssues.size ? ` · ${withIssues.size}` : ""}` },
                { key: "deleted", label: "Deleted" },
              ]}
              value={listTab}
              onChange={(id) => { setListTab(id); setFolderId(null); }}
            />
            <div className="relative w-full sm:w-60">
              <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
              <TextInput className="h-8 !py-0 pl-8 text-[13px]" placeholder="Search workflows…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search workflows" />
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <NativeSelect className="h-8 !w-36 !py-0 text-[13px]" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Status filter">
                <option value="all">All Statuses</option><option value="published">Published</option><option value="draft">Draft</option>
              </NativeSelect>
              <div className="relative">
                <Button variant="outline" size="sm" onClick={() => setFiltersOpen((v) => !v)} aria-expanded={filtersOpen} className={cn(advActive && "border-primary/40 bg-primary/10 text-blue-300 hover:bg-primary/15")}>
                  <Filter aria-hidden="true" className="!size-3.5" /> Filters{advActive ? " · On" : ""}
                </Button>
                {filtersOpen && (
                  <Menu onClose={() => setFiltersOpen(false)} className="right-0 top-full mt-1.5 w-80 space-y-3 p-4">
                    <label className="block text-[12.5px] font-medium text-ink-2">Trigger
                      <NativeSelect className="mt-1" value={adv.trigger} onChange={(e) => setAdv({ ...adv, trigger: e.target.value })}>
                        <option value="">Any trigger</option>
                        {TRIGGER_CATALOG.flatMap((g) => g.items).map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
                      </NativeSelect>
                    </label>
                    <div className="flex gap-2">
                      <label className="block flex-1 text-[12.5px] font-medium text-ink-2">Created from<TextInput type="date" className="mt-1" value={adv.from} onChange={(e) => setAdv({ ...adv, from: e.target.value })} /></label>
                      <label className="block flex-1 text-[12.5px] font-medium text-ink-2">To<TextInput type="date" className="mt-1" value={adv.to} onChange={(e) => setAdv({ ...adv, to: e.target.value })} /></label>
                    </div>
                    <p className="text-[12px] text-ink-3">Filters search across all folders.</p>
                  </Menu>
                )}
              </div>
              {advActive && (
                <Button variant="ghost" size="sm" onClick={() => setAdv({ trigger: "", from: "", to: "" })}>
                  <X aria-hidden="true" className="!size-3.5" /> Clear
                </Button>
              )}
              <Button variant="outline" size="icon" className={cn("h-8 w-8", sort.key === "updated_at" && sort.dir === "desc" && "bg-surface-3 border-[#3e3e44]")} title="Sort by recently updated" aria-label="Sort by recently updated" aria-pressed={sort.key === "updated_at" && sort.dir === "desc"} onClick={() => setSort({ key: "updated_at", dir: "desc" })}>
                <Clock aria-hidden="true" className="!size-3.5" />
              </Button>
              <Button variant="outline" size="icon" className={cn("h-8 w-8", flat && "bg-surface-3 border-[#3e3e44]")} title={flat ? "Show folders" : "Show all workflows in one list"} aria-label="Show all workflows in one list" aria-pressed={flat} onClick={() => setFlat((v) => !v)}>
                <List aria-hidden="true" className="!size-3.5" />
              </Button>
            </div>
          </Toolbar>

          {selectedIds.size > 0 && (
            <div className="flex items-center gap-3 border-b border-line bg-surface-2 px-5 py-2 text-[13px] text-ink-2">
              <span className="font-medium text-ink tabular-nums">{selectedIds.size} selected</span>
              {listTab !== "deleted" && <>
                <Button variant="ghost" size="sm" className="h-7 px-2" disabled={!canEdit} onClick={() => setMoveDialog([...selectedIds])}><FolderInput aria-hidden="true" className="!size-3.5" /> Move to Folder</Button>
                <Button variant="ghost" size="sm" className="h-7 px-2 text-red-300 hover:bg-red-500/10 hover:text-red-200" disabled={!canDelete} onClick={() => softDelete([...selectedIds])}><Trash2 aria-hidden="true" className="!size-3.5" /> Delete</Button>
              </>}
              <Button variant="ghost" size="sm" className="ml-auto h-7 px-2" onClick={() => setSelectedIds(new Set())}>Clear Selection</Button>
            </div>
          )}

          {listTab === "all" && (folders.length > 0 || currentFolder) && (
            <nav className="flex items-center gap-1 px-5 pb-1 pt-3 text-[13px] text-ink-3" aria-label="Folder path">
              <button type="button" onClick={() => setFolderId(null)} className={cn("rounded px-1 transition-colors hover:text-ink", !folderId && "font-medium text-ink-2")}>Home</button>
              {currentFolder && <><ChevronRight aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" /><span className="px-1 font-medium text-ink-2">{currentFolder.name}</span></>}
            </nav>
          )}

          {loading ? (
            <div className="py-16 text-center text-[13px] text-ink-3"><Loader2 aria-hidden="true" className="mx-auto mb-2 h-5 w-5 animate-spin" />Loading workflows…</div>
          ) : loadError ? (
            <EmptyState
              icon={Zap}
              title="Couldn't load workflows"
              body="Check your connection, then try again."
              action={<Button variant="outline" size="sm" onClick={load}><RotateCcw aria-hidden="true" className="!size-3.5" /> Try Again</Button>}
            />
          ) : !pageRows.length && !subFolders.length ? (
            <EmptyState
              icon={search ? Search : listTab === "deleted" ? Trash2 : Zap}
              title={search ? `No workflows match “${search}”` : listTab === "deleted" ? "Nothing deleted" : listTab === "review" ? "Nothing needs review" : currentFolder ? "This folder is empty" : "No workflows yet"}
              body={search ? "Try a different name, or clear the filters." : listTab === "deleted" ? "Deleted workflows appear here and can be restored." : listTab === "review" ? "Every published workflow has its steps filled in." : "Create a workflow from scratch or start from a template."}
              action={!search && listTab === "all" && canCreate && (
                <>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => setTemplatesOpen(true)}><Zap aria-hidden="true" className="!size-3.5" /> Use a Template</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => createWorkflow(null)}>Start From Scratch</Button>
                </>
              )}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] text-[13px]">
                <thead className="border-b border-line">
                  <tr>
                    <th className="h-9 w-12 pl-5 pr-2 text-left"><input type="checkbox" className="accent-[#2563eb]" aria-label="Select all on page" checked={allOnPage} onChange={() => setSelectedIds(allOnPage ? new Set() : new Set(pageRows.map((w) => w.id)))} /></th>
                    <SortTh label="Name" k="name" sort={sort} onSort={toggleSort} className="w-[34%]" />
                    <SortTh label="Status" k="status" sort={sort} onSort={toggleSort} />
                    <SortTh label="Enrolled" k="enrolled_total" sort={sort} onSort={toggleSort} align="right" />
                    <SortTh label="Active" k="enrolled_active" sort={sort} onSort={toggleSort} align="right" />
                    <SortTh label="Updated" k="updated_at" sort={sort} onSort={toggleSort} />
                    <SortTh label="Created" k="created_at" sort={sort} onSort={toggleSort} />
                    <th className="w-12 pr-3"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {subFolders.map((f) => (
                    <tr key={f.id} className="transition-colors hover:bg-surface-2">
                      <td className="pl-5 pr-2" />
                      <td className="px-3 py-2.5" colSpan={6}>
                        <button type="button" onClick={() => setFolderId(f.id)} className="inline-flex items-center gap-2 font-medium text-ink transition-colors hover:text-blue-300">
                          <Folder aria-hidden="true" className="h-4 w-4 text-ink-3" /> {f.name}
                          <span className="font-normal tabular-nums text-ink-3">{live.filter((w) => w.folder_id === f.id).length}</span>
                        </button>
                      </td>
                      <td className="pr-3 text-right">
                        <RowMenu label={`Actions for folder ${f.name}`}>
                          <MenuItem onClick={() => setFolderDialog({ mode: "rename", folder: f })} disabled={!canEdit}>Rename</MenuItem>
                          <MenuItem onClick={() => deleteFolder(f)} danger disabled={!canDelete}>Delete Folder</MenuItem>
                        </RowMenu>
                      </td>
                    </tr>
                  ))}
                  {pageRows.map((w) => {
                    const trig = (Array.isArray(w.triggers) && w.triggers.length ? w.triggers : w.trigger ? [w.trigger] : []);
                    const issue = withIssues.has(w.id);
                    return (
                      <tr key={w.id} className={cn("transition-colors hover:bg-surface-2", selectedIds.has(w.id) && "bg-surface-2")}>
                        <td className="pl-5 pr-2"><input type="checkbox" className="accent-[#2563eb]" aria-label={`Select ${w.name}`} checked={selectedIds.has(w.id)} onChange={() => setSelectedIds((s) => { const n = new Set(s); n.has(w.id) ? n.delete(w.id) : n.add(w.id); return n; })} /></td>
                        <td className="px-3 py-2.5">
                          {w.deleted_at ? <span className="font-medium text-ink-3">{w.name}</span> : (
                            <button type="button" onClick={() => navigate(`/account/${accountId}/automation/${w.id}`)} className="text-left font-medium text-ink underline-offset-2 hover:underline">{w.name || "Untitled workflow"}</button>
                          )}
                          <span className="mt-0.5 block truncate text-[12px] text-ink-3">
                            {trig.length ? trig.map((t) => TRIGGER_BY_TYPE[t.type]?.label || t.type).join(", ") : "No trigger yet"}
                            {issue && <span className="ml-2 font-medium text-amber-300">· Needs review</span>}
                          </span>
                        </td>
                        <td className="px-3 py-2.5"><StatusPill status={isPublished(w) ? "published" : "draft"}>{statusLabel(w)}</StatusPill></td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-ink-2">{totalEnrolled(w)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-ink-2">{activeEnrolled(w)}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ink-3">{formatDateTime(w.deleted_at || w.updated_at)}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ink-3">{formatDateTime(w.created_at)}</td>
                        <td className="pr-3 text-right">
                          <RowMenu label={`Actions for ${w.name || "workflow"}`}>
                            {w.deleted_at ? (<>
                              <MenuItem icon={<RotateCcw aria-hidden="true" className="h-4 w-4" />} onClick={() => restore(w)} disabled={!canEdit}>Restore</MenuItem>
                              <MenuItem icon={<Trash2 aria-hidden="true" className="h-4 w-4" />} onClick={() => hardDelete(w)} danger disabled={!canDelete}>Delete Permanently</MenuItem>
                            </>) : (<>
                              <MenuItem onClick={() => navigate(`/account/${accountId}/automation/${w.id}`)}>Edit</MenuItem>
                              <MenuItem onClick={() => setStatus(w, isPublished(w) ? "draft" : "active")} disabled={!canEdit}>{isPublished(w) ? "Unpublish" : "Publish"}</MenuItem>
                              <MenuItem icon={<Copy aria-hidden="true" className="h-4 w-4" />} onClick={() => duplicate(w)} disabled={!canCreate}>Duplicate</MenuItem>
                              <MenuItem icon={<FolderInput aria-hidden="true" className="h-4 w-4" />} onClick={() => setMoveDialog([w.id])} disabled={!canEdit}>Move to Folder</MenuItem>
                              <MenuItem icon={<Trash2 aria-hidden="true" className="h-4 w-4" />} onClick={() => softDelete([w.id])} danger disabled={!canDelete}>Delete</MenuItem>
                            </>)}
                          </RowMenu>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-2.5 text-[13px] text-ink-3">
            <span className="tabular-nums">{rows.length} workflow{rows.length === 1 ? "" : "s"}</span>
            <div className="flex items-center gap-2">
              <NativeSelect className="h-8 !w-[7.5rem] !py-0 text-[13px]" value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} aria-label="Rows per page">{PAGE_SIZES.map((n) => <option key={n} value={n}>{n} / page</option>)}</NativeSelect>
              <span className="px-1 tabular-nums">Page {page} of {pageCount}</span>
              <Button variant="outline" size="icon" className="h-8 w-8" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page"><ChevronLeft aria-hidden="true" className="!size-4" /></Button>
              <Button variant="outline" size="icon" className="h-8 w-8" disabled={page >= pageCount} onClick={() => setPage((p) => p + 1)} aria-label="Next page"><ChevronRight aria-hidden="true" className="!size-4" /></Button>
            </div>
          </div>
        </Section>
      )}

      {templatesOpen && (
        <Modal title="Start From a Template" onClose={() => setTemplatesOpen(false)}>
          <ul className="flex flex-col gap-2">
            {WORKFLOW_TEMPLATES.map((t) => (
              <li key={t.id}>
                <button type="button" disabled={busy} onClick={() => { setTemplatesOpen(false); createWorkflow(t); }} className="w-full rounded-lg border border-line bg-surface-1 p-3 text-left transition-colors hover:border-line-2 hover:bg-surface-2 disabled:opacity-50">
                  <span className="block text-[13.5px] font-medium text-ink">{t.name}</span>
                  <span className="mt-0.5 block text-[12.5px] text-ink-3">{t.desc}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[12px] text-ink-3">Templates start as drafts. Choose your own SMS and email content in the builder, then publish.</p>
        </Modal>
      )}
      {folderDialog && <FolderDialog dialog={folderDialog} onClose={() => setFolderDialog(null)} onSave={saveFolder} />}
      {moveDialog && (
        <Modal title="Move to Folder" onClose={() => setMoveDialog(null)}>
          <ul className="flex flex-col gap-0.5">
            <li><button type="button" onClick={() => moveTo(moveDialog, null)} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-[13.5px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink">Home (no folder)</button></li>
            {folders.map((f) => <li key={f.id}><button type="button" onClick={() => moveTo(moveDialog, f.id)} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-[13.5px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"><Folder aria-hidden="true" className="h-4 w-4 text-ink-3" />{f.name}</button></li>)}
          </ul>
          {!folders.length && <p className="mt-2 text-[13px] text-ink-3">No folders yet. Create one with New Folder.</p>}
        </Modal>
      )}
    </Page>
  );
}

// ---- small pieces ----------------------------------------------------------

function SortTh({ label, k, sort, onSort, className, align }) {
  const active = sort.key === k;
  return (
    <th className={cn(th, align === "right" && "text-right", className)} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => onSort(k)} className={cn("inline-flex items-center gap-1 rounded transition-colors hover:text-ink", active && "text-ink-2")}>
        {label}{active && (sort.dir === "asc" ? <ChevronUp aria-hidden="true" className="h-3.5 w-3.5" /> : <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />)}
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
  return <div ref={ref} role="menu" className={cn("absolute z-30 rounded-lg border border-line-2 bg-surface-2 py-1", className)}>{children}</div>;
}

function MenuItem({ children, icon, onClick, danger, disabled }) {
  return (
    <button type="button" role="menuitem" disabled={disabled} onClick={onClick} className={cn("flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[13px] transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40", danger ? "text-red-300" : "text-ink-2 hover:text-ink")}>
      {icon}{children}
    </button>
  );
}

function RowMenu({ children, label = "Row actions" }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <div className="relative inline-block text-left">
      <button type="button" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="rounded-md p-1.5 text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"><MoreVertical aria-hidden="true" className="h-4 w-4" /></button>
      {open && <div onClick={close}><Menu onClose={close} className="right-0 top-full mt-1 w-52">{children}</Menu></div>}
    </div>
  );
}

function Modal({ title, children, onClose }) {
  useEffect(() => { const esc = (e) => e.key === "Escape" && onClose(); document.addEventListener("keydown", esc); return () => document.removeEventListener("keydown", esc); }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-xl border border-line-2 bg-surface-1 p-5">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"><X aria-hidden="true" className="h-4 w-4" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

function FolderDialog({ dialog, onClose, onSave }) {
  const [name, setName] = useState(dialog.folder?.name || "");
  return (
    <Modal title={dialog.mode === "rename" ? "Rename Folder" : "New Folder"} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSave(name); }} className="space-y-4">
        <label htmlFor="folder-name" className="sr-only">Folder name</label>
        <TextInput id="folder-name" autoFocus placeholder="Folder name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button type="submit" size="sm" disabled={!name.trim()}>Save Folder</Button>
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

  if (error) return <Section><EmptyState icon={Zap} title="Couldn't load activity" body="Check your connection and reload the page." /></Section>;
  if (!runs) return <div className="py-20 text-center text-[13px] text-ink-3"><Loader2 aria-hidden="true" className="mx-auto mb-2 h-5 w-5 animate-spin" />Loading activity…</div>;

  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
  const recent = runs.filter((r) => (r.created_at || "") >= weekAgo);
  const failed = recent.filter((r) => r.status === "failed" || r.status === "partial");
  return (
    <>
      <StatGrid>
        <StatCard label="Published Workflows" value={workflows.filter(isPublished).length} />
        <StatCard label="Contacts Waiting" value={workflows.reduce((n, w) => n + activeEnrolled(w), 0)} hint="In a wait step right now" />
        <StatCard label="Enrollments" value={recent.length} hint="Last 7 days" />
        <StatCard label="Runs With Failures" value={failed.length} hint="Last 7 days" />
      </StatGrid>
      <Section title="Recent Problems" description="Runs with a failed step in the last 7 days." flush>
        {failed.length === 0 ? (
          <EmptyState compact icon={Zap} title="No failed steps" body="Every run in the last 7 days finished without errors." />
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {failed.slice(0, 15).map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 text-[13px]">
                <span className="font-medium text-ink">{r.automation_name || "Workflow"}</span>
                <span className="text-ink-2">{r.contact_name || "—"}</span>
                <span className="min-w-0 flex-1 truncate text-ink-3">{(r.steps || []).filter((s) => s.status === "failed").map((s) => s.message).join(" · ")}</span>
                <span className="text-[12px] tabular-nums text-ink-3">{formatDateTime(r.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
