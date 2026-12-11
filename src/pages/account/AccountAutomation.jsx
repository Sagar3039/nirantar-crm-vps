import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  AlertTriangle, BookOpen, ChevronDown, ChevronRight, Clock, Copy, Download, Eye, Filter, Folder, FolderInput, FolderPlus, Home, List,
  Pencil, Play, Plus, RotateCcw, Search, Share2, Square, Trash2, Upload, X, Zap,
} from "lucide-react";
import { toast } from "sonner";
import { auth } from "@/lib/firebase";
import {
  createWorkflowDoc, createWorkflowFolder, deleteWorkflowFolder, loadWorkflowsAndFolders, purgeWorkflowDoc, updateWorkflowDoc, updateWorkflowFolder, workflowsOnVps,
} from "@/lib/workflowsStore";
import { useAuth } from "@/lib/AuthContext";
import { canPerform, getScopedUser, hasSubPermission } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SkeletonTable } from "@/components/ui/skeleton";
import { Page, PageHeader, PageTabs, Segmented, Section, EmptyState, Toolbar, SearchInput, NativeSelect, Pagination, StatusPill as Pill } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";
import { StatusPill, TextInput, formatDateTime } from "@/components/automation/ui";
import { useWorkflowLookups } from "@/components/automation/useWorkflowLookups";
import { validationContext } from "@/components/automation/validationContext";
import { usePublishWarnings } from "@/components/automation/usePublishWarnings";
import { groupLabel } from "@/components/automation/catalogLabels";
import { saveVersion } from "@/components/automation/BuilderExtras";
import {
  TRIGGER_CATALOG, cloneSteps, cloneTriggers, defaultSettings, defaultWorkflowName, emptyWorkflow, isPublished, triggerTypesOf, upgradeLegacyWorkflow,
} from "@/components/automation/workflowModel";
import { confirmAction } from "@/components/app/confirm";
import {
  canMoveFolder, childFolders, copyName, editableConfig, folderDeletePlan, folderLabel, folderPath, folderStats, friendlyError,
  hasUnpublishedChanges, matchesSearch, needsReview, normalizeFolders, ownerName, reviewIssues, sortWorkflows, summarizeBulk,
  triggerSummary, triggersOf, workflowCounts,
} from "@/components/automation/list/workflowListModel";
import { buildImportDocs, describeUnresolved, exportBundle, exportFileName } from "@/components/automation/list/workflowTransfer";
import { createWorkflowDocs, downloadJson, failedRunsByWorkflow, newAutomationId, useRecentRuns, useTeam } from "@/components/automation/list/workflowData";
import { NumCell, RowMenu, SortTh, TableSkeleton, thClass } from "@/components/automation/list/ListUi";
import RecipePicker from "@/components/automation/list/RecipePicker";
import { pgCreatePipeline, pgListPipelines } from "@/lib/opportunitiesApi";
import AiWorkflowButton from "@/components/automation/AiWorkflowButton";
import { workflowFromDraft } from "@/components/automation/aiWorkflowModel";
import { DeleteFolderDialog, FolderNameDialog, FolderPickerDialog } from "@/components/automation/list/FolderDialogs";
import { BulkResultDialog, CopyToAccountsDialog, ImportDialog } from "@/components/automation/list/TransferDialogs";
import WorkflowStats from "@/components/automation/list/WorkflowStats";

const DRAG_WORKFLOWS = "application/x-nirantar-workflows";
const DRAG_FOLDER = "application/x-nirantar-folder";
const nowIso = () => new Date().toISOString();

export default function AccountAutomation() {
  const { t } = useTranslation("automation");
  const { accountId } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const team = useTeam(accountId);
  const recent = useRecentRuns(accountId, 30);

  // Permissions for THIS sub-account (a person can be staff here and admin elsewhere). Viewers are read-only.
  const scopedUser = getScopedUser(user, accountId);
  const canCreate = canPerform(scopedUser, "automation", "create");
  const canEdit = canPerform(scopedUser, "automation", "edit");
  const canDelete = canPerform(scopedUser, "automation", "delete");
  const canPublish = canEdit && hasSubPermission(scopedUser, "automation", "publish_workflows");
  const canCopyAcross = Boolean(user?.isAgencyOwner || user?.isPlatformAdmin);
  const readOnly = !canCreate && !canEdit && !canDelete;
  // Locked actions stay visible with a lock (and a way to ask for them) instead of disappearing.
  const lockReason = scopedUser?.isViewer ? "Viewers can look but not change anything." : undefined;
  const uid = auth.currentUser?.uid || null;

  const section = params.get("view") === "overview" ? "overview" : "workflows";
  const folderId = params.get("folder") || null;
  const setFolderId = useCallback((id) => setParams((p) => {
    const n = new URLSearchParams(p);
    if (id) n.set("folder", id); else n.delete("folder");
    return n;
  }), [setParams]);

  const [workflows, setWorkflows] = useState([]);
  const [rawFolders, setRawFolders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const [listTab, setListTab] = useState("all"); // all | review | deleted
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sort, setSort] = useState({ key: "updated_at", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [adv, setAdv] = useState({ trigger: "", from: "", to: "" });
  const [flat, setFlat] = useState(false); // every workflow in one list, ignoring folders
  const [dropTarget, setDropTarget] = useState(undefined); // folder id (null = Home) under a dragged row

  const [recipesOpen, setRecipesOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [folderDialog, setFolderDialog] = useState(null); // { mode: "create" } | { mode: "rename", folder }
  const [moveDialog, setMoveDialog] = useState(null); // { workflowIds } | { folder }
  const [deleteFolderDialog, setDeleteFolderDialog] = useState(null); // folder
  const [copyItems, setCopyItems] = useState(null); // workflows to copy to other sub-accounts
  const [bulkResult, setBulkResult] = useState(null);
  const [busy, setBusy] = useState(false);
  // Membership courses / lessons (re-linking course filters on export, import and copy) are read only when a workflow
  // here uses one, or while an import / copy is open (the file or the copy may bring one).
  const lookups = useWorkflowLookups(accountId, { membership: importOpen || Boolean(copyItems) });

  const load = useCallback(async () => {
    if (!accountId) return;
    try {
      // Firestore, or the VPS API for a sub-account on the VPS (src/lib/workflowsStore.js)
      const { workflows: list, folders: fl } = await loadWorkflowsAndFolders(accountId);
      setWorkflows(list);
      setRawFolders(fl);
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
  useEffect(() => { const timer = setInterval(load, 30000); return () => clearInterval(timer); }, [load]);
  useEffect(() => { setPage(1); setSelectedIds(new Set()); }, [listTab, folderId, search, statusFilter, pageSize, section, adv, flat]);

  // ---- derived ----------------------------------------------------------------
  const folders = useMemo(() => normalizeFolders(rawFolders), [rawFolders]);
  const folderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);
  // A workflow whose folder was deleted shows at Home rather than vanishing.
  const folderOf = useCallback((w) => (w.folder_id && folderIds.has(w.folder_id) ? w.folder_id : null), [folderIds]);
  const labelOf = useCallback((w) => folderLabel(folders, folderOf(w)), [folders, folderOf]);
  // A link to a folder that was deleted (or moved away by someone else) lands at Home.
  useEffect(() => { if (!loading && !loadError && folderId && !folderIds.has(folderId)) setFolderId(null); }, [loading, loadError, folderId, folderIds, setFolderId]);

  // null while the lookups load: no "Needs review" / publish verdicts until then (else every template looks missing)
  const ctx = useMemo(() => validationContext(lookups), [lookups]);
  const refs = useMemo(() => (lookups.loading ? {} : {
    pipelineIds: new Set(lookups.pipelines.map((p) => p.id)),
    formIds: new Set((lookups.forms || []).map((f) => f.id)),
    campaignIds: new Set((lookups.campaigns || []).map((c) => c.id)),
  }), [lookups]);
  const people = useMemo(() => (lookups.staff.length ? lookups.staff : team), [lookups.staff, team]);
  const sourceLookups = useMemo(() => ({ ...lookups, staff: people }), [lookups, people]);
  const failedRecent = useMemo(() => failedRunsByWorkflow(recent.runs), [recent.runs]);

  const live = useMemo(() => workflows.filter((w) => !w.deleted_at), [workflows]);
  const warningsFor = usePublishWarnings(accountId, useMemo(() => (canPublish ? live.filter((w) => !isPublished(w)) : []), [live, canPublish]));
  const reviewMap = useMemo(() => {
    if (!ctx) return null;
    const map = new Map();
    for (const w of live) {
      const issues = reviewIssues(w, ctx, refs);
      if (needsReview(w, issues)) map.set(w.id, issues);
    }
    return map;
  }, [live, ctx, refs]);

  const needle = search.trim();
  const advActive = Boolean(adv.trigger || adv.from || adv.to);
  // Inside a folder (the status filter keeps you there); searching, filters, "one list" and the other tabs span all folders.
  const inFolder = listTab === "all" && !needle && !flat && !advActive;
  const rows = useMemo(() => {
    let list = listTab === "deleted" ? workflows.filter((w) => w.deleted_at) : listTab === "review" ? live.filter((w) => reviewMap?.has(w.id)) : live;
    if (inFolder) list = list.filter((w) => folderOf(w) === folderId);
    if (adv.trigger) list = list.filter((w) => triggersOf(w).some((trg) => trg.type === adv.trigger));
    if (adv.from) list = list.filter((w) => String(w.created_at || "").slice(0, 10) >= adv.from);
    if (adv.to) list = list.filter((w) => String(w.created_at || "").slice(0, 10) <= adv.to);
    if (needle) list = list.filter((w) => matchesSearch(w, needle, { folderLabel: labelOf(w) }));
    if (statusFilter === "published") list = list.filter(isPublished);
    else if (statusFilter === "draft") list = list.filter((w) => !isPublished(w));
    else if (statusFilter === "changes") list = list.filter(hasUnpublishedChanges);
    return sortWorkflows(list, sort, { failedRecent, team: people, folderLabel: labelOf });
  }, [workflows, live, listTab, reviewMap, inFolder, folderOf, folderId, needle, adv, labelOf, statusFilter, sort, failedRecent, people]);

  const subFolders = inFolder && statusFilter === "all" ? childFolders(folders, folderId) : [];
  const pageRows = rows.slice((page - 1) * pageSize, page * pageSize);
  const crumbs = folderPath(folders, folderId);
  const currentFolder = crumbs[crumbs.length - 1] || null;
  const selected = useMemo(() => workflows.filter((w) => selectedIds.has(w.id)), [workflows, selectedIds]);
  const showFolderColumn = !inFolder;

  // ---- helpers ----------------------------------------------------------------
  const guard = (fn, { folder = false } = {}) => async (...args) => {
    setBusy(true);
    try { return await fn(...args); } catch (err) {
      console.error(err);
      const denied = String(err?.code || "").includes("permission-denied");
      toast.error(denied && folder ? t("page.noFolderPermission") : friendlyError(err));
      return undefined;
    } finally { setBusy(false); }
  };

  /** Run `fn` for each workflow; fn returns { skipped: reason } to skip. Shows a toast, or a dialog when some didn't go through. */
  const runBulk = async (verb, list, fn) => {
    setBusy(true);
    try {
      const results = await Promise.all(list.map(async (w) => {
        const name = w.name || t("list.stats.untitled");
        try {
          const r = await fn(w);
          return r?.skipped ? { name, status: "skipped", reason: r.skipped } : { name, status: "ok" };
        } catch (err) {
          return { name, status: "failed", reason: friendlyError(err) };
        }
      }));
      const summary = summarizeBulk(verb, results);
      const VERB = { Published: "published", Unpublished: "unpublished", Duplicated: "duplicated", Deleted: "deleted", Restored: "restored", Moved: "moved" };
      const parts = [];
      if (summary.ok.length) parts.push(t(`page.bulk.${VERB[verb] || "done"}`, { count: summary.ok.length }));
      if (summary.skipped.length) parts.push(t("page.bulk.skipped", { count: summary.skipped.length }));
      if (summary.failed.length) parts.push(t("page.bulk.failed", { count: summary.failed.length }));
      summary.title = parts.join(" · ") || t("page.bulk.nothing");
      if (summary.clean) toast.success(summary.title);
      else if (results.length === 1) toast.error(`${results[0].name}: ${results[0].reason}`);
      else setBulkResult(summary);
      setSelectedIds(new Set());
      await load();
      return summary;
    } finally {
      setBusy(false);
    }
  };

  const openWorkflow = (w, tab) => navigate(`/account/${accountId}/automation/${w.id}${tab ? `?tab=${tab}` : ""}`);

  // ---- create -------------------------------------------------------------------
  const createWorkflow = guard(async (recipe) => {
    const tz = lookups.timezone || undefined;
    const base = emptyWorkflow({ name: recipe?.name || defaultWorkflowName(new Date(), { timeZone: tz }), subAccountId: accountId, ownerUid: uid, folderId, timezone: tz });
    let pipelineId = "";
    if (recipe?.pipeline) {
      // The recipe comes with its pipeline: reuse the one of that name, else add it. Without the right to add one, the step asks for a pipeline.
      try {
        const have = (await pgListPipelines(accountId)).find((p) => p.name === recipe.pipeline.name);
        pipelineId = (have || await pgCreatePipeline(accountId, recipe.pipeline))?.id || "";
      } catch { pipelineId = ""; }
    }
    const body = recipe ? recipe.build(pipelineId) : {};
    const full = {
      ...base, ...body,
      settings: { ...defaultSettings(tz), ...(recipe?.settings || {}) },
      description: recipe?.desc || "",
      ...(recipe ? { recipe_id: recipe.id } : {}),
    };
    full.trigger_types = triggerTypesOf(full);
    const newId = await createWorkflowDoc(accountId, full);
    setRecipesOpen(false);
    navigate(`/account/${accountId}/automation/${newId}`);
  });

  // Build with AI: the reviewed AI draft becomes a new DRAFT workflow (never published here), then the builder opens.
  const createFromAi = async (draft, prompt) => {
    const tz = lookups.timezone || undefined;
    const newId = await createWorkflowDoc(accountId, workflowFromDraft(draft, { accountId, uid, folderId, timezone: tz, prompt }));
    navigate(`/account/${accountId}/automation/${newId}`);
  };

  // ---- per-workflow operations (used by the row menus and the bulk bar) ----------
  const publishOne = async (w) => {
    if (w.deleted_at) return { skipped: "It's deleted." };
    if (isPublished(w)) return { skipped: hasUnpublishedChanges(w) ? "Already published - open it to publish its latest changes." : "Already published." };
    if (hasUnpublishedChanges(w)) return { skipped: "It has saved edits - open it and publish from the builder." };
    const issues = reviewIssues(w, ctx, refs) || [];
    if (issues.length) return { skipped: `${issues[0].message}${issues.length > 1 ? ` (+${issues.length - 1} more)` : ""}` };
    const up = upgradeLegacyWorkflow(w);
    const at = nowIso();
    const patch = { status: "active", updated_at: at, published_at: at };
    if (!Array.isArray(w.steps) || !Array.isArray(w.triggers)) {
      // legacy workflow: publish in the new shape so the builder and the engine agree
      Object.assign(patch, { triggers: up.triggers, steps: up.steps, trigger_types: up.trigger_types, trigger: null, actions: [], conditions: [], condition_match: "all", settings: up.settings });
    }
    await updateWorkflowDoc(accountId, w.id, patch, { current: w });
    // the VPS records the "Published" version itself when it publishes
    if (!workflowsOnVps(accountId)) saveVersion(accountId, { ...up, id: w.id }, "Published").catch(() => null);
    return null;
  };

  const unpublishOne = async (w) => {
    if (!isPublished(w)) return { skipped: "Already a draft." };
    await updateWorkflowDoc(accountId, w.id, { status: "draft", updated_at: nowIso() }, { current: w });
    return null;
  };

  const duplicateOne = (names) => async (w) => {
    const src = editableConfig(w);
    const name = copyName(src.name || w.name, names);
    names.push(name);
    const tz = lookups.timezone || undefined;
    const data = {
      ...emptyWorkflow({ name, subAccountId: accountId, ownerUid: uid, folderId: folderOf(w), timezone: tz }),
      description: w.description || "",
      settings: src.settings && typeof src.settings === "object" ? JSON.parse(JSON.stringify(src.settings)) : defaultSettings(tz),
      triggers: cloneTriggers(src.triggers),
      steps: cloneSteps(src.steps), // Go-to jumps point at the copies
      notes: Array.isArray(src.notes) ? JSON.parse(JSON.stringify(src.notes)) : [],
    };
    data.trigger_types = triggerTypesOf(data);
    await createWorkflowDoc(accountId, data);
    return null;
  };

  const moveOne = (target) => async (w) => {
    if (folderOf(w) === (target || null)) return { skipped: "Already in that folder." };
    await updateWorkflowDoc(accountId, w.id, { folder_id: target || null, updated_at: nowIso() }, { current: w });
    return null;
  };

  const deleteOne = async (w) => {
    const at = nowIso();
    await updateWorkflowDoc(accountId, w.id, { deleted_at: at, status: "draft", updated_at: at }, { current: w });
    return null;
  };

  const restoreOne = async (w) => {
    await updateWorkflowDoc(accountId, w.id, { deleted_at: null, status: "draft", folder_id: folderOf(w), updated_at: nowIso() }, { current: w });
    return null;
  };

  const doPublish = async (list) => {
    if (!canPublish) { toast.error(t("page.noPublishPermission")); return; }
    if (!ctx) { toast.message(t("page.stillChecking")); return; }
    const summary = await runBulk("Published", list, publishOne);
    // published, but something they need isn't set up yet (no phone number ...): say so
    const done = new Set((summary?.ok || []).map((r) => r.name));
    for (const w of new Set(list.filter((x) => done.has(x.name || t("list.stats.untitled"))).flatMap(warningsFor))) toast.warning(w, { duration: 12000 });
  };
  const doUnpublish = async (list) => {
    const published = list.filter(isPublished);
    if (!published.length) { toast.message(list.length === 1 ? t("page.alreadyDraft") : t("page.noneyPublished")); return; }
    const waiting = published.reduce((n, w) => n + workflowCounts(w).active, 0);
    const ok = await confirmAction({
      title: published.length === 1 ? t("page.unpublishOne", { name: published[0].name }) : t("page.unpublishN", { count: published.length }),
      description: waiting ? t("page.unpublishBodyWaiting", { count: waiting }) : t("page.unpublishBody"),
      confirmText: t("page.action.unpublish"),
      tone: "danger",
    });
    if (ok) runBulk("Unpublished", list, unpublishOne);
  };
  const doDuplicate = (list) => runBulk("Duplicated", list, duplicateOne(live.map((w) => w.name)));
  const doDelete = async (list) => {
    const n = list.length;
    const ok = await confirmAction({
      title: n === 1 ? t("page.deleteOne", { name: list[0].name }) : t("page.deleteN", { count: n }),
      description: t("page.deleteBody", { count: n }),
      confirmText: t("page.moveToDeleted"),
      tone: "danger",
    });
    if (ok) runBulk("Deleted", list, deleteOne);
  };
  const doRestore = (list) => runBulk("Restored", list, restoreOne);
  const doHardDelete = guard(async (w) => {
    if (!(await confirmAction({ title: t("page.purgeTitle", { name: w.name }), description: t("page.purgeBody"), confirmText: t("page.purgeConfirm"), tone: "danger" }))) return;
    await purgeWorkflowDoc(accountId, w.id);
    toast.success(t("page.purged"));
    await load();
  });
  const doMove = (ids, target) => {
    const list = workflows.filter((w) => ids.includes(w.id) && folderOf(w) !== (target || null));
    if (list.length) runBulk("Moved", list, moveOne(target));
  };

  const doExport = (list) => {
    if (lookups.loading) { toast.message(t("page.stillLoading")); return; }
    downloadJson(exportFileName(list), exportBundle(list, sourceLookups));
    toast.success(t("page.exported", { count: list.length }), { description: t("page.exportedBody") });
  };

  const doImport = guard(async (portables) => {
    const built = buildImportDocs(portables, sourceLookups, { subAccountId: accountId, ownerUid: uid, folderId, newId: newAutomationId });
    await createWorkflowDocs(accountId, built);
    setImportOpen(false);
    const missing = built.flatMap((b) => b.unresolved);
    toast.success(t("page.imported", { count: built.length }), {
      description: missing.length ? t("page.importedMissing", { what: describeUnresolved(missing) }) : undefined,
    });
    await load();
  });

  // ---- folders ---------------------------------------------------------------------
  const saveFolder = guard(async (name) => {
    if (folderDialog?.mode === "rename") await updateWorkflowFolder(accountId, folderDialog.folder.id, { name, updated_at: nowIso() });
    else await createWorkflowFolder(accountId, { name, folder_type: "workflow", sub_account_id: accountId, parent_id: folderId || null, created_at: nowIso(), updated_at: nowIso() });
    setFolderDialog(null);
    await load();
  }, { folder: true });

  const moveFolder = guard(async (folder, target) => {
    if ((folder.parent_id || null) === (target || null)) { setMoveDialog(null); return; }
    if (!canMoveFolder(folders, folder.id, target)) { toast.error(t("page.folderLoop")); return; }
    await updateWorkflowFolder(accountId, folder.id, { parent_id: target || null, updated_at: nowIso() });
    setMoveDialog(null);
    toast.success(t("page.folderMoved", { name: folder.name }));
    await load();
  }, { folder: true });

  const askDeleteFolder = guard(async (folder) => {
    const plan = folderDeletePlan(folders, workflows, folder.id, "move");
    if (!plan.empty) { setDeleteFolderDialog(folder); return; }
    if (!(await confirmAction({ title: t("list.folders.deleteTitle", { name: folder.name }), description: t("page.folderEmpty"), confirmText: t("list.folders.delete"), tone: "danger" }))) return;
    await deleteWorkflowFolder(accountId, folder.id);
    if (folderId === folder.id) setFolderId(folder.parent_id || null);
    await load();
  }, { folder: true });

  /** Move (or soft-delete) everything out first; the folder goes only when that all worked - never half-done. */
  const deleteFolder = guard(async (folder, mode) => {
    const plan = folderDeletePlan(folders, workflows, folder.id, mode);
    const writes = [
      ...plan.workflowPatches.map((p) => updateWorkflowDoc(accountId, p.id, p.patch, { current: workflows.find((w) => w.id === p.id) })),
      ...plan.folderPatches.map((p) => updateWorkflowFolder(accountId, p.id, p.patch)),
    ];
    const settled = await Promise.allSettled(writes);
    const failed = settled.filter((r) => r.status === "rejected");
    if (failed.length) {
      setDeleteFolderDialog(null);
      toast.error(t(mode === "delete" ? "page.folderKeptDelete" : "page.folderKeptMove", { count: failed.length }), { description: friendlyError(failed[0].reason) });
      await load();
      return;
    }
    for (const id of plan.folderDeletes) {
      try { await deleteWorkflowFolder(accountId, id); } catch (err) {
        setDeleteFolderDialog(null);
        toast.error(t("page.folderNotRemoved"), { description: friendlyError(err) });
        await load();
        return;
      }
    }
    setDeleteFolderDialog(null);
    if (folderId === folder.id || plan.folderDeletes.includes(folderId)) setFolderId(plan.parentId);
    toast.success(mode === "delete" ? t("page.folderDeletedWith", { count: plan.workflowPatches.length }) : t("page.folderDeletedUp"));
    await load();
  }, { folder: true });

  // ---- drag & drop (rows onto folders / breadcrumb) -----------------------------------
  const dragProps = (target) => (!canEdit ? {} : {
    onDragOver: (e) => {
      const types = Array.from(e.dataTransfer.types || []);
      if (!types.includes(DRAG_WORKFLOWS) && !types.includes(DRAG_FOLDER)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (dropTarget !== target) setDropTarget(target);
    },
    onDragLeave: () => setDropTarget(undefined),
    onDrop: (e) => {
      e.preventDefault();
      setDropTarget(undefined);
      const ids = e.dataTransfer.getData(DRAG_WORKFLOWS);
      const fid = e.dataTransfer.getData(DRAG_FOLDER);
      if (ids) { try { doMove(JSON.parse(ids), target); } catch { /* not ours */ } }
      else if (fid) { const f = folders.find((x) => x.id === fid); if (f && f.id !== target) moveFolder(f, target); }
    },
  });
  const startDragWorkflow = (e, w) => {
    const ids = selectedIds.has(w.id) ? [...selectedIds] : [w.id];
    e.dataTransfer.setData(DRAG_WORKFLOWS, JSON.stringify(ids));
    e.dataTransfer.effectAllowed = "move";
  };

  const toggleSort = (key) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: ["name", "trigger", "owner", "folder"].includes(key) ? "asc" : "desc" }));
  const allOnPage = pageRows.length > 0 && pageRows.every((w) => selectedIds.has(w.id));
  const toggleRow = (id) => setSelectedIds((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const reviewCount = reviewMap ? reviewMap.size : null;
  const colCount = showFolderColumn ? 13 : 12;

  return (
    <Page>
      <PageHeader
        title={t("page.title")}
        description={t("page.description")}
        actions={section === "workflows" && (
          <>
            {canEdit && listTab === "all" && (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setFolderDialog({ mode: "create" })}>
                <FolderPlus aria-hidden="true" /> {t("list.folders.new")}
              </Button>
            )}
            {canCreate && <AiWorkflowButton accountId={accountId} lookups={lookups} onUse={createFromAi} disabled={busy} />}
            {canCreate && (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" disabled={busy}>
                    <Plus aria-hidden="true" /> {t("page.create")} <ChevronDown aria-hidden="true" className="!size-3.5 opacity-70" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  <DropdownMenuItem onSelect={() => createWorkflow(null)}><Plus aria-hidden="true" className="h-4 w-4" /> {t("page.scratch")}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setRecipesOpen(true)}><BookOpen aria-hidden="true" className="h-4 w-4" /> {t("page.fromRecipe")}</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setImportOpen(true)}><Upload aria-hidden="true" className="h-4 w-4" /> {t("page.fromFile")}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {!canCreate && (
              <LockedButton variant="default" size="sm" icon={Plus} label={t("page.perm.create")} requestKey="automation:edit_workflows" accountId={accountId} reason={lockReason}>
                {t("page.create")}
              </LockedButton>
            )}
          </>
        )}
      >
        <PageTabs
          items={[
            { key: "workflows", label: t("page.title"), count: live.length || null },
            { key: "overview", label: t("page.overview") },
          ]}
          value={section}
          onChange={(id) => setParams(id === "workflows" ? {} : { view: id })}
        />
      </PageHeader>

      {section === "overview" ? (
        <WorkflowStats
          accountId={accountId}
          workflows={live}
          runs={recent.runs}
          runsError={recent.error}
          onReload={recent.reload}
          reviewCount={reviewCount || 0}
          onShowReview={() => { setListTab("review"); setParams({}); }}
        />
      ) : (
        <Section flush className="overflow-visible">
          {readOnly && (
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-2 text-[12.5px] text-ink-3">
              <Eye aria-hidden="true" className="h-3.5 w-3.5" />
              <span>{t("page.viewOnly")}</span>
              <RequestAccessButton variant="outline" size="sm" className="ml-auto h-7 px-2" accountId={accountId} requestKey="automation:edit_workflows" label={t("page.perm.edit")}>
                {t("page.requestEdit")}
              </RequestAccessButton>
            </div>
          )}
          <Toolbar className="border-b border-line px-4 py-3">
            <Segmented
              aria-label={t("page.which")}
              items={[
                { key: "all", label: t("page.tab.all") },
                { key: "review", label: `${t("page.tab.review")}${reviewCount === null ? " · …" : reviewCount ? ` · ${reviewCount}` : ""}` },
                { key: "deleted", label: t("page.tab.deleted") },
              ]}
              value={listTab}
              onChange={(id) => { setListTab(id); setFolderId(null); }}
            />
            <SearchInput value={search} onChange={setSearch} placeholder={t("page.search")} size="sm" className="w-full sm:w-72" />
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <label htmlFor="wf-status-filter" className="sr-only">{t("page.col.status")}</label>
              <NativeSelect id="wf-status-filter" size="sm" className="w-44" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="all">{t("page.allStatuses")}</option>
                <option value="published">{t("list.stats.published")}</option>
                <option value="draft">{t("list.stats.draft")}</option>
                <option value="changes">{t("page.unpublishedChangesOpt")}</option>
              </NativeSelect>
              <Popover open={filtersOpen} onOpenChange={setFiltersOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className={cn(advActive && "border-primary/40 bg-primary/10 text-blue-300 hover:bg-primary/15")}>
                    <Filter aria-hidden="true" className="!size-3.5" /> {t("page.filters")}{advActive ? ` · ${t("page.on")}` : ""}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-80 space-y-3 border-line-2 bg-surface-2 p-4">
                  <label className="block text-[12.5px] font-medium text-ink-2">{t("page.col.trigger")}
                    <NativeSelect className="mt-1" value={adv.trigger} onChange={(e) => setAdv({ ...adv, trigger: e.target.value })}>
                      <option value="">{t("page.anyTrigger")}</option>
                      {TRIGGER_CATALOG.map((g) => (
                        <optgroup key={g.group} label={groupLabel(g.group)}>{g.items.map((item) => <option key={item.type} value={item.type}>{item.label}</option>)}</optgroup>
                      ))}
                    </NativeSelect>
                  </label>
                  <div className="flex gap-2">
                    <label className="block flex-1 text-[12.5px] font-medium text-ink-2">{t("page.createdFrom")}<TextInput type="date" className="mt-1" value={adv.from} onChange={(e) => setAdv({ ...adv, from: e.target.value })} /></label>
                    <label className="block flex-1 text-[12.5px] font-medium text-ink-2">{t("runs.to")}<TextInput type="date" className="mt-1" value={adv.to} onChange={(e) => setAdv({ ...adv, to: e.target.value })} /></label>
                  </div>
                  <p className="text-[12px] text-ink-3">{t("page.filtersHint")}</p>
                </PopoverContent>
              </Popover>
              {advActive && (
                <Button variant="ghost" size="sm" onClick={() => setAdv({ trigger: "", from: "", to: "" })}><X aria-hidden="true" className="!size-3.5" /> {t("common:actions.clear")}</Button>
              )}
              <Button variant="outline" size="icon" className={cn("h-8 w-8", sort.key === "updated_at" && sort.dir === "desc" && "border-line-3 bg-surface-3")} title={t("page.sortRecent")} aria-label={t("page.sortRecent")} aria-pressed={sort.key === "updated_at" && sort.dir === "desc"} onClick={() => setSort({ key: "updated_at", dir: "desc" })}>
                <Clock aria-hidden="true" className="!size-3.5" />
              </Button>
              <Button variant="outline" size="icon" className={cn("h-8 w-8", flat && "border-line-3 bg-surface-3")} title={flat ? t("page.showFolders") : t("page.showFlat")} aria-label={t("page.showFlat")} aria-pressed={flat} onClick={() => setFlat((v) => !v)}>
                <List aria-hidden="true" className="!size-3.5" />
              </Button>
            </div>
          </Toolbar>

          {selectedIds.size > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-b border-line bg-surface-2 px-5 py-2 text-[13px] text-ink-2" role="region" aria-label={t("page.bulkActions")}>
              <span className="mr-2 font-medium tabular-nums text-ink">{t("page.selected", { count: selectedIds.size })}</span>
              {listTab === "deleted" ? (
                canEdit ? <Button variant="ghost" size="sm" className="h-7 px-2" disabled={busy} onClick={() => doRestore(selected)}><RotateCcw aria-hidden="true" className="!size-3.5" /> {t("page.action.restore")}</Button>
                  : <LockedButton variant="ghost" size="sm" className="h-7 px-2" icon={RotateCcw} label={t("page.perm.restore")} requestKey="automation:edit_workflows" accountId={accountId} reason={lockReason}>{t("page.action.restore")}</LockedButton>
              ) : (
                <>
                  {canPublish ? <Button variant="ghost" size="sm" className="h-7 px-2" disabled={busy || !ctx} title={!ctx ? t("page.checking") : undefined} onClick={() => doPublish(selected)}><Play aria-hidden="true" className="!size-3.5" /> {t("page.action.publish")}</Button>
                    : <LockedButton variant="ghost" size="sm" className="h-7 px-2" icon={Play} label={t("page.perm.publish")} requestKey="automation:publish_workflows" accountId={accountId} reason={lockReason}>{t("page.action.publish")}</LockedButton>}
                  {canEdit && <Button variant="ghost" size="sm" className="h-7 px-2" disabled={busy} onClick={() => doUnpublish(selected)}><Square aria-hidden="true" className="!size-3.5" /> {t("page.action.unpublish")}</Button>}
                  {canCreate && <Button variant="ghost" size="sm" className="h-7 px-2" disabled={busy} onClick={() => doDuplicate(selected)}><Copy aria-hidden="true" className="!size-3.5" /> {t("page.action.duplicate")}</Button>}
                  {canEdit && <Button variant="ghost" size="sm" className="h-7 px-2" disabled={busy} onClick={() => setMoveDialog({ workflowIds: [...selectedIds] })}><FolderInput aria-hidden="true" className="!size-3.5" /> {t("page.action.move")}</Button>}
                  <Button variant="ghost" size="sm" className="h-7 px-2" disabled={busy} onClick={() => doExport(selected)}><Download aria-hidden="true" className="!size-3.5" /> {t("page.action.export")}</Button>
                  {canCopyAcross && <Button variant="ghost" size="sm" className="h-7 px-2" disabled={busy} onClick={() => setCopyItems(selected)}><Share2 aria-hidden="true" className="!size-3.5" /> {t("page.action.copyAccounts")}</Button>}
                  {canDelete ? <Button variant="ghost" size="sm" className="h-7 px-2 text-red-300 hover:bg-red-500/10 hover:text-red-200" disabled={busy} onClick={() => doDelete(selected)}><Trash2 aria-hidden="true" className="!size-3.5" /> {t("page.action.delete")}</Button>
                    : <LockedButton variant="ghost" size="sm" className="h-7 px-2" icon={Trash2} label={t("page.perm.delete")} requestKey="automation:delete_workflows" accountId={accountId} reason={lockReason}>{t("page.action.delete")}</LockedButton>}
                </>
              )}
              <Button variant="ghost" size="sm" className="ml-auto h-7 px-2" onClick={() => setSelectedIds(new Set())}>{t("page.clearSelection")}</Button>
            </div>
          )}

          {inFolder && (folders.length > 0 || currentFolder) && (
            <nav className="flex flex-wrap items-center gap-1 px-5 pb-1 pt-3 text-[13px] text-ink-3" aria-label={t("page.folderPath")}>
              <button type="button" {...dragProps(null)} onClick={() => setFolderId(null)} className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:text-ink", !folderId && "font-medium text-ink-2", dropTarget === null && "bg-primary/20 text-ink")}>
                <Home aria-hidden="true" className="h-3.5 w-3.5" /> {t("list.folders.home")}
              </button>
              {crumbs.map((f, i) => (
                <span key={f.id} className="inline-flex items-center gap-1">
                  <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                  {i === crumbs.length - 1 ? (
                    <span className="px-1.5 font-medium text-ink-2" aria-current="page">{f.name}</span>
                  ) : (
                    <button type="button" {...dragProps(f.id)} onClick={() => setFolderId(f.id)} className={cn("rounded px-1.5 py-0.5 transition-colors hover:text-ink", dropTarget === f.id && "bg-primary/20 text-ink")}>{f.name}</button>
                  )}
                </span>
              ))}
              {canEdit && (subFolders.length > 0 || folders.length > 0) && <span className="ml-auto hidden text-[12px] text-ink-4 md:inline">{t("page.dragTip")}</span>}
            </nav>
          )}

          {loading ? (
            <TableSkeleton />
          ) : loadError ? (
            <EmptyState
              icon={Zap}
              title={t("page.loadFailed")}
              body={t("page.loadFailedBody")}
              action={<Button variant="outline" size="sm" onClick={load}><RotateCcw aria-hidden="true" className="!size-3.5" /> {t("common:actions.try_again")}</Button>}
            />
          ) : listTab === "review" && !reviewMap ? (
            <SkeletonTable rows={5} cols={6} label={t("page.checkingYours")} />
          ) : !pageRows.length && !subFolders.length ? (
            <EmptyState
              icon={needle ? Search : listTab === "deleted" ? Trash2 : listTab === "review" ? AlertTriangle : currentFolder ? Folder : Zap}
              title={needle ? t("page.empty.search", { q: needle }) : listTab === "deleted" ? t("page.empty.deleted") : listTab === "review" ? t("page.empty.review") : statusFilter !== "all" || advActive ? t("page.empty.filters") : currentFolder ? t("page.empty.folder") : t("page.empty.none")}
              body={needle ? t("page.empty.searchBody") : listTab === "deleted" ? t("page.empty.deletedBody") : listTab === "review" ? t("page.empty.reviewBody") : statusFilter !== "all" || advActive ? t("page.empty.filtersBody") : currentFolder ? (canEdit ? t("page.empty.folderBodyEdit") : t("page.empty.folderBody")) : canCreate ? t("page.empty.noneBodyCreate") : t("page.empty.noneBody")}
              action={!needle && listTab === "all" && statusFilter === "all" && !advActive && (canCreate ? (
                <>
                  <Button size="sm" disabled={busy} onClick={() => setRecipesOpen(true)}><BookOpen aria-hidden="true" className="!size-3.5" /> {t("page.browseRecipes")}</Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => setImportOpen(true)}><Upload aria-hidden="true" className="!size-3.5" /> {t("list.transfer.import")}</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => createWorkflow(null)}>{t("page.scratch")}</Button>
                </>
              ) : (
                <LockedButton size="sm" icon={Plus} label={t("page.perm.create")} requestKey="automation:edit_workflows" accountId={accountId} reason={lockReason}>{t("page.create")}</LockedButton>
              ))}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1240px] text-[13px]">
                <thead className="border-b border-line">
                  <tr>
                    <th scope="col" className="h-9 w-10 pl-5 pr-2 text-left">
                      <input type="checkbox" className="accent-[#2563eb]" aria-label={t("page.selectPage")} checked={allOnPage} onChange={() => setSelectedIds(allOnPage ? new Set() : new Set(pageRows.map((w) => w.id)))} />
                    </th>
                    <SortTh label={t("page.col.name")} k="name" sort={sort} onSort={toggleSort} className="min-w-[220px]" />
                    <SortTh label={t("page.col.status")} k="status" sort={sort} onSort={toggleSort} />
                    <SortTh label={t("page.col.trigger")} k="trigger" sort={sort} onSort={toggleSort} />
                    <SortTh label={t("runs.stats.enrolled")} k="enrolled" sort={sort} onSort={toggleSort} align="right" title={t("page.col.enrolledHint")} />
                    <SortTh label={t("runs.stats.active")} k="active" sort={sort} onSort={toggleSort} align="right" title={t("page.col.activeHint")} />
                    <SortTh label={t("runs.stats.completed")} k="completed" sort={sort} onSort={toggleSort} align="right" title={t("page.col.completedHint")} />
                    <SortTh label={t("page.col.goal")} k="goal" sort={sort} onSort={toggleSort} align="right" title={t("page.col.goalHint")} />
                    <SortTh label={t("runs.stats.failed")} k="failed" sort={sort} onSort={toggleSort} align="right" title={t("page.col.failedHint")} />
                    <SortTh label={t("page.col.updated")} k="updated_at" sort={sort} onSort={toggleSort} />
                    <SortTh label={t("page.col.owner")} k="owner" sort={sort} onSort={toggleSort} />
                    {showFolderColumn && <SortTh label={t("page.col.folder")} k="folder" sort={sort} onSort={toggleSort} />}
                    <th scope="col" className={cn(thClass, "w-12 pr-3")}><span className="sr-only">{t("runs.col.actions")}</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {subFolders.map((f) => {
                    const st = folderStats(folders, workflows, f.id);
                    return (
                      <tr
                        key={f.id}
                        draggable={canEdit}
                        onDragStart={(e) => { e.dataTransfer.setData(DRAG_FOLDER, f.id); e.dataTransfer.effectAllowed = "move"; }}
                        {...dragProps(f.id)}
                        className={cn("transition-colors hover:bg-surface-2", dropTarget === f.id && "bg-primary/15 outline outline-1 -outline-offset-1 outline-primary/50")}
                      >
                        <td className="pl-5 pr-2" />
                        <td className="px-3 py-2.5" colSpan={colCount - 2}>
                          <button type="button" onClick={() => setFolderId(f.id)} className="inline-flex items-center gap-2 font-medium text-ink transition-colors hover:text-blue-300">
                            <Folder aria-hidden="true" className="h-4 w-4 text-ink-3" /> {f.name || t("page.untitledFolder")}
                          </button>
                          <span className="ml-2 text-[12px] tabular-nums text-ink-3">
                            {t("list.folders.workflowsN", { count: st.total })}{st.subfolders ? ` · ${t("list.folders.foldersN", { count: st.subfolders })}` : ""}
                          </span>
                        </td>
                        <td className="pr-3 text-right">
                          <RowMenu
                            label={t("page.folderActions", { name: f.name })}
                            items={[
                              { label: t("page.action.open"), icon: Folder, onSelect: () => setFolderId(f.id) },
                              { label: t("page.action.rename"), icon: Pencil, onSelect: () => setFolderDialog({ mode: "rename", folder: f }), disabled: !canEdit, hidden: readOnly },
                              { label: t("page.action.moveToFolder"), icon: FolderInput, onSelect: () => setMoveDialog({ folder: f }), disabled: !canEdit, hidden: readOnly },
                              { separator: true, hidden: readOnly },
                              { label: t("list.folders.delete"), icon: Trash2, onSelect: () => askDeleteFolder(f), danger: true, disabled: !canEdit, hidden: readOnly },
                            ]}
                          />
                        </td>
                      </tr>
                    );
                  })}
                  {pageRows.map((w) => {
                    const issues = reviewMap?.get(w.id);
                    const counts = workflowCounts(w, failedRecent);
                    const deleted = Boolean(w.deleted_at);
                    const changes = hasUnpublishedChanges(w);
                    return (
                      <tr
                        key={w.id}
                        draggable={canEdit && !deleted}
                        onDragStart={(e) => startDragWorkflow(e, w)}
                        className={cn("transition-colors hover:bg-surface-2", selectedIds.has(w.id) && "bg-surface-2")}
                      >
                        <td className="pl-5 pr-2"><input type="checkbox" className="accent-[#2563eb]" aria-label={t("page.selectOne", { name: w.name || t("list.transfer.workflow") })} checked={selectedIds.has(w.id)} onChange={() => toggleRow(w.id)} /></td>
                        <td className="max-w-[320px] px-3 py-2.5">
                          {deleted ? <span className="font-medium text-ink-3">{w.name || t("list.stats.untitled")}</span> : (
                            <button type="button" onClick={() => openWorkflow(w)} className="block max-w-full truncate text-left font-medium text-ink underline-offset-2 hover:underline">{w.name || t("list.stats.untitled")}</button>
                          )}
                          {issues?.length ? (
                            <span className="mt-0.5 flex items-center gap-1 truncate text-[12px] font-medium text-amber-300" title={issues.map((i) => i.message).join("\n")}>
                              <AlertTriangle aria-hidden="true" className="h-3 w-3 shrink-0" />{t("page.tab.review")} · {issues[0].message}
                            </span>
                          ) : w.description ? <span className="mt-0.5 block truncate text-[12px] text-ink-3">{w.description}</span> : null}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5">
                          {deleted ? <Pill tone="red">{t("page.tab.deleted")}</Pill> : <StatusPill status={isPublished(w) ? "published" : "draft"}>{isPublished(w) ? t("list.stats.published") : t("list.stats.draft")}</StatusPill>}
                          {changes && !deleted && <span className="mt-1 block text-[11.5px] font-medium text-amber-300">{t("page.unpublishedChanges")}</span>}
                        </td>
                        <td className="max-w-[220px] truncate px-3 py-2.5 text-ink-2" title={triggerSummary(w)}>{triggerSummary(w)}</td>
                        <NumCell value={counts.enrolled} />
                        <NumCell value={counts.active} />
                        <NumCell value={counts.completed} />
                        <NumCell value={counts.goal} tone="green" />
                        <NumCell value={counts.failed} tone="red" />
                        <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ink-3">{formatDateTime(w.deleted_at || w.updated_at)}</td>
                        <td className="max-w-[160px] truncate px-3 py-2.5 text-ink-3">{ownerName(w, people) || "—"}</td>
                        {showFolderColumn && (
                          <td className="max-w-[180px] truncate px-3 py-2.5 text-ink-3">
                            {folderOf(w) ? <button type="button" className="truncate hover:text-ink" onClick={() => { setListTab("all"); setSearch(""); setFlat(false); setAdv({ trigger: "", from: "", to: "" }); setStatusFilter("all"); setFolderId(folderOf(w)); }}>{labelOf(w)}</button> : t("list.folders.home")}
                          </td>
                        )}
                        <td className="pr-3 text-right">
                          <RowMenu
                            label={t("page.rowActions", { name: w.name || t("list.transfer.workflow") })}
                            items={deleted ? [
                              { label: t("page.action.restore"), icon: RotateCcw, onSelect: () => doRestore([w]), locked: !canEdit && t("page.perm.edit") },
                              { label: t("page.action.purge"), icon: Trash2, onSelect: () => doHardDelete(w), danger: true, locked: !canDelete && t("page.perm.delete") },
                            ] : [
                              { label: readOnly ? t("page.action.open") : t("common:actions.edit"), icon: readOnly ? Eye : Pencil, onSelect: () => openWorkflow(w) },
                              isPublished(w)
                                ? (changes
                                  ? { label: t("page.action.publishChanges"), icon: Play, onSelect: () => openWorkflow(w), locked: !canPublish && t("page.perm.publish") }
                                  : { label: t("page.action.unpublish"), icon: Square, onSelect: () => doUnpublish([w]), disabled: !canEdit, hidden: readOnly })
                                : { label: t("page.action.publish"), icon: Play, onSelect: () => doPublish([w]), disabled: !ctx, locked: !canPublish && t("page.perm.publish") },
                              ...(isPublished(w) && changes ? [{ label: t("page.action.unpublish"), icon: Square, onSelect: () => doUnpublish([w]), disabled: !canEdit, hidden: readOnly }] : []),
                              { label: t("page.action.logs"), icon: List, onSelect: () => openWorkflow(w, "logs") },
                              { separator: true },
                              { label: t("page.action.duplicate"), icon: Copy, onSelect: () => doDuplicate([w]), disabled: !canCreate, hidden: readOnly },
                              { label: t("page.action.moveToFolder"), icon: FolderInput, onSelect: () => setMoveDialog({ workflowIds: [w.id] }), disabled: !canEdit, hidden: readOnly },
                              { label: t("page.action.exportFile"), icon: Download, onSelect: () => doExport([w]) },
                              { label: t("page.action.copyAccountsMenu"), icon: Share2, onSelect: () => setCopyItems([w]), hidden: !canCopyAcross },
                              { separator: true },
                              { label: t("page.action.delete"), icon: Trash2, onSelect: () => doDelete([w]), danger: true, locked: !canDelete && t("page.perm.delete") },
                            ]}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {!loading && !loadError && rows.length > 0 && (
            <Pagination page={page} pageSize={pageSize} total={rows.length} onPageChange={setPage} onPageSizeChange={setPageSize} pageSizes={[10, 20, 50, 100]} />
          )}
        </Section>
      )}

      <RecipePicker open={recipesOpen} onOpenChange={setRecipesOpen} onUse={(r) => createWorkflow(r)} busy={busy} ctx={ctx} />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} lookups={sourceLookups} folderLabel={currentFolder ? folderLabel(folders, folderId) : ""} onImport={doImport} busy={busy} />
      <FolderNameDialog
        open={Boolean(folderDialog)}
        onOpenChange={(v) => !v && setFolderDialog(null)}
        mode={folderDialog?.mode}
        initialName={folderDialog?.folder?.name || ""}
        parentLabel={currentFolder ? folderLabel(folders, folderId) : t("list.folders.home")}
        onSave={saveFolder}
        busy={busy}
      />
      <FolderPickerDialog
        open={Boolean(moveDialog)}
        onOpenChange={(v) => !v && setMoveDialog(null)}
        title={moveDialog?.folder ? t("page.moveFolder", { name: moveDialog.folder.name }) : t("page.moveWorkflows", { count: moveDialog?.workflowIds?.length || 0 })}
        folders={folders}
        excludeIds={moveDialog?.folder ? [moveDialog.folder.id] : []}
        currentId={moveDialog?.folder ? moveDialog.folder.parent_id || null : (() => {
          const list = workflows.filter((w) => moveDialog?.workflowIds?.includes(w.id));
          const first = list[0] ? folderOf(list[0]) : null;
          return list.every((w) => folderOf(w) === first) ? first : undefined;
        })()}
        busy={busy}
        onPick={(target) => {
          if (moveDialog?.folder) moveFolder(moveDialog.folder, target);
          else { const ids = moveDialog.workflowIds; setMoveDialog(null); doMove(ids, target); }
        }}
      />
      <DeleteFolderDialog
        open={Boolean(deleteFolderDialog)}
        onOpenChange={(v) => !v && setDeleteFolderDialog(null)}
        folder={deleteFolderDialog}
        stats={deleteFolderDialog ? folderStats(folders, workflows, deleteFolderDialog.id) : null}
        parentLabel={deleteFolderDialog?.parent_id ? folderLabel(folders, deleteFolderDialog.parent_id) : t("list.folders.home")}
        canDeleteWorkflows={canDelete}
        busy={busy}
        onConfirm={(mode) => deleteFolder(deleteFolderDialog, mode)}
      />
      {copyItems && (
        <CopyToAccountsDialog
          open
          onOpenChange={(v) => !v && setCopyItems(null)}
          items={copyItems.map((w) => ({ workflow: w, sourceAccountId: accountId }))}
          excludeAccountId={accountId}
          ownerUid={uid}
          sourceLookups={lookups.loading ? {} : { [accountId]: sourceLookups }}
          onDone={() => setSelectedIds(new Set())}
        />
      )}
      <BulkResultDialog result={bulkResult} onOpenChange={(v) => !v && setBulkResult(null)} />
    </Page>
  );
}
