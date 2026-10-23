import { useState, useMemo, useEffect } from "react";
import {
  Tag,
  Sparkles,
  Trash2,
  Download,
  CheckCircle2,
  Clock,
  Calendar,
  AlertCircle,
  MessageSquare,
  RefreshCw,
  X,
  History,
  Layers,
  Play,
  Pause,
  FastForward,
  Ban,
  Check,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import { exportContactsToCsv, downloadCsvFile } from "@/utils/csvHelper";
import {
  doc,
  deleteDoc,
  updateDoc,
  collection,
  query,
  where,
  onSnapshot,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { listScoped } from "@/lib/tenantScope";
import {
  useBulkActionScheduler,
  executeBulkActionBatchClient,
  pauseBulkAction,
  resumeBulkAction,
  cancelBulkAction,
} from "@/lib/bulkActionRunner";

const _listDocs = async (coll, sortField, limitNum) => {
  let results = await listScoped(coll);
  if (sortField) {
    const desc = sortField.startsWith("-");
    const field = desc ? sortField.slice(1) : sortField;
    results.sort((a, b) => {
      const aVal = a[field] || "";
      const bVal = b[field] || "";
      return desc ? (bVal > aVal ? 1 : -1) : aVal > bVal ? 1 : -1;
    });
  }
  if (limitNum) {
    results = results.slice(0, limitNum);
  }
  return results;
};

const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};

const _bulkUpdate = async (coll, items) => {
  await Promise.all(items.map(({ id, ...data }) => _updateDoc(coll, id, data)));
};

const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};

const STATUSES = ["lead", "prospect", "customer", "churned", "unqualified"];

export default function BulkActionsView({ contacts = [], onDone }) {
  const [subTab, setSubTab] = useState("history"); // "history" | "tools"
  const [actions, setActions] = useState([]);
  const [loadingActions, setLoadingActions] = useState(true);
  const [selectedAction, setSelectedAction] = useState(null);
  const [processingActionId, setProcessingActionId] = useState(null);

  // Effective accountId for tenant isolation
  const accountId = useMemo(() => {
    return contacts[0]?.sub_account_id || localStorage.getItem("currentAccountId") || "";
  }, [contacts]);

  // Activate background scheduler that auto-executes due scheduled/drip batches
  useBulkActionScheduler(accountId);

  // Batch tools state
  const [targetStatus, setTargetStatus] = useState("all");
  const [tagValue, setTagValue] = useState("");
  const [newStatus, setNewStatus] = useState("customer");
  const [busy, setBusy] = useState(false);

  const loadActions = async () => {
    setLoadingActions(true);
    try {
      const data = await _listDocs("BulkAction", "-created_at", 500);
      setActions(data || []);
    } catch (err) {
      console.warn("Failed to load bulk actions:", err);
    } finally {
      setLoadingActions(false);
    }
  };

  // Real-time synchronization for BulkAction records
  useEffect(() => {
    if (!accountId) {
      loadActions();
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
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        list.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
        setActions(list);
        setLoadingActions(false);
      },
      (err) => {
        console.warn("BulkAction live snapshot error:", err);
        loadActions();
      }
    );

    return () => unsubscribe();
  }, [accountId]);

  const targets = useMemo(
    () => (targetStatus === "all" ? contacts : contacts.filter((c) => c.status === targetStatus)),
    [contacts, targetStatus]
  );

  const run = async (fn, msg) => {
    if (targets.length === 0) return toast.error("No contacts match this selection");
    setBusy(true);
    try {
      await fn();
      toast.success(msg);
      await onDone();
    } catch {
      toast.error("Bulk action failed");
    } finally {
      setBusy(false);
    }
  };

  const addTag = () => {
    const tag = tagValue.trim();
    if (!tag) return toast.error("Enter a tag name");
    return run(async () => {
      await _bulkUpdate(
        "Contact",
        targets.map((c) => ({
          id: c.id,
          tags: Array.from(new Set([...(c.tags || []), tag])),
        }))
      );
      setTagValue("");
    }, `Tag "${tag}" added to ${targets.length} contacts`);
  };

  const changeStatus = () =>
    run(
      () => _bulkUpdate("Contact", targets.map((c) => ({ id: c.id, status: newStatus }))),
      `${targets.length} contacts moved to ${newStatus}`
    );

  const deleteAll = () => {
    if (!confirm(`Permanently delete ${targets.length} contacts?`)) return;
    return run(async () => {
      for (const c of targets) await _deleteDoc("Contact", c.id);
    }, `${targets.length} contacts deleted`);
  };

  const exportCsv = () => {
    if (targets.length === 0) return toast.error("No contacts match this selection");
    downloadCsvFile(exportContactsToCsv(targets), "contacts.csv");
    toast.success(`Exported ${targets.length} contacts`);
  };

  const getActionIcon = (type) => {
    if (type?.includes("sms")) return <MessageSquare className="w-4 h-4 text-[#188bf6]" />;
    if (type?.includes("tag")) return <Tag className="w-4 h-4 text-emerald-600" />;
    return <Sparkles className="w-4 h-4 text-purple-600" />;
  };

  const handleRunNow = async (action) => {
    setProcessingActionId(action.id);
    toast.loading(`Processing broadcast for "${action.action_name || action.name}"...`, { id: `exec-${action.id}` });
    try {
      const res = await executeBulkActionBatchClient(action);
      if (res.completed) {
        toast.success(`Bulk broadcast completed! Sent: ${res.sent || 0}, Failed: ${res.failed || 0}`, { id: `exec-${action.id}` });
      } else {
        toast.success(`Batch sent (${res.sentInBatch || 0} messages). Next batch scheduled for ${new Date(res.nextRunAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`, { id: `exec-${action.id}` });
      }
      loadActions();
    } catch (err) {
      console.error("Manual action execution failed:", err);
      toast.error(`Execution failed: ${err.message || "Unknown error"}`, { id: `exec-${action.id}` });
    } finally {
      setProcessingActionId(null);
    }
  };

  const handlePause = async (action) => {
    try {
      await pauseBulkAction(action.id);
      loadActions();
    } catch (err) {
      toast.error("Failed to pause action");
    }
  };

  const handleResume = async (action) => {
    try {
      await resumeBulkAction(action.id);
      loadActions();
    } catch (err) {
      toast.error("Failed to resume action");
    }
  };

  const handleCancel = async (action) => {
    if (!confirm(`Cancel "${action.action_name || action.name}"? Unsent messages will not be delivered.`)) return;
    try {
      await cancelBulkAction(action.id);
      loadActions();
    } catch (err) {
      toast.error("Failed to cancel action");
    }
  };

  const renderStatusBadge = (action) => {
    const status = action?.status || "in_progress";
    const mode = action?.mode || "all_at_once";

    switch (status) {
      case "completed":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Completed
          </span>
        );
      case "scheduled": {
        const isPast = action.scheduled_at && new Date(action.scheduled_at).getTime() <= Date.now();
        return (
          <div className="space-y-0.5">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
              <Calendar className="w-3.5 h-3.5 text-amber-600" /> {isPast ? "Due Now" : "Scheduled"}
            </span>
            {action.scheduled_at && (
              <span className="text-[10px] text-amber-700/80 block font-medium">
                {new Date(action.scheduled_at).toLocaleString([], {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            )}
          </div>
        );
      }
      case "paused":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
            <Pause className="w-3.5 h-3.5 text-amber-600" /> Drip Paused
          </span>
        );
      case "cancelled":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200">
            <Ban className="w-3.5 h-3.5 text-slate-500" /> Cancelled
          </span>
        );
      case "failed":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
            <AlertCircle className="w-3.5 h-3.5 text-rose-600" /> Failed
          </span>
        );
      default:
        if (mode === "drip") {
          const currentBatch = action.drip_config?.currentBatch || 1;
          const totalBatches = action.drip_config?.totalBatches || "?";
          return (
            <div className="space-y-0.5">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                <Clock className="w-3.5 h-3.5 text-blue-600 animate-spin" />
                Drip: Batch {currentBatch}/{totalBatches}
              </span>
              {action.next_run_at && (
                <span className="text-[10px] text-blue-600 block">
                  Next: {new Date(action.next_run_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
              )}
            </div>
          );
        }
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
            <Clock className="w-3.5 h-3.5 text-blue-600 animate-spin" /> In Progress
          </span>
        );
    }
  };

  return (
    <div className="flex-1 overflow-auto p-6 bg-background space-y-5">
      {/* Top Header & Sub-Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-border gap-4">
        <div>
          <h2 className="text-lg font-bold text-foreground">Bulk Actions</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Monitor bulk action reports, SMS broadcasts, or perform batch operations.
          </p>
        </div>

        {/* View Switcher */}
        <div className="flex items-center bg-slate-100 p-1 rounded-lg border border-slate-200">
          <button
            type="button"
            onClick={() => setSubTab("history")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
              subTab === "history"
                ? "bg-white text-slate-800 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <History className="w-3.5 h-3.5 text-[#188bf6]" /> Action Reports
          </button>
          <button
            type="button"
            onClick={() => setSubTab("tools")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
              subTab === "tools"
                ? "bg-white text-slate-800 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Layers className="w-3.5 h-3.5 text-emerald-600" /> Batch Tools
          </button>
        </div>
      </div>

      {/* VIEW 1: ACTION REPORTS TABLE */}
      {subTab === "history" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
              Recent Action History ({actions.length})
            </span>
            <button
              onClick={loadActions}
              disabled={loadingActions}
              className="flex items-center gap-1.5 text-xs text-slate-600 hover:text-[#188bf6] font-medium cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingActions ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>

          {loadingActions ? (
            <div className="flex justify-center py-20 bg-white rounded-xl border border-border">
              <div className="w-7 h-7 border-3 border-[#188bf6]/30 border-t-[#188bf6] rounded-full animate-spin" />
            </div>
          ) : actions.length === 0 ? (
            <div className="text-center py-16 bg-white rounded-xl border border-border text-slate-500">
              <History className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-700">No bulk actions executed yet.</p>
              <p className="text-xs text-slate-400 mt-1">
                Select contacts from the Contacts tab and trigger &quot;Send SMS&quot; or other bulk actions to see tracking reports here.
              </p>
            </div>
          ) : (
            <div className="border border-border rounded-xl bg-white overflow-hidden shadow-xs">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-border text-slate-600 font-semibold text-xs uppercase tracking-wider">
                  <tr>
                    <th className="px-6 py-3.5">Action Name</th>
                    <th className="px-6 py-3.5">Action Type</th>
                    <th className="px-6 py-3.5">Status</th>
                    <th className="px-6 py-3.5">Records Affected</th>
                    <th className="px-6 py-3.5">Date</th>
                    <th className="px-6 py-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700">
                  {actions.map((action) => {
                    const title = action.action_name || action.name || "Bulk Action";
                    const count = action.count || action.total || 0;
                    const isProcessing = processingActionId === action.id;
                    const dateStr = action.created_at
                      ? new Date(action.created_at).toLocaleString("en-US", {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })
                      : "—";

                    return (
                      <tr
                        key={action.id}
                        className="hover:bg-slate-50/80 transition-colors cursor-pointer"
                        onClick={() => setSelectedAction(action)}
                      >
                        <td className="px-6 py-3.5">
                          <div className="font-semibold text-slate-900 flex items-center gap-2">
                            {getActionIcon(action.type)}
                            <span>{title}</span>
                          </div>
                        </td>
                        <td className="px-6 py-3.5 font-medium text-slate-600 capitalize text-xs">
                          {action.mode ? `${action.mode.replace(/_/g, " ")} SMS` : (action.type ? action.type.replace(/_/g, " ") : "Action")}
                        </td>
                        <td className="px-6 py-3.5">{renderStatusBadge(action)}</td>
                        <td className="px-6 py-3.5 text-slate-700 font-medium text-xs">
                          {count} contact{count === 1 ? "" : "s"}
                          {action.stats && (
                            <span className="text-[11px] text-slate-400 block mt-0.5">
                              {action.stats.sent || 0} sent • {action.stats.failed || 0} failed
                            </span>
                          )}
                        </td>
                        <td className="px-6 py-3.5 text-slate-500 text-xs">{dateStr}</td>
                        <td className="px-6 py-3.5 text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-1.5">
                            {/* Run Now for scheduled */}
                            {action.status === "scheduled" && (
                              <button
                                type="button"
                                disabled={isProcessing}
                                onClick={() => handleRunNow(action)}
                                className="px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 rounded text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                                title="Dispatch all scheduled messages immediately"
                              >
                                {isProcessing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3 fill-amber-600 text-amber-600" />}
                                <span>Run Now</span>
                              </button>
                            )}

                            {/* Drip in_progress: Fast forward next batch */}
                            {action.mode === "drip" && action.status === "in_progress" && (
                              <>
                                <button
                                  type="button"
                                  disabled={isProcessing}
                                  onClick={() => handleRunNow(action)}
                                  className="px-2 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                                  title="Send the next batch now without waiting for timer"
                                >
                                  {isProcessing ? <Loader2 className="w-3 h-3 animate-spin" /> : <FastForward className="w-3 h-3" />}
                                  <span>Next Batch</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handlePause(action)}
                                  className="p-1 hover:bg-slate-100 text-slate-500 hover:text-amber-600 rounded transition-colors cursor-pointer"
                                  title="Pause drip campaign"
                                >
                                  <Pause className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}

                            {/* Drip paused: Resume */}
                            {action.mode === "drip" && action.status === "paused" && (
                              <button
                                type="button"
                                onClick={() => handleResume(action)}
                                className="px-2 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer"
                                title="Resume drip campaign"
                              >
                                <Play className="w-3 h-3 fill-emerald-600 text-emerald-600" />
                                <span>Resume</span>
                              </button>
                            )}

                            {/* Cancel for active or scheduled actions */}
                            {(action.status === "scheduled" || action.status === "in_progress" || action.status === "paused") && (
                              <button
                                type="button"
                                onClick={() => handleCancel(action)}
                                className="p-1 hover:bg-red-50 text-slate-400 hover:text-red-600 rounded transition-colors cursor-pointer"
                                title="Cancel this bulk action"
                              >
                                <Ban className="w-3.5 h-3.5" />
                              </button>
                            )}

                            {/* Details View */}
                            <button
                              type="button"
                              onClick={() => setSelectedAction(action)}
                              className="text-xs font-semibold text-[#188bf6] hover:underline px-1.5 py-0.5 cursor-pointer"
                            >
                              View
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
        </div>
      )}

      {/* VIEW 2: BATCH TOOLS */}
      {subTab === "tools" && (
        <div className="space-y-4">
          <div className="border border-border rounded-xl bg-white p-4 flex flex-wrap items-center gap-3">
            <span className="text-xs font-semibold text-foreground">Apply to contacts with status</span>
            <select
              value={targetStatus}
              onChange={(e) => setTargetStatus(e.target.value)}
              className="border border-input rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-1 focus:ring-primary bg-white capitalize"
            >
              <option value="all">All statuses</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <span className="text-xs font-bold text-primary bg-primary/10 border border-primary/20 px-2.5 py-1 rounded-full">
              {targets.length} contacts targeted
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="border border-border rounded-xl bg-white p-4 space-y-2">
              <p className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                <Tag className="w-4 h-4 text-muted-foreground" /> Add tag
              </p>
              <input
                value={tagValue}
                onChange={(e) => setTagValue(e.target.value)}
                placeholder="e.g. newsletter"
                className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
              />
              <button
                type="button"
                onClick={addTag}
                disabled={busy}
                className="w-full py-2 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 disabled:opacity-50"
              >
                Add tag to {targets.length} contacts
              </button>
            </div>

            <div className="border border-border rounded-xl bg-white p-4 space-y-2">
              <p className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-muted-foreground" /> Change status
              </p>
              <select
                value={newStatus}
                onChange={(e) => setNewStatus(e.target.value)}
                className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white capitalize"
              >
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={changeStatus}
                disabled={busy}
                className="w-full py-2 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 disabled:opacity-50"
              >
                Update {targets.length} contacts
              </button>
            </div>

            <div className="border border-border rounded-xl bg-white p-4 space-y-2">
              <p className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                <Download className="w-4 h-4 text-muted-foreground rotate-180" /> Export CSV
              </p>
              <p className="text-xs text-muted-foreground">Download the targeted contacts as a spreadsheet.</p>
              <button
                type="button"
                onClick={exportCsv}
                className="w-full py-2 border border-border rounded-lg text-xs font-semibold hover:bg-muted"
              >
                Export {targets.length} contacts
              </button>
            </div>

            <div className="border border-red-200 rounded-xl bg-white p-4 space-y-2">
              <p className="text-sm font-semibold text-red-600 flex items-center gap-1.5">
                <Trash2 className="w-4 h-4" /> Delete contacts
              </p>
              <p className="text-xs text-muted-foreground">This permanently removes the targeted contacts.</p>
              <button
                type="button"
                onClick={deleteAll}
                disabled={busy}
                className="w-full py-2 bg-red-600 text-white rounded-lg text-xs font-semibold hover:bg-red-700 disabled:opacity-50"
              >
                Delete {targets.length} contacts
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Action Details Dialog */}
      {selectedAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
          <div className="bg-white rounded-xl w-full max-w-lg shadow-2xl border border-slate-200 overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-slate-50/70">
              <div className="flex items-center gap-2.5">
                {getActionIcon(selectedAction.type)}
                <h3 className="font-bold text-slate-900 text-base">
                  {selectedAction.action_name || selectedAction.name || "Bulk Action Details"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAction(null)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-md"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                  <span className="text-slate-400 font-medium block">Status</span>
                  <div className="mt-1">{renderStatusBadge(selectedAction)}</div>
                </div>
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                  <span className="text-slate-400 font-medium block">Records Affected</span>
                  <p className="text-sm font-bold text-slate-800 mt-1">
                    {selectedAction.count || 0} Contacts
                  </p>
                </div>
              </div>

              {/* Drip Details */}
              {selectedAction.mode === "drip" && selectedAction.drip_config && (
                <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-lg space-y-2">
                  <span className="text-blue-900 font-bold block">💧 Drip Campaign Configuration</span>
                  <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-700">
                    <div>Batch Size: <span className="font-semibold text-slate-900">{selectedAction.drip_config.batchQuantity || 10} contacts</span></div>
                    <div>Repeat Every: <span className="font-semibold text-slate-900">{selectedAction.drip_config.repeatAfter} {selectedAction.drip_config.repeatUnit}</span></div>
                    <div>Batch Progress: <span className="font-semibold text-slate-900">Batch {selectedAction.drip_config.currentBatch || 1} of {selectedAction.drip_config.totalBatches || 1}</span></div>
                    <div>Next Batch: <span className="font-semibold text-blue-700">{selectedAction.next_run_at ? new Date(selectedAction.next_run_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : (selectedAction.status === "completed" ? "Finished" : "Scheduled")}</span></div>
                  </div>
                </div>
              )}

              {selectedAction.sender_number && (
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                  <span className="text-slate-400 font-medium block mb-1">From Phone Number</span>
                  <span className="font-mono text-slate-800 text-xs font-semibold">
                    {selectedAction.sender_number}
                  </span>
                </div>
              )}

              {selectedAction.message_body && (
                <div>
                  <label className="text-slate-500 font-medium block mb-1.5">Message Content</label>
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-slate-800 whitespace-pre-wrap leading-relaxed">
                    {selectedAction.message_body}
                  </div>
                </div>
              )}

              {selectedAction.scheduled_at && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-800 flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>Scheduled for: {new Date(selectedAction.scheduled_at).toLocaleString()}</span>
                </div>
              )}

              {selectedAction.stats && (
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                  <span className="text-slate-400 font-medium block mb-1">Delivery Stats</span>
                  <div className="flex items-center gap-4 text-xs font-semibold">
                    <span className="text-emerald-600">✓ {selectedAction.stats.sent || 0} Sent</span>
                    <span className="text-rose-600">✗ {selectedAction.stats.failed || 0} Failed</span>
                  </div>
                </div>
              )}

              {/* Target Contacts List */}
              {selectedAction.target_contacts && selectedAction.target_contacts.length > 0 && (
                <div>
                  <label className="text-slate-500 font-medium block mb-1">
                    Recipients ({selectedAction.target_contacts.length})
                  </label>
                  <div className="max-h-28 overflow-y-auto p-2 bg-slate-50 border border-slate-200 rounded-lg space-y-1 text-[11px]">
                    {selectedAction.target_contacts.slice(0, 50).map((tc, idx) => (
                      <div key={idx} className="flex items-center justify-between py-0.5 border-b border-slate-100 last:border-none">
                        <span className="font-medium text-slate-800">{tc.name || tc.first_name || "Contact"}</span>
                        <span className="font-mono text-slate-500">{tc.phone}</span>
                      </div>
                    ))}
                    {selectedAction.target_contacts.length > 50 && (
                      <p className="text-[10px] text-slate-400 italic pt-1">
                        + {selectedAction.target_contacts.length - 50} more recipients
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-3 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between">
              <div className="flex items-center gap-2">
                {selectedAction.status === "scheduled" && (
                  <button
                    type="button"
                    onClick={() => {
                      const act = selectedAction;
                      setSelectedAction(null);
                      handleRunNow(act);
                    }}
                    className="px-3 py-1.5 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-white" />
                    <span>Run Now</span>
                  </button>
                )}

                {selectedAction.mode === "drip" && selectedAction.status === "in_progress" && (
                  <button
                    type="button"
                    onClick={() => {
                      const act = selectedAction;
                      setSelectedAction(null);
                      handleRunNow(act);
                    }}
                    className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <FastForward className="w-3.5 h-3.5" />
                    <span>Send Next Batch Now</span>
                  </button>
                )}

                {(selectedAction.status === "scheduled" || selectedAction.status === "in_progress" || selectedAction.status === "paused") && (
                  <button
                    type="button"
                    onClick={() => {
                      const act = selectedAction;
                      setSelectedAction(null);
                      handleCancel(act);
                    }}
                    className="px-2.5 py-1.5 text-xs text-red-600 hover:bg-red-50 border border-red-200 rounded-lg font-semibold cursor-pointer"
                  >
                    Cancel Action
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setSelectedAction(null)}
                className="px-4 py-2 text-xs font-semibold border border-slate-300 rounded-lg text-slate-700 hover:bg-white transition-colors cursor-pointer"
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