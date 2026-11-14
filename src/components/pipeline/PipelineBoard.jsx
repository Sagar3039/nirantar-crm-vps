import { useState, useEffect, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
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
  STATUS_CONFIG
} from "./pipelineConstants";
import { cn } from "@/lib/utils";
import { Page, PageHeader, PageTabs, Segmented, Section, Toolbar, EmptyState, StatusPill } from "@/components/app/kit";
import { requestDialer } from "@/lib/dialerStore";
import { _getDocs, _addDoc, _updateDoc, _deleteDoc } from "@/lib/firestoreCrud";

export default function PipelineBoard({
  accountId = null,
  title = "Opportunities"
}) {
  const navigate = useNavigate();

  // Primary Navigation Tab: 'opportunities' | 'forecast' | 'pipelines' | 'bulk_actions'
  const [activeTab, setActiveTab] = useState("opportunities");

  // Primary Entity State
  const [pipelines, setPipelines] = useState([]);
  const [activePipelineId, setActivePipelineId] = useState(null);
  const [deals, setDeals] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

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

  // Initial Data Load & Seeding
  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);

    try {
      const pipelineQuery = accountId
        ? _getDocs("Pipeline", { sub_account_id: accountId })
        : _getDocs("Pipeline");

      const oppQuery = accountId
        ? _getDocs("Opportunity", { sub_account_id: accountId })
        : _getDocs("Opportunity");

      const dealQuery = accountId
        ? _getDocs("Deal", { sub_account_id: accountId })
        : _getDocs("Deal");

      const contactQuery = accountId
        ? _getDocs("Contact", { sub_account_id: accountId })
        : _getDocs("Contact");

      const [loadedPipelines, loadedOpps, loadedDeals, loadedContacts] = await Promise.all([
        pipelineQuery.catch(() => []),
        oppQuery.catch(() => []),
        dealQuery.catch(() => []),
        contactQuery.catch(() => [])
      ]);

      let finalPipelines = loadedPipelines || [];

      // Auto-seed default GHL pipelines if none exist to exactly match the screenshot
      if (finalPipelines.length === 0) {
        const coldPipeline = await _addDoc("Pipeline", {
          name: "Cold Opportunities",
          stages: COLD_OPPORTUNITIES_STAGES,
          is_default: true,
          sub_account_id: accountId || undefined
        });

        const hotPipeline = await _addDoc("Pipeline", {
          name: "Hot Opportunites",
          stages: HOT_OPPORTUNITIES_STAGES,
          is_default: false,
          sub_account_id: accountId || undefined
        });

        const warmPipeline = await _addDoc("Pipeline", {
          name: "Warm Opportunities",
          stages: WARM_OPPORTUNITIES_STAGES,
          is_default: false,
          sub_account_id: accountId || undefined
        });

        finalPipelines = [coldPipeline, hotPipeline, warmPipeline];
      }

      setPipelines(finalPipelines);

      // Select Cold Opportunities or default
      setActivePipelineId((prevId) => {
        if (prevId && finalPipelines.some((p) => p.id === prevId)) return prevId;
        const defaultP =
          finalPipelines.find((p) => p.name === "Cold Opportunities") ||
          finalPipelines.find((p) => p.is_default) ||
          finalPipelines[0];
        return defaultP ? defaultP.id : null;
      });

      // Deduplicate deals from Deal and Opportunity collections
      const rawMerged = [...(loadedDeals || []), ...(loadedOpps || [])];
      const seen = new Set();
      const dedupedDeals = [];

      for (const d of rawMerged) {
        if (!seen.has(d.id)) {
          seen.add(d.id);
          dedupedDeals.push(d);
        }
      }

      setDeals(dedupedDeals);
      setContacts(Array.isArray(loadedContacts) ? loadedContacts : []);
    } catch (err) {
      console.error("Error loading pipeline data:", err);
      toast.error("Failed to load pipeline data");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [accountId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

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

  // Filtered Deals for the Active Pipeline
  const pipelineDeals = useMemo(() => {
    return deals.filter((d) => {
      if (!activePipeline) return true;
      if (d.pipeline_id) return d.pipeline_id === activePipeline.id;
      return true;
    });
  }, [deals, activePipeline]);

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

  // Drop onto a Stage Column
  const handleDropOnStage = useCallback(
    async (e, destinationStageName) => {
      e.preventDefault();
      e.stopPropagation();

      const dealId = e.dataTransfer?.getData("text/plain") || draggingDeal?.id;
      const targetDeal = draggingDeal || deals.find((d) => d.id === dealId);

      setDraggingDeal(null);
      setDragOverStageName(null);
      setDragOverStatusTarget(null);

      if (!targetDeal || targetDeal.stage === destinationStageName) return;

      const previousDeals = [...deals];

      setDeals((prev) =>
        prev.map((d) =>
          d.id === targetDeal.id
            ? { ...d, stage: destinationStageName, updated_at: new Date().toISOString() }
            : d
        )
      );

      toast.success(`Moved to "${destinationStageName}"`, {
        description: `${targetDeal.title} • ${formatCurrency(targetDeal.value)}`
      });

      try {
        await Promise.all([
          _updateDoc("Deal", targetDeal.id, {
            stage: destinationStageName,
            pipeline_id: activePipeline?.id,
            updated_at: new Date().toISOString()
          }).catch(() => null),
          _updateDoc("Opportunity", targetDeal.id, {
            stage: destinationStageName,
            pipeline_id: activePipeline?.id,
            updated_at: new Date().toISOString()
          }).catch(() => null)
        ]);

        if (targetDeal.contact_id) {
          await _addDoc("Activity", {
            type: "opportunity",
            title: `Opportunity Moved: ${targetDeal.title}`,
            description: `Stage updated to "${destinationStageName}"`,
            contact_id: targetDeal.contact_id,
            contact_name: targetDeal.contact_name || "",
            sub_account_id: accountId,
            status: "completed",
            created_date: new Date().toISOString()
          }).catch(() => null);
        }
      } catch (err) {
        console.error("Failed to update deal stage:", err);
        setDeals(previousDeals);
        toast.error("Failed to move deal. Reverted changes.");
      }
    },
    [draggingDeal, deals, activePipeline, accountId]
  );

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

  const handleDropOnStatusDock = useCallback(
    async (e, targetStatus) => {
      e.preventDefault();
      e.stopPropagation();

      const dealId = e.dataTransfer?.getData("text/plain") || draggingDeal?.id;
      const targetDeal = draggingDeal || deals.find((d) => d.id === dealId);

      setDraggingDeal(null);
      setDragOverStageName(null);
      setDragOverStatusTarget(null);

      if (!targetDeal) return;

      const previousDeals = [...deals];

      setDeals((prev) =>
        prev.map((d) =>
          d.id === targetDeal.id
            ? { ...d, status: targetStatus, updated_at: new Date().toISOString() }
            : d
        )
      );

      if (targetStatus === "won") {
        confetti({
          particleCount: 100,
          spread: 70,
          origin: { y: 0.6 }
        });
        toast.success(`🎉 Won Opportunity!`, {
          description: `${targetDeal.title} • ${formatCurrency(targetDeal.value)} marked Won`
        });
      } else if (targetStatus === "lost") {
        toast.error(`Marked as Lost`, {
          description: `${targetDeal.title} marked Lost`
        });
      } else {
        toast.info(`Marked as Abandoned`, {
          description: `${targetDeal.title} moved to Abandoned`
        });
      }

      try {
        await Promise.all([
          _updateDoc("Deal", targetDeal.id, {
            status: targetStatus,
            updated_at: new Date().toISOString()
          }).catch(() => null),
          _updateDoc("Opportunity", targetDeal.id, {
            status: targetStatus,
            updated_at: new Date().toISOString()
          }).catch(() => null)
        ]);
      } catch (err) {
        console.error("Failed to update status dock:", err);
        setDeals(previousDeals);
        toast.error("Failed to update status");
      }
    },
    [draggingDeal, deals]
  );

  const handleCardStatusChange = useCallback(
    async (deal, newStatus) => {
      const previousDeals = [...deals];
      setDeals((prev) =>
        prev.map((d) => (d.id === deal.id ? { ...d, status: newStatus } : d))
      );

      if (newStatus === "won") {
        confetti({
          particleCount: 90,
          spread: 60,
          origin: { y: 0.7 }
        });
      }

      toast.success(`Opportunity marked as ${newStatus}`);

      try {
        await Promise.all([
          _updateDoc("Deal", deal.id, { status: newStatus }).catch(() => null),
          _updateDoc("Opportunity", deal.id, { status: newStatus }).catch(() => null)
        ]);
      } catch (err) {
        console.error("Failed to update status:", err);
        setDeals(previousDeals);
        toast.error("Failed to update status");
      }
    },
    [deals]
  );

  const handleCardMoveToStage = useCallback(
    async (deal, newStageName) => {
      const previousDeals = [...deals];
      setDeals((prev) =>
        prev.map((d) => (d.id === deal.id ? { ...d, stage: newStageName } : d))
      );
      toast.success(`Moved to "${newStageName}"`);

      try {
        await Promise.all([
          _updateDoc("Deal", deal.id, { stage: newStageName }).catch(() => null),
          _updateDoc("Opportunity", deal.id, { stage: newStageName }).catch(() => null)
        ]);
      } catch (err) {
        console.error("Failed to move deal:", err);
        setDeals(previousDeals);
        toast.error("Failed to move deal");
      }
    },
    [deals]
  );

  // Save Deal (Create or Update)
  const handleSaveDeal = async (payload) => {
    try {
      const normalizedPayload = {
        ...payload,
        pipeline_id: payload.pipeline_id || activePipeline?.id,
        sub_account_id: accountId || undefined,
        updated_at: new Date().toISOString()
      };

      if (payload.id) {
        await _updateDoc("Deal", payload.id, normalizedPayload);
        await _updateDoc("Opportunity", payload.id, normalizedPayload).catch(() => null);
        setDeals((prev) =>
          prev.map((d) => (d.id === payload.id ? { ...d, ...normalizedPayload } : d))
        );
        toast.success("Opportunity updated successfully");
      } else {
        const created = await _addDoc("Deal", {
          ...normalizedPayload,
          created_at: new Date().toISOString()
        });

        await _addDoc("Opportunity", {
          ...normalizedPayload,
          created_at: new Date().toISOString()
        }).catch(() => null);

        setDeals((prev) => [created, ...prev]);

        if (payload.contact_id) {
          await _addDoc("Activity", {
            type: "opportunity",
            title: `New Opportunity: ${payload.title}`,
            description: `Value: ${formatCurrency(payload.value)} in stage "${payload.stage}"`,
            contact_id: payload.contact_id,
            contact_name: payload.contact_name || "",
            sub_account_id: accountId,
            status: "completed",
            created_date: new Date().toISOString()
          }).catch(() => null);
        }

        toast.success("Opportunity created successfully");
      }
    } catch (err) {
      console.error("Save opportunity error:", err);
      toast.error("Failed to save opportunity");
    }
  };

  // Delete Deal
  const handleDeleteDeal = async (dealId) => {
    try {
      await Promise.all([
        _deleteDoc("Deal", dealId).catch(() => null),
        _deleteDoc("Opportunity", dealId).catch(() => null)
      ]);
      setDeals((prev) => prev.filter((d) => d.id !== dealId));
      toast.success("Opportunity deleted");
    } catch (err) {
      toast.error("Failed to delete opportunity");
    }
  };

  // Save Pipeline Changes
  const handleSavePipeline = async (pipelineData) => {
    await _updateDoc("Pipeline", pipelineData.id, {
      name: pipelineData.name,
      stages: pipelineData.stages
    });
    setPipelines((prev) =>
      prev.map((p) => (p.id === pipelineData.id ? { ...p, ...pipelineData } : p))
    );
    toast.success("Pipeline updated successfully");
  };

  // Create New Pipeline
  const handleCreatePipeline = async (pipelineData) => {
    const created = await _addDoc("Pipeline", {
      ...pipelineData,
      sub_account_id: accountId || undefined
    });
    setPipelines((prev) => [...prev, created]);
    setActivePipelineId(created.id);
    toast.success(`Created pipeline "${created.name}"`);
  };

  // Duplicate Pipeline
  const handleDuplicatePipeline = async (sourcePipeline) => {
    const duplicatedData = {
      name: `${sourcePipeline.name} (Copy)`,
      stages: sourcePipeline.stages || COLD_OPPORTUNITIES_STAGES,
      is_default: false,
      sub_account_id: accountId || undefined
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
    toast.success("Pipeline deleted");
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
      d.probability || 50,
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

  if (loading) {
    return (
      <Page width="full" className="min-h-full">
        <PageHeader title={title} description="Track every deal from first contact to close." />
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
              <Button size="sm" variant="outline" onClick={() => setShowImportModal(true)}>
                <Upload aria-hidden="true" />
                Import
              </Button>
              <Button size="sm" onClick={() => openAddDealModal()}>
                <Plus aria-hidden="true" />
                Add Opportunity
              </Button>
            </>
          ) : null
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
                            onStatusChange={handleCardStatusChange}
                            onMoveToStage={handleCardMoveToStage}
                            onDelete={() => handleDeleteDeal(deal.id)}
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
                            <td className="px-3 text-ink-2">{deal.stage || "Lead In"}</td>
                            <td className="px-3 text-right font-medium text-ink tabular-nums">{formatCurrency(deal.value)}</td>
                            <td className="px-3 text-right text-ink-2 tabular-nums">{deal.probability || 50}%</td>
                            <td className="px-3">
                              <StatusPill tone={statusInfo.tone}>{statusInfo.label}</StatusPill>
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
                                  onClick={() => handleDeleteDeal(deal.id)}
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
        prefilledStage={prefilledStage}
        onSave={handleSaveDeal}
        onDelete={handleDeleteDeal}
        onRefreshContacts={() => loadData(true)}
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
      />

      {/* Import Opportunities Modal */}
      <ImportOpportunitiesModal
        open={showImportModal}
        onOpenChange={setShowImportModal}
        activePipeline={activePipeline}
        accountId={accountId}
        onImportComplete={() => loadData(true)}
      />
    </Page>
  );
}
