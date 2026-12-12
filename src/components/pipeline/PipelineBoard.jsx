import { useState, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import confetti from "canvas-confetti";
import { toast } from "sonner";
import {
  Plus,
  ChevronDown,
  Upload,
  LayoutGrid,
  List as ListIcon,
  MoreHorizontal,
  Settings as SettingsIcon,
  SlidersHorizontal,
  KanbanSquare,
  ChevronRight,
  SearchX,
  Check,
  RefreshCw,
  FileSpreadsheet,
  AlertTriangle,
  SquareCheck,
  Pencil,
  Layers,
  Eye,
  Lock
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonBoard, SkeletonGroup, SkeletonTable } from "@/components/ui/skeleton";
import LockedButton from "@/components/access/LockedButton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";

import BottomStatusDropDock from "./BottomStatusDropDock";
import OpportunityModal from "./OpportunityModal";
import PipelineManagerModal from "./PipelineManagerModal";
import EmptyOpportunitiesState from "./EmptyOpportunitiesState";
import CustomizeCardDrawer from "./CustomizeCardDrawer";
import ImportOpportunitiesModal from "./ImportOpportunitiesModal";
import ForecastTab from "./ForecastTab";
import PipelinesTab from "./PipelinesTab";
import BulkActionsTab from "./BulkActionsTab";
import LostReasonDialog from "./LostReasonDialog";
import { useCardConfig } from "./card/useCardConfig";

import { useBoardData, loadErrorMessage } from "./board/useBoardData";
import FilterBar, { StatusFilterMenu, ActiveFilterChips } from "./board/FilterBar";
import SortMenu from "./board/SortMenu";
import SavedViews from "./board/SavedViews";
import KanbanView, { COLUMN_PAGE } from "./board/KanbanView";
import ListView from "./board/ListView";
import BulkActionBar from "./board/BulkActionBar";
import {
  DEFAULT_FILTERS,
  normalizeFilters,
  normalizeSort,
  applyFilters,
  searchDeals,
  sortDeals,
  groupByStage,
  countActiveFilters,
  buildDealsCsv,
  downloadTextFile,
  slugForFile
} from "./board/boardModel";
import { writeErrorMessage } from "./board/bulkOps";
import { startDealsJob, followBulkAction } from "@/lib/bulkActions";
import { startContactsJob } from "@/lib/contactsWrite";

import { cn } from "@/lib/utils";
import { Page, PageHeader, PageTabs, Segmented, Section, Toolbar, EmptyState, SearchInput } from "@/components/app/kit";
import { pgCreateDeal, pgUpdateDeal, pgUndoDeal, pgDeleteDeal, pgCreatePipeline, pgUpdatePipeline, pgSetDefaultPipeline, pgDeletePipeline } from "@/lib/opportunitiesApi";
import { cleanData } from "@/lib/cleanData";
import { useAuth } from "@/lib/AuthContext";
import { confirmAction } from "@/components/app/confirm";
import { lostReasonsFor } from "@/lib/crmModel";
import { canPerform, getScopedUser } from "@/lib/permissions";
import {
  dealWriteFields,
  dealProbability,
  findStage,
  formatMoney,
  normalizeStages,
  validateStages,
  countDeals,
  subscribeDeals
} from "@/lib/pipelineOps";

const NO_EDIT = () => tr("pipeline:board.page.no_edit");
const NO_DELETE = () => tr("pipeline:modal.opps.no_delete_permission");
const NO_PIPELINES = () => tr("pipeline:board.page.no_pipelines");
const plural = (n) => tr("pipeline:board.page.count", { count: n });
const STATUS_ACTIVITY = { won: "Marked Won", lost: "Marked Lost", abandoned: "Marked Abandoned", open: "Reopened" }; // i18n-ignore: stored activity titles (data)
// Fields put back exactly as they were when a change is undone (not stamped with "now" again).
const EXACT_ON_UNDO = ["last_stage_change", "last_status_change", "won_at", "lost_at", "lost_reason", "lost_note", "probability"];

function readPrefs(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") || {};
  } catch {
    return {};
  }
}

export default function PipelineBoard({
  accountId = null,
  title = null,
  accountPicker = null
}) {
  const { t } = useTranslation("pipeline");
  const pageTitle = title ?? t("board.page.tabs.opportunities");
  const { user } = useAuth();
  const uid = user?.uid || null;

  // Last used pipeline, filters, sort and view, per person and sub-account.
  const prefsKey = `opp_board_prefs_${uid || "anon"}_${accountId || "none"}`;
  const [initialPrefs] = useState(() => readPrefs(prefsKey));

  // ?tab=bulk-actions (the floating Bulk Actions tray links here) opens that tab.
  const [activeTab, setActiveTab] = useState(() => (/^bulk[-_]actions$/.test(new URLSearchParams(window.location.search).get("tab") || "") ? "bulk_actions" : "opportunities"));
  const [activePipelineId, setActivePipelineId] = useState(initialPrefs.pipelineId || null);
  const [boardView, setBoardView] = useState(initialPrefs.view === "list" ? "list" : "kanban");
  const [searchQuery, setSearchQuery] = useState("");
  const [filters, setFiltersState] = useState(() => normalizeFilters(initialPrefs.filters || DEFAULT_FILTERS));
  const [sort, setSortState] = useState(() => normalizeSort(initialPrefs.sort));
  const [activeViewId, setActiveViewId] = useState(initialPrefs.viewId || null);

  useEffect(() => {
    try {
      localStorage.setItem(prefsKey, JSON.stringify({ pipelineId: activePipelineId, view: boardView, filters, sort, viewId: activeViewId }));
    } catch {
      /* storage full or blocked: preferences are a convenience only */
    }
  }, [prefsKey, activePipelineId, boardView, filters, sort, activeViewId]);

  const setFilters = (next) => { setFiltersState(normalizeFilters(next)); setActiveViewId(null); };
  const setSort = (next) => { setSortState(normalizeSort(next)); setActiveViewId(null); };

  const data = useBoardData({ accountId, user, activePipelineId });
  const {
    subAccount, currency, agencyId, pipelines, activePipeline, defaultPipeline, assignees, customFields, dropLegacy, retry
  } = data;
  const rawDeals = data.deals;

  // Permissions (same helper as the other pages): viewers and staff without the opportunity permissions get a read-only board.
  const scopedUser = useMemo(() => getScopedUser(user, accountId), [user, accountId]);
  const canCreate = canPerform(scopedUser, "opportunities", "create");
  const canEdit = canPerform(scopedUser, "opportunities", "edit");
  const canDelete = canPerform(scopedUser, "opportunities", "delete");
  const canManagePipelines = canEdit;
  const canCreatePipeline = canEdit && canCreate;
  const canDeletePipeline = canEdit && canDelete;
  // Locked actions stay visible with a lock and a way to ask for them, instead of disappearing.
  const lockReason = scopedUser?.isViewer ? "Viewers can look but not change anything." : undefined;
  const pipelineLockKey = canEdit ? "opportunities:create_deals" : "opportunities:edit_deals";

  // Card layout (Customize Card): per person and sub-account, saved on their profile (card/useCardConfig).
  const { cardConfig, saveCardConfig: handleSaveCardConfig } = useCardConfig(accountId, uid);

  // Modals & dialogs
  const [showOpportunityModal, setShowOpportunityModal] = useState(false);
  const [editingDeal, setEditingDeal] = useState(null);
  const [prefilledStage, setPrefilledStage] = useState(null);
  const [modalTab, setModalTab] = useState("details");
  const [manager, setManager] = useState({ open: false, mode: "edit", pipeline: null });
  const [showManageFields, setShowManageFields] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [pipelineDropdownOpen, setPipelineDropdownOpen] = useState(false);
  const [lostPrompt, setLostPrompt] = useState(null); // { deal } or { bulk: true }

  // Drag & drop
  const [draggingDeal, setDraggingDeal] = useState(null);
  const [dragOverStageId, setDragOverStageId] = useState(null);
  const [dragOverStatusTarget, setDragOverStatusTarget] = useState(null);

  // Selection & bulk
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkProgress, setBulkProgress] = useState(null);
  const [historyKey, setHistoryKey] = useState(0);
  const [columnLimits, setColumnLimits] = useState({});

  /* ── derived data ─────────────────────────────────────────────────────────────────────────────── */

  const stages = useMemo(() => activePipeline?.stages || [], [activePipeline]);
  const pipelineById = useMemo(() => new Map(pipelines.map((p) => [p.id, p])), [pipelines]);
  const assigneesById = useMemo(() => new Map(assignees.map((a) => [a.id, a])), [assignees]);
  const lostReasons = useMemo(() => lostReasonsFor(activePipeline, subAccount), [activePipeline, subAccount]);
  const rawById = useMemo(() => new Map(rawDeals.map((d) => [d.id, d])), [rawDeals]);

  // Show each deal under its current stage name (resolved by stage_id first, so a renamed stage still matches).
  const pipelineDeals = useMemo(
    () => rawDeals.map((d) => {
      const st = findStage(d, stages);
      return st && st.name !== d.stage ? { ...d, stage: st.name } : d;
    }),
    [rawDeals, stages]
  );
  const now = useMemo(() => Date.now(), [rawDeals]);
  const searched = useMemo(() => searchDeals(pipelineDeals, searchQuery), [pipelineDeals, searchQuery]);
  const filtered = useMemo(
    () => applyFilters(searched, filters, { uid, stages, customFields, now }),
    [searched, filters, uid, stages, customFields, now]
  );
  const sorted = useMemo(() => sortDeals(filtered, sort, { stages, now }), [filtered, sort, stages, now]);
  const columns = useMemo(() => groupByStage(sorted, stages), [sorted, stages]);
  const totals = useMemo(() => {
    let total = 0;
    let weighted = 0;
    for (const d of sorted) {
      const v = Number(d.value) || 0;
      total += v;
      weighted += (v * dealProbability(d, stages)) / 100;
    }
    return { total, weighted };
  }, [sorted, stages]);
  const tagOptions = useMemo(() => [...new Set(pipelineDeals.flatMap((d) => (Array.isArray(d.tags) ? d.tags : [])).map((x) => String(x).trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [pipelineDeals]);
  const sourceOptions = useMemo(() => [...new Set(pipelineDeals.map((d) => String(d.source || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [pipelineDeals]);
  const narrowed = Boolean(searchQuery.trim()) || countActiveFilters(filters) > 0;

  // Selection only holds deals of the open pipeline.
  useEffect(() => {
    setSelectedIds((prev) => {
      if (!prev.size) return prev;
      const next = new Set([...prev].filter((id) => rawById.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [rawById]);
  useEffect(() => {
    setSelectedIds(new Set());
    setSelectMode(false);
    setColumnLimits({});
  }, [activePipeline?.id]);
  const selectedDeals = useMemo(() => [...selectedIds].map((id) => rawById.get(id)).filter(Boolean), [selectedIds, rawById]);

  // The Pipelines tab shows counts and totals for every pipeline: listen to all deals only while it is open.
  const [allDeals, setAllDeals] = useState(null);
  useEffect(() => {
    if (activeTab !== "pipelines" || !accountId) {
      setAllDeals(null);
      return undefined;
    }
    return subscribeDeals({
      accountId,
      uid,
      restricted: data.restricted,
      onChange: setAllDeals,
      onError: (err) => console.warn("Pipeline totals could not be loaded:", err?.code || err)
    });
  }, [activeTab, accountId, uid, data.restricted]);
  const clearSelection = () => setSelectedIds(new Set());
  const toggleSelect = (id) => setSelectedIds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const setManySelected = (ids, on) => setSelectedIds((prev) => {
    const next = new Set(prev);
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
    return next;
  });

  /* ── writes ──────────────────────────────────────────────────────────────────────────────────── */

  // Deferred callbacks (undo buttons in toasts) must see the latest data, not the render they were created in.
  const latest = useRef({});
  latest.current = { rawById, pipelines, pipelineById, activePipeline, currency, agencyId };
  // Every write goes through the VPS API (src/lib/opportunitiesApi.js); the API applies dealWriteFields.

  const pipelineOf = (deal, patch = {}) => {
    const { pipelineById: byId, activePipeline: active } = latest.current;
    return byId.get(patch.pipeline_id || deal?.pipeline_id) || active;
  };

  // The server writes the opportunity timeline entries from the deal change itself (events/opportunityHandlers.js).
  const logActivity = () => {};

  /**
   * Writes one deal change through dealWriteFields. A legacy `Opportunity` doc is migrated on edit (the Deal is written
   * under the same id, the old doc deleted). `exact` overrides fields after dealWriteFields (used by undo).
   */
  const writeDeal = async (deal, patch, { exact = null } = {}) => {
    const prev = latest.current.rawById.get(deal.id) || deal;
    const fields = { ...dealWriteFields(prev, patch, pipelineOf(prev, patch), { currency: latest.current.currency }), ...(exact || {}) };
    // An undo also puts the server-kept times back (restore_times), so "days in stage" and won / lost dates are as before.
    if (exact) await pgUndoDeal(accountId, prev.id, patch, exact);
    else await pgUpdateDeal(accountId, prev.id, patch);
    return { prev, fields };
  };

  /** Puts back exactly the fields one change touched, on that one deal only. */
  const undoChange = async (prev, fields, message) => {
    const current = latest.current.rawById.get(prev.id) || { ...prev, ...fields, _legacy: false };
    const revert = {};
    for (const k of Object.keys(fields)) {
      if (["updated_at", "created_at", "currency"].includes(k)) continue;
      if (k === "pipeline_id" && !prev.pipeline_id) continue;
      revert[k] = prev[k] ?? null;
    }
    const exact = {};
    for (const k of EXACT_ON_UNDO) if (k in revert) exact[k] = revert[k];
    try {
      await writeDeal(current, revert, { exact });
      toast.success(message || t("board.page.undone"), { description: prev.title });
      const stage = findStage(prev, pipelineOf(prev)?.stages || []);
      logActivity(prev, `Opportunity Change Undone: ${prev.title}`, "status" in revert ? `Status set back to ${prev.status || "open"}` : `Moved back to "${stage?.name || prev.stage || "previous stage"}"`);
    } catch (err) {
      console.error("Undo failed:", err);
      toast.error(writeErrorMessage(err, "undo"));
    }
  };
  const undoRef = useRef(undoChange);
  undoRef.current = undoChange;
  const undoAction = (prev, fields, message) => ({ label: t("common:actions.undo"), onClick: () => undoRef.current(prev, fields, message) });

  const moveDealToStage = async (deal, stageOrName) => {
    if (!deal) return;
    if (!canEdit) { toast.error(NO_EDIT()); return; }
    const stage = typeof stageOrName === "object" && stageOrName ? stageOrName : stages.find((s) => s.name === stageOrName);
    if (!stage) return;
    const raw = rawById.get(deal.id) || deal;
    const from = findStage(raw, stages);
    if (from?.id === stage.id) return;
    try {
      const { prev, fields } = await writeDeal(raw, { stage_id: stage.id, stage: stage.name });
      toast.success(t("board.page.moved_to", { stage: stage.name }), { description: raw.title, duration: 8000, action: undoAction(prev, fields, t("board.page.moved_back", { stage: from?.name || prev.stage || t("board.page.its_stage") })) });
      logActivity(raw, `Opportunity Moved: ${raw.title}`, `Stage changed${from ? ` from "${from.name}"` : ""} to "${stage.name}"`, { from_stage_id: from?.id || null, to_stage_id: stage.id });
    } catch (err) {
      console.error("Move failed:", err);
      toast.error(writeErrorMessage(err, "move"));
    }
  };

  const applyStatus = async (deal, newStatus, extra = {}) => {
    const raw = rawById.get(deal.id) || deal;
    const patch = { status: newStatus };
    if (newStatus === "lost") {
      patch.lost_reason = extra.lost_reason || null;
      patch.lost_note = extra.lost_note || null;
    }
    // Older builds forced 0 / 100 on close; a reopened deal follows its stage's probability again.
    if (newStatus === "open" && (raw.probability === 0 || raw.probability === 100)) patch.probability = null;
    try {
      const { prev, fields } = await writeDeal(raw, patch);
      const undo = { duration: 8000, action: undoAction(prev, fields, t("board.page.status_back", { status: t(`board.page.status_lc.${prev.status || "open"}`, { defaultValue: prev.status || "open" }) })) };
      if (newStatus === "won") {
        confetti({ particleCount: 90, spread: 60, origin: { y: 0.7 } });
        toast.success(t("board.page.won"), { description: `${raw.title} · ${formatMoney(raw.value, raw.currency || currency)}`, ...undo });
      } else if (newStatus === "lost") {
        toast.success(t("board.page.lost"), { description: patch.lost_reason ? t("board.page.reason", { reason: patch.lost_reason }) : raw.title, ...undo });
      } else if (newStatus === "abandoned") {
        toast.success(t("board.page.abandoned"), { description: raw.title, ...undo });
      } else {
        toast.success(t("board.page.reopened"), { description: raw.title, ...undo });
      }
      logActivity(raw, `Opportunity ${STATUS_ACTIVITY[newStatus]}: ${raw.title}`,
        newStatus === "lost" && patch.lost_reason ? `Lost reason: ${patch.lost_reason}${patch.lost_note ? ` - ${patch.lost_note}` : ""}` : `Status set to ${newStatus}`);
    } catch (err) {
      console.error("Status change failed:", err);
      toast.error(writeErrorMessage(err, "status"));
    }
  };

  /** "Lost" always asks for a reason first. */
  const requestStatusChange = (deal, newStatus) => {
    if (!deal) return;
    if (!canEdit) { toast.error(NO_EDIT()); return; }
    const raw = rawById.get(deal.id) || deal;
    if (String(raw.status || "open").toLowerCase() === newStatus) return;
    if (newStatus === "lost") { setLostPrompt({ deal: raw }); return; }
    applyStatus(raw, newStatus);
  };

  // Delete one deal (callers confirm first; the modal confirms itself).
  const handleDeleteDeal = async (dealId) => {
    if (!canDelete) { toast.error(NO_DELETE()); return; }
    const raw = rawById.get(dealId);
    try {
      await pgDeleteDeal(accountId, dealId);
      toast.success(t("modal.opps.deleted"), { description: raw?.title });
    } catch (err) {
      console.error("Delete failed:", err);
      toast.error(writeErrorMessage(err, "delete"));
    }
  };

  const confirmAndDeleteDeal = async (deal) => {
    if (!deal) return;
    if (!canDelete) { toast.error(NO_DELETE()); return; }
    const ok = await confirmAction({
      title: t("modal.window.delete_title", { title: deal.title || t("modal.window.this_opportunity") }),
      description: t("modal.window.delete_body"),
      confirmText: t("modal.window.delete_confirm"),
      tone: "danger"
    });
    if (ok) handleDeleteDeal(deal.id);
  };

  /* ── drag & drop ─────────────────────────────────────────────────────────────────────────────── */

  const handleDragStart = (e, deal) => {
    if (!canEdit || selectMode) { e.preventDefault(); return; }
    setDraggingDeal(deal);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", deal.id);
  };
  const resetDrag = () => {
    setDraggingDeal(null);
    setDragOverStageId(null);
    setDragOverStatusTarget(null);
  };
  const handleStageDragOver = (e, stageId) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverStageId !== stageId) setDragOverStageId(stageId);
    if (dragOverStatusTarget) setDragOverStatusTarget(null);
  };
  const handleStageDragLeave = (e, stageId) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setDragOverStageId((curr) => (curr === stageId ? null : curr));
  };
  const dealFromDrop = (e) => {
    const dealId = e.dataTransfer?.getData("text/plain") || draggingDeal?.id;
    return rawById.get(dealId) || draggingDeal;
  };
  const handleDropOnStage = (e, stage) => {
    e.preventDefault();
    e.stopPropagation();
    const target = dealFromDrop(e);
    resetDrag();
    moveDealToStage(target, stage);
  };
  const handleStatusDockDragOver = (e, key) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverStatusTarget !== key) setDragOverStatusTarget(key);
    if (dragOverStageId) setDragOverStageId(null);
  };
  const handleStatusDockDragLeave = (e, key) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setDragOverStatusTarget((curr) => (curr === key ? null : curr));
  };
  const handleDropOnStatusDock = (e, key) => {
    e.preventDefault();
    e.stopPropagation();
    const target = dealFromDrop(e);
    resetDrag();
    if (key === "delete") confirmAndDeleteDeal(target);
    else requestStatusChange(target, key);
  };

  /* ── opportunity modal ───────────────────────────────────────────────────────────────────────── */

  const openAddDealModal = (stage = null) => {
    if (!canCreate) { toast.error(t("board.page.no_add")); return; }
    setEditingDeal(null);
    setPrefilledStage(stage?.name || stages[0]?.name || null);
    setModalTab("details");
    setShowOpportunityModal(true);
  };

  /** `tab` comes from the card's quick actions ("notes", "tasks", "appointments", "activity"). */
  const openEditDealModal = (deal, tab = "details") => {
    setEditingDeal(deal);
    setPrefilledStage(null);
    setModalTab(typeof tab === "string" ? tab : "details");
    setShowOpportunityModal(true);
  };

  // Save from the opportunity modal: every write goes through dealWriteFields with the deal's own pipeline.
  const handleSaveDeal = async (payload) => {
    const { id: payloadId, sub_account_id: _s, agency_id: _a, _legacy: _l, ...fields } = payload || {};
    try {
      if (payloadId) {
        if (!canEdit) throw Object.assign(new Error(NO_EDIT()), { code: "permission-denied" });
        const prev = rawById.get(payloadId) || editingDeal || { id: payloadId };
        const prevPipeline = pipelineOf(prev);
        const prevStage = findStage(prev, prevPipeline?.stages || []);
        const { fields: written } = await writeDeal(prev, fields);
        const nextPipeline = pipelineOf(prev, written);
        const label = written.title || prev.title || "Opportunity"; // i18n-ignore: activity log text (data)
        if ((written.pipeline_id && written.pipeline_id !== prev.pipeline_id && prev.pipeline_id) || (written.stage_id && written.stage_id !== prevStage?.id)) {
          const dest = nextPipeline && nextPipeline.id !== prevPipeline?.id ? `${nextPipeline.name} › ${written.stage}` : written.stage;
          logActivity({ ...prev, ...written }, `Opportunity Moved: ${label}`, `Stage changed${prevStage ? ` from "${prevStage.name}"` : ""} to "${dest}"`, { from_stage_id: prevStage?.id || null, to_stage_id: written.stage_id || null });
        }
        const prevStatus = String(prev.status || "open").toLowerCase();
        if (written.status && written.status !== prevStatus) {
          logActivity({ ...prev, ...written }, `Opportunity ${STATUS_ACTIVITY[written.status] || "Updated"}: ${label}`,
            written.status === "lost" && written.lost_reason ? `Lost reason: ${written.lost_reason}${written.lost_note ? ` - ${written.lost_note}` : ""}` : `Status set to ${written.status}`);
          if (written.status === "won") confetti({ particleCount: 90, spread: 60, origin: { y: 0.7 } });
        }
        toast.success(t("modal.opps.updated"), nextPipeline && activePipeline && nextPipeline.id !== activePipeline.id ? { description: t("board.page.moved_pipeline", { name: nextPipeline.name }) } : undefined);
      } else {
        if (!canCreate) throw Object.assign(new Error("No permission"), { code: "permission-denied" }); // i18n-ignore: replaced by writeErrorMessage
        const pipeline = pipelineById.get(fields.pipeline_id) || activePipeline;
        // "Only assigned data" staff must own what they create (firestore.rules), or they could not see it afterwards.
        const ownerFix = data.restricted && fields.owner_id !== uid
          ? { owner_id: uid, owner_name: user?.displayName || user?.full_name || user?.email || null }
          : {};
        const dataToWrite = cleanData({
          ...dealWriteFields(null, { ...fields, ...ownerFix, pipeline_id: fields.pipeline_id || pipeline?.id || "" }, pipeline, { currency }),
          sub_account_id: accountId,
          agency_id: agencyId,
          created_by: uid
        });
        await pgCreateDeal(accountId, { ...fields, ...ownerFix, pipeline_id: fields.pipeline_id || pipeline?.id || undefined });
        const hiddenByFilter = applyFilters([dataToWrite], filters, { uid, stages, customFields, now: Date.now() }).length === 0;
        toast.success(t("modal.opps.created"), pipeline && activePipeline && pipeline.id !== activePipeline.id
          ? { description: t("board.page.saved_in", { name: pipeline.name }) }
          : hiddenByFilter ? { description: t("board.page.hidden") } : undefined);
      }
    } catch (err) {
      console.error("Save opportunity error:", err);
      toast.error(writeErrorMessage(err, payloadId ? "save" : "add"));
      throw err;
    }
  };

  /* ── pipelines ───────────────────────────────────────────────────────────────────────────────── */

  const openCreatePipeline = () => {
    if (!canCreatePipeline) { toast.error(NO_PIPELINES()); return; }
    setManager({ open: true, mode: "create", pipeline: null });
  };
  const openEditPipeline = (pipe) => {
    if (!canManagePipelines) { toast.error(NO_PIPELINES()); return; }
    setManager({ open: true, mode: "edit", pipeline: pipe || activePipeline });
  };

  /*
   * The pipeline manager and the Pipelines tab run the whole delete flow themselves (usePipelineDelete in
   * manage/DeletePipelineDialog.jsx: count, ask where the opportunities go, move them, confirm, pick a new default)
   * and the manager handles stage moves / renames around a save. These handlers are the single Firestore steps they
   * call: they throw on failure and those screens show the message.
   */
  const noPipelinePermission = () => Object.assign(new Error(NO_PIPELINES()), { code: "permission-denied" });

  // Save from the pipeline manager.
  const handleSavePipeline = async (pipelineData) => {
    if (!canManagePipelines) throw noPipelinePermission();
    const { id, sub_account_id: _s, agency_id: _a, created_at: _c, moves, ...rest } = pipelineData || {};
    if (!id) throw new Error(t("board.page.gone"));
    const before = pipelineById.get(id);
    const nextStages = normalizeStages(rest.stages || before?.stages || []);
    const problem = validateStages(nextStages);
    if (problem) throw new Error(problem);
    {
      // Deleted stages' moves go with the save; the server starts the stage job (renames too) -> { pipeline, actionId? }
      return pgUpdatePipeline(accountId, id, { name: String(rest.name || "").trim() || before?.name || "Pipeline", stages: nextStages, ...(Array.isArray(rest.lost_reasons) ? { lost_reasons: rest.lost_reasons } : {}), ...(Array.isArray(moves) && moves.length ? { moves } : {}) }); // i18n-ignore: stored pipeline name fallback (data)
    }
  };

  // Create from the pipeline manager, then open the new pipeline on the board.
  const handleCreatePipeline = async (pipelineData) => {
    if (!canCreatePipeline) throw noPipelinePermission();
    const { id: _id, sub_account_id: _s, agency_id: _a, is_default: _d, ...rest } = pipelineData || {};
    const nextStages = normalizeStages(rest.stages || []);
    const problem = validateStages(nextStages);
    if (problem) throw new Error(problem);
    const nowIso = new Date().toISOString();
    const ref = await pgCreatePipeline(accountId, { name: String(rest.name || "").trim() || "New Pipeline", stages: nextStages, lost_reasons: Array.isArray(rest.lost_reasons) ? rest.lost_reasons : [] }); // i18n-ignore: stored pipeline name fallback (data)
    setActivePipelineId(ref.id);
    setActiveTab("opportunities");
    return { id: ref.id };
  };

  // Duplicate (Pipelines tab menu): same stages with new ids, no opportunities. Shows its own messages.
  const handleDuplicatePipeline = async (source) => {
    if (!canCreatePipeline) { toast.error(NO_PIPELINES()); return; }
    try {
      const { id: _id, is_default: _d, created_at: _c, updated_at: _u, sub_account_id: _s, agency_id: _a, created_via: _v, ...rest } = source || {};
      const nowIso = new Date().toISOString();
      const name = t("board.page.copy_name", { name: source?.name || t("board.page.pipeline") });
      const ref = await pgCreatePipeline(accountId, { name, stages: source?.stages || [], fresh_ids: true, lost_reasons: Array.isArray(source?.lost_reasons) ? source.lost_reasons : [] });
      toast.success(t("board.page.created_named", { name }), {
        description: t("board.page.same_stages"),
        action: { label: t("common:actions.open"), onClick: () => { setActivePipelineId(ref.id); setActiveTab("opportunities"); } }
      });
    } catch (err) {
      console.error("Duplicate pipeline failed:", err);
      toast.error(writeErrorMessage(err, "duplicate"));
    }
  };

  // Make one pipeline the default (exactly one is_default). Shows success / error and rethrows for the delete flow.
  const handleSetDefaultPipeline = async (pipelineId) => {
    if (!canManagePipelines) {
      toast.error(NO_PIPELINES());
      throw noPipelinePermission();
    }
    const target = latest.current.pipelineById.get(pipelineId);
    try {
      await pgSetDefaultPipeline(accountId, pipelineId);
      toast.success(t("board.page.now_default", { name: target?.name || t("board.page.pipeline") }));
    } catch (err) {
      console.error("Set default pipeline failed:", err);
      toast.error(writeErrorMessage(err, "default"));
      throw err;
    }
  };

  /**
   * Final step of a pipeline delete (after its opportunities were moved). Refuses while the pipeline still has
   * opportunities, so none are ever left without a pipeline; keeps exactly one default afterwards.
   */
  const handleDeletePipeline = async (pipelineId) => {
    if (!canDeletePipeline) throw Object.assign(new Error(t("board.page.no_delete_pipe")), { code: "permission-denied" });
    if (data.restricted) throw new Error(t("board.page.restricted_delete"));
    const all = latest.current.pipelines;
    const target = latest.current.pipelineById.get(pipelineId);
    if (all.length <= 1) throw new Error(t("board.page.min_pipeline"));
    const left = await countDeals(accountId, pipelineId);
    if (left > 0) {
      throw Object.assign(
        new Error(t("board.page.deals_left", { name: target?.name || t("board.page.this_pipeline"), count: left })),
        { code: "deals-left" }
      );
    }
    await pgDeletePipeline(accountId, pipelineId); // the server passes the default flag on
    if (activePipeline?.id === pipelineId) setActivePipelineId(null);
    return true;
  };

  /* ── bulk actions ────────────────────────────────────────────────────────────────────────────── */

  /**
   * Bulk edits and deletes run on the server (functions/src/opportunities/dealJobs.js): this tab sends the selected
   * ids and follows the job while it stays open; closing it, going offline or switching sub-accounts never stops it.
   * makePatch(deal) is only used here to say "nothing to change" before anything starts (the server decides per deal).
   */
  const bulkWatches = useRef(new Set());
  useEffect(() => () => { bulkWatches.current.forEach((w) => w.stop()); bulkWatches.current.clear(); }, []);
  const startServerBulk = async ({ op, params = null, label, verb, targets }) => {
    setBulkBusy(true);
    setBulkProgress({ done: 0, total: targets.length });
    try {
      const res = await startDealsJob({ accountId, op, ids: targets.map((d) => d.id), params });
      setHistoryKey((k) => k + 1);
      clearSelection();
      toast.success(t("board.page.started", { label, count: res?.total ?? targets.length }), {
        action: { label: t("common:actions.view"), onClick: () => setActiveTab("bulk_actions") }
      });
      const legacy = targets.filter((d) => d._legacy).map((d) => d.id);
      const watch = followBulkAction(res.actionId);
      bulkWatches.current.add(watch);
      watch.then((final) => {
        bulkWatches.current.delete(watch);
        if (!final) return;
        // Migrated / deleted legacy docs: the server removed them, the board stops showing its copy.
        if (legacy.length) dropLegacy(legacy);
        setHistoryKey((k) => k + 1);
        const s = final.stats || {};
        if (final.status === "failed") toast.error(`${label}: ${final.last_error || writeErrorMessage(null, verb)}`);
        else if (final.status === "completed_with_errors" || s.skipped) toast.warning(`${label}: ${[t("board.page.done", { count: s.succeeded || 0 }), s.failed && t("board.page.failed", { count: s.failed }), s.skipped && t("board.page.skipped", { count: s.skipped })].filter(Boolean).join(", ")}. ${t("board.page.see_reasons")}`);
      });
    } catch (err) {
      console.error(`Bulk ${op} could not start:`, err);
      toast.error(err?.code === "functions/permission-denied" || err?.code === "permission-denied" ? writeErrorMessage({ code: "permission-denied" }, verb) : err?.message || writeErrorMessage(err, verb));
    } finally {
      setBulkBusy(false);
      setBulkProgress(null);
    }
  };

  const runBulk = async ({ operation, label, makePatch, params, verb }) => {
    if (!canEdit) { toast.error(NO_EDIT()); return; }
    const targets = selectedDeals;
    if (!targets.length) return;
    if (!targets.some((d) => makePatch(d))) {
      toast.info(t("board.page.nothing"));
      return;
    }
    await startServerBulk({ op: "deals_update", params: { operation, label, ...params }, label, verb, targets });
  };

  const bulkSetStatus = (status, { reason = null, note = null } = {}) => {
    const label = t(`board.page.bulk_status.${status}`);
    return runBulk({
      operation: "status",
      label,
      params: { status, ...(status === "lost" ? { lost_reason: reason || null, lost_note: note || null } : {}) },
      verb: "status",
      makePatch: (d) => {
        const cur = String(d.status || "open").toLowerCase();
        if (cur === status && status !== "lost") return null;
        const patch = { status };
        if (status === "lost") { patch.lost_reason = reason || null; patch.lost_note = note || null; }
        if (status === "open" && (d.probability === 0 || d.probability === 100)) patch.probability = null;
        return patch;
      }
    });
  };
  const requestBulkStatus = (status) => {
    if (status === "lost") setLostPrompt({ bulk: true });
    else bulkSetStatus(status);
  };
  const bulkMoveToStage = (stage) => runBulk({
    operation: "stage",
    label: t("board.page.moved_to", { stage: stage.name }),
    params: { pipeline_id: activePipeline?.id || null, stage_id: stage.id, stage: stage.name },
    verb: "move_multi",
    makePatch: (d) => (findStage(d, stages)?.id === stage.id && d.pipeline_id ? null : { stage_id: stage.id, stage: stage.name })
  });
  const bulkMoveToPipeline = (pipeline, stage) => runBulk({
    operation: "pipeline",
    label: t("board.page.moved_pipe", { name: pipeline.name }),
    params: { pipeline_id: pipeline.id, stage_id: stage.id, stage: stage.name },
    verb: "move_multi",
    makePatch: (d) => (d.pipeline_id === pipeline.id && d.stage_id === stage.id ? null : { pipeline_id: pipeline.id, stage_id: stage.id, stage: stage.name })
  });
  const bulkAssignOwner = (assignee) => runBulk({
    operation: "owner",
    label: assignee ? t("board.page.assigned", { name: assignee.name || assignee.email || t("board.page.team_member") }) : t("board.page.owner_removed"),
    params: { owner_id: assignee?.id || null, owner_name: assignee ? assignee.name || assignee.email || null : null },
    verb: "owner",
    makePatch: (d) => ((d.owner_id || null) === (assignee?.id || null)
      ? null
      : { owner_id: assignee?.id || null, owner_name: assignee ? assignee.name || assignee.email || null : null })
  });
  const bulkTags = ({ add = [], remove = [] }) => {
    const low = (x) => String(x).trim().toLowerCase();
    const rm = new Set(remove.map(low));
    const parts = [add.length && t("board.page.tags_added", { list: add.join(", ") }), remove.length && t("board.page.tags_removed", { list: remove.join(", ") })].filter(Boolean);
    return runBulk({
      operation: "tags",
      label: parts.length ? t("board.page.tags", { parts: parts.join("; ") }).slice(0, 120) : t("board.page.tags_updated"),
      params: { add, remove },
      verb: "tags",
      makePatch: (d) => {
        const cur = Array.isArray(d.tags) ? d.tags : [];
        const next = cur.filter((x) => !rm.has(low(x)));
        for (const tag of add) if (!next.some((x) => low(x) === low(tag))) next.push(tag);
        const same = next.length === cur.length && next.every((x, i) => x === cur[i]);
        return same ? null : { tags: next };
      }
    });
  };
  const bulkDelete = async () => {
    if (!canDelete) { toast.error(NO_DELETE()); return; }
    const targets = selectedDeals;
    if (!targets.length) return;
    const ok = await confirmAction({
      title: t("board.page.bulk_delete_title", { count: targets.length }),
      description: t("board.page.bulk_delete_desc", { count: targets.length }),
      confirmText: t("board.page.bulk_delete_confirm", { n: targets.length }),
      tone: "danger"
    });
    if (!ok) return;
    await startServerBulk({ op: "deals_delete", label: t("board.page.bulk_delete_label", { count: targets.length }), verb: "delete_multi", targets });
  };
  const selectedContactIds = useMemo(() => [...new Set(selectedDeals.map((d) => d.contact_id).filter(Boolean))], [selectedDeals]);
  // Runs as a server bulk job (functions/src/bulkJobs.js): tracked from the start, keeps going if this tab closes.
  const bulkWorkflow = async (automation) => {
    if (!automation || !selectedContactIds.length) return;
    try {
      const res = await startContactsJob({
        accountId, op: "add_to_workflow", contactIds: selectedContactIds, origin: "opportunities",
        params: { automationId: automation.id, source: "pipeline" }
      });
      toast.success(t("board.page.wf_adding", { count: res?.total ?? selectedContactIds.length, name: automation.name || t("board.page.the_workflow") }), {
        action: { label: t("common:actions.view"), onClick: () => setActiveTab("bulk_actions") }
      });
      setHistoryKey((k) => k + 1);
    } catch (err) {
      console.error("Add to workflow failed:", err);
      toast.error(err?.message || t("board.page.wf_failed"));
      throw err;
    }
  };

  /* ── export ──────────────────────────────────────────────────────────────────────────────────── */

  const exportDeals = (list, what) => {
    if (!list.length) {
      toast.info(narrowed ? t("board.page.export_none_filtered") : t("board.page.export_none"));
      return;
    }
    // Deals saved without a pipeline show on the default pipeline: export them with it, not with an empty Pipeline.
    const csv = buildDealsCsv(list, { pipelinesById: pipelineById, assigneesById, currency, fallbackPipeline: defaultPipeline });
    const day = new Date().toISOString().slice(0, 10);
    downloadTextFile(`${slugForFile(activePipeline?.name)}_${what}_${day}.csv`, csv);
    toast.success(t("board.page.exported", { count: list.length }));
  };

  /* ── render ──────────────────────────────────────────────────────────────────────────────────── */

  const TABS = [
    { key: "opportunities", label: t("board.page.tabs.opportunities") },
    { key: "forecast", label: t("board.page.tabs.forecast") },
    { key: "pipelines", label: t("board.page.tabs.pipelines"), count: pipelines.length || null },
    { key: "bulk_actions", label: t("board.page.tabs.bulk_actions") }
  ];

  if (!accountId) {
    return (
      <Page width="full" className="min-h-full">
        <PageHeader title={pageTitle} description={t("board.page.no_account_desc")} actions={accountPicker} />
        <Section>
          <EmptyState
            icon={KanbanSquare}
            title={t("board.page.choose_title")}
            body={t("board.page.choose_body")}
          />
        </Section>
      </Page>
    );
  }

  const skeleton = activeTab === "opportunities" && boardView === "kanban"
    ? <SkeletonBoard columns={5} label={t("board.page.loading")} />
    : <SkeletonTable rows={8} cols={5} label={t("board.page.loading")} className="panel" />;

  const errorState = (err, what) => (
    <Section>
      <EmptyState
        icon={AlertTriangle}
        title={t("board.page.could_not_load")}
        body={loadErrorMessage(err, what)}
        action={
          <Button size="sm" variant="outline" onClick={retry}>
            <RefreshCw aria-hidden="true" />
            {t("board.page.try_again")}
          </Button>
        }
      />
    </Section>
  );

  const header = (
    <PageHeader
      title={pageTitle}
      description={canEdit ? t("board.page.desc_edit") : t("board.page.desc_view")}
      actions={
        activeTab === "opportunities" ? (
          <>
            {accountPicker}
            {!canEdit && (
              <span title={NO_EDIT()} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 px-2.5 text-[12.5px] text-ink-3">
                <Eye aria-hidden="true" className="h-3.5 w-3.5" /> {t("board.page.view_only")}
              </span>
            )}
            {canCreate && activePipeline && (
              <>
                <Button size="sm" variant="outline" onClick={() => setShowImportModal(true)}>
                  <Upload aria-hidden="true" />
                  {t("board.page.import")}
                </Button>
                <Button size="sm" onClick={() => openAddDealModal()}>
                  <Plus aria-hidden="true" />
                  {t("modal.opps.add")}
                </Button>
              </>
            )}
            {!canCreate && activePipeline && (
              <LockedButton variant="default" size="sm" icon={Plus} label={t("modal.opps.create_label")} requestKey="opportunities:create_deals" accountId={accountId} reason={lockReason}>
                {t("modal.opps.add")}
              </LockedButton>
            )}
          </>
        ) : accountPicker
      }
    >
      <PageTabs items={TABS} value={activeTab} onChange={setActiveTab} />
    </PageHeader>
  );

  if (data.pipelinesStatus === "loading" || (data.seeding && !pipelines.length)) {
    return (
      <Page width="full" className="min-h-full">
        <PageHeader title={pageTitle} description={t("board.page.desc_short")} actions={accountPicker}>
          <PageTabs items={TABS} value={activeTab} onChange={setActiveTab} />
        </PageHeader>
        <div className="flex flex-col gap-3">
          {activeTab === "opportunities" && (
            <SkeletonGroup label={t("board.page.loading")} className="flex flex-wrap items-center gap-2">
              <Skeleton className="mr-auto h-8 w-44 rounded-lg" />
              <Skeleton className="h-8 w-52 rounded-lg" />
              <Skeleton className="h-8 w-20 rounded-lg" />
              <Skeleton className="h-8 w-20 rounded-lg" />
            </SkeletonGroup>
          )}
          {skeleton}
        </div>
      </Page>
    );
  }

  if (data.pipelinesStatus === "error") {
    return (
      <Page width="full" className="min-h-full">
        <PageHeader title={pageTitle} description={t("board.page.desc_short")} actions={accountPicker} />
        {errorState(data.pipelinesError, "pipelines")}
      </Page>
    );
  }

  if (!pipelines.length) {
    return (
      <Page width="full" className="min-h-full">
        <PageHeader title={pageTitle} description={t("board.page.desc_short")} actions={accountPicker} />
        <Section>
          <EmptyState
            icon={Layers}
            title={t("board.page.no_pipes_title")}
            body={
              canCreatePipeline
                ? data.seedError
                  ? t("board.page.seed_failed", { reason: writeErrorMessage(data.seedError, "seed").replace(/\.$/, "") })
                  : t("board.page.no_pipes_body")
                : t("board.page.no_pipes_ask")
            }
            action={
              canCreatePipeline ? (
                <>
                  <Button size="sm" onClick={openCreatePipeline}>
                    <Plus aria-hidden="true" />
                    {t("board.page.create_pipeline")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={retry}>
                    <RefreshCw aria-hidden="true" />
                    {t("board.page.try_again")}
                  </Button>
                </>
              ) : (
                <LockedButton variant="default" size="sm" icon={Plus} label={t("board.page.create_pipes_label")} requestKey={pipelineLockKey} accountId={accountId} reason={lockReason}>
                  {t("board.page.create_pipeline")}
                </LockedButton>
              )
            }
          />
        </Section>
        <PipelineManagerModal
          open={manager.open}
          onOpenChange={(v) => setManager((m) => ({ ...m, open: v }))}
          mode="create"
          pipeline={null}
          pipelines={pipelines}
          accountId={accountId}
          subAccount={subAccount}
          onSavePipeline={handleSavePipeline}
          onCreatePipeline={handleCreatePipeline}
        />
      </Page>
    );
  }

  // Nothing shows only because of the Status filter (e.g. every deal is won): say so and offer "All statuses".
  const otherStatusCount = filters.status === "all" ? 0 : pipelineDeals.filter((d) => String(d.status || "open").toLowerCase() !== filters.status).length;
  const statusOnly = !searchQuery.trim() && countActiveFilters({ ...filters, status: "open" }) === 0 && otherStatusCount > 0;
  
  const boardBody = () => {
    if (data.dealsStatus === "error") return errorState(data.dealsError, "opportunities");
    if (data.dealsStatus === "loading") return skeleton;
    if (!stages.length) {
      return (
        <Section>
          <EmptyState
            icon={Layers}
            title={t("board.page.no_stages_title")}
            body={t("board.page.no_stages_body")}
            action={canManagePipelines ? (
              <Button size="sm" variant="outline" onClick={() => openEditPipeline(activePipeline)}>
                <Pencil aria-hidden="true" />
                {t("board.page.edit_pipeline")}
              </Button>
            ) : (
              <LockedButton size="sm" icon={Pencil} label={t("board.page.edit_pipes_label")} requestKey="opportunities:edit_deals" accountId={accountId} reason={lockReason}>
                {t("board.page.edit_pipeline")}
              </LockedButton>
            )}
          />
        </Section>
      );
    }
    if (pipelineDeals.length === 0) {
      return (
        <Section>
          <EmptyOpportunitiesState
            pipelineName={activePipeline?.name}
            onAddOpportunity={() => openAddDealModal()}
            onImport={() => setShowImportModal(true)}
            canAdd={canCreate}
            canImport={canCreate}
            accountId={accountId}
            lockReason={lockReason}
          />
          <div className="mx-auto -mt-4 mb-2 flex max-w-xl flex-wrap items-center justify-center gap-1.5 text-[12px] text-ink-3">
            <span className="mr-1 text-ink-4">{t("board.page.stages")}</span>
            {stages.map((st, i) => (
              <span key={st.id} className="inline-flex items-center gap-1.5">
                {i > 0 && <ChevronRight aria-hidden="true" className="h-3 w-3 text-ink-4" />}
                <span className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-ink-2">{st.name}</span>
              </span>
            ))}
          </div>
        </Section>
      );
    }
    // Board view with only the default status filter hiding deals (e.g. no open deals left):
    // show the stage columns, empty, as GoHighLevel does, so deals can still be added per stage.
    if (sorted.length === 0 && !(statusOnly && boardView !== "list")) {
      return (
        <Section>
          <EmptyState
            icon={SearchX}
            title={t("board.page.no_match_title")}
            body={
              statusOnly
                ? `${t(`board.page.empty_status.${filters.status}`, { pipeline: activePipeline?.name || t("board.page.this_pipeline_lc") })} ${t("board.page.other_status", { count: otherStatusCount })}`
                : searchQuery.trim()
                  ? t("board.page.no_match_search", { pipeline: activePipeline?.name || t("board.page.this_pipeline_lc"), q: searchQuery.trim() })
                  : t("board.page.no_match_filters")
            }
            action={
              statusOnly ? (
                <Button size="sm" variant="outline" onClick={() => setFilters({ ...filters, status: "all" })}>
                  {t("board.page.show_all")}
                </Button>
              ) : (
                <Button size="sm" variant="outline" onClick={() => { setSearchQuery(""); setFilters(DEFAULT_FILTERS); }}>
                  {t("board.page.clear")}
                </Button>
              )
            }
          />
        </Section>
      );
    }
    if (boardView === "list") {
      return (
        <ListView
          deals={sorted}
          stages={stages}
          currency={currency}
          sort={sort}
          onSortChange={setSort}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelect}
          onSelectAll={setManySelected}
          canSelect={canEdit}
          onOpen={openEditDealModal}
          assigneesById={assigneesById}
          now={now}
        />
      );
    }
    return (
      <KanbanView
        stages={stages}
        columns={columns}
        currency={currency}
        cardConfig={cardConfig}
        accountId={accountId}
        pipelineName={activePipeline?.name || ""}
        canEdit={canEdit}
        canDelete={canDelete}
        canCreate={canCreate}
        openContactId={showOpportunityModal ? editingDeal?.contact_id || null : null}
        selectMode={selectMode && canEdit}
        selectedIds={selectedIds}
        onToggleSelect={toggleSelect}
        onToggleColumn={setManySelected}
        draggingId={draggingDeal?.id || null}
        dragOverStageId={dragOverStageId}
        onDragStart={handleDragStart}
        onDragEnd={resetDrag}
        onStageDragOver={handleStageDragOver}
        onStageDragLeave={handleStageDragLeave}
        onDropOnStage={handleDropOnStage}
        onEdit={openEditDealModal}
        onStatusChange={requestStatusChange}
        onMoveToStage={moveDealToStage}
        onDelete={confirmAndDeleteDeal}
        onAdd={openAddDealModal}
        limits={columnLimits}
        onShowMore={(stageId) => setColumnLimits((l) => ({ ...l, [stageId]: (l[stageId] || COLUMN_PAGE) + COLUMN_PAGE }))}
        emptyHint={narrowed ? t("board.page.no_matches") : t("board.page.no_opps")}
      />
    );
  };

  return (
    <Page width="full" className="min-h-full">
      {header}

      {/* ── TAB 1: OPPORTUNITIES (board & list) ── */}
      {activeTab === "opportunities" && (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <Toolbar>
            {/* Pipeline selector */}
            <DropdownMenu open={pipelineDropdownOpen} onOpenChange={setPipelineDropdownOpen}>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={t("board.page.pipe_label", { name: activePipeline?.name || t("board.page.none") })}
                  className="inline-flex h-8 max-w-[240px] items-center gap-2 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] font-medium text-ink transition-colors hover:bg-surface-3 data-[state=open]:bg-surface-3"
                >
                  <KanbanSquare aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                  <span className="truncate">{activePipeline?.name || t("board.page.pipeline")}</span>
                  <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64">
                <p className="eyebrow px-2 pb-1 pt-1.5">{t("board.page.tabs.pipelines")}</p>
                <div className="max-h-72 overflow-y-auto">
                  {pipelines.map((p) => {
                    const isSelected = p.id === activePipeline?.id;
                    return (
                      <DropdownMenuItem key={p.id} onClick={() => setActivePipelineId(p.id)} className="justify-between gap-2">
                        <span className={cn("truncate", isSelected && "text-ink")}>
                          {p.name}
                          {p.id === defaultPipeline?.id && <span className="ml-1.5 text-[11px] text-ink-4">{t("board.page.default")}</span>}
                        </span>
                        {isSelected && <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-blue-400" />}
                      </DropdownMenuItem>
                    );
                  })}
                </div>
                {canManagePipelines && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => openEditPipeline(activePipeline)} className="gap-2">
                      <Pencil aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                      <span>{t("board.page.edit_stages")}</span>
                    </DropdownMenuItem>
                    {canCreatePipeline && (
                      <DropdownMenuItem onClick={openCreatePipeline} className="gap-2">
                        <Plus aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                        <span>{t("board.page.create_pipeline")}</span>
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onClick={() => setActiveTab("pipelines")} className="gap-2">
                      <Layers aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                      <span>{t("board.page.manage_all")}</span>
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>

            {data.dealsStatus === "ready" && (
              <p className="text-[12.5px] text-ink-3 tabular-nums">
                {narrowed ? t("board.page.of_total", { n: sorted.length, total: plural(pipelineDeals.length) }) : plural(sorted.length)}
                <span className="mx-1.5 text-ink-4">·</span>
                <span className="text-ink-2" title={formatMoney(totals.total, currency)}>{formatMoney(totals.total, currency)}</span>
                <span className="mx-1.5 text-ink-4">·</span>
                <span title={t("board.page.weighted_title")}>{t("board.page.weighted", { value: formatMoney(totals.weighted, currency) })}</span>
              </p>
            )}

            <div className="flex w-full flex-wrap items-center gap-2 lg:ml-auto lg:w-auto">
              <SearchInput
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder={t("board.page.search_ph")}
                aria-label={t("board.page.search_label")}
                className="w-full sm:w-52"
              />
              <StatusFilterMenu value={filters.status} onChange={(status) => setFilters({ ...filters, status })} />
              <FilterBar
                filters={filters}
                onChange={setFilters}
                uid={uid}
                assignees={assignees}
                tagOptions={tagOptions}
                sourceOptions={sourceOptions}
                customFields={customFields}
                stages={stages}
                currency={currency}
              />
              <SortMenu sort={sort} onChange={setSort} />
              <SavedViews
                accountId={accountId}
                agencyId={agencyId}
                uid={uid}
                canManageShared={data.isAdminHere}
                filters={filters}
                sort={sort}
                activeViewId={activeViewId}
                onApply={(view) => {
                  setFiltersState(normalizeFilters(view.filters));
                  setSortState(normalizeSort(view.sort));
                  setActiveViewId(view.id);
                }}
                onReset={() => {
                  setFiltersState(normalizeFilters(DEFAULT_FILTERS));
                  setSortState(normalizeSort(null));
                  setActiveViewId(null);
                }}
              />
              <Segmented
                aria-label={t("board.page.layout")}
                value={boardView}
                onChange={setBoardView}
                items={[
                  { key: "kanban", label: <span className="inline-flex items-center gap-1.5"><LayoutGrid aria-hidden="true" className="h-3.5 w-3.5" />{t("board.page.board")}</span> },
                  { key: "list", label: <span className="inline-flex items-center gap-1.5"><ListIcon aria-hidden="true" className="h-3.5 w-3.5" />{t("board.page.list")}</span> }
                ]}
              />
              {boardView === "kanban" && canEdit && (
                <Button
                  size="sm"
                  variant={selectMode ? "default" : "ghost"}
                  aria-pressed={selectMode}
                  onClick={() => { if (selectMode) clearSelection(); setSelectMode((v) => !v); }}
                  title={t("board.page.select_title")}
                >
                  <SquareCheck aria-hidden="true" />
                  {selectMode ? t("common:actions.done") : t("common:actions.select")}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setShowManageFields(true)} aria-label={t("board.page.customize")} title={t("board.page.customize")}>
                <SlidersHorizontal aria-hidden="true" />
                <span className="hidden 2xl:inline">{t("board.page.customize_btn")}</span>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="icon" variant="ghost" aria-label={t("board.page.more_actions")} className="h-8 w-8">
                    <MoreHorizontal aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  <DropdownMenuItem onClick={() => exportDeals(sorted, narrowed ? "filtered" : "all")} className="gap-2">
                    <FileSpreadsheet aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                    <span>{narrowed ? t("board.page.export_filtered", { count: sorted.length }) : t("board.page.export_csv")}</span>
                  </DropdownMenuItem>
                  {canCreate ? (
                    <DropdownMenuItem onClick={() => setShowImportModal(true)} className="gap-2">
                      <Upload aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                      <span>{t("board.page.import_opps")}</span>
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem disabled title={t("board.page.locked_title")} className="cursor-not-allowed gap-2 data-[disabled]:pointer-events-auto">
                      <Upload aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                      <span>{t("board.page.import_opps")}</span>
                      <Lock aria-hidden="true" className="ml-auto !size-3 text-ink-4" /><span className="sr-only">{t("board.page.locked")}</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => setShowManageFields(true)} className="gap-2">
                    <SettingsIcon aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                    <span>{t("board.page.manage_fields")}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={retry} className="gap-2">
                    <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                    <span>{t("board.page.reload")}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </Toolbar>

          <ActiveFilterChips filters={filters} onChange={setFilters} assignees={assignees} customFields={customFields} stages={stages} />

          {data.restricted && (
            <p className="text-[12px] text-ink-4">{t("board.page.restricted_note")}</p>
          )}

          {boardBody()}
        </div>
      )}

      {/* ── TAB 2: FORECAST ── */}
      {activeTab === "forecast" && (
        <ForecastTab
          pipeline={activePipeline}
          stages={stages}
          deals={pipelineDeals}
          currency={currency}
          pipelines={pipelines}
          accountId={accountId}
          subAccount={subAccount}
          assignees={assignees}
          onOpenOpportunity={openEditDealModal}
        />
      )}

      {/* ── TAB 3: PIPELINES ── */}
      {activeTab === "pipelines" && (
        <PipelinesTab
          pipelines={pipelines}
          deals={allDeals || pipelineDeals}
          accountId={accountId}
          currency={currency}
          canManage={canManagePipelines}
          canCreate={canCreatePipeline}
          canDelete={canDeletePipeline}
          lockReason={lockReason}
          activePipelineId={activePipeline?.id || null}
          onSelectPipeline={(id) => {
            setActivePipelineId(id);
            setActiveTab("opportunities");
          }}
          onEditPipeline={openEditPipeline}
          onCreatePipeline={openCreatePipeline}
          onDuplicatePipeline={canCreatePipeline ? handleDuplicatePipeline : undefined}
          onDeletePipeline={canDeletePipeline ? handleDeletePipeline : undefined}
          onSetDefaultPipeline={canManagePipelines ? handleSetDefaultPipeline : undefined}
        />
      )}

      {/* ── TAB 4: BULK ACTIONS HISTORY ── */}
      {activeTab === "bulk_actions" && (
        <BulkActionsTab accountId={accountId} activePipeline={activePipeline} refreshKey={historyKey} />
      )}

      {/* Status drop targets while a card is dragged (Won / Lost / Abandoned / Delete) */}
      <BottomStatusDropDock
        isVisible={Boolean(draggingDeal)}
        showDelete={canDelete}
        dragOverStatusTarget={dragOverStatusTarget}
        onDragOver={handleStatusDockDragOver}
        onDragLeave={handleStatusDockDragLeave}
        onDrop={handleDropOnStatusDock}
      />

      {/* Bulk actions for the selected opportunities */}
      {activeTab === "opportunities" && canEdit && (
        <BulkActionBar
          count={selectedDeals.length}
          busy={bulkBusy}
          progress={bulkProgress}
          hidden={Boolean(draggingDeal)}
          accountId={accountId}
          stages={stages}
          otherPipelines={pipelines.filter((p) => p.id !== activePipeline?.id && p.stages?.length)}
          assignees={assignees}
          canDelete={canDelete}
          lockReason={lockReason}
          contactCount={selectedContactIds.length}
          missingContactCount={selectedDeals.filter((d) => !d.contact_id).length}
          onClear={clearSelection}
          onStatus={requestBulkStatus}
          onStage={bulkMoveToStage}
          onMovePipeline={bulkMoveToPipeline}
          onOwner={bulkAssignOwner}
          onTags={bulkTags}
          onWorkflow={bulkWorkflow}
          onExport={() => exportDeals(sortDeals(selectedDeals, sort, { stages, now }), "selected")}
          onDelete={bulkDelete}
        />
      )}

      {/* Opportunity modal (create / edit). The live copy of the deal, so changes made meanwhile by others show. */}
      <OpportunityModal
        open={showOpportunityModal}
        onOpenChange={setShowOpportunityModal}
        deal={editingDeal ? rawById.get(editingDeal.id) || editingDeal : null}
        pipelines={pipelines}
        activePipelineId={activePipeline?.id || null}
        accountId={accountId}
        agencyId={agencyId}
        subAccount={subAccount}
        currency={currency}
        prefilledStage={prefilledStage}
        assignees={assignees}
        lostReasons={lostReasons}
        cardConfig={cardConfig}
        onApplyCardConfig={handleSaveCardConfig}
        onSave={handleSaveDeal}
        onDelete={handleDeleteDeal}
        canEdit={canEdit}
        canDelete={canDelete}
        initialTab={modalTab}
        onOpenDeal={(other) => openEditDealModal(rawById.get(other?.id) || other)}
      />

      {/* Lost reason (asked whenever opportunities are marked Lost from the board) */}
      <LostReasonDialog
        open={Boolean(lostPrompt)}
        onOpenChange={(v) => { if (!v) setLostPrompt(null); }}
        dealTitle={lostPrompt?.bulk ? t("board.page.selected", { count: selectedDeals.length }) : lostPrompt?.deal?.title}
        bulk={Boolean(lostPrompt?.bulk)}
        reasons={lostReasons}
        initialReason={lostPrompt?.deal?.lost_reason}
        onSubmit={({ reason, note }) => (lostPrompt?.bulk
          ? bulkSetStatus("lost", { reason, note })
          : applyStatus(lostPrompt.deal, "lost", { lost_reason: reason, lost_note: note }))}
      />

      {/* Pipeline & stages manager */}
      <PipelineManagerModal
        open={manager.open}
        onOpenChange={(v) => setManager((m) => ({ ...m, open: v }))}
        mode={manager.mode}
        pipeline={manager.mode === "create" ? null : manager.pipeline || activePipeline}
        pipelines={pipelines}
        accountId={accountId}
        subAccount={subAccount}
        onSavePipeline={handleSavePipeline}
        onCreatePipeline={handleCreatePipeline}
        // Always our handler: without one the manager would delete directly, skipping the permission and orphan checks.
        onDeletePipeline={handleDeletePipeline}
        onSetDefaultPipeline={handleSetDefaultPipeline}
        canDelete={canDeletePipeline}
      />

      {/* Customize card drawer */}
      <CustomizeCardDrawer
        open={showManageFields}
        onClose={() => setShowManageFields(false)}
        cardConfig={cardConfig}
        onApply={handleSaveCardConfig}
        accountId={accountId}
        agencyId={agencyId}
      />

      {/* Import opportunities (the import owns its contact matching) */}
      {canCreate && (
        <ImportOpportunitiesModal
          open={showImportModal}
          onOpenChange={setShowImportModal}
          activePipeline={activePipeline}
          pipelines={pipelines}
          accountId={accountId}
          agencyId={agencyId}
          subAccount={subAccount}
          assignees={assignees}
          currency={currency}
          onImportComplete={() => setHistoryKey((k) => k + 1)}
        />
      )}
    </Page>
  );
}
