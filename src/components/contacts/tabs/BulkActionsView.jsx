import { useState, useMemo, useEffect, useRef } from "react";
import {
  Calendar as CalendarIcon,
  Search,
  ChevronDown,
  MoreVertical,
  RefreshCw,
  X,
  Play,
  Pause,
  FastForward,
  Ban,
  Trash2,
  Download,
  CheckCircle2,
  AlertCircle,
  Clock,
  Layers,
  FileText,
  Loader2,
  Tag,
  MessageSquare,
  Sparkles
} from "lucide-react";
import { toast } from "sonner";
import {
  doc,
  deleteDoc,
  collection,
  query,
  where,
  onSnapshot,
  getDocs,
  limit as fsLimit
} from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import { listScoped } from "@/lib/tenantScope";
import { controlBulkAction } from "@/lib/bulkMessagingApi";
import { downloadCsvFile } from "@/utils/csvHelper";

// Format date in EDT format matching GoHighLevel screenshot: "Oct 30, 2026 03:07 PM"
function formatDateTimeEDT(dateInput) {
  if (!dateInput) return "-";
  const d = new Date(dateInput);
  if (isNaN(d.getTime())) return "-";

  const month = d.toLocaleDateString("en-US", { month: "short" });
  const day = d.toLocaleDateString("en-US", { day: "2-digit" });
  const year = d.getFullYear();
  const time = d.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
  return `${month} ${day}, ${year} ${time}`;
}

// Format date for the datepicker buttons: "DD / MM / YYYY"
function formatDateDisplay(isoDateString) {
  if (!isoDateString) return "";
  const [year, month, day] = isoDateString.split("-");
  if (!year || !month || !day) return isoDateString;
  return `${day} / ${month} / ${year}`;
}

const getTodayIsoDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// Generate initials from name (e.g. "Tuhin Das" -> "TD")
function getInitials(name) {
  if (!name || typeof name !== "string") return "TD";
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

export default function BulkActionsView({ contacts = [], onDone }) {
  const [actions, setActions] = useState([]);
  const [loadingActions, setLoadingActions] = useState(true);

  // Filters state
  const [startDate, setStartDate] = useState("2026-04-30");
  const [endDate, setEndDate] = useState(getTodayIsoDate);
  const [statusFilter, setStatusFilter] = useState("all");
  const [actionFilter, setActionFilter] = useState("all");

  // Dropdown open states
  const [statusDropdownOpen, setStatusDropdownOpen] = useState(false);
  const [actionDropdownOpen, setActionDropdownOpen] = useState(false);
  const [activeMenuRowId, setActiveMenuRowId] = useState(null);

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 20;

  // Modals state
  const [statsAction, setStatsAction] = useState(null);
  const [detailsAction, setDetailsAction] = useState(null);

  // Stats modal recipient data (loaded strictly from Firestore)
  const [recipients, setRecipients] = useState(null);
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const [recipientFilter, setRecipientFilter] = useState("all");
  const [recipientSearch, setRecipientSearch] = useState("");

  const [processingActionId, setProcessingActionId] = useState(null);

  // References for dropdown click-outside
  const statusRef = useRef(null);
  const actionRef = useRef(null);
  const menuRef = useRef(null);
  const startDateInputRef = useRef(null);
  const endDateInputRef = useRef(null);

  // Effective accountId
  const accountId = useMemo(() => {
    return contacts[0]?.sub_account_id || localStorage.getItem("currentAccountId") || "";
  }, [contacts]);

  // Current logged in user name
  const currentUserName = useMemo(() => {
    return auth.currentUser?.displayName || (auth.currentUser?.email ? auth.currentUser.email.split("@")[0] : "Tuhin Das");
  }, []);

  // Fetch strictly REAL data from Firestore (NO MOCK DATA)
  const loadRealActions = async () => {
    setLoadingActions(true);
    try {
      const data = await listScoped("BulkAction");
      if (Array.isArray(data)) {
        data.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
        setActions(data);
      } else {
        setActions([]);
      }
    } catch (err) {
      console.warn("Could not list scoped bulk actions:", err);
      setActions([]);
    } finally {
      setLoadingActions(false);
    }
  };

  // Real-time synchronization directly with Firestore
  useEffect(() => {
    if (!accountId) {
      loadRealActions();
      return;
    }

    setLoadingActions(true);
    const q = query(
      collection(db, "BulkAction"),
      where("sub_account_id", "==", accountId)
    );

    const unsubscribe = onSnapshot(
      q,
      (snap) => {
        const liveList = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        liveList.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
        setActions(liveList);
        setLoadingActions(false);
      },
      (err) => {
        console.warn("BulkAction live snapshot error:", err);
        loadRealActions();
      }
    );

    return () => unsubscribe();
  }, [accountId]);

  // Close open dropdowns on outside click
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (statusRef.current && !statusRef.current.contains(e.target)) {
        setStatusDropdownOpen(false);
      }
      if (actionRef.current && !actionRef.current.contains(e.target)) {
        setActionDropdownOpen(false);
      }
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setActiveMenuRowId(null);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Filtered actions based on date, status, and operation
  const filteredActions = useMemo(() => {
    return actions.filter((action) => {
      // 1. Date filter
      if (startDate && action.created_at) {
        const startTimestamp = new Date(`${startDate}T00:00:00`).getTime();
        const actionTimestamp = new Date(action.created_at).getTime();
        if (actionTimestamp < startTimestamp) return false;
      }
      if (endDate && action.created_at) {
        const endTimestamp = new Date(`${endDate}T23:59:59`).getTime();
        const actionTimestamp = new Date(action.created_at).getTime();
        if (actionTimestamp > endTimestamp) return false;
      }

      // 2. Status filter
      if (statusFilter !== "all") {
        const normalizedActionStatus = (action.status || "").toLowerCase();
        const targetStatusLower = statusFilter.toLowerCase();

        if (targetStatusLower === "complete") {
          if (!["complete", "completed"].includes(normalizedActionStatus)) return false;
        } else if (targetStatusLower === "queued") {
          if (!["queued", "preparing", "scheduled", "pending"].includes(normalizedActionStatus)) return false;
        } else if (targetStatusLower === "in progress") {
          if (normalizedActionStatus !== "in_progress") return false;
        } else {
          if (normalizedActionStatus !== targetStatusLower) return false;
        }
      }

      // 3. Operation / Action filter
      if (actionFilter !== "all") {
        const op = (action.operation || action.type || action.channel || "").toLowerCase();
        const target = actionFilter.toLowerCase();

        if (target === "sms" && !op.includes("sms")) return false;
        if (target === "import" && !op.includes("import")) return false;
        if (target === "email" && !op.includes("email")) return false;
        if (target === "add tag" && !op.includes("tag")) return false;
        if (target === "delete" && !op.includes("delete")) return false;
      }

      return true;
    });
  }, [actions, startDate, endDate, statusFilter, actionFilter]);

  // Paginated actions
  const totalPages = Math.max(1, Math.ceil(filteredActions.length / itemsPerPage));
  const paginatedActions = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage;
    return filteredActions.slice(start, start + itemsPerPage);
  }, [filteredActions, currentPage, itemsPerPage]);

  // Reset to page 1 on filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [startDate, endDate, statusFilter, actionFilter]);

  // Load REAL recipient statistics from Firestore
  useEffect(() => {
    if (!statsAction) {
      setRecipients(null);
      return;
    }

    setLoadingRecipients(true);
    let alive = true;

    if (accountId && statsAction.id) {
      getDocs(
        query(
          collection(db, "CampaignRecipient"),
          where("sub_account_id", "==", accountId),
          where("campaign_id", "==", statsAction.id),
          fsLimit(500)
        )
      )
        .then((snap) => {
          if (!alive) return;
          setRecipients(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        })
        .catch((err) => {
          console.warn("Could not query CampaignRecipient:", err);
          if (alive) setRecipients([]);
        })
        .finally(() => {
          if (alive) setLoadingRecipients(false);
        });
    } else {
      setRecipients([]);
      setLoadingRecipients(false);
    }

    return () => {
      alive = false;
    };
  }, [statsAction, accountId]);

  // Bulk action control operations (real Firestore backend)
  const handleRunNow = async (action) => {
    setProcessingActionId(action.id);
    setActiveMenuRowId(null);
    try {
      await controlBulkAction(accountId, action.id, "run_now");
      toast.success(action.mode === "drip" ? "Next batch will send within a minute" : "Starting now");
    } catch (err) {
      console.error("Run now failed:", err);
      toast.error(err?.message || "Could not execute action.");
    } finally {
      setProcessingActionId(null);
    }
  };

  const handlePause = async (action) => {
    setProcessingActionId(action.id);
    setActiveMenuRowId(null);
    try {
      await controlBulkAction(accountId, action.id, "pause");
      toast.success("Paused.");
    } catch (err) {
      toast.error(err?.message || "Could not pause.");
    } finally {
      setProcessingActionId(null);
    }
  };

  const handleResume = async (action) => {
    setProcessingActionId(action.id);
    setActiveMenuRowId(null);
    try {
      await controlBulkAction(accountId, action.id, "resume");
      toast.success("Resumed.");
    } catch (err) {
      toast.error(err?.message || "Could not resume.");
    } finally {
      setProcessingActionId(null);
    }
  };

  const handleCancel = async (action) => {
    const label = action.action_name || action.name || "Action";
    if (!window.confirm(`Cancel "${label}"? Messages not yet sent will not be sent.`)) return;
    setProcessingActionId(action.id);
    setActiveMenuRowId(null);
    try {
      await controlBulkAction(accountId, action.id, "cancel");
      toast.success("Cancelled.");
    } catch (err) {
      toast.error(err?.message || "Could not cancel.");
    } finally {
      setProcessingActionId(null);
    }
  };

  const handleDelete = async (action) => {
    const label = action.action_name || action.name || "Action";
    if (!window.confirm(`Remove "${label}" from the bulk action log?`)) return;
    setActiveMenuRowId(null);
    try {
      await deleteDoc(doc(db, "BulkAction", action.id));
      toast.success("Removed from log");
    } catch {
      toast.error("Could not remove record (permission denied).");
    }
  };

  // Download REAL results as CSV
  const handleDownloadCsv = (action, filterType = "all") => {
    setActiveMenuRowId(null);
    const label = (action.action_name || action.name || "Bulk_Action").replace(/[^a-zA-Z0-9_-]/g, "_");
    const sourceRecipients = recipients || [];

    let targetRows = sourceRecipients;
    if (filterType === "errors") {
      targetRows = sourceRecipients.filter((r) => r.status === "failed" || r.status === "skipped");
    } else if (filterType === "success") {
      targetRows = sourceRecipients.filter((r) => r.status === "delivered" || r.status === "sent");
    }

    if (targetRows.length === 0) {
      toast.error("No recipient records available to export");
      return;
    }

    let csv = "Contact Name,Phone,Email,Status,Delivery Status,Error Reason,Timestamp\n";
    targetRows.forEach((r) => {
      const name = `"${(r.contact_name || "").replace(/"/g, '""')}"`;
      const phone = `"${(r.phone || "").replace(/"/g, '""')}"`;
      const email = `"${(r.email || "").replace(/"/g, '""')}"`;
      const status = `"${(r.status || "").replace(/"/g, '""')}"`;
      const del = `"${(r.delivery_status || "").replace(/"/g, '""')}"`;
      const err = `"${(r.error || "").replace(/"/g, '""')}"`;
      const time = `"${r.created_at || action.created_at || ""}"`;
      csv += `${name},${phone},${email},${status},${del},${err},${time}\n`;
    });

    const filename = `${label}_${filterType}_results.csv`;
    downloadCsvFile(csv, filename);
    toast.success(`Exported ${targetRows.length} contacts to ${filename}`);
  };

  // Helper to render operation text
  const getOperationText = (action) => {
    if (action.operation) return action.operation;
    if (action.type === "import" || action.channel === "import") return "Import";
    if (action.channel === "sms" || action.type === "sms") return "SMS";
    if (action.channel === "email" || action.type === "email") return "Email";
    if (action.type?.includes("tag")) return "Add tag";
    if (action.type?.includes("delete")) return "Delete";
    return "SMS";
  };

  // Helper to render user avatar and name
  const getUserInfo = (action) => {
    const name = action.created_by || action.created_by_name || action.userName || currentUserName;
    const initials = getInitials(name);
    return { name, initials };
  };

  // Render Status Badge matching exact GHL styling
  const renderStatusBadge = (status) => {
    const s = (status || "queued").toLowerCase();

    if (s === "queued" || s === "preparing" || s === "scheduled" || s === "pending") {
      return <span className="text-xs font-normal text-slate-800">Queued</span>;
    }

    if (s === "complete" || s === "completed") {
      return (
        <span className="inline-block px-2.5 py-0.5 rounded-[4px] text-xs font-medium bg-[#e6f4ea] text-[#137333]">
          Complete
        </span>
      );
    }

    if (s === "cancelled") {
      return (
        <span className="inline-block px-2.5 py-0.5 rounded-[4px] text-xs font-medium bg-[#fee2e2] text-[#dc2626]">
          Cancelled
        </span>
      );
    }

    if (s === "in_progress") {
      return (
        <span className="inline-block px-2.5 py-0.5 rounded-[4px] text-xs font-medium bg-[#e0f2fe] text-[#0369a1]">
          In Progress
        </span>
      );
    }

    if (s === "paused") {
      return (
        <span className="inline-block px-2.5 py-0.5 rounded-[4px] text-xs font-medium bg-[#fef3c7] text-[#b45309]">
          Paused
        </span>
      );
    }

    if (s === "failed") {
      return (
        <span className="inline-block px-2.5 py-0.5 rounded-[4px] text-xs font-medium bg-[#ffe4e6] text-[#e11d48]">
          Failed
        </span>
      );
    }

    return <span className="text-xs text-slate-700 capitalize">{status}</span>;
  };

  return (
    <div className="w-full min-h-full bg-[#f4f6f8] p-6 lg:px-8 lg:py-6">
      {/* Page Title & Subtitle */}
      <div className="flex items-center justify-between mb-5">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">Bulk actions</h1>
          <p className="text-sm text-slate-500 mt-0.5">Track progress and results for bulk actions.</p>
        </div>

        <button
          type="button"
          onClick={loadRealActions}
          disabled={loadingActions}
          className="p-1.5 text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-50 transition-colors shadow-xs cursor-pointer"
          title="Refresh list"
        >
          <RefreshCw className={`w-4 h-4 ${loadingActions ? "animate-spin" : ""}`} />
        </button>
      </div>

      {/* Main White Card Container */}
      <div className="bg-white rounded-lg border border-slate-200 p-5 shadow-xs">
        {/* Top Filters Bar */}
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <span className="text-xs font-medium text-slate-500 select-none mr-1">Filters</span>

          {/* Start Date Picker Box */}
          <div className="relative">
            <button
              type="button"
              onClick={() => startDateInputRef.current?.showPicker?.()}
              className="h-8 px-3 rounded border border-slate-200 bg-white text-xs font-normal text-slate-700 hover:border-slate-300 flex items-center gap-2 transition-colors cursor-pointer"
            >
              <CalendarIcon className="w-3.5 h-3.5 text-slate-500" />
              <span>{formatDateDisplay(startDate) || "Start date"}</span>
            </button>
            <input
              ref={startDateInputRef}
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="absolute inset-0 opacity-0 pointer-events-none w-full h-full"
            />
          </div>

          {/* End Date Picker Box */}
          <div className="relative">
            <button
              type="button"
              onClick={() => endDateInputRef.current?.showPicker?.()}
              className="h-8 px-3 rounded border border-slate-200 bg-white text-xs font-normal text-slate-700 hover:border-slate-300 flex items-center gap-2 transition-colors cursor-pointer"
            >
              <CalendarIcon className="w-3.5 h-3.5 text-slate-500" />
              <span>{formatDateDisplay(endDate) || "End date"}</span>
            </button>
            <input
              ref={endDateInputRef}
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="absolute inset-0 opacity-0 pointer-events-none w-full h-full"
            />
          </div>

          {/* Status Dropdown */}
          <div className="relative" ref={statusRef}>
            <button
              type="button"
              onClick={() => {
                setStatusDropdownOpen((prev) => !prev);
                setActionDropdownOpen(false);
              }}
              className="h-8 px-3 rounded border border-slate-200 bg-white text-xs font-normal text-slate-700 hover:border-slate-300 flex items-center gap-2 min-w-[145px] justify-between transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1.5">
                <Search className="w-3.5 h-3.5 text-slate-400" />
                <span className="capitalize">{statusFilter === "all" ? "All statuses" : statusFilter}</span>
              </div>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            </button>

            {statusDropdownOpen && (
              <div className="absolute left-0 mt-1 w-48 bg-white border border-slate-200 rounded shadow-lg py-1 z-30 animate-in fade-in-50 zoom-in-95 duration-100">
                {[
                  { value: "all", label: "All statuses" },
                  { value: "queued", label: "Queued" },
                  { value: "complete", label: "Complete" },
                  { value: "in progress", label: "In Progress" },
                  { value: "paused", label: "Paused" },
                  { value: "cancelled", label: "Cancelled" },
                  { value: "failed", label: "Failed" },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setStatusFilter(opt.value);
                      setStatusDropdownOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-2 text-xs flex items-center justify-between hover:bg-slate-50 transition-colors ${
                      statusFilter === opt.value ? "font-semibold text-blue-600 bg-blue-50/50" : "text-slate-700"
                    }`}
                  >
                    <span>{opt.label}</span>
                    {statusFilter === opt.value && <CheckCircle2 className="w-3.5 h-3.5 text-blue-600" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Actions Dropdown */}
          <div className="relative" ref={actionRef}>
            <button
              type="button"
              onClick={() => {
                setActionDropdownOpen((prev) => !prev);
                setStatusDropdownOpen(false);
              }}
              className="h-8 px-3 rounded border border-slate-200 bg-white text-xs font-normal text-slate-700 hover:border-slate-300 flex items-center gap-2 min-w-[145px] justify-between transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1.5">
                <Search className="w-3.5 h-3.5 text-slate-400" />
                <span className="capitalize">{actionFilter === "all" ? "All actions" : actionFilter}</span>
              </div>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            </button>

            {actionDropdownOpen && (
              <div className="absolute left-0 mt-1 w-48 bg-white border border-slate-200 rounded shadow-lg py-1 z-30 animate-in fade-in-50 zoom-in-95 duration-100">
                {[
                  { value: "all", label: "All actions" },
                  { value: "SMS", label: "SMS" },
                  { value: "Import", label: "Import" },
                  { value: "Email", label: "Email" },
                  { value: "Add tag", label: "Add tag" },
                  { value: "Delete", label: "Delete" },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setActionFilter(opt.value);
                      setActionDropdownOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-2 text-xs flex items-center justify-between hover:bg-slate-50 transition-colors ${
                      actionFilter === opt.value ? "font-semibold text-blue-600 bg-blue-50/50" : "text-slate-700"
                    }`}
                  >
                    <span>{opt.label}</span>
                    {actionFilter === opt.value && <CheckCircle2 className="w-3.5 h-3.5 text-blue-600" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Clear filters shortcut */}
          {(statusFilter !== "all" || actionFilter !== "all" || startDate !== "2026-04-30" || endDate !== getTodayIsoDate()) && (
            <button
              type="button"
              onClick={() => {
                setStatusFilter("all");
                setActionFilter("all");
                setStartDate("2026-04-30");
                setEndDate(getTodayIsoDate());
              }}
              className="text-xs font-medium text-blue-600 hover:text-blue-800 ml-auto cursor-pointer"
            >
              Reset filters
            </button>
          )}
        </div>

        {/* Boxy Grid Table (Matching Image Exactly) */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse border border-slate-200">
            <thead>
              <tr className="bg-white">
                <th className="border border-slate-200 px-4 py-3 font-semibold text-slate-900 text-xs min-w-[220px]">
                  Action label
                </th>
                <th className="border border-slate-200 px-4 py-3 font-semibold text-slate-900 text-xs min-w-[120px]">
                  Operation
                </th>
                <th className="border border-slate-200 px-4 py-3 font-semibold text-slate-900 text-xs min-w-[120px]">
                  Status
                </th>
                <th className="border border-slate-200 px-4 py-3 font-semibold text-slate-900 text-xs min-w-[160px]">
                  User
                </th>
                <th className="border border-slate-200 px-4 py-3 font-semibold text-slate-900 text-xs min-w-[180px]">
                  Created (EDT)
                </th>
                <th className="border border-slate-200 px-4 py-3 font-semibold text-slate-900 text-xs min-w-[180px]">
                  Completed (EDT)
                </th>
                <th className="border border-slate-200 px-4 py-3 font-semibold text-slate-900 text-xs text-center w-24">
                  Statistics
                </th>
                <th className="border border-slate-200 px-4 py-3 font-semibold text-slate-900 text-xs text-center w-20">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {loadingActions ? (
                <tr>
                  <td colSpan={8} className="border border-slate-200 py-20 text-center text-slate-400 bg-white">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <Loader2 className="w-6 h-6 text-blue-500 animate-spin" />
                      <span>Loading bulk actions...</span>
                    </div>
                  </td>
                </tr>
              ) : paginatedActions.length === 0 ? (
                <tr>
                  <td colSpan={8} className="border border-slate-200 py-16 text-center text-slate-500 bg-white">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <Layers className="w-8 h-8 text-slate-300" />
                      <p className="text-sm font-semibold text-slate-700">No bulk actions found</p>
                      <p className="text-xs text-slate-400 max-w-sm">
                        Select contacts from the Contacts tab to trigger bulk SMS, tags, imports, or other operations.
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                paginatedActions.map((action) => {
                  const label = action.action_name || action.name || "Bulk Action";
                  const operation = getOperationText(action);
                  const user = getUserInfo(action);
                  const createdStr = formatDateTimeEDT(action.created_at);
                  const completedStr = action.completed_at ? formatDateTimeEDT(action.completed_at) : "-";
                  const isProcessing = processingActionId === action.id;

                  return (
                    <tr
                      key={action.id}
                      className="hover:bg-slate-50/60 transition-colors"
                      onClick={() => setDetailsAction(action)}
                    >
                      {/* 1. Action label */}
                      <td className="border border-slate-200 px-4 py-3 text-xs text-slate-900 font-normal">
                        <div className="truncate max-w-[280px] cursor-pointer" title={label}>
                          {label}
                        </div>
                      </td>

                      {/* 2. Operation */}
                      <td className="border border-slate-200 px-4 py-3 text-xs text-slate-800 font-normal">
                        {operation}
                      </td>

                      {/* 3. Status */}
                      <td className="border border-slate-200 px-4 py-3">
                        {renderStatusBadge(action.status)}
                      </td>

                      {/* 4. User */}
                      <td className="border border-slate-200 px-4 py-3">
                        <div className="flex items-center gap-2">
                          <div className="w-6 h-6 rounded-full bg-[#ede9fe] text-[#6d28d9] flex items-center justify-center text-[10px] font-semibold shrink-0 select-none">
                            {user.initials}
                          </div>
                          <span className="text-xs text-slate-800 font-normal truncate max-w-[130px]">
                            {user.name}
                          </span>
                        </div>
                      </td>

                      {/* 5. Created (EDT) */}
                      <td className="border border-slate-200 px-4 py-3 text-xs text-slate-700 font-normal whitespace-nowrap">
                        {createdStr}
                      </td>

                      {/* 6. Completed (EDT) */}
                      <td className="border border-slate-200 px-4 py-3 text-xs text-slate-700 font-normal whitespace-nowrap">
                        {completedStr}
                      </td>

                      {/* 7. Statistics Icon Button */}
                      <td
                        className="border border-slate-200 px-4 py-3 text-center align-middle"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => setStatsAction(action)}
                          className="p-1 text-slate-500 hover:text-blue-600 transition-colors inline-flex items-center justify-center cursor-pointer"
                          title="Statistics"
                        >
                          {/* 3-bar vertical chart icon matching GHL screenshot */}
                          <svg
                            className="w-4 h-4 text-slate-600"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <line x1="18" y1="20" x2="18" y2="10" />
                            <line x1="12" y1="20" x2="12" y2="4" />
                            <line x1="6" y1="20" x2="6" y2="14" />
                          </svg>
                        </button>
                      </td>

                      {/* 8. Actions 3-dots Menu Button */}
                      <td
                        className="border border-slate-200 px-4 py-3 text-center align-middle relative"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-block relative">
                          <button
                            type="button"
                            onClick={() =>
                              setActiveMenuRowId((cur) => (cur === action.id ? null : action.id))
                            }
                            className="p-1 text-slate-500 hover:text-slate-800 transition-colors inline-flex items-center justify-center cursor-pointer"
                            title="Actions"
                          >
                            <MoreVertical className="w-4 h-4" />
                          </button>

                          {activeMenuRowId === action.id && (
                            <div
                              ref={menuRef}
                              className="absolute right-0 mt-1 w-48 bg-white border border-slate-200 rounded shadow-xl py-1 z-40 text-left animate-in fade-in-50 zoom-in-95 duration-100"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuRowId(null);
                                  setDetailsAction(action);
                                }}
                                className="w-full text-left px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                              >
                                <FileText className="w-3.5 h-3.5 text-slate-500" />
                                <span>View Details</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuRowId(null);
                                  setStatsAction(action);
                                }}
                                className="w-full text-left px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                              >
                                <svg
                                  className="w-3.5 h-3.5 text-slate-500"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                >
                                  <line x1="18" y1="20" x2="18" y2="10" />
                                  <line x1="12" y1="20" x2="12" y2="4" />
                                  <line x1="6" y1="20" x2="6" y2="14" />
                                </svg>
                                <span>Show Statistics</span>
                              </button>

                              <div className="h-px bg-slate-100 my-1" />

                              <button
                                type="button"
                                onClick={() => handleDownloadCsv(action, "all")}
                                className="w-full text-left px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                              >
                                <Download className="w-3.5 h-3.5 text-slate-500" />
                                <span>Download Results (CSV)</span>
                              </button>

                              {(action.stats?.failed > 0 || action.stats?.skipped > 0) && (
                                <button
                                  type="button"
                                  onClick={() => handleDownloadCsv(action, "errors")}
                                  className="w-full text-left px-3.5 py-2 text-xs text-rose-600 hover:bg-rose-50 flex items-center gap-2"
                                >
                                  <AlertCircle className="w-3.5 h-3.5 text-rose-500" />
                                  <span>Download Error List</span>
                                </button>
                              )}

                              {/* Controls for scheduled / queued / in_progress */}
                              {["queued", "scheduled", "in_progress", "paused"].includes(action.status) && (
                                <>
                                  <div className="h-px bg-slate-100 my-1" />
                                  <button
                                    type="button"
                                    disabled={isProcessing}
                                    onClick={() => handleRunNow(action)}
                                    className="w-full text-left px-3.5 py-2 text-xs text-blue-600 hover:bg-blue-50 flex items-center gap-2 font-medium"
                                  >
                                    <Play className="w-3.5 h-3.5 fill-blue-600 text-blue-600" />
                                    <span>Run Now</span>
                                  </button>

                                  {action.status === "in_progress" && (
                                    <button
                                      type="button"
                                      onClick={() => handlePause(action)}
                                      className="w-full text-left px-3.5 py-2 text-xs text-amber-600 hover:bg-amber-50 flex items-center gap-2"
                                    >
                                      <Pause className="w-3.5 h-3.5" />
                                      <span>Pause</span>
                                    </button>
                                  )}

                                  {action.status === "paused" && (
                                    <button
                                      type="button"
                                      onClick={() => handleResume(action)}
                                      className="w-full text-left px-3.5 py-2 text-xs text-emerald-600 hover:bg-emerald-50 flex items-center gap-2"
                                    >
                                      <Play className="w-3.5 h-3.5 fill-emerald-600 text-emerald-600" />
                                      <span>Resume</span>
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    onClick={() => handleCancel(action)}
                                    className="w-full text-left px-3.5 py-2 text-xs text-rose-600 hover:bg-rose-50 flex items-center gap-2"
                                  >
                                    <Ban className="w-3.5 h-3.5 text-rose-500" />
                                    <span>Cancel Action</span>
                                  </button>
                                </>
                              )}

                              {["completed", "cancelled", "failed"].includes(action.status) && (
                                <>
                                  <div className="h-px bg-slate-100 my-1" />
                                  <button
                                    type="button"
                                    onClick={() => handleDelete(action)}
                                    className="w-full text-left px-3.5 py-2 text-xs text-rose-600 hover:bg-rose-50 flex items-center gap-2"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    <span>Delete Action</span>
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Footer Pagination Bar */}
        <div className="flex items-center justify-between mt-4 select-none">
          <div className="text-xs text-slate-500 font-normal">
            Page {currentPage}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="px-3 py-1 rounded border border-slate-200 text-xs font-normal text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={currentPage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              className="px-3 py-1 rounded border border-slate-200 text-xs font-normal text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* STATISTICS MODAL (Real Firestore data) */}
      {statsAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl w-full max-w-3xl max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden animate-in zoom-in-95 duration-150">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-slate-50/80">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                  <svg
                    className="w-5 h-5 text-blue-600"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <line x1="18" y1="20" x2="18" y2="10" />
                    <line x1="12" y1="20" x2="12" y2="4" />
                    <line x1="6" y1="20" x2="6" y2="14" />
                  </svg>
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {statsAction.action_name || statsAction.name || "Bulk Action Statistics"}
                  </h2>
                  <p className="text-xs text-slate-500">
                    Operation: <span className="font-semibold text-slate-700">{getOperationText(statsAction)}</span> · Created {formatDateTimeEDT(statsAction.created_at)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setStatsAction(null)}
                className="p-1 rounded text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Content Area */}
            <div className="p-6 space-y-5 overflow-y-auto flex-1">
              {/* KPI Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                  <span className="text-[11px] font-medium text-slate-500 block">Total Contacts</span>
                  <span className="text-xl font-bold text-slate-900 mt-0.5 block">
                    {statsAction.stats?.total || statsAction.count || 0}
                  </span>
                </div>

                <div className="p-3 bg-emerald-50/60 border border-emerald-200 rounded">
                  <span className="text-[11px] font-medium text-emerald-800 block">Successful / Delivered</span>
                  <div className="flex items-baseline gap-1.5 mt-0.5">
                    <span className="text-xl font-bold text-emerald-700">
                      {statsAction.stats?.delivered ?? statsAction.stats?.sent ?? 0}
                    </span>
                    <span className="text-[11px] text-emerald-600 font-medium">
                      (
                      {Math.round(
                        ((statsAction.stats?.delivered ?? statsAction.stats?.sent ?? 0) /
                          Math.max(1, statsAction.stats?.total || 1)) *
                          100
                      )}
                      %)
                    </span>
                  </div>
                </div>

                <div className="p-3 bg-rose-50/60 border border-rose-200 rounded">
                  <span className="text-[11px] font-medium text-rose-800 block">Failed / Undelivered</span>
                  <span className="text-xl font-bold text-rose-700 mt-0.5 block">
                    {statsAction.stats?.failed ?? 0}
                  </span>
                </div>

                <div className="p-3 bg-amber-50/60 border border-amber-200 rounded">
                  <span className="text-[11px] font-medium text-amber-800 block">Skipped / DND</span>
                  <span className="text-xl font-bold text-amber-700 mt-0.5 block">
                    {statsAction.stats?.skipped ?? 0}
                  </span>
                </div>
              </div>

              {/* Progress Visual Bar */}
              <div>
                <div className="flex items-center justify-between text-xs text-slate-600 mb-1.5 font-medium">
                  <span>Execution Progress</span>
                  <span>
                    {statsAction.status === "completed" ? "100% Completed" : statsAction.status}
                  </span>
                </div>
                <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden flex">
                  <div
                    className="h-full bg-emerald-500"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          ((statsAction.stats?.delivered ?? statsAction.stats?.sent ?? 0) /
                            Math.max(1, statsAction.stats?.total || 1)) *
                            100
                        )
                      )}%`,
                    }}
                  />
                  <div
                    className="h-full bg-rose-500"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          ((statsAction.stats?.failed ?? 0) / Math.max(1, statsAction.stats?.total || 1)) * 100
                        )
                      )}%`,
                    }}
                  />
                  <div
                    className="h-full bg-amber-500"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          ((statsAction.stats?.skipped ?? 0) / Math.max(1, statsAction.stats?.total || 1)) * 100
                        )
                      )}%`,
                    }}
                  />
                </div>
              </div>

              {/* Recipients Log Section */}
              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {["all", "delivered", "failed", "skipped"].map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => setRecipientFilter(tab)}
                        className={`px-2.5 py-1 text-xs rounded font-medium transition-colors capitalize ${
                          recipientFilter === tab
                            ? "bg-slate-900 text-white"
                            : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                        }`}
                      >
                        {tab === "delivered" ? "Successful" : tab}
                      </button>
                    ))}
                  </div>

                  {/* Search inside recipients */}
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                    <input
                      type="text"
                      placeholder="Search recipients..."
                      value={recipientSearch}
                      onChange={(e) => setRecipientSearch(e.target.value)}
                      className="h-7 pl-8 pr-2.5 text-xs rounded border border-slate-200 outline-none focus:border-blue-500 w-48 bg-slate-50"
                    />
                  </div>
                </div>

                {/* Recipient list table (Boxy style) */}
                <div className="border border-slate-200 rounded overflow-hidden max-h-56 overflow-y-auto">
                  {loadingRecipients ? (
                    <div className="p-8 text-center text-slate-400">Loading recipient breakdown...</div>
                  ) : !recipients || recipients.length === 0 ? (
                    <div className="p-8 text-center text-slate-400">No recipient records logged for this action.</div>
                  ) : (
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600 sticky top-0">
                        <tr>
                          <th className="border-r border-slate-200 px-3 py-2">Contact</th>
                          <th className="border-r border-slate-200 px-3 py-2">Destination</th>
                          <th className="border-r border-slate-200 px-3 py-2">Status</th>
                          <th className="px-3 py-2">Details / Notes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-slate-700">
                        {recipients
                          .filter((r) => {
                            if (recipientFilter !== "all" && r.status !== recipientFilter) return false;
                            if (recipientSearch) {
                              const q = recipientSearch.toLowerCase();
                              return (
                                r.contact_name?.toLowerCase().includes(q) ||
                                r.phone?.toLowerCase().includes(q) ||
                                r.email?.toLowerCase().includes(q)
                              );
                            }
                            return true;
                          })
                          .map((rec) => (
                            <tr key={rec.id} className="hover:bg-slate-50/50">
                              <td className="border-r border-slate-100 px-3 py-2 font-medium text-slate-900">{rec.contact_name}</td>
                              <td className="border-r border-slate-100 px-3 py-2 text-slate-600">{rec.phone || rec.email || "-"}</td>
                              <td className="border-r border-slate-100 px-3 py-2">
                                <span
                                  className={`inline-block px-2 py-0.5 rounded text-[10px] font-semibold ${
                                    rec.status === "delivered" || rec.status === "sent"
                                      ? "bg-emerald-100 text-emerald-800"
                                      : rec.status === "failed"
                                      ? "bg-rose-100 text-rose-800"
                                      : "bg-amber-100 text-amber-800"
                                  }`}
                                >
                                  {rec.status}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-[11px] text-slate-500">
                                {rec.error || (rec.status === "delivered" ? "Delivered successfully" : "Processed")}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </div>

            {/* Footer with CSV Export options */}
            <div className="px-6 py-3.5 border-t border-slate-100 bg-slate-50/80 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDownloadCsv(statsAction, "all")}
                  disabled={!recipients || recipients.length === 0}
                  className="px-3 py-1.5 text-xs font-semibold bg-white border border-slate-200 text-slate-700 rounded hover:bg-slate-50 flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-40"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500" />
                  <span>Download All Results</span>
                </button>

                {(statsAction.stats?.failed > 0 || statsAction.stats?.skipped > 0) && (
                  <button
                    type="button"
                    onClick={() => handleDownloadCsv(statsAction, "errors")}
                    disabled={!recipients || recipients.length === 0}
                    className="px-3 py-1.5 text-xs font-semibold bg-white border border-rose-200 text-rose-700 rounded hover:bg-rose-50 flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-40"
                  >
                    <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                    <span>Download Error List</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setStatsAction(null)}
                className="px-4 py-1.5 text-xs font-semibold bg-slate-900 text-white rounded hover:bg-slate-800 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* VIEW DETAILS MODAL */}
      {detailsAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl w-full max-w-xl max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden animate-in zoom-in-95 duration-150">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-slate-50/80">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                  <FileText className="w-5 h-5 text-blue-600" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {detailsAction.action_name || detailsAction.name || "Action Details"}
                  </h2>
                  <p className="text-xs text-slate-500">Operation: {getOperationText(detailsAction)}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDetailsAction(null)}
                className="p-1 rounded text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Details Body */}
            <div className="p-6 space-y-4 text-xs overflow-y-auto flex-1 text-slate-700">
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 bg-slate-50 rounded border border-slate-200">
                  <span className="text-slate-400 font-medium block">Status</span>
                  <div className="mt-1">{renderStatusBadge(detailsAction.status)}</div>
                </div>

                <div className="p-3 bg-slate-50 rounded border border-slate-200">
                  <span className="text-slate-400 font-medium block">Created By</span>
                  <span className="font-semibold text-slate-900 mt-1 block">
                    {getUserInfo(detailsAction).name}
                  </span>
                </div>

                <div className="p-3 bg-slate-50 rounded border border-slate-200">
                  <span className="text-slate-400 font-medium block">Created (EDT)</span>
                  <span className="font-medium text-slate-800 mt-1 block">
                    {formatDateTimeEDT(detailsAction.created_at)}
                  </span>
                </div>

                <div className="p-3 bg-slate-50 rounded border border-slate-200">
                  <span className="text-slate-400 font-medium block">Completed (EDT)</span>
                  <span className="font-medium text-slate-800 mt-1 block">
                    {detailsAction.completed_at ? formatDateTimeEDT(detailsAction.completed_at) : "-"}
                  </span>
                </div>
              </div>

              {/* Message preview if SMS or Email */}
              {detailsAction.message_body && (
                <div>
                  <label className="text-slate-500 font-medium block mb-1">Message Content</label>
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded text-slate-800 whitespace-pre-wrap font-sans text-xs">
                    {detailsAction.message_body}
                  </div>
                </div>
              )}

              {detailsAction.file_name && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                  <span className="text-slate-400 font-medium block mb-0.5">Imported File</span>
                  <span className="font-mono text-slate-800">{detailsAction.file_name}</span>
                </div>
              )}

              {detailsAction.drip_config && (
                <div className="p-3 bg-blue-50/60 border border-blue-200 rounded text-blue-900">
                  <span className="font-bold block mb-1">Drip Execution Plan</span>
                  <p className="text-xs">
                    Batch Size: {detailsAction.drip_config.batchQuantity || 10} contacts every{" "}
                    {detailsAction.drip_config.repeatAfter || 5} {detailsAction.drip_config.repeatUnit || "minutes"}
                  </p>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-3.5 border-t border-slate-100 bg-slate-50/80 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  const act = detailsAction;
                  setDetailsAction(null);
                  setStatsAction(act);
                }}
                className="px-3 py-1.5 text-xs font-semibold bg-white border border-slate-200 text-blue-600 hover:bg-slate-50 rounded flex items-center gap-1.5 shadow-xs cursor-pointer"
              >
                <svg
                  className="w-3.5 h-3.5 text-blue-600"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <line x1="18" y1="20" x2="18" y2="10" />
                  <line x1="12" y1="20" x2="12" y2="4" />
                  <line x1="6" y1="20" x2="6" y2="14" />
                </svg>
                <span>View Full Statistics</span>
              </button>

              <button
                type="button"
                onClick={() => setDetailsAction(null)}
                className="px-4 py-1.5 text-xs font-semibold bg-slate-900 text-white rounded hover:bg-slate-800 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
