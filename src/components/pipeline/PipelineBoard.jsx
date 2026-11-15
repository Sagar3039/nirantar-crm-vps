import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import confetti from "canvas-confetti";
import { toast } from "sonner";
import {
  Plus,
  Search,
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
  X,
  FileSpreadsheet,
  Trash2,
  Edit2,
  Phone
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";

import OpportunityCard from "./OpportunityCard";
import BottomStatusDropDock from "./BottomStatusDropDock";
import OpportunityModal from "./OpportunityModal";
import PipelineManagerModal from "./PipelineManagerModal";
import EmptyOpportunitiesState from "./EmptyOpportunitiesState";
import CustomizeCardDrawer from "./CustomizeCardDrawer";
import ImportOpportunitiesModal from "./ImportOpportunitiesModal";
import ForecastTab from "./ForecastTab";
import PipelinesTab from "./PipelinesTab";
import BulkActionsTab from "./BulkActionsTab";

import {
  COLD_OPPORTUNITIES_STAGES,
  HOT_OPPORTUNITIES_STAGES,
  WARM_OPPORTUNITIES_STAGES,
  DEFAULT_CUSTOMIZE_CARD_CONFIG,
  migrateOldCardFields,
  formatCurrency,
  STATUS_CONFIG,
  findDealStage,
  dealStageName,
  stageWriteFields
} from "./pipelineConstants";
import { cn } from "@/lib/utils";
import { Page, PageHeader, PageTabs, Segmented, Section, Toolbar, EmptyState, StatusPill } from "@/components/app/kit";
import { requestDialer } from "@/lib/dialerStore";
import { _getDocs, _getDoc, _addDoc, _updateDoc, _deleteDoc, cleanData } from "@/lib/firestoreCrud";
import { doc, setDoc, deleteDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { confirmAction } from "@/components/app/confirm";
import { combineDeals, dealFromLegacy, lostReasonsFor } from "@/lib/crmModel";
import { listAssignees, migrateOpportunities } from "@/lib/crmApi";
import LostReasonDialog from "./LostReasonDialog";

export default function PipelineBoard({
  accountId = null,
  title = "Opportunities",
  accountPicker = null
}) {
  const { user } = useAuth();

  // Primary Navigation Tab: 'opportunities' | 'forecast' | 'pipelines' | 'bulk_actions'
  const [activeTab, setActiveTab] = useState("opportunities");

  // Primary Entity State
  const [pipelines, setPipelines] = useState([]);
  const [activePipelineId, setActivePipelineId] = useState(null);
  const [deals, setDeals] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [subAccount, setSubAccount] = useState(null);
  const [assignees, setAssignees] = useState([]);
  const [loading, setLoading] = useState(Boolean(accountId));
  const [refreshing, setRefreshing] = useState(false);
  const migrationTried = useRef(false);

  // Lost-reason prompt: { deal } while open
  const [lostPrompt, setLostPrompt] = useState(null);

  // View state: 'kanban' | 'list'
  const [boardView, setBoardView] = useState("kanban");

  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState("");

  // Card configuration & fields visibility (persisted in localStorage)
  const [cardConfig, setCardConfig] = useState(() => {
    try {
      const saved = localStorage.getItem(`ghl_card_config_${accountId || "global"}`);
      if (saved) return JSON.parse(saved);
      const oldSaved = localStorage.getItem(`ghl_card_fields_${accountId || "global"}`);
      if (oldSaved) {
        return migrateOldCardFields(JSON.parse(oldSaved));
      }
      return DEFAULT_CUSTOMIZE_CARD_CONFIG;
    } catch {
      return DEFAULT_CUSTOMIZE_CARD_CONFIG;
    }
  });

  // Modal State
  const [showOpportunityModal, setShowOpportunityModal] = useState(false);
  const [editingDeal, setEditingDeal] = useState(null);
  const [prefilledStage, setPrefilledStage] = useState(null);
  const [showPipelineManager, setShowPipelineManager] = useState(false);
  const [editingPipelineForModal, setEditingPipelineForModal] = useState(null);
  const [showManageFields, setShowManageFields] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [pipelineDropdownOpen, setPipelineDropdownOpen] = useState(false);

  // Drag & Drop State
  const [draggingDeal, setDraggingDeal] = useState(null);
  const [dragOverStageName, setDragOverStageName] = useState(null);
  const [dragOverStatusTarget, setDragOverStatusTarget] = useState(null);

  const agencyId = subAccount?.agency_id || null;

  // Load pipelines, opportunities (Deal + legacy Opportunity) and contacts of this sub-account.
  const loadData = useCallback(async (isRefresh = false) => {
    if (!accountId) {
      setLoading(false);
      return;
    }
    if (isRefresh) setRefreshing(true);
    else setLoading(true);

    try {
      const [loadedPipelines, loadedOpps, loadedDeals, loadedContacts, sub] = await Promise.all([
        _getDocs("Pipeline", { sub_account_id: accountId }).catch(() => []),
        _getDocs("Opportunity", { sub_account_id: accountId }).catch(() => []),
        _getDocs("Deal", { sub_account_id: accountId }).catch(() => []),
        _getDocs("Contact", { sub_account_id: accountId }).catch(() => []),
        _getDoc("SubAccount", accountId).catch(() => null)
      ]);
      setSubAccount(sub);

      let finalPipelines = loadedPipelines || [];

      // A new sub-account starts with the three default pipelines.
      if (finalPipelines.length === 0) {
        try {
          const seed = (name, stages, isDefault) =>
            _addDoc("Pipeline", { name, stages, is_default: isDefault, sub_account_id: accountId, agency_id: sub?.agency_id || null, created_at: new Date().toISOString() });
          finalPipelines = [
            await seed("Cold Opportunities", COLD_OPPORTUNITIES_STAGES, true),
            await seed("Hot Opportunities", HOT_OPPORTUNITIES_STAGES, false),
            await seed("Warm Opportunities", WARM_OPPORTUNITIES_STAGES, false)
          ];
        } catch (seedErr) {
          console.warn("Could not create the default pipelines:", seedErr);
        }
      }

      setPipelines(finalPipelines);

      setActivePipelineId((prevId) => {
        if (prevId && finalPipelines.some((p) => p.id === prevId)) return prevId;
        const defaultP = finalPipelines.find((p) => p.is_default) || finalPipelines[0];
        return defaultP ? defaultP.id : null;
      });

      setDeals(combineDeals(loadedDeals || [], loadedOpps || [], finalPipelines));
      setContacts(Array.isArray(loadedContacts) ? loadedContacts : []);

      // Older builds wrote a separate `Opportunity` collection. Move it into `Deal` once per visit;
      // until that succeeds the legacy docs stay visible (and editing one migrates it).
      if ((loadedOpps || []).length && !migrationTried.current) {
        migrationTried.current = true;
        migrateOpportunities(accountId)
          .then(async (res) => {
            if (!res?.total) return;
            const [d2, o2] = await Promise.all([
              _getDocs("Deal", { sub_account_id: accountId }).catch(() => null),
              _getDocs("Opportunity", { sub_account_id: accountId }).catch(() => [])
            ]);
            if (d2) setDeals(combineDeals(d2, o2, finalPipelines));
            if (res.migrated) toast.success(`Moved ${res.migrated} older ${res.migrated === 1 ? "opportunity" : "opportunities"} into this pipeline.`);
          })
          .catch((err) => console.warn("Opportunity migration skipped:", err?.message || err));
      }
    } catch (err) {
      console.error("Error loading pipeline data:", err);
      toast.error("Could not load the pipeline. Refresh the page to try again.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [accountId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Staff of this sub-account for Owner / Followers.
  useEffect(() => {
    if (!accountId) return undefined;
    let cancelled = false;
    listAssignees(accountId).then((list) => { if (!cancelled) setAssignees(list); });
    return () => { cancelled = true; };
  }, [accountId]);

  // Current Active Pipeline & Stages
  const activePipeline = useMemo(() => {
    return pipelines.find((p) => p.id === activePipelineId) || pipelines[0] || null;
  }, [pipelines, activePipelineId]);

  const stages = useMemo(() => {
    if (!activePipeline?.stages || activePipeline.stages.length === 0) {
      return COLD_OPPORTUNITIES_STAGES;
    }
    return [...activePipeline.stages].sort((a, b) => (a.order || 0) - (b.order || 0));
  }, [activePipeline]);

  const lostReasons = useMemo(() => lostReasonsFor(activePipeline, subAccount), [activePipeline, subAccount]);

  // Filtered Deals for the Active Pipeline
  // Each deal's `stage` is resolved to the current stage name: by `stage_id` first (survives a
  // stage rename), then by the stored name for older deals.
  const pipelineDeals = useMemo(() => {
    return deals
      .filter((d) => {
        if (!activePipeline) return true;
        if (d.pipeline_id) return d.pipeline_id === activePipeline.id;
        return true;
      })
      .map((d) => {
        const st = findDealStage(d, stages);
        const name = st ? (typeof st === "string" ? st : st.name) : null;
        return name && name !== d.stage ? { ...d, stage: name } : d;
      });
  }, [deals, activePipeline, stages]);

  // Search Filtered Deals
  const searchFilteredDeals = useMemo(() => {
    if (!searchQuery.trim()) return pipelineDeals;
    const q = searchQuery.toLowerCase().trim();
    return pipelineDeals.filter((d) => {
      const titleMatch = d.title?.toLowerCase().includes(q);
      const contactMatch = d.contact_name?.toLowerCase().includes(q);
      const companyMatch = d.contact_company?.toLowerCase().includes(q);
      const emailMatch = d.contact_email?.toLowerCase().includes(q);
      const phoneMatch = d.contact_phone?.includes(q);
      const tagsMatch = Array.isArray(d.tags) && d.tags.some((t) => t.toLowerCase().includes(q));
      const valueMatch = String(d.value).includes(q);
      return titleMatch || contactMatch || companyMatch || emailMatch || phoneMatch || tagsMatch || valueMatch;
    });
  }, [pipelineDeals, searchQuery]);

  // Per-Stage Stats & Bucketing
  const stageStats = useMemo(() => {
    const map = {};
    for (const st of stages) {
      const stName = typeof st === "string" ? st : st.name;
      map[stName] = { deals: [], count: 0, totalSum: 0 };
    }

    const defaultStageName = stages[0]?.name || "Lead In";

    for (const deal of searchFilteredDeals) {
      const targetStage = deal.stage && map[deal.stage] ? deal.stage : defaultStageName;
      if (!map[targetStage]) {
        map[targetStage] = { deals: [], count: 0, totalSum: 0 };
      }
      map[targetStage].deals.push(deal);
      map[targetStage].count += 1;
      map[targetStage].totalSum += Number(deal.value) || 0;
    }

    return map;
  }, [stages, searchFilteredDeals]);

  /**
   * Writes a change to the Deal. A legacy Opportunity doc is migrated on edit: the full record is
   * written to Deal under the same id and the Opportunity doc is deleted.
   * Tenant keys never change on update (the rules reject it).
   */
  const persistDeal = useCallback(async (deal, patch) => {
    const now = new Date().toISOString();
    if (deal._legacy) {
      const data = cleanData({
        ...dealFromLegacy(deal, patch),
        sub_account_id: accountId,
        agency_id: deal.agency_id || agencyId,
        updated_at: now
      });
      await setDoc(doc(db, "Deal", deal.id), data);
      await deleteDoc(doc(db, "Opportunity", deal.id)).catch(() => null);
      return { id: deal.id, ...data };
    }
    // eslint-disable-next-line no-unused-vars
    const { id: _id, sub_account_id: _s, agency_id: _a, _legacy: _l, ...rest } = patch;
    await _updateDoc("Deal", deal.id, { ...rest, updated_at: now });
    return { ...deal, ...rest, updated_at: now };
  }, [accountId, agencyId]);

  const logActivity = useCallback((deal, activityTitle, description) => {
    if (!deal?.contact_id || !accountId) return;
    _addDoc("Activity", {
      type: "opportunity",
      title: activityTitle,
      description,
      contact_id: deal.contact_id,
      contact_name: deal.contact_name || "",
      deal_id: deal.id,
      sub_account_id: accountId,
      agency_id: agencyId,
      owner_email: user?.email || null,
      status: "completed",
      created_date: new Date().toISOString()
    }).catch(() => null);
  }, [accountId, agencyId, user]);

  /** Optimistic update + persist; reverts and explains on failure. */
  const updateDeal = useCallback(async (deal, patch, { success } = {}) => {
    const previous = deals;
    setDeals((prev) => prev.map((d) => (d.id === deal.id ? { ...d, ...patch } : d)));
    try {
      const saved = await persistDeal(deal, patch);
      setDeals((prev) => prev.map((d) => (d.id === deal.id ? saved : d)));
      if (success) toast.success(success);
      return saved;
    } catch (err) {
      console.error("Failed to update opportunity:", err);
      setDeals(previous);
      toast.error(err?.code === "permission-denied" ? "You do not have permission to edit opportunities." : "Could not save the change. It was undone.");
      return null;
    }
  }, [deals, persistDeal]);

  const moveDealToStage = useCallback(async (deal, stageName) => {
    if (!deal) return;
    const current = findDealStage(deal, stages);
    const currentName = current ? (typeof current === "string" ? current : current.name) : deal.stage;
    if (currentName === stageName) return;
    const now = new Date().toISOString();
    const saved = await updateDeal(
      deal,
      { ...stageWriteFields(stageName, stages), pipeline_id: activePipeline?.id || deal.pipeline_id || "", last_stage_change: now },
      { success: `Moved to "${stageName}"` }
    );
    if (saved) logActivity(deal, `Opportunity Moved: ${deal.title}`, `Stage updated to "${stageName}"`);
  }, [updateDeal, activePipeline, logActivity, stages]);

  const applyStatus = useCallback(async (deal, newStatus, extra = {}) => {
    const now = new Date().toISOString();
    const keepProbability = typeof deal.probability === "number" && deal.probability > 0 && deal.probability < 100;
    const patch = {
      status: newStatus,
      last_status_change: now,
      probability: newStatus === "won" ? 100 : newStatus === "open" ? (keepProbability ? deal.probability : 50) : 0,
      lost_reason: newStatus === "lost" ? extra.lost_reason || null : null,
      lost_note: newStatus === "lost" ? extra.lost_note || null : null
    };
    const saved = await updateDeal(deal, patch);
    if (!saved) return;
    if (newStatus === "won") {
      confetti({ particleCount: 90, spread: 60, origin: { y: 0.7 } });
      toast.success("Opportunity won", { description: `${deal.title} • ${formatCurrency(deal.value)}` });
    } else if (newStatus === "lost") {
      toast.success("Marked as Lost", { description: patch.lost_reason ? `Reason: ${patch.lost_reason}` : deal.title });
    } else if (newStatus === "abandoned") {
      toast.success("Marked as Abandoned", { description: deal.title });
    } else {
      toast.success("Opportunity reopened", { description: deal.title });
    }
    const label = newStatus === "open" ? "Reopened" : `Marked ${newStatus[0].toUpperCase()}${newStatus.slice(1)}`;
    logActivity(deal, `Opportunity ${label}: ${deal.title}`,
      newStatus === "lost" && patch.lost_reason ? `Lost reason: ${patch.lost_reason}${patch.lost_note ? ` - ${patch.lost_note}` : ""}` : `Status set to ${newStatus}`);
  }, [updateDeal, logActivity]);

  /** "Lost" always asks for a reason first. */
  const requestStatusChange = useCallback((deal, newStatus) => {
    if (!deal || deal.status === newStatus) return;
    if (newStatus === "lost") {
      setLostPrompt({ deal });
      return;
    }
    applyStatus(deal, newStatus);
  }, [applyStatus]);

  // Drag & Drop Handlers
  const handleDragStart = useCallback((e, deal) => {
    setDraggingDeal(deal);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", deal.id);
  }, []);

  const handleDragEnd = useCallback(() => {
    setDraggingDeal(null);
    setDragOverStageName(null);
    setDragOverStatusTarget(null);
  }, []);

  const handleStageDragOver = useCallback((e, stageName) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDragOverStageName(stageName);
    setDragOverStatusTarget(null);
  }, []);

  const handleStageDragLeave = useCallback((e, stageName) => {
    if (!e.currentTarget.contains(e.relatedTarget)) {
      setDragOverStageName((curr) => (curr === stageName ? null : curr));
    }
  }, []);

  const dealFromDrop = (e) => {
    const dealId = e.dataTransfer?.getData("text/plain") || draggingDeal?.id;
    return draggingDeal || deals.find((d) => d.id === dealId);
  };

  // Drop onto a Stage Column
  const handleDropOnStage = (e, destinationStageName) => {
    e.preventDefault();
    e.stopPropagation();
    const targetDeal = dealFromDrop(e);
    setDraggingDeal(null);
    setDragOverStageName(null);
    setDragOverStatusTarget(null);
    moveDealToStage(targetDeal, destinationStageName);
  };

  const handleStatusDockDragOver = useCallback((e, targetStatus) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDragOverStatusTarget(targetStatus);
    setDragOverStageName(null);
  }, []);

  const handleStatusDockDragLeave = useCallback((e, targetStatus) => {
    if (!e.currentTarget.contains(e.relatedTarget)) {
      setDragOverStatusTarget((curr) => (curr === targetStatus ? null : curr));
    }
  }, []);

  const handleDropOnStatusDock = (e, targetStatus) => {
    e.preventDefault();
    e.stopPropagation();
    const targetDeal = dealFromDrop(e);
    setDraggingDeal(null);
    setDragOverStageName(null);
    setDragOverStatusTarget(null);
    requestStatusChange(targetDeal, targetStatus);
  };

  // Save Deal (Create or Update) from the opportunity modal
  const handleSaveDeal = async (payload) => {
    const now = new Date().toISOString();
    // eslint-disable-next-line no-unused-vars
    const { id: payloadId, sub_account_id: _s, ...fields } = payload;
    const base = { ...fields, pipeline_id: fields.pipeline_id || activePipeline?.id || "" };
    // Always store the stage id next to the name (the modal may only know the name).
    if (base.stage && base.stage_id === undefined) {
      const targetPipeline = pipelines.find((p) => p.id === base.pipeline_id) || activePipeline;
      const targetStages = targetPipeline?.stages?.length ? targetPipeline.stages : stages;
      base.stage_id = stageWriteFields(base.stage, targetStages).stage_id;
    }
    try {
      if (payloadId) {
        const existing = deals.find((d) => d.id === payloadId) || { id: payloadId };
        if (dealStageName(existing, stages) !== base.stage) base.last_stage_change = now;
        if ((existing.status || "open") !== base.status) base.last_status_change = now;
        if (base.status !== "lost") { base.lost_reason = null; base.lost_note = null; }
        const saved = await persistDeal(existing, base);
        setDeals((prev) => prev.map((d) => (d.id === payloadId ? saved : d)));
        toast.success("Opportunity updated");
      } else {
        const created = await _addDoc("Deal", {
          ...base,
          status: base.status || "open",
          sub_account_id: accountId,
          agency_id: agencyId,
          created_by: user?.uid || null,
          created_at: now,
          updated_at: now,
          last_stage_change: now
        });
        setDeals((prev) => [created, ...prev]);
        logActivity(created, `New Opportunity: ${created.title}`, `Value: ${formatCurrency(created.value)} in stage "${created.stage}"`);
        toast.success("Opportunity created");
      }
    } catch (err) {
      console.error("Save opportunity error:", err);
      toast.error(err?.code === "permission-denied" ? "You do not have permission to save opportunities." : "Could not save the opportunity. Try again.");
      throw err;
    }
  };

  // Delete Deal (callers confirm first)
  const handleDeleteDeal = async (dealId) => {
    const deal = deals.find((d) => d.id === dealId);
    try {
      await _deleteDoc(deal?._legacy ? "Opportunity" : "Deal", dealId);
      setDeals((prev) => prev.filter((d) => d.id !== dealId));
      toast.success("Opportunity deleted");
    } catch (err) {
      toast.error(err?.code === "permission-denied" ? "You do not have permission to delete opportunities." : "Could not delete the opportunity.");
    }
  };

  const confirmAndDeleteDeal = async (deal) => {
    if (!deal) return;
    const ok = await confirmAction({
      title: `Delete "${deal.title || "this opportunity"}"?`,
      description: "The opportunity is permanently deleted. This cannot be undone.",
      confirmText: "Delete Opportunity",
      tone: "danger"
    });
    if (ok) handleDeleteDeal(deal.id);
  };

  // Save Pipeline Changes
  const handleSavePipeline = async (pipelineData) => {
    const patch = { name: pipelineData.name, stages: pipelineData.stages };
    if (Array.isArray(pipelineData.lost_reasons)) patch.lost_reasons = pipelineData.lost_reasons;
    await _updateDoc("Pipeline", pipelineData.id, patch);
    setPipelines((prev) =>
      prev.map((p) => (p.id === pipelineData.id ? { ...p, ...patch } : p))
    );
  };

  // Create New Pipeline
  const handleCreatePipeline = async (pipelineData) => {
    const created = await _addDoc("Pipeline", {
      ...pipelineData,
      sub_account_id: accountId,
      agency_id: agencyId,
      created_at: new Date().toISOString()
    });
    setPipelines((prev) => [...prev, created]);
    setActivePipelineId(created.id);
  };

  // Duplicate Pipeline
  const handleDuplicatePipeline = async (sourcePipeline) => {
    const duplicatedData = {
      name: `${sourcePipeline.name} (Copy)`,
      stages: sourcePipeline.stages || COLD_OPPORTUNITIES_STAGES,
      lost_reasons: Array.isArray(sourcePipeline.lost_reasons) ? sourcePipeline.lost_reasons : null,
      is_default: false,
      sub_account_id: accountId,
      agency_id: agencyId,
      created_at: new Date().toISOString()
    };
    const created = await _addDoc("Pipeline", duplicatedData);
    setPipelines((prev) => [...prev, created]);
    toast.success(`Duplicated pipeline: "${created.name}"`);
  };

  // Delete Pipeline
  const handleDeletePipeline = async (pipelineId) => {
    await _deleteDoc("Pipeline", pipelineId);
    setPipelines((prev) => prev.filter((p) => p.id !== pipelineId));
    const remaining = pipelines.filter((p) => p.id !== pipelineId);
    if (remaining.length > 0) {
      setActivePipelineId(remaining[0].id);
    }
  };

  // Set Default Pipeline
  const handleSetDefaultPipeline = async (pipelineId) => {
    for (const p of pipelines) {
      await _updateDoc("Pipeline", p.id, { is_default: p.id === pipelineId }).catch(() => null);
    }
    setPipelines((prev) =>
      prev.map((p) => ({ ...p, is_default: p.id === pipelineId }))
    );
    toast.success("Default pipeline set");
  };

  // Save Card Preferences (Matches GoHighLevel Customize Card)
  const handleSaveCardConfig = (newConfig) => {
    setCardConfig(newConfig);
    try {
      localStorage.setItem(
        `ghl_card_config_${accountId || "global"}`,
        JSON.stringify(newConfig)
      );
    } catch (e) {
      console.warn("Could not save card config to localStorage:", e);
    }
  };

  // Export to CSV
  const handleExportCSV = () => {
    if (pipelineDeals.length === 0) {
      toast.info("No opportunities in this pipeline to export");
      return;
    }

    const headers = [
      "Opportunity Name",
      "Contact Name",
      "Contact Email",
      "Contact Phone",
      "Company",
      "Value",
      "Stage",
      "Status",
      "Probability",
      "Close Date",
      "Tags"
    ];

    const rows = pipelineDeals.map((d) => [
      `"${(d.title || "").replace(/"/g, '""')}"`,
      `"${(d.contact_name || "").replace(/"/g, '""')}"`,
      `"${(d.contact_email || "").replace(/"/g, '""')}"`,
      `"${(d.contact_phone || "").replace(/"/g, '""')}"`,
      `"${(d.contact_company || "").replace(/"/g, '""')}"`,
      d.value || 0,
      `"${(d.stage || "").replace(/"/g, '""')}"`,
      d.status || "open",
      typeof d.probability === "number" ? d.probability : "",
      d.close_date || "",
      `"${(Array.isArray(d.tags) ? d.tags.join("; ") : "").replace(/"/g, '""')}"`
    ]);

    const csvContent = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute(
      "download",
      `${(activePipeline?.name || "opportunities").toLowerCase().replace(/\s+/g, "_")}_export.csv`
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast.success("Opportunities exported to CSV");
  };

  const openAddDealModal = (stageName = null) => {
    setEditingDeal(null);
    setPrefilledStage(stageName || stages[0]?.name || "Lead In");
    setShowOpportunityModal(true);
  };

  const openEditDealModal = (deal) => {
    setEditingDeal(deal);
    setPrefilledStage(null);
    setShowOpportunityModal(true);
  };

  const openCreatePipelineModal = () => {
    setEditingPipelineForModal(null);
    setShowPipelineManager(true);
  };

  const openEditPipelineModal = (pipe) => {
    setEditingPipelineForModal(pipe);
    setShowPipelineManager(true);
  };

  const TABS = [
    { key: "opportunities", label: "Opportunities" },
    { key: "forecast", label: "Forecast" },
    { key: "pipelines", label: "Pipelines", count: pipelines.length || null },
    { key: "bulk_actions", label: "Bulk Actions" }
  ];

  const pipelineTotal = pipelineDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);

  if (!accountId) {
    return (
      <Page width="full" className="min-h-full">
        <PageHeader title={title} description="Opportunities belong to a sub-account. Pick one to see and manage its pipelines." actions={accountPicker} />
        <Section>
          <EmptyState
            icon={KanbanSquare}
            title="Choose a Sub-Account"
            body="Select a sub-account above to open its pipelines. Nothing is created until you pick one."
          />
        </Section>
      </Page>
    );
  }

  if (loading) {
    return (
      <Page width="full" className="min-h-full">
        <PageHeader title={title} description="Track every deal from first contact to close." actions={accountPicker} />
        <p className="sr-only" role="status">Loading opportunities…</p>
        <div className="flex gap-3 overflow-hidden" aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="w-[280px] shrink-0 rounded-xl border border-line bg-surface-1 p-2">
              <div className="mx-1 mb-3 mt-1.5 h-3 w-24 rounded bg-surface-3 animate-pulse" />
              {[0, 1].map((j) => (
                <div key={j} className="mb-2 h-[76px] rounded-lg border border-line bg-surface-2 animate-pulse" />
              ))}
            </div>
          ))}
        </div>
      </Page>
    );
  }

  return (
    <Page width="full" className="min-h-full">
      <PageHeader
        title={title}
        description="Track every deal from first contact to close. Drag a card to move it between stages."
        actions={
          activeTab === "opportunities" ? (
            <>
              {accountPicker}
              <Button size="sm" variant="outline" onClick={() => setShowImportModal(true)}>
                <Upload aria-hidden="true" />
                Import
              </Button>
              <Button size="sm" onClick={() => openAddDealModal()}>
                <Plus aria-hidden="true" />
                Add Opportunity
              </Button>
            </>
          ) : accountPicker
        }
      >
        <PageTabs items={TABS} value={activeTab} onChange={setActiveTab} />
      </PageHeader>

      {/* =========================================================================
          TAB 1: OPPORTUNITIES (Board & List)
         ========================================================================= */}
      {activeTab === "opportunities" && (
        <div className="flex flex-1 flex-col gap-4 min-h-0">
          <Toolbar>
            {/* Pipeline selector */}
            <DropdownMenu open={pipelineDropdownOpen} onOpenChange={setPipelineDropdownOpen}>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`Pipeline: ${activePipeline?.name || "Cold Opportunities"}. Change pipeline`}
                  className="inline-flex h-8 max-w-[240px] items-center gap-2 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] font-medium text-ink hover:bg-surface-3 transition-colors data-[state=open]:bg-surface-3"
                >
                  <KanbanSquare aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                  <span className="truncate">{activePipeline?.name || "Cold Opportunities"}</span>
                  <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-60">
                <p className="eyebrow px-2 pb-1 pt-1.5">Pipelines</p>
                {pipelines.map((p) => {
                  const isSelected = p.id === activePipelineId;
                  return (
                    <DropdownMenuItem
                      key={p.id}
                      onClick={() => {
                        setActivePipelineId(p.id);
                        setPipelineDropdownOpen(false);
                      }}
                      className="justify-between gap-2"
                    >
                      <span className={cn("truncate", isSelected && "text-ink")}>{p.name}</span>
                      {isSelected && <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-blue-400" />}
                    </DropdownMenuItem>
                  );
                })}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => {
                    setPipelineDropdownOpen(false);
                    openCreatePipelineModal();
                  }}
                  className="gap-2"
                >
                  <Plus aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                  <span>Create Pipeline</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <p className="text-[12.5px] text-ink-3 tabular-nums">
              {pipelineDeals.length} {pipelineDeals.length === 1 ? "opportunity" : "opportunities"}
              <span className="mx-1.5 text-ink-4">·</span>
              <span className="text-ink-2">{formatCurrency(pipelineTotal)}</span>
            </p>

            <div className="ml-auto flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search opportunities…"
                  aria-label="Search opportunities"
                  className="h-8 w-56 rounded-lg border border-line-2 bg-surface-1 pl-8 pr-7 text-[13px] text-ink placeholder:text-ink-4 transition-colors focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 [&::-webkit-search-cancel-button]:hidden"
                />
                {searchQuery && (
                  <button
                    aria-label="Clear search"
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-1.5 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded text-ink-4 hover:text-ink"
                  >
                    <X aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <Segmented
                value={boardView}
                onChange={setBoardView}
                items={[
                  {
                    key: "kanban",
                    label: (
                      <span className="inline-flex items-center gap-1.5">
                        <LayoutGrid aria-hidden="true" className="h-3.5 w-3.5" />
                        Board
                      </span>
                    )
                  },
                  {
                    key: "list",
                    label: (
                      <span className="inline-flex items-center gap-1.5">
                        <ListIcon aria-hidden="true" className="h-3.5 w-3.5" />
                        List
                      </span>
                    )
                  }
                ]}
              />

              <Button size="sm" variant="ghost" onClick={() => setShowManageFields(true)}>
                <SlidersHorizontal aria-hidden="true" />
                Customize Cards
              </Button>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="icon" variant="ghost" aria-label="More actions" className="h-8 w-8">
                    <MoreHorizontal aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  <DropdownMenuItem onClick={handleExportCSV} className="gap-2">
                    <FileSpreadsheet aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                    <span>Export to CSV</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setShowImportModal(true)} className="gap-2">
                    <Upload aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                    <span>Import Opportunities</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setShowManageFields(true)} className="gap-2">
                    <SettingsIcon aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                    <span>Manage Card Fields</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => loadData(true)} className="gap-2">
                    <RefreshCw aria-hidden="true" className={cn("h-3.5 w-3.5 text-ink-3", refreshing && "animate-spin")} />
                    <span>{refreshing ? "Refreshing…" : "Refresh Data"}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </Toolbar>

          {/* Board / List */}
          {pipelineDeals.length === 0 ? (
            <Section>
              <EmptyOpportunitiesState
                pipelineName={activePipeline?.name}
                onAddOpportunity={() => openAddDealModal()}
                onImport={() => setShowImportModal(true)}
              />
              {stages.length > 0 && (
                <div className="mx-auto -mt-4 mb-2 flex max-w-xl flex-wrap items-center justify-center gap-1.5 text-[12px] text-ink-3">
                  <span className="mr-1 text-ink-4">Stages</span>
                  {stages.map((st, i) => {
                    const stName = typeof st === "string" ? st : st.name;
                    return (
                      <span key={stName} className="inline-flex items-center gap-1.5">
                        {i > 0 && <ChevronRight aria-hidden="true" className="h-3 w-3 text-ink-4" />}
                        <span className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-ink-2">{stName}</span>
                      </span>
                    );
                  })}
                </div>
              )}
            </Section>
          ) : boardView === "kanban" ? (
            <div className="-mx-5 overflow-x-auto px-5 pb-2 lg:-mx-8 lg:px-8">
              <div className="flex min-h-[calc(100vh-260px)] items-stretch gap-3">
                {stages.map((st) => {
                  const stName = typeof st === "string" ? st : st.name;
                  const stats = stageStats[stName] || { deals: [], count: 0, totalSum: 0 };
                  const isDragOver = dragOverStageName === stName;

                  return (
                    <section
                      key={stName}
                      aria-label={`${stName}: ${stats.count} opportunities, ${formatCurrency(stats.totalSum)}`}
                      onDragOver={(e) => handleStageDragOver(e, stName)}
                      onDragLeave={(e) => handleStageDragLeave(e, stName)}
                      onDrop={(e) => handleDropOnStage(e, stName)}
                      className={cn(
                        "group/lane flex w-[284px] shrink-0 flex-col rounded-xl border bg-surface-1 transition-colors duration-150",
                        isDragOver ? "border-primary/50 bg-primary/[0.04]" : "border-line"
                      )}
                    >
                      <header className="flex h-10 items-center gap-2 pl-3 pr-1.5">
                        <h3 className="truncate text-[13px] font-medium text-ink">{stName}</h3>
                        <span className="text-[12px] text-ink-4 tabular-nums">{stats.count}</span>
                        <span className="ml-auto text-[12px] text-ink-3 tabular-nums">{formatCurrency(stats.totalSum)}</span>
                        <button
                          type="button"
                          onClick={() => openAddDealModal(stName)}
                          aria-label={`Add opportunity to ${stName}`}
                          title={`Add opportunity to ${stName}`}
                          className="grid h-6 w-6 place-items-center rounded-md text-ink-4 hover:bg-surface-3 hover:text-ink transition-colors"
                        >
                          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      </header>

                      <div className="flex flex-1 flex-col gap-2 px-2 pb-2">
                        {stats.deals.map((deal) => (
                          <OpportunityCard
                            key={deal.id}
                            deal={deal}
                            stages={stages}
                            cardConfig={cardConfig}
                            isBeingDragged={draggingDeal?.id === deal.id}
                            onDragStart={handleDragStart}
                            onDragEnd={handleDragEnd}
                            onEdit={openEditDealModal}
                            accountId={accountId}
                            onStatusChange={requestStatusChange}
                            onMoveToStage={moveDealToStage}
                            onDelete={() => confirmAndDeleteDeal(deal)}
                          />
                        ))}

                        {stats.deals.length === 0 ? (
                          <div
                            className={cn(
                              "grid flex-1 min-h-[96px] place-items-center rounded-lg border border-dashed text-center text-[12px] transition-colors",
                              isDragOver ? "border-primary/50 text-blue-300" : "border-line text-ink-4"
                            )}
                          >
                            {draggingDeal ? "Drop here" : searchQuery ? "No matches" : "No opportunities"}
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openAddDealModal(stName)}
                            className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-ink-4 opacity-0 group-hover/lane:opacity-100 focus-visible:opacity-100 hover:bg-surface-2 hover:text-ink-2 transition-[opacity,background-color,color]"
                          >
                            <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                            Add Opportunity
                          </button>
                        )}
                      </div>
                    </section>
                  );
                })}
              </div>
            </div>
          ) : (
            /* List view */
            <Section flush className="overflow-hidden">
              {searchFilteredDeals.length === 0 ? (
                <EmptyState
                  icon={SearchX}
                  title="No Matching Opportunities"
                  body={`Nothing in this pipeline matches "${searchQuery}". Try a different name, contact or company.`}
                  action={
                    <Button size="sm" variant="outline" onClick={() => setSearchQuery("")}>
                      Clear Search
                    </Button>
                  }
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[13px]">
                    <thead className="border-b border-line text-[12px] font-medium text-ink-3">
                      <tr className="h-9 whitespace-nowrap">
                        <th scope="col" className="px-5 font-medium">Opportunity</th>
                        <th scope="col" className="px-3 font-medium">Contact</th>
                        <th scope="col" className="px-3 font-medium">Stage</th>
                        <th scope="col" className="px-3 text-right font-medium">Value</th>
                        <th scope="col" className="px-3 text-right font-medium">Probability</th>
                        <th scope="col" className="px-3 font-medium">Status</th>
                        <th scope="col" className="px-3 font-medium">Close Date</th>
                        <th scope="col" className="px-5 text-right font-medium"><span className="sr-only">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {searchFilteredDeals.map((deal) => {
                        const statusInfo = STATUS_CONFIG[deal.status || "open"] || STATUS_CONFIG.open;
                        return (
                          <tr
                            key={deal.id}
                            onClick={() => openEditDealModal(deal)}
                            className="group h-11 cursor-pointer transition-colors hover:bg-surface-2"
                          >
                            <td className="px-5 font-medium text-ink">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openEditDealModal(deal);
                                }}
                                className="max-w-[260px] truncate text-left hover:text-blue-300"
                              >
                                {deal.title}
                              </button>
                            </td>
                            <td className="px-3">
                              <p className="truncate text-ink-2">{deal.contact_name || "—"}</p>
                              {deal.contact_company && <p className="truncate text-[12px] text-ink-4">{deal.contact_company}</p>}
                            </td>
                            <td className="px-3 text-ink-2">{deal.stage || "—"}</td>
                            <td className="px-3 text-right font-medium text-ink tabular-nums">{formatCurrency(deal.value)}</td>
                            <td className="px-3 text-right text-ink-2 tabular-nums">{typeof deal.probability === "number" ? `${deal.probability}%` : "—"}</td>
                            <td className="px-3">
                              <StatusPill tone={statusInfo.tone}>{statusInfo.label}</StatusPill>
                              {deal.status === "lost" && deal.lost_reason && (
                                <p className="mt-0.5 truncate text-[11.5px] text-ink-4" title={`Lost reason: ${deal.lost_reason}`}>{deal.lost_reason}</p>
                              )}
                            </td>
                            <td className="px-3 text-ink-3 tabular-nums">
                              {deal.close_date
                                ? new Date(deal.close_date).toLocaleDateString([], {
                                    month: "short",
                                    day: "numeric",
                                    year: "numeric"
                                  })
                                : "—"}
                            </td>
                            <td className="px-5 text-right" onClick={(e) => e.stopPropagation()}>
                              <div className="flex items-center justify-end gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                {deal.contact_phone && (
                                  <button
                                    aria-label={`Call ${deal.contact_name || deal.contact_phone}`}
                                    type="button"
                                    onClick={() => requestDialer(deal.contact_phone, true)}
                                    className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink"
                                    title="Call"
                                  >
                                    <Phone aria-hidden="true" className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                <button
                                  aria-label={`Edit ${deal.title}`}
                                  type="button"
                                  onClick={() => openEditDealModal(deal)}
                                  className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink"
                                  title="Edit"
                                >
                                  <Edit2 aria-hidden="true" className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  aria-label={`Delete ${deal.title}`}
                                  type="button"
                                  onClick={() => confirmAndDeleteDeal(deal)}
                                  className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-red-500/10 hover:text-red-300"
                                  title="Delete"
                                >
                                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>
          )}
        </div>
      )}

      {/* =========================================================================
          TAB 2: FORECAST
         ========================================================================= */}
      {activeTab === "forecast" && (
        <ForecastTab
          pipeline={activePipeline}
          stages={stages}
          deals={pipelineDeals}
          onOpenOpportunity={openEditDealModal}
        />
      )}

      {/* =========================================================================
          TAB 3: PIPELINES MANAGEMENT
         ========================================================================= */}
      {activeTab === "pipelines" && (
        <PipelinesTab
          pipelines={pipelines}
          deals={deals}
          activePipelineId={activePipelineId}
          onSelectPipeline={(id) => {
            setActivePipelineId(id);
            setActiveTab("opportunities");
          }}
          onEditPipeline={openEditPipelineModal}
          onCreatePipeline={openCreatePipelineModal}
          onDuplicatePipeline={handleDuplicatePipeline}
          onDeletePipeline={handleDeletePipeline}
          onSetDefaultPipeline={handleSetDefaultPipeline}
        />
      )}

      {/* =========================================================================
          TAB 4: BULK ACTIONS AUDIT LOG
         ========================================================================= */}
      {activeTab === "bulk_actions" && (
        <BulkActionsTab
          accountId={accountId}
          activePipeline={activePipeline}
          deals={pipelineDeals}
          onRefreshData={() => loadData(true)}
        />
      )}

      {/* Floating Bottom Status Drop Dock (Won / Lost / Abandoned) */}
      <BottomStatusDropDock
        isVisible={Boolean(draggingDeal)}
        dragOverStatusTarget={dragOverStatusTarget}
        onDragOver={handleStatusDockDragOver}
        onDragLeave={handleStatusDockDragLeave}
        onDrop={handleDropOnStatusDock}
      />

      {/* Opportunity Modal (Create / Edit) */}
      <OpportunityModal
        open={showOpportunityModal}
        onOpenChange={setShowOpportunityModal}
        deal={editingDeal}
        pipelines={pipelines}
        activePipelineId={activePipelineId}
        contacts={contacts}
        accountId={accountId}
        agencyId={agencyId}
        prefilledStage={prefilledStage}
        assignees={assignees}
        lostReasons={lostReasons}
        cardConfig={cardConfig}
        onApplyCardConfig={handleSaveCardConfig}
        onSave={handleSaveDeal}
        onDelete={handleDeleteDeal}
        onRefreshContacts={() => loadData(true)}
      />

      {/* Lost reason (asked whenever an opportunity is marked Lost from the board) */}
      <LostReasonDialog
        open={Boolean(lostPrompt)}
        onOpenChange={(v) => { if (!v) setLostPrompt(null); }}
        dealTitle={lostPrompt?.deal?.title}
        reasons={lostReasons}
        initialReason={lostPrompt?.deal?.lost_reason}
        onSubmit={({ reason, note }) => applyStatus(lostPrompt.deal, "lost", { lost_reason: reason, lost_note: note })}
      />

      {/* Pipeline & Stages Manager Modal */}
      <PipelineManagerModal
        open={showPipelineManager}
        onOpenChange={setShowPipelineManager}
        pipeline={editingPipelineForModal || activePipeline}
        pipelines={pipelines}
        onSavePipeline={handleSavePipeline}
        onCreatePipeline={handleCreatePipeline}
        onDeletePipeline={handleDeletePipeline}
      />

      {/* GoHighLevel Customize Card Drawer (Manage Fields) */}
      <CustomizeCardDrawer
        open={showManageFields}
        onClose={() => setShowManageFields(false)}
        cardConfig={cardConfig}
        onApply={handleSaveCardConfig}
        accountId={accountId}
        agencyId={agencyId}
      />

      {/* Import Opportunities Modal */}
      <ImportOpportunitiesModal
        open={showImportModal}
        onOpenChange={setShowImportModal}
        activePipeline={activePipeline}
        accountId={accountId}
        agencyId={agencyId}
        contacts={contacts}
        onImportComplete={() => loadData(true)}
      />
    </Page>
  );
}
