import { useState, useEffect, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import confetti from "canvas-confetti";
import { toast } from "sonner";
import {
  Plus,
  Search,
  SlidersHorizontal,
  ChevronDown,
  Layers,
  DollarSign,
  Trophy,
  TrendingUp,
  Hash,
  X,
  ArrowUpDown,
  Check,
  RefreshCw,
  Sparkles,
  LayoutGrid,
  ListFilter,
  BarChart3,
  Phone,
  Edit2,
  Trash2
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import OpportunityCard from "./OpportunityCard";
import BottomStatusDropDock from "./BottomStatusDropDock";
import OpportunityModal from "./OpportunityModal";
import PipelineManagerModal from "./PipelineManagerModal";
import {
  DEFAULT_PIPELINE_STAGES,
  DEFAULT_ONBOARDING_STAGES,
  STAGE_COLOR_PALETTE,
  formatCurrency,
  STATUS_CONFIG
} from "./pipelineConstants";
import { cn } from "@/lib/utils";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc } from "firebase/firestore";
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
  title = "Opportunities",
  subtitle = "Manage your sales pipeline, deals, and stages"
}) {
  const navigate = useNavigate();

  // Primary Entity State
  const [pipelines, setPipelines] = useState([]);
  const [activePipelineId, setActivePipelineId] = useState(null);
  const [deals, setDeals] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // View state: 'kanban' | 'list' | 'analytics'
  const [boardView, setBoardView] = useState("kanban");

  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all"); // "all" | "open" | "won" | "lost" | "abandoned"
  const [sortBy, setSortBy] = useState("created_desc");
  const [hideClosed, setHideClosed] = useState(false);

  // Modal State
  const [showOpportunityModal, setShowOpportunityModal] = useState(false);
  const [editingDeal, setEditingDeal] = useState(null);
  const [prefilledStage, setPrefilledStage] = useState(null);
  const [showPipelineManager, setShowPipelineManager] = useState(false);

  // Drag & Drop State
  const [draggingDeal, setDraggingDeal] = useState(null);
  const [dragOverStageName, setDragOverStageName] = useState(null);
  const [dragOverStatusTarget, setDragOverStatusTarget] = useState(null);

  // Initial Data Load
  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);

    try {
      // Query Pipeline, Opportunity, Deal, Contact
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

      // Auto-seed default pipeline if none exist
      if (finalPipelines.length === 0) {
        const defaultPipeline = await _addDoc("Pipeline", {
          name: "Sales Pipeline",
          stages: DEFAULT_PIPELINE_STAGES,
          is_default: true,
          sub_account_id: accountId || undefined
        });

        const onboardingPipeline = await _addDoc("Pipeline", {
          name: "Client Onboarding",
          stages: DEFAULT_ONBOARDING_STAGES,
          is_default: false,
          sub_account_id: accountId || undefined
        });

        finalPipelines = [defaultPipeline, onboardingPipeline];
      }

      setPipelines(finalPipelines);

      // Set active pipeline if not set
      setActivePipelineId((prevId) => {
        if (prevId && finalPipelines.some((p) => p.id === prevId)) return prevId;
        const defaultP = finalPipelines.find((p) => p.is_default) || finalPipelines[0];
        return defaultP ? defaultP.id : null;
      });

      // Merge and deduplicate deals from Opportunity and Deal collections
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
      return DEFAULT_PIPELINE_STAGES;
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

  // KPI Calculations for Active Pipeline
  const kpis = useMemo(() => {
    const openDeals = pipelineDeals.filter((d) => d.status === "open" || !d.status);
    const wonDeals = pipelineDeals.filter((d) => d.status === "won");
    const lostDeals = pipelineDeals.filter((d) => d.status === "lost");

    const totalPipelineValue = openDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
    const wonRevenue = wonDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);

    const closedCount = wonDeals.length + lostDeals.length;
    const winRate = closedCount > 0
      ? Math.round((wonDeals.length / closedCount) * 100)
      : pipelineDeals.length > 0
        ? Math.round((wonDeals.length / pipelineDeals.length) * 100)
        : 0;

    const avgDealSize = openDeals.length > 0 ? Math.round(totalPipelineValue / openDeals.length) : 0;

    const weightedForecast = openDeals.reduce((sum, d) => {
      const prob = typeof d.probability === "number" ? d.probability : 50;
      return sum + (Number(d.value) || 0) * (prob / 100);
    }, 0);

    return {
      totalPipelineValue,
      wonRevenue,
      winRate,
      openCount: openDeals.length,
      wonCount: wonDeals.length,
      avgDealSize,
      weightedForecast: Math.round(weightedForecast),
      totalCount: pipelineDeals.length
    };
  }, [pipelineDeals]);

  // Search & Filtered Deals Map
  const filteredAndSortedDeals = useMemo(() => {
    let result = [...pipelineDeals];

    // Status filter
    if (statusFilter !== "all") {
      result = result.filter((d) => (d.status || "open") === statusFilter);
    }

    if (hideClosed) {
      result = result.filter((d) => d.status === "open" || !d.status);
    }

    // Search query filter
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      result = result.filter((d) => {
        const titleMatch = d.title?.toLowerCase().includes(q);
        const contactMatch = d.contact_name?.toLowerCase().includes(q);
        const companyMatch = d.contact_company?.toLowerCase().includes(q);
        const tagsMatch = Array.isArray(d.tags) && d.tags.some((t) => t.toLowerCase().includes(q));
        const stageMatch = d.stage?.toLowerCase().includes(q);
        return titleMatch || contactMatch || companyMatch || tagsMatch || stageMatch;
      });
    }

    // Sorting
    result.sort((a, b) => {
      const valA = Number(a.value) || 0;
      const valB = Number(b.value) || 0;
      const probA = Number(a.probability) || 50;
      const probB = Number(b.probability) || 50;
      const dateA = a.close_date ? new Date(a.close_date).getTime() : 0;
      const dateB = b.close_date ? new Date(b.close_date).getTime() : 0;
      const createdA = a.created_date || a.created_at ? new Date(a.created_date || a.created_at).getTime() : 0;
      const createdB = b.created_date || b.created_at ? new Date(b.created_date || b.created_at).getTime() : 0;

      switch (sortBy) {
        case "value_desc":
          return valB - valA;
        case "value_asc":
          return valA - valB;
        case "date_asc":
          return dateA - dateB;
        case "title_asc":
          return (a.title || "").localeCompare(b.title || "");
        case "prob_desc":
          return probB - probA;
        case "created_desc":
        default:
          return createdB - createdA;
      }
    });

    return result;
  }, [pipelineDeals, statusFilter, hideClosed, searchQuery, sortBy]);

  // Stage Aggregations
  const stageStats = useMemo(() => {
    const stats = {};
    stages.forEach((st) => {
      const stName = typeof st === "string" ? st : st.name;
      const stageDeals = filteredAndSortedDeals.filter((d) => d.stage === stName);
      const totalSum = stageDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
      stats[stName] = {
        deals: stageDeals,
        count: stageDeals.length,
        totalSum
      };
    });
    return stats;
  }, [stages, filteredAndSortedDeals]);

  // Confetti trigger
  const fireConfetti = useCallback(() => {
    confetti({
      particleCount: 120,
      spread: 70,
      origin: { y: 0.8 },
      colors: ["#10b981", "#34d399", "#6ee7b7", "#f59e0b", "#3b82f6", "#8b5cf6"]
    });
  }, []);

  // Drag Handlers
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
            ? { ...d, stage: destinationStageName, updated_date: new Date().toISOString() }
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
          d.id === targetDeal.id ? { ...d, status: targetStatus, updated_date: new Date().toISOString() } : d
        )
      );

      if (targetStatus === "won") {
        fireConfetti();
        toast.success("🏆 Opportunity Won!", {
          description: `${targetDeal.title} • ${formatCurrency(targetDeal.value)} revenue booked.`
        });
      } else if (targetStatus === "lost") {
        toast.error("Opportunity Marked as Lost", {
          description: `${targetDeal.title}`
        });
      } else {
        toast.info("Opportunity Marked as Abandoned", {
          description: `${targetDeal.title}`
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
        console.error("Failed to update status:", err);
        setDeals(previousDeals);
        toast.error("Failed to update status");
      }
    },
    [draggingDeal, deals, fireConfetti]
  );

  // Status Change via Card Action
  const handleCardStatusChange = useCallback(
    async (deal, newStatus) => {
      const previousDeals = [...deals];

      setDeals((prev) =>
        prev.map((d) => (d.id === deal.id ? { ...d, status: newStatus } : d))
      );

      if (newStatus === "won") {
        fireConfetti();
        toast.success("🏆 Opportunity Won!", {
          description: `${deal.title} • ${formatCurrency(deal.value)} booked!`
        });
      } else {
        toast.info(`Opportunity marked as ${newStatus}`);
      }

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
    [deals, fireConfetti]
  );

  const handleCardMoveToStage = useCallback(
    async (deal, newStageName) => {
      if (deal.stage === newStageName) return;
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
        setDeals((prev) => prev.map((d) => (d.id === payload.id ? { ...d, ...normalizedPayload } : d)));
        toast.success("Opportunity updated successfully");
      } else {
        const created = await _addDoc("Deal", {
          ...normalizedPayload,
          created_at: new Date().toISOString()
        });

        // Mirror to Opportunity collection if available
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
    setPipelines((prev) => prev.map((p) => (p.id === pipelineData.id ? { ...p, ...pipelineData } : p)));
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

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-[calc(100vh-120px)] space-y-4">
        <div className="w-10 h-10 border-4 border-primary/20 border-t-primary rounded-full animate-spin" />
        <p className="text-sm font-medium text-muted-foreground animate-pulse">
          Loading Opportunities & Pipeline...
        </p>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-full min-h-[calc(100vh-80px)] flex flex-col select-none">
      {/* 1. Header & Multi-Pipeline Switcher Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 flex-shrink-0">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-bold tracking-tight text-foreground">{title}</h1>

            {/* Multi-Pipeline Switcher Dropdown */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-foreground transition-all shadow-2xs cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5 text-primary" />
                  <span>{activePipeline?.name || "Select Pipeline"}</span>
                  <ChevronDown className="w-3.5 h-3.5 text-muted-foreground" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64 z-50 rounded-xl">
                <div className="p-2 text-[10px] font-extrabold text-muted-foreground uppercase tracking-wider">
                  Select Sales Pipeline
                </div>
                {pipelines.map((p) => {
                  const pipeDeals = deals.filter((d) => (d.pipeline_id ? d.pipeline_id === p.id : true));
                  const isSelected = p.id === activePipelineId;
                  return (
                    <DropdownMenuItem
                      key={p.id}
                      onClick={() => setActivePipelineId(p.id)}
                      className={cn(
                        "flex items-center justify-between py-2 px-2.5 rounded-lg cursor-pointer text-xs",
                        isSelected && "bg-primary/10 text-primary font-bold"
                      )}
                    >
                      <div className="flex items-center gap-2 truncate">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: p.stages?.[0]?.color || "#3b82f6" }}
                        />
                        <span className="truncate">{p.name}</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[10px] bg-muted px-1.5 py-0.5 rounded font-mono text-muted-foreground">
                          {pipeDeals.length} deals
                        </span>
                        {isSelected && <Check className="w-3.5 h-3.5 text-primary" />}
                      </div>
                    </DropdownMenuItem>
                  );
                })}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => setShowPipelineManager(true)}
                  className="text-xs text-primary font-bold gap-2 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>+ Create New Pipeline</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Refresh Button */}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => loadData(true)}
              disabled={refreshing}
              className="h-8 w-8 text-muted-foreground hover:text-foreground cursor-pointer"
              title="Refresh pipeline data"
            >
              <RefreshCw className={cn("w-3.5 h-3.5", refreshing && "animate-spin text-primary")} />
            </Button>
          </div>
          <p className="text-xs text-muted-foreground mt-1">{subtitle}</p>
        </div>

        {/* Top Actions & View Switcher */}
        <div className="flex items-center gap-2.5 flex-wrap">
          {/* View Switcher Pills */}
          <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-xl">
            {[
              { id: "kanban", label: "Kanban", icon: LayoutGrid },
              { id: "list", label: "List Table", icon: ListFilter },
              { id: "analytics", label: "Funnel Forecast", icon: BarChart3 }
            ].map((v) => {
              const isActive = boardView === v.id;
              const Icon = v.icon;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setBoardView(v.id)}
                  className={cn(
                    "px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer",
                    isActive
                      ? "bg-card text-foreground shadow-xs font-bold"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{v.label}</span>
                </button>
              );
            })}
          </div>

          <Button
            variant="outline"
            onClick={() => setShowPipelineManager(true)}
            className="rounded-xl text-xs gap-1.5 shadow-2xs hover:bg-muted cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Manage Stages</span>
          </Button>

          <Button
            onClick={() => openAddDealModal()}
            className="rounded-xl text-xs font-bold gap-1.5 shadow-sm bg-primary text-primary-foreground hover:bg-primary/90 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>New Opportunity</span>
          </Button>
        </div>
      </div>

      {/* 2. Pipeline Summary KPI Metric Banner */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 flex-shrink-0">
        <div className="bg-card border border-border rounded-2xl p-3.5 shadow-2xs space-y-1">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[10px] font-bold uppercase tracking-wider">Pipeline Value</span>
            <DollarSign className="w-4 h-4 text-primary" />
          </div>
          <p className="text-lg font-extrabold text-foreground tracking-tight">
            {formatCurrency(kpis.totalPipelineValue)}
          </p>
          <p className="text-[11px] text-muted-foreground">{kpis.openCount} open deals</p>
        </div>

        <div className="bg-card border border-border rounded-2xl p-3.5 shadow-2xs space-y-1">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[10px] font-bold uppercase tracking-wider">Won Revenue</span>
            <Trophy className="w-4 h-4 text-emerald-500" />
          </div>
          <p className="text-lg font-extrabold text-emerald-600 dark:text-emerald-400 tracking-tight">
            {formatCurrency(kpis.wonRevenue)}
          </p>
          <p className="text-[11px] text-muted-foreground">{kpis.wonCount} won deals</p>
        </div>

        <div className="bg-card border border-border rounded-2xl p-3.5 shadow-2xs space-y-1">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[10px] font-bold uppercase tracking-wider">Win Rate</span>
            <TrendingUp className="w-4 h-4 text-blue-500" />
          </div>
          <p className="text-lg font-extrabold text-foreground tracking-tight">{kpis.winRate}%</p>
          <p className="text-[11px] text-muted-foreground">Won vs closed ratio</p>
        </div>

        <div className="bg-card border border-border rounded-2xl p-3.5 shadow-2xs space-y-1">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[10px] font-bold uppercase tracking-wider">Weighted Forecast</span>
            <Sparkles className="w-4 h-4 text-amber-500" />
          </div>
          <p className="text-lg font-extrabold text-foreground tracking-tight">
            {formatCurrency(kpis.weightedForecast)}
          </p>
          <p className="text-[11px] text-muted-foreground">Probability weighted</p>
        </div>

        <div className="bg-card border border-border rounded-2xl p-3.5 shadow-2xs space-y-1 col-span-2 sm:col-span-1">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[10px] font-bold uppercase tracking-wider">Avg Deal Size</span>
            <Hash className="w-4 h-4 text-indigo-500" />
          </div>
          <p className="text-lg font-extrabold text-foreground tracking-tight">
            {formatCurrency(kpis.avgDealSize)}
          </p>
          <p className="text-[11px] text-muted-foreground">Per opportunity</p>
        </div>
      </div>

      {/* 3. Search & Filter Bar */}
      <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 bg-card border border-border rounded-2xl p-3 shadow-2xs flex-shrink-0">
        <div className="flex items-center gap-2 flex-1 max-w-md">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search deals, contacts, tags, values..."
              className="w-full bg-muted/60 border border-input rounded-xl pl-9 pr-8 py-1.5 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:ring-1 focus:ring-primary focus:bg-background transition-all"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Status Filter Tabs */}
          <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-xl">
            {[
              { id: "all", label: "All" },
              { id: "open", label: "Open" },
              { id: "won", label: "Won" },
              { id: "lost", label: "Lost" }
            ].map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setStatusFilter(st.id)}
                className={cn(
                  "px-2.5 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer",
                  statusFilter === st.id
                    ? "bg-card text-foreground shadow-xs font-bold"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {st.label}
              </button>
            ))}
          </div>

          {/* Sort Selector */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="rounded-xl text-xs gap-1.5 h-8">
                <ArrowUpDown className="w-3.5 h-3.5 text-muted-foreground" />
                <span className="hidden sm:inline">Sort: </span>
                <span className="font-semibold">
                  {sortBy === "value_desc" ? "Value: High to Low" :
                   sortBy === "value_asc" ? "Value: Low to High" :
                   sortBy === "date_asc" ? "Close Date" :
                   sortBy === "title_asc" ? "Title" :
                   sortBy === "prob_desc" ? "Probability" : "Newest"}
                </span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44 rounded-xl">
              <DropdownMenuItem onClick={() => setSortBy("created_desc")} className="text-xs">Newest Created</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortBy("value_desc")} className="text-xs">Value: High to Low</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortBy("value_asc")} className="text-xs">Value: Low to High</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortBy("prob_desc")} className="text-xs">Probability: High to Low</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortBy("date_asc")} className="text-xs">Close Date</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortBy("title_asc")} className="text-xs">Alphabetical Title</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* 4. VIEW 1: KANBAN BOARD VIEW */}
      {boardView === "kanban" && (
        <div className="flex-1 flex gap-4 overflow-x-auto pb-4 items-start min-h-[500px]">
          {stages.map((st) => {
            const stName = typeof st === "string" ? st : st.name;
            const stColor = st.color || STAGE_COLOR_PALETTE[0];
            const stats = stageStats[stName] || { deals: [], count: 0, totalSum: 0 };
            const isDragOver = dragOverStageName === stName;

            return (
              <div
                key={stName}
                onDragOver={(e) => handleStageDragOver(e, stName)}
                onDragLeave={(e) => handleStageDragLeave(e, stName)}
                onDrop={(e) => handleDropOnStage(e, stName)}
                className={cn(
                  "w-80 flex-shrink-0 flex flex-col rounded-2xl border transition-all duration-150 bg-muted/20",
                  isDragOver ? "border-primary ring-2 ring-primary/20 bg-primary/5 shadow-md" : "border-border/80"
                )}
              >
                {/* Column Header */}
                <div className="p-3.5 border-b border-border/80 bg-card rounded-t-2xl flex items-center justify-between">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-2.5 h-2.5 rounded-full shrink-0 shadow-xs" style={{ backgroundColor: stColor }} />
                    <h3 className="text-xs font-bold text-foreground truncate">{stName}</h3>
                    <span className="text-[10px] font-bold font-mono bg-muted text-muted-foreground px-1.5 py-0.2 rounded-full">
                      {stats.count}
                    </span>
                  </div>

                  <span className="text-xs font-extrabold text-foreground font-mono">
                    {formatCurrency(stats.totalSum)}
                  </span>
                </div>

                {/* Cards Container */}
                <div className="p-3 space-y-3 flex-1 overflow-y-auto max-h-[calc(100vh-320px)] min-h-[140px]">
                  {stats.deals.map((deal) => (
                    <OpportunityCard
                      key={deal.id}
                      deal={deal}
                      stages={stages}
                      isBeingDragged={draggingDeal?.id === deal.id}
                      onDragStart={handleDragStart}
                      onDragEnd={handleDragEnd}
                      onEdit={openEditDealModal}
                      onStatusChange={handleCardStatusChange}
                      onMoveToStage={handleCardMoveToStage}
                      onDelete={() => handleDeleteDeal(deal.id)}
                    />
                  ))}

                  {/* Add Deal Button in Column */}
                  <button
                    type="button"
                    onClick={() => openAddDealModal(stName)}
                    className="w-full py-2.5 rounded-xl border border-dashed border-border/70 hover:border-primary/50 text-xs font-semibold text-muted-foreground hover:text-primary hover:bg-muted/40 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Opportunity</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 5. VIEW 2: LIST / TABLE VIEW */}
      {boardView === "list" && (
        <div className="bg-card border border-border rounded-2xl shadow-xs overflow-hidden flex-1">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/40 border-b border-border text-muted-foreground font-bold uppercase text-[10px] tracking-wider">
                <tr>
                  <th className="px-5 py-3.5">Opportunity Title</th>
                  <th className="px-4 py-3.5">Contact & Company</th>
                  <th className="px-4 py-3.5">Stage</th>
                  <th className="px-4 py-3.5">Deal Value</th>
                  <th className="px-4 py-3.5">Win Probability</th>
                  <th className="px-4 py-3.5">Expected Close</th>
                  <th className="px-4 py-3.5">Status</th>
                  <th className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {filteredAndSortedDeals.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-center py-16 text-muted-foreground">
                      No opportunities match your filter
                    </td>
                  </tr>
                ) : (
                  filteredAndSortedDeals.map((deal) => {
                    const statusInfo = STATUS_CONFIG[deal.status || "open"] || STATUS_CONFIG.open;
                    const prob = typeof deal.probability === "number" ? deal.probability : 50;

                    return (
                      <tr
                        key={deal.id}
                        onClick={() => openEditDealModal(deal)}
                        className="hover:bg-muted/40 transition-colors cursor-pointer"
                      >
                        <td className="px-5 py-3.5 font-bold text-foreground">
                          {deal.title}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="space-y-0.5">
                            <p className="font-semibold text-foreground">{deal.contact_name || "Unassigned"}</p>
                            {deal.contact_company && (
                              <p className="text-[10px] text-muted-foreground">{deal.contact_company}</p>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-muted border border-border">
                            <span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
                            <span>{deal.stage || "Lead In"}</span>
                          </span>
                        </td>
                        <td className="px-4 py-3.5 font-extrabold font-mono text-foreground">
                          {formatCurrency(deal.value)}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex items-center gap-2">
                            <div className="w-16 h-1.5 bg-muted rounded-full overflow-hidden">
                              <div
                                className="h-full bg-primary rounded-full"
                                style={{ width: `${prob}%` }}
                              />
                            </div>
                            <span className="text-[10px] font-bold font-mono">{prob}%</span>
                          </div>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-muted-foreground">
                          {deal.close_date ? new Date(deal.close_date).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : "—"}
                        </td>
                        <td className="px-4 py-3.5">
                          <span className={cn("px-2 py-0.5 rounded-full text-[10px] font-bold border capitalize", statusInfo.badgeClass)}>
                            {statusInfo.label}
                          </span>
                        </td>
                        <td className="px-5 py-3.5 text-right">
                          <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                            {deal.contact_phone && (
                              <button
                                type="button"
                                onClick={() => requestDialer(deal.contact_phone, true)}
                                className="p-1.5 rounded-lg hover:bg-muted text-emerald-600 transition-colors"
                                title="Call Contact"
                              >
                                <Phone className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openEditDealModal(deal)}
                              className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                              title="Edit"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteDeal(deal.id)}
                              className="p-1.5 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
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
        </div>
      )}

      {/* 6. VIEW 3: FORECAST & FUNNEL ANALYTICS VIEW */}
      {boardView === "analytics" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 flex-1">
          <div className="lg:col-span-2 bg-card border border-border rounded-2xl p-6 shadow-xs space-y-6">
            <div>
              <h3 className="text-base font-bold text-foreground">Pipeline Stage Conversion Funnel</h3>
              <p className="text-xs text-muted-foreground">Deal distribution and revenue velocity across stages</p>
            </div>

            <div className="space-y-4">
              {stages.map((st, idx) => {
                const stName = typeof st === "string" ? st : st.name;
                const stats = stageStats[stName] || { deals: [], count: 0, totalSum: 0 };
                const pct = kpis.totalPipelineValue > 0 ? Math.round((stats.totalSum / kpis.totalPipelineValue) * 100) : 0;

                return (
                  <div key={stName} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <span className="w-5 h-5 rounded-full bg-muted flex items-center justify-center font-bold text-[10px]">
                          {idx + 1}
                        </span>
                        <span className="font-bold text-foreground">{stName}</span>
                        <span className="text-muted-foreground font-mono">({stats.count} deals)</span>
                      </div>
                      <span className="font-extrabold text-foreground">{formatCurrency(stats.totalSum)}</span>
                    </div>

                    <div className="w-full h-3 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full bg-primary rounded-full transition-all duration-300"
                        style={{ width: `${Math.max(pct, stats.count > 0 ? 5 : 0)}%`, backgroundColor: st.color || "#3b82f6" }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="space-y-6">
            <div className="bg-card border border-border rounded-2xl p-5 shadow-xs space-y-4">
              <h4 className="text-sm font-bold text-foreground">Pipeline Health & Velocity</h4>
              <div className="space-y-3 divide-y divide-border/60 text-xs">
                <div className="flex items-center justify-between pt-2">
                  <span className="text-muted-foreground">Active Opportunities</span>
                  <span className="font-extrabold">{kpis.openCount}</span>
                </div>
                <div className="flex items-center justify-between pt-2">
                  <span className="text-muted-foreground">Total Pipeline Volume</span>
                  <span className="font-extrabold">{formatCurrency(kpis.totalPipelineValue)}</span>
                </div>
                <div className="flex items-center justify-between pt-2">
                  <span className="text-muted-foreground">Probability Weighted Forecast</span>
                  <span className="font-extrabold text-primary">{formatCurrency(kpis.weightedForecast)}</span>
                </div>
                <div className="flex items-center justify-between pt-2">
                  <span className="text-muted-foreground">Historical Win Rate</span>
                  <span className="font-extrabold text-emerald-600 dark:text-emerald-400">{kpis.winRate}%</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 7. Bottom Status Drop Dock (Won / Lost / Abandoned) */}
      <BottomStatusDropDock
        isVisible={Boolean(draggingDeal)}
        dragOverStatusTarget={dragOverStatusTarget}
        onDragOver={handleStatusDockDragOver}
        onDragLeave={handleStatusDockDragLeave}
        onDrop={handleDropOnStatusDock}
      />

      {/* 8. Opportunity Modal (Create / Edit) */}
      <OpportunityModal
        open={showOpportunityModal}
        onOpenChange={setShowOpportunityModal}
        deal={editingDeal}
        pipelines={pipelines}
        activePipelineId={activePipelineId}
        contacts={contacts}
        accountId={accountId}
        onSave={handleSaveDeal}
        onDelete={handleDeleteDeal}
        onRefreshContacts={() => loadData(true)}
      />

      {/* 9. Pipeline & Stages Manager Modal */}
      <PipelineManagerModal
        open={showPipelineManager}
        onOpenChange={setShowPipelineManager}
        pipelines={pipelines}
        activePipelineId={activePipelineId}
        onSavePipeline={handleSavePipeline}
        onCreatePipeline={handleCreatePipeline}
        onDeletePipeline={handleDeletePipeline}
      />
    </div>
  );
}
