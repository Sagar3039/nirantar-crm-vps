import { useState, useMemo, useEffect, useRef } from "react";
import {
  Calendar as CalendarIcon,
  Search,
  ChevronDown,
  MoreHorizontal,
  RefreshCw,
  Check,
  ChevronLeft,
  ChevronRight,
  X,
  Play,
  Pause,
  Ban,
  Trash2,
  Download,
  AlertCircle,
  Layers,
  FileText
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
import { Button } from "@/components/ui/button";
import { Section, EmptyState, StatusPill, Toolbar } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { browserTimeZone, timeZoneAbbr } from "@/lib/localeDefaults";

const VIEWER_TZ_LABEL = timeZoneAbbr(browserTimeZone());

// "Oct 30, 2026 03:07 PM" in the viewer's own time zone (named by VIEWER_TZ_LABEL).
function formatDateTimeLocal(dateInput) {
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
    return auth.currentUser?.displayName || auth.currentUser?.email || "Unknown user";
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
    if (!(await confirmAction({ title: `Cancel "${label}"?`, description: "Messages not yet sent will not be sent. Messages already sent are not affected.", confirmText: "Cancel Action", cancelText: "Keep Running" }))) return;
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
    if (!(await confirmAction({ title: `Remove "${label}"?`, description: "It is removed from the bulk action log. Messages already sent are not affected.", confirmText: "Remove" }))) return;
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
    if (s === "queued" || s === "preparing" || s === "scheduled" || s === "pending") return <StatusPill tone="neutral">Queued</StatusPill>;
    if (s === "complete" || s === "completed") return <StatusPill tone="green">Complete</StatusPill>;
    if (s === "cancelled") return <StatusPill tone="neutral">Cancelled</StatusPill>;
    if (s === "in_progress") return <StatusPill tone="blue">In Progress</StatusPill>;
    if (s === "paused") return <StatusPill tone="amber">Paused</StatusPill>;
    if (s === "failed") return <StatusPill tone="red">Failed</StatusPill>;
    return <StatusPill tone="neutral" className="capitalize">{status}</StatusPill>;
  };

  const FILTER_BTN = "inline-flex h-8 items-center gap-2 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[12.5px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink";
  const MENU_PANEL = "absolute left-0 top-9 z-30 w-48 rounded-xl border border-line-2 bg-surface-2 p-1 shadow-[0_12px_32px_rgba(0,0,0,0.45)]";
  const MENU_OPT = "flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-surface-4";
  const filtersDirty = statusFilter !== "all" || actionFilter !== "all" || startDate !== "2026-04-30" || endDate !== getTodayIsoDate();
  const TH = "h-9 whitespace-nowrap border-b border-line px-4 text-[12px] font-medium text-ink-3";

  return (
    <div className="flex w-full flex-col gap-3">
      <Toolbar>
        <span className="sr-only">Filters</span>

        {/* Start Date Picker Box */}
        <div className="relative">
          <button
            type="button"
            aria-label={`Start date: ${formatDateDisplay(startDate) || "not set"}`}
            onClick={() => startDateInputRef.current?.showPicker?.()}
            className={FILTER_BTN}
          >
            <CalendarIcon aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
            <span className="text-ink-3">From</span>
            <span className="tabular-nums text-ink">{formatDateDisplay(startDate) || "Any"}</span>
          </button>
          <input
            ref={startDateInputRef}
            type="date"
            tabIndex={-1}
            aria-hidden="true"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="pointer-events-none absolute inset-0 h-full w-full opacity-0"
          />
        </div>

        {/* End Date Picker Box */}
        <div className="relative">
          <button
            type="button"
            aria-label={`End date: ${formatDateDisplay(endDate) || "not set"}`}
            onClick={() => endDateInputRef.current?.showPicker?.()}
            className={FILTER_BTN}
          >
            <CalendarIcon aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
            <span className="text-ink-3">To</span>
            <span className="tabular-nums text-ink">{formatDateDisplay(endDate) || "Any"}</span>
          </button>
          <input
            ref={endDateInputRef}
            type="date"
            tabIndex={-1}
            aria-hidden="true"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="pointer-events-none absolute inset-0 h-full w-full opacity-0"
          />
        </div>

        {/* Status Dropdown */}
        <div className="relative" ref={statusRef}>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={statusDropdownOpen}
            onClick={() => {
              setStatusDropdownOpen((prev) => !prev);
              setActionDropdownOpen(false);
            }}
            className={FILTER_BTN}
          >
            <span className="text-ink-3">Status</span>
            <span className="capitalize text-ink">{statusFilter === "all" ? "Any" : statusFilter}</span>
            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
          </button>

          {statusDropdownOpen && (
            <div role="menu" className={MENU_PANEL}>
              {[
                { value: "all", label: "Any status" },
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
                  role="menuitemradio"
                  aria-checked={statusFilter === opt.value}
                  onClick={() => {
                    setStatusFilter(opt.value);
                    setStatusDropdownOpen(false);
                  }}
                  className={`${MENU_OPT} ${statusFilter === opt.value ? "text-ink" : "text-ink-2"}`}
                >
                  <span>{opt.label}</span>
                  {statusFilter === opt.value && <Check aria-hidden="true" className="h-3.5 w-3.5 text-blue-400" />}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Actions Dropdown */}
        <div className="relative" ref={actionRef}>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={actionDropdownOpen}
            onClick={() => {
              setActionDropdownOpen((prev) => !prev);
              setStatusDropdownOpen(false);
            }}
            className={FILTER_BTN}
          >
            <span className="text-ink-3">Type</span>
            <span className="capitalize text-ink">{actionFilter === "all" ? "Any" : actionFilter}</span>
            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
          </button>

          {actionDropdownOpen && (
            <div role="menu" className={MENU_PANEL}>
              {[
                { value: "all", label: "Any type" },
                { value: "SMS", label: "SMS" },
                { value: "Import", label: "Import" },
                { value: "Email", label: "Email" },
                { value: "Add tag", label: "Add tag" },
                { value: "Delete", label: "Delete" },
              ].map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={actionFilter === opt.value}
                  onClick={() => {
                    setActionFilter(opt.value);
                    setActionDropdownOpen(false);
                  }}
                  className={`${MENU_OPT} ${actionFilter === opt.value ? "text-ink" : "text-ink-2"}`}
                >
                  <span>{opt.label}</span>
                  {actionFilter === opt.value && <Check aria-hidden="true" className="h-3.5 w-3.5 text-blue-400" />}
                </button>
              ))}
            </div>
          )}
        </div>

        {filtersDirty && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setStatusFilter("all");
              setActionFilter("all");
              setStartDate("2026-04-30");
              setEndDate(getTodayIsoDate());
            }}
          >
            Clear Filters
          </Button>
        )}

        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          onClick={loadRealActions}
          disabled={loadingActions}
        >
          <RefreshCw aria-hidden="true" className={`!h-3.5 !w-3.5 ${loadingActions ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </Toolbar>

      <Section flush className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0 text-left">
            <thead>
              <tr>
                <th scope="col" className={`${TH} min-w-[220px]`}>Action</th>
                <th scope="col" className={`${TH} min-w-[110px]`}>Type</th>
                <th scope="col" className={`${TH} min-w-[110px]`}>Status</th>
                <th scope="col" className={`${TH} min-w-[150px]`}>Run By</th>
                <th scope="col" className={`${TH} min-w-[170px]`}>Created</th>
                <th scope="col" className={`${TH} min-w-[170px]`}>Completed</th>
                <th scope="col" className={`${TH} w-px`}><span className="sr-only">Row actions</span></th>
              </tr>
            </thead>
            <tbody>
              {loadingActions ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={`sk-${i}`} aria-hidden="true">
                    {Array.from({ length: 7 }).map((__, j) => (
                      <td key={j} className="h-11 border-b border-line px-4">
                        {j < 6 && <span className={`block h-2.5 animate-pulse rounded bg-surface-3 ${j === 0 ? "w-36" : "w-16"}`} />}
                      </td>
                    ))}
                  </tr>
                ))
              ) : paginatedActions.length === 0 ? (
                <tr>
                  <td colSpan={7}>
                    <EmptyState
                      icon={Layers}
                      title={filtersDirty ? "No bulk actions match these filters" : "No bulk actions yet"}
                      body={filtersDirty
                        ? "Widen the date range or clear the filters to see more runs."
                        : "Select contacts on the Contacts tab, then send, tag or export them. Each run is tracked here."}
                      action={filtersDirty ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setStatusFilter("all");
                            setActionFilter("all");
                            setStartDate("2026-04-30");
                            setEndDate(getTodayIsoDate());
                          }}
                        >
                          Clear Filters
                        </Button>
                      ) : null}
                    />
                  </td>
                </tr>
              ) : (
                paginatedActions.map((action) => {
                  const label = action.action_name || action.name || "Bulk Action";
                  const operation = getOperationText(action);
                  const user = getUserInfo(action);
                  const createdStr = formatDateTimeLocal(action.created_at);
                  const completedStr = action.completed_at ? formatDateTimeLocal(action.completed_at) : "-";
                  const isProcessing = processingActionId === action.id;

                  return (
                    <tr
                      key={action.id}
                      className="group cursor-pointer transition-colors hover:bg-surface-2"
                      onClick={() => setDetailsAction(action)}
                    >
                      {/* 1. Action label */}
                      <td className="h-11 border-b border-line px-4 text-[13px]">
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setDetailsAction(action); }}
                          className="block max-w-[280px] truncate rounded text-left font-medium text-ink hover:underline hover:decoration-line-2 hover:underline-offset-4"
                          title={label}
                        >
                          {label}
                        </button>
                      </td>

                      {/* 2. Operation */}
                      <td className="h-11 border-b border-line px-4 text-[13px] text-ink-2">
                        {operation}
                      </td>

                      {/* 3. Status */}
                      <td className="h-11 border-b border-line px-4">
                        {renderStatusBadge(action.status)}
                      </td>

                      {/* 4. User */}
                      <td className="h-11 border-b border-line px-4">
                        <div className="flex items-center gap-2">
                          <div aria-hidden="true" className="grid h-6 w-6 shrink-0 select-none place-items-center rounded-full border border-line bg-surface-3 text-[10.5px] font-medium text-ink-2">
                            {user.initials}
                          </div>
                          <span className="max-w-[130px] truncate text-[13px] text-ink-2">
                            {user.name}
                          </span>
                        </div>
                      </td>

                      {/* 5. Created */}
                      <td className="h-11 whitespace-nowrap border-b border-line px-4 text-[13px] tabular-nums text-ink-3">
                        {createdStr}
                      </td>

                      {/* 6. Completed */}
                      <td className="h-11 whitespace-nowrap border-b border-line px-4 text-[13px] tabular-nums text-ink-3">
                        {completedStr}
                      </td>

                      {/* 8. Actions 3-dots Menu Button */}
                      <td
                        className="relative h-11 border-b border-line px-3 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-block relative">
                          <button aria-label={`Actions for ${label}`}
                            type="button"
                            aria-haspopup="menu"
                            aria-expanded={activeMenuRowId === action.id}
                            onClick={() =>
                              setActiveMenuRowId((cur) => (cur === action.id ? null : action.id))
                            }
                            className="grid h-7 w-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                            title="Actions"
                          >
                            <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
                          </button>

                          {activeMenuRowId === action.id && (
                            <div
                              ref={menuRef}
                              role="menu"
                              className="absolute right-0 z-40 mt-1 w-52 rounded-xl border border-line-2 bg-surface-2 p-1 text-left shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuRowId(null);
                                  setDetailsAction(action);
                                }}
                                role="menuitem" className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-surface-4 text-ink-2 hover:text-ink"
                              >
                                <FileText aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                                <span>View Details</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuRowId(null);
                                  setStatsAction(action);
                                }}
                                role="menuitem" className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-surface-4 text-ink-2 hover:text-ink"
                              >
                                <svg
                                  className="w-3.5 h-3.5 text-ink-3"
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

                              <div className="my-1 h-px bg-line" />

                              <button
                                type="button"
                                onClick={() => handleDownloadCsv(action, "all")}
                                role="menuitem" className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-surface-4 text-ink-2 hover:text-ink"
                              >
                                <Download aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                                <span>Download Results (CSV)</span>
                              </button>

                              {(action.stats?.failed > 0 || action.stats?.skipped > 0) && (
                                <button
                                  type="button"
                                  onClick={() => handleDownloadCsv(action, "errors")}
                                  role="menuitem" className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-surface-4 text-red-300"
                                >
                                  <AlertCircle aria-hidden="true" className="w-3.5 h-3.5 text-red-300" />
                                  <span>Download Error List</span>
                                </button>
                              )}

                              {/* Controls for scheduled / queued / in_progress */}
                              {["queued", "scheduled", "in_progress", "paused"].includes(action.status) && (
                                <>
                                  <div className="my-1 h-px bg-line" />
                                  <button
                                    type="button"
                                    disabled={isProcessing}
                                    onClick={() => handleRunNow(action)}
                                    role="menuitem" className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-surface-4 text-ink-2 hover:text-ink"
                                  >
                                    <Play aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                                    <span>Run Now</span>
                                  </button>

                                  {action.status === "in_progress" && (
                                    <button
                                      type="button"
                                      onClick={() => handlePause(action)}
                                      role="menuitem" className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-surface-4 text-ink-2 hover:text-ink"
                                    >
                                      <Pause aria-hidden="true" className="w-3.5 h-3.5" />
                                      <span>Pause</span>
                                    </button>
                                  )}

                                  {action.status === "paused" && (
                                    <button
                                      type="button"
                                      onClick={() => handleResume(action)}
                                      role="menuitem" className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-surface-4 text-ink-2 hover:text-ink"
                                    >
                                      <Play aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                                      <span>Resume</span>
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    onClick={() => handleCancel(action)}
                                    role="menuitem" className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-surface-4 text-red-300"
                                  >
                                    <Ban aria-hidden="true" className="w-3.5 h-3.5 text-red-300" />
                                    <span>Cancel Action</span>
                                  </button>
                                </>
                              )}

                              {["completed", "cancelled", "failed"].includes(action.status) && (
                                <>
                                  <div className="my-1 h-px bg-line" />
                                  <button
                                    type="button"
                                    onClick={() => handleDelete(action)}
                                    role="menuitem" className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-surface-4 text-red-300"
                                  >
                                    <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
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

        <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[12.5px] text-ink-3">
          <span className="tabular-nums">Page {currentPage} of {Math.max(1, totalPages)}</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Previous page"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="grid h-7 w-7 place-items-center rounded-lg border border-line-2 bg-surface-1 text-ink-2 transition-colors hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40"
            >
              <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Next page"
              disabled={currentPage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              className="grid h-7 w-7 place-items-center rounded-lg border border-line-2 bg-surface-1 text-ink-2 transition-colors hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40"
            >
              <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </Section>

      {/* STATISTICS MODAL (Real Firestore data) */}
      {statsAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-surface-1 rounded-xl w-full max-w-3xl max-h-[90vh] flex flex-col shadow-2xl border border-line overflow-hidden animate-in zoom-in-95 duration-150">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-line bg-surface-1">
              <div className="flex items-center gap-3">
                <div aria-hidden="true" className="grid h-9 w-9 place-items-center rounded-lg border border-line bg-surface-2 text-ink-3">
                  <svg
                    className="h-4 w-4 text-ink-3"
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
                  <h2 className="text-[15px] font-semibold text-ink">
                    {statsAction.action_name || statsAction.name || "Bulk Action Statistics"}
                  </h2>
                  <p className="text-xs text-ink-3">
                    Operation: <span className="font-semibold text-ink-2">{getOperationText(statsAction)}</span> · Created {formatDateTimeLocal(statsAction.created_at)}
                  </p>
                </div>
              </div>
              <button aria-label="Close"
                type="button"
                onClick={() => setStatsAction(null)}
                className="p-1 rounded-lg text-ink-3 hover:text-ink-2 hover:bg-surface-3"
              >
                <X aria-hidden="true" className="w-5 h-5" />
              </button>
            </div>

            {/* Content Area */}
            <div className="p-6 space-y-5 overflow-y-auto flex-1">
              {/* KPI Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 bg-surface-2 border border-line rounded-lg">
                  <span className="text-[11px] font-medium text-ink-3 block">Total Contacts</span>
                  <span className="text-[22px] font-semibold tabular-nums text-ink mt-0.5 block">
                    {statsAction.stats?.total || statsAction.count || 0}
                  </span>
                </div>

                <div className="p-3 bg-emerald-500/6 border border-emerald-500/30 rounded-lg">
                  <span className="text-[11px] font-medium text-emerald-300 block">Successful / Delivered</span>
                  <div className="flex items-baseline gap-1.5 mt-0.5">
                    <span className="text-[22px] font-semibold tabular-nums text-emerald-300">
                      {statsAction.stats?.delivered ?? statsAction.stats?.sent ?? 0}
                    </span>
                    <span className="text-[11px] text-emerald-400 font-medium">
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

                <div className="p-3 bg-red-500/6 border border-red-500/30 rounded-lg">
                  <span className="text-[11px] font-medium text-red-300 block">Failed / Undelivered</span>
                  <span className="text-[22px] font-semibold tabular-nums text-red-300 mt-0.5 block">
                    {statsAction.stats?.failed ?? 0}
                  </span>
                </div>

                <div className="p-3 bg-amber-500/6 border border-amber-500/30 rounded-lg">
                  <span className="text-[11px] font-medium text-amber-300 block">Skipped / DND</span>
                  <span className="text-[22px] font-semibold tabular-nums text-amber-300 mt-0.5 block">
                    {statsAction.stats?.skipped ?? 0}
                  </span>
                </div>
              </div>

              {/* Progress Visual Bar */}
              <div>
                <div className="flex items-center justify-between text-xs text-ink-2 mb-1.5 font-medium">
                  <span>Execution Progress</span>
                  <span>
                    {statsAction.status === "completed" ? "100% Completed" : statsAction.status}
                  </span>
                </div>
                <div className="h-2 w-full bg-surface-3 rounded-full overflow-hidden flex">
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
                    className="h-full bg-red-500"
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
                        className={`px-2.5 py-1 text-xs rounded-lg font-medium transition-colors capitalize ${
                          recipientFilter === tab
                            ? "bg-surface-2 text-white"
                            : "bg-surface-3 text-ink-2 hover:bg-surface-4"
                        }`}
                      >
                        {tab === "delivered" ? "Successful" : tab}
                      </button>
                    ))}
                  </div>

                  {/* Search inside recipients */}
                  <div className="relative">
                    <Search aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 absolute left-2.5 top-2" />
                    <input
                      type="text"
                      placeholder="Search recipients…"
                      value={recipientSearch}
                      onChange={(e) => setRecipientSearch(e.target.value)}
                      className="h-7 pl-8 pr-2.5 text-xs rounded-lg border border-line focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 w-48 bg-surface-2"
                    />
                  </div>
                </div>

                {/* Recipient list table (Boxy style) */}
                <div className="border border-line rounded-lg overflow-hidden max-h-56 overflow-y-auto">
                  {loadingRecipients ? (
                    <div className="p-8 text-center text-ink-3">Loading recipient breakdown…</div>
                  ) : !recipients || recipients.length === 0 ? (
                    <div className="p-8 text-center text-ink-3">No recipient records logged for this action.</div>
                  ) : (
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-surface-2 border-b border-line font-semibold text-ink-2 sticky top-0">
                        <tr>
                          <th className="border-r border-line px-3 py-2">Contact</th>
                          <th className="border-r border-line px-3 py-2">Destination</th>
                          <th className="border-r border-line px-3 py-2">Status</th>
                          <th className="px-3 py-2">Details / Notes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line text-ink-2">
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
                            <tr key={rec.id} className="hover:bg-surface-2/50">
                              <td className="border-r border-line px-3 py-2 font-medium text-ink">{rec.contact_name}</td>
                              <td className="border-r border-line px-3 py-2 text-ink-2">{rec.phone || rec.email || "-"}</td>
                              <td className="border-r border-line px-3 py-2">
                                <span
                                  className={`inline-block px-2 py-0.5 rounded-lg text-[11px] font-semibold ${
                                    rec.status === "delivered" || rec.status === "sent"
                                      ? "bg-emerald-500/15 text-emerald-300"
                                      : rec.status === "failed"
                                      ? "bg-red-500/15 text-red-300"
                                      : "bg-amber-500/15 text-amber-300"
                                  }`}
                                >
                                  {rec.status}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-[11px] text-ink-3">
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
            <div className="px-6 py-3.5 border-t border-line bg-surface-1 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDownloadCsv(statsAction, "all")}
                  disabled={!recipients || recipients.length === 0}
                  className="px-3 py-1.5 text-xs font-semibold bg-surface-1 border border-line text-ink-2 rounded-lg hover:bg-surface-2 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                >
                  <Download aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                  <span>Download All Results</span>
                </button>

                {(statsAction.stats?.failed > 0 || statsAction.stats?.skipped > 0) && (
                  <button
                    type="button"
                    onClick={() => handleDownloadCsv(statsAction, "errors")}
                    disabled={!recipients || recipients.length === 0}
                    className="px-3 py-1.5 text-xs font-semibold bg-surface-1 border border-red-500/30 text-red-300 rounded-lg hover:bg-red-500/10 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                  >
                    <AlertCircle aria-hidden="true" className="w-3.5 h-3.5 text-red-400" />
                    <span>Download Error List</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setStatsAction(null)}
                className="px-4 py-1.5 text-xs font-semibold bg-surface-2 text-white rounded-lg hover:bg-surface-3 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* VIEW DETAILS MODAL */}
      {detailsAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-surface-1 rounded-xl w-full max-w-xl max-h-[90vh] flex flex-col shadow-2xl border border-line overflow-hidden animate-in zoom-in-95 duration-150">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-line bg-surface-1">
              <div className="flex items-center gap-3">
                <div aria-hidden="true" className="grid h-9 w-9 place-items-center rounded-lg border border-line bg-surface-2 text-ink-3">
                  <FileText aria-hidden="true" className="h-4 w-4 text-ink-3" />
                </div>
                <div>
                  <h2 className="text-[15px] font-semibold text-ink">
                    {detailsAction.action_name || detailsAction.name || "Action Details"}
                  </h2>
                  <p className="text-xs text-ink-3">Operation: {getOperationText(detailsAction)}</p>
                </div>
              </div>
              <button aria-label="Close"
                type="button"
                onClick={() => setDetailsAction(null)}
                className="p-1 rounded-lg text-ink-3 hover:text-ink-2 hover:bg-surface-3"
              >
                <X aria-hidden="true" className="w-5 h-5" />
              </button>
            </div>

            {/* Details Body */}
            <div className="p-6 space-y-4 text-xs overflow-y-auto flex-1 text-ink-2">
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 bg-surface-2 rounded-lg border border-line">
                  <span className="text-ink-3 font-medium block">Status</span>
                  <div className="mt-1">{renderStatusBadge(detailsAction.status)}</div>
                </div>

                <div className="p-3 bg-surface-2 rounded-lg border border-line">
                  <span className="text-ink-3 font-medium block">Created By</span>
                  <span className="font-semibold text-ink mt-1 block">
                    {getUserInfo(detailsAction).name}
                  </span>
                </div>

                <div className="p-3 bg-surface-2 rounded-lg border border-line">
                  <span className="text-ink-3 font-medium block">Created ({VIEWER_TZ_LABEL})</span>
                  <span className="font-medium text-ink mt-1 block">
                    {formatDateTimeLocal(detailsAction.created_at)}
                  </span>
                </div>

                <div className="p-3 bg-surface-2 rounded-lg border border-line">
                  <span className="text-ink-3 font-medium block">Completed ({VIEWER_TZ_LABEL})</span>
                  <span className="font-medium text-ink mt-1 block">
                    {detailsAction.completed_at ? formatDateTimeLocal(detailsAction.completed_at) : "-"}
                  </span>
                </div>
              </div>

              {/* Message preview if SMS or Email */}
              {detailsAction.message_body && (
                <div>
                  <label className="text-ink-3 font-medium block mb-1">Message Content</label>
                  <div className="p-3 bg-surface-2 border border-line rounded-lg text-ink whitespace-pre-wrap font-sans text-xs">
                    {detailsAction.message_body}
                  </div>
                </div>
              )}

              {detailsAction.file_name && (
                <div className="p-3 bg-surface-2 border border-line rounded-lg">
                  <span className="text-ink-3 font-medium block mb-0.5">Imported File</span>
                  <span className="font-mono text-ink">{detailsAction.file_name}</span>
                </div>
              )}

              {detailsAction.drip_config && (
                <div className="p-3 bg-blue-500/6 border border-blue-500/30 rounded-lg text-blue-300">
                  <span className="font-semibold block mb-1">Drip Execution Plan</span>
                  <p className="text-xs">
                    Batch Size: {detailsAction.drip_config.batchQuantity || 10} contacts every{" "}
                    {detailsAction.drip_config.repeatAfter || 5} {detailsAction.drip_config.repeatUnit || "minutes"}
                  </p>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-3.5 border-t border-line bg-surface-1 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  const act = detailsAction;
                  setDetailsAction(null);
                  setStatsAction(act);
                }}
                className="px-3 py-1.5 text-xs font-semibold bg-surface-1 border border-line text-blue-400 hover:bg-surface-2 rounded-lg flex items-center gap-1.5 cursor-pointer"
              >
                <svg
                  className="w-3.5 h-3.5 text-blue-400"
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
                className="px-4 py-1.5 text-xs font-semibold bg-surface-2 text-white rounded-lg hover:bg-surface-3 cursor-pointer"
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
