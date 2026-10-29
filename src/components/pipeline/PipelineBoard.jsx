import { useState, useEffect, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import confetti from "canvas-confetti";
import { toast } from "sonner";
import {
  Plus,
  Search,
  ChevronDown,
  Download,
  Upload,
  LayoutGrid,
  List as ListIcon,
  MoreVertical,
  Settings as SettingsIcon,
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
import ManageFieldsModal from "./ManageFieldsModal";
import ImportOpportunitiesModal from "./ImportOpportunitiesModal";
import ForecastTab from "./ForecastTab";
import PipelinesTab from "./PipelinesTab";
import BulkActionsTab from "./BulkActionsTab";

import {
  COLD_OPPORTUNITIES_STAGES,
  HOT_OPPORTUNITIES_STAGES,
  WARM_OPPORTUNITIES_STAGES,
  DEFAULT_CARD_FIELDS,
  DEFAULT_CUSTOMIZE_CARD_CONFIG,
  migrateOldCardFields,
  formatCurrency,
  STATUS_CONFIG
} from "./pipelineConstants";
import { cn } from "@/lib/utils";
import {
  collection,
  query,
  where,
  getDocs,
  doc,
  deleteDoc,
  updateDoc,
  addDoc
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { requestDialer } from "@/lib/dialerStore";

const cleanData = (obj) => {
  if (!obj || typeof obj !== "object") return obj;
  return Object.fromEntries(
    Object.entries(obj).filter(([_, v]) => v !== undefined)
  );
};

const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined && v !== null) q = query(q, where(k, "==", v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
};

const _addDoc = async (coll, data) => {
  const sanitized = cleanData(data);
  const ref = await addDoc(collection(db, coll), sanitized);
  return { id: ref.id, ...sanitized };
};

const _updateDoc = async (coll, id, data) => {
  const sanitized = cleanData(data);
  await updateDoc(doc(db, coll, id), sanitized);
  return { id, ...sanitized };
};

const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};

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

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] space-y-4">
        <div className="w-9 h-9 border-3 border-blue-200 border-t-[#155eef] rounded-full animate-spin" />
        <p className="text-xs font-medium text-slate-500 animate-pulse">
          Loading Opportunities & Pipelines...
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-full bg-white select-none">
      {/* =========================================================================
          1. TOP HEADER & TABS BAR (Matches GoHighLevel Screenshot)
         ========================================================================= */}
      <div className="px-6 pt-5 bg-white border-b border-slate-200">
        <div className="flex items-center gap-8">
          {/* Main Title */}
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            {title}
          </h1>

          {/* GoHighLevel Sub-Tabs */}
          <div className="flex items-center gap-6">
            {[
              { id: "opportunities", label: "Opportunities" },
              { id: "forecast", label: "Forecast" },
              { id: "pipelines", label: "Pipelines" },
              { id: "bulk_actions", label: "Bulk Actions" }
            ].map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    "relative pb-3 text-sm font-medium transition-colors cursor-pointer",
                    isActive
                      ? "text-[#155eef] font-semibold"
                      : "text-slate-500 hover:text-slate-900"
                  )}
                >
                  {tab.label}
                  {isActive && (
                    <span className="absolute bottom-0 left-0 right-0 h-[2.5px] bg-[#155eef] rounded-t-full" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* =========================================================================
          TAB 1: OPPORTUNITIES (Active Board & List View)
         ========================================================================= */}
      {activeTab === "opportunities" && (
        <div className="flex-1 flex flex-col p-6 space-y-4">
          {/* Primary Action / Pipeline Selector Bar (Matches Screenshot) */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            {/* Left: Pipeline Selector Dropdown & Opportunity Count Pill */}
            <div className="flex items-center gap-3">
              <DropdownMenu
                open={pipelineDropdownOpen}
                onOpenChange={setPipelineDropdownOpen}
              >
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className={cn(
                      "flex items-center justify-between gap-3 w-56 px-3.5 py-2 rounded-lg bg-white text-sm font-medium text-slate-900 transition-all shadow-2xs cursor-pointer border",
                      pipelineDropdownOpen
                        ? "border-[#155eef] ring-2 ring-blue-100"
                        : "border-slate-200 hover:border-slate-300"
                    )}
                  >
                    <span className="truncate">{activePipeline?.name || "Cold Opportunities"}</span>
                    <ChevronDown className="w-4 h-4 text-slate-500 flex-shrink-0" />
                  </button>
                </DropdownMenuTrigger>

                <DropdownMenuContent
                  align="start"
                  className="w-56 p-1.5 rounded-lg border border-slate-200 shadow-xl bg-white z-50 text-slate-800"
                >
                  <div className="px-2.5 py-1.5 text-xs text-slate-400 font-normal select-none">
                    All pipelines
                  </div>

                  {pipelines.map((p) => {
                    const isSelected = p.id === activePipelineId;
                    return (
                      <DropdownMenuItem
                        key={p.id}
                        onClick={() => {
                          setActivePipelineId(p.id);
                          setPipelineDropdownOpen(false);
                        }}
                        className={cn(
                          "flex items-center justify-between py-2 px-2.5 rounded-md text-xs cursor-pointer",
                          isSelected
                            ? "bg-blue-50/80 text-[#155eef] font-semibold"
                            : "text-slate-700 hover:bg-slate-50"
                        )}
                      >
                        <span className="truncate">{p.name}</span>
                        {isSelected && <Check className="w-4 h-4 text-[#155eef] flex-shrink-0" />}
                      </DropdownMenuItem>
                    );
                  })}

                  <DropdownMenuSeparator className="my-1 border-slate-100" />

                  <DropdownMenuItem
                    onClick={() => {
                      setPipelineDropdownOpen(false);
                      openCreatePipelineModal();
                    }}
                    className="flex items-center gap-2 py-2 px-2.5 text-xs font-semibold text-[#155eef] hover:bg-blue-50/80 rounded-md cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#155eef]" />
                    <span>New pipeline</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              {/* Opportunities count pill */}
              <div className="px-3 py-1 rounded-full bg-blue-50/70 border border-blue-150 text-xs font-medium text-[#155eef]">
                {pipelineDeals.length} opportunities
              </div>
            </div>

            {/* Right: View Toggle, Import, + Add Opportunity, 3-dots */}
            <div className="flex items-center gap-2">
              {/* View Switcher: Kanban vs List */}
              <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-white">
                <button
                  type="button"
                  onClick={() => setBoardView("kanban")}
                  title="Kanban view"
                  className={cn(
                    "p-1.5 rounded-md transition-colors cursor-pointer",
                    boardView === "kanban"
                      ? "bg-slate-100 text-[#155eef]"
                      : "text-slate-400 hover:text-slate-700"
                  )}
                >
                  <LayoutGrid className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setBoardView("list")}
                  title="List table view"
                  className={cn(
                    "p-1.5 rounded-md transition-colors cursor-pointer",
                    boardView === "list"
                      ? "bg-slate-100 text-[#155eef]"
                      : "text-slate-400 hover:text-slate-700"
                  )}
                >
                  <ListIcon className="w-4 h-4" />
                </button>
              </div>

              {/* Import Button */}
              <Button
                variant="outline"
                onClick={() => setShowImportModal(true)}
                className="bg-white hover:bg-slate-50 border-slate-200 text-slate-700 text-xs sm:text-sm font-medium px-3.5 py-2 rounded-lg gap-2 shadow-2xs cursor-pointer h-9"
              >
                <Download className="w-4 h-4 text-slate-600" />
                <span>Import</span>
              </Button>

              {/* + Add Opportunity Button */}
              <Button
                onClick={() => openAddDealModal()}
                className="bg-[#155eef] hover:bg-[#124bba] text-white text-xs sm:text-sm font-medium px-4 py-2 rounded-lg gap-1.5 shadow-xs cursor-pointer h-9"
              >
                <Plus className="w-4 h-4" />
                <span>Add opportunity</span>
              </Button>

              {/* Three dots menu */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="p-2 rounded-lg border border-transparent hover:border-slate-200 hover:bg-slate-50 text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
                  >
                    <MoreVertical className="w-4 h-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52 rounded-lg shadow-lg border-slate-200 bg-white">
                  <DropdownMenuItem onClick={handleExportCSV} className="text-xs cursor-pointer gap-2">
                    <FileSpreadsheet className="w-3.5 h-3.5 text-[#155eef]" />
                    <span>Export to CSV</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setShowImportModal(true)} className="text-xs cursor-pointer gap-2">
                    <Upload className="w-3.5 h-3.5 text-slate-600" />
                    <span>Import opportunities</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setShowManageFields(true)} className="text-xs cursor-pointer gap-2">
                    <SettingsIcon className="w-3.5 h-3.5 text-slate-600" />
                    <span>Manage card fields</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => loadData(true)} className="text-xs cursor-pointer gap-2">
                    <RefreshCw className={cn("w-3.5 h-3.5 text-slate-600", refreshing && "animate-spin")} />
                    <span>Refresh data</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {/* Sub-bar: Search Input & Manage Fields (Aligned to Right) */}
          <div className="flex items-center justify-end gap-3 pt-1">
            <div className="relative w-64 sm:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search opportunities"
                className="w-full bg-white border border-slate-200 rounded-lg pl-9 pr-8 py-1.5 text-xs sm:text-sm text-slate-800 placeholder:text-slate-400 outline-none focus:border-[#155eef] focus:ring-1 focus:ring-blue-100 transition-all shadow-2xs"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowManageFields(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-transparent hover:border-slate-200 hover:bg-slate-50 text-xs sm:text-sm font-medium text-slate-700 transition-colors cursor-pointer"
            >
              <SettingsIcon className="w-4 h-4 text-slate-500" />
              <span>Manage fields</span>
            </button>
          </div>

          {/* Main Board Area (Kanban or List) */}
          {boardView === "kanban" ? (
            <div className="flex-1 flex flex-col">
              {/* Column Headers Row */}
              <div className="flex gap-4 overflow-x-auto pb-2 items-start">
                {stages.map((st) => {
                  const stName = typeof st === "string" ? st : st.name;
                  const stats = stageStats[stName] || { deals: [], count: 0, totalSum: 0 };
                  const isDragOver = dragOverStageName === stName;

                  return (
                    <div
                      key={stName}
                      onDragOver={(e) => handleStageDragOver(e, stName)}
                      onDragLeave={(e) => handleStageDragLeave(e, stName)}
                      onDrop={(e) => handleDropOnStage(e, stName)}
                      className={cn(
                        "w-72 sm:w-80 flex-shrink-0 flex flex-col transition-all duration-150",
                        isDragOver ? "ring-2 ring-[#155eef]/40 rounded-xl" : ""
                      )}
                    >
                      {/* Column Header Card (Matches Screenshot) */}
                      <div className="p-3.5 border border-slate-200 bg-white rounded-lg shadow-2xs mb-3 space-y-1">
                        <h3 className="text-sm font-bold text-slate-900 truncate">
                          {stName}
                        </h3>
                        <div className="flex items-center gap-2 text-xs text-slate-500 font-medium">
                          <span>{stats.count} opportunities</span>
                          <span>{formatCurrency(stats.totalSum)}</span>
                        </div>
                      </div>

                      {/* Opportunity Cards Inside Column */}
                      {stats.deals.length > 0 && (
                        <div className="space-y-3 pb-3">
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

                          <button
                            type="button"
                            onClick={() => openAddDealModal(stName)}
                            className="w-full py-2 rounded-lg border border-dashed border-slate-200 hover:border-[#155eef] text-xs font-medium text-slate-500 hover:text-[#155eef] hover:bg-blue-50/30 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>Add opportunity</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Empty State when active pipeline has 0 deals (Matches Screenshot) */}
              {pipelineDeals.length === 0 && (
                <EmptyOpportunitiesState
                  onAddOpportunity={() => openAddDealModal()}
                  onImport={() => setShowImportModal(true)}
                />
              )}
            </div>
          ) : (
            /* List Table View */
            <div className="bg-white border border-slate-200 rounded-lg shadow-2xs overflow-hidden flex-1">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="px-5 py-3">Opportunity Name</th>
                    <th className="px-4 py-3">Contact</th>
                    <th className="px-4 py-3">Stage</th>
                    <th className="px-4 py-3">Deal Value</th>
                    <th className="px-4 py-3">Probability</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Close Date</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {searchFilteredDeals.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-16 text-center text-slate-400">
                        {pipelineDeals.length === 0 ? (
                          <EmptyOpportunitiesState
                            onAddOpportunity={() => openAddDealModal()}
                            onImport={() => setShowImportModal(true)}
                          />
                        ) : (
                          "No opportunities match your search query."
                        )}
                      </td>
                    </tr>
                  ) : (
                    searchFilteredDeals.map((deal) => {
                      const statusInfo = STATUS_CONFIG[deal.status || "open"] || STATUS_CONFIG.open;
                      return (
                        <tr
                          key={deal.id}
                          onClick={() => openEditDealModal(deal)}
                          className="hover:bg-slate-50/70 transition-colors cursor-pointer group"
                        >
                          <td className="px-5 py-3 font-bold text-slate-900 group-hover:text-[#155eef]">
                            {deal.title}
                          </td>
                          <td className="px-4 py-3 text-slate-700">
                            <div>
                              <p className="font-medium text-slate-900">{deal.contact_name || "—"}</p>
                              {deal.contact_company && (
                                <p className="text-[10px] text-slate-400">{deal.contact_company}</p>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 text-slate-700">
                              <span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
                              <span>{deal.stage || "Lead In"}</span>
                            </span>
                          </td>
                          <td className="px-4 py-3 font-bold font-mono text-slate-900">
                            {formatCurrency(deal.value)}
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-600">
                            {deal.probability || 50}%
                          </td>
                          <td className="px-4 py-3">
                            <span className={cn("px-2 py-0.5 rounded-md text-[10px] font-bold border capitalize", statusInfo.badgeClass)}>
                              {statusInfo.label}
                            </span>
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-500">
                            {deal.close_date
                              ? new Date(deal.close_date).toLocaleDateString([], {
                                  month: "short",
                                  day: "numeric",
                                  year: "numeric"
                                })
                              : "—"}
                          </td>
                          <td className="px-5 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center justify-end gap-1">
                              {deal.contact_phone && (
                                <button
                                  type="button"
                                  onClick={() => requestDialer(deal.contact_phone, true)}
                                  className="p-1 rounded text-emerald-600 hover:bg-emerald-50"
                                  title="Call"
                                >
                                  <Phone className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openEditDealModal(deal)}
                                className="p-1 rounded text-slate-400 hover:text-slate-800 hover:bg-slate-100"
                                title="Edit"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteDeal(deal.id)}
                                className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                                title="Delete"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* =========================================================================
          TAB 2: FORECAST
         ========================================================================= */}
      {activeTab === "forecast" && (
        <div className="p-6 flex-1">
          <ForecastTab
            pipeline={activePipeline}
            stages={stages}
            deals={pipelineDeals}
            onOpenOpportunity={openEditDealModal}
          />
        </div>
      )}

      {/* =========================================================================
          TAB 3: PIPELINES MANAGEMENT
         ========================================================================= */}
      {activeTab === "pipelines" && (
        <div className="p-6 flex-1">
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
        </div>
      )}

      {/* =========================================================================
          TAB 4: BULK ACTIONS AUDIT LOG
         ========================================================================= */}
      {activeTab === "bulk_actions" && (
        <div className="p-6 flex-1">
          <BulkActionsTab
            accountId={accountId}
            activePipeline={activePipeline}
            deals={pipelineDeals}
            onRefreshData={() => loadData(true)}
          />
        </div>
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
    </div>
  );
}
