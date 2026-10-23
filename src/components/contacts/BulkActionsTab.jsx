import { useState, useEffect, useMemo } from "react";
import {
  CheckCircle2,
  Clock,
  Calendar,
  AlertCircle,
  MessageSquare,
  Tag,
  Sparkles,
  X,
  RefreshCw,
  Play,
  Pause,
  FastForward,
  Ban,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import { collection, query, where, onSnapshot } from "firebase/firestore";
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

export default function BulkActionsTab() {
  const [actions, setActions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedAction, setSelectedAction] = useState(null);
  const [processingActionId, setProcessingActionId] = useState(null);

  const accountId = useMemo(() => {
    return localStorage.getItem("currentAccountId") || "";
  }, []);

  // Activate background scheduler that auto-executes due scheduled/drip batches
  useBulkActionScheduler(accountId);

  const load = async () => {
    setLoading(true);
    try {
      const data = await _listDocs("BulkAction", "-created_at", 500);
      setActions(data || []);
    } catch {
      toast.error("Failed to load bulk actions");
    } finally {
      setLoading(false);
    }
  };

  // Real-time synchronization
  useEffect(() => {
    if (!accountId) {
      load();
      return;
    }

    setLoading(true);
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
        setLoading(false);
      },
      (err) => {
        console.warn("BulkAction live snapshot error:", err);
        load();
      }
    );

    return () => unsubscribe();
  }, [accountId]);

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
      load();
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
      load();
    } catch (err) {
      toast.error("Failed to pause action");
    }
  };

  const handleResume = async (action) => {
    try {
      await resumeBulkAction(action.id);
      load();
    } catch (err) {
      toast.error("Failed to resume action");
    }
  };

  const handleCancel = async (action) => {
    if (!confirm(`Cancel "${action.action_name || action.name}"? Unsent messages will not be delivered.`)) return;
    try {
      await cancelBulkAction(action.id);
      load();
    } catch (err) {
      toast.error("Failed to cancel action");
    }
  };

  const getActionIcon = (type) => {
    if (type?.includes("sms")) return <MessageSquare className="w-4 h-4 text-[#188bf6]" />;
    if (type?.includes("tag")) return <Tag className="w-4 h-4 text-emerald-600" />;
    return <Sparkles className="w-4 h-4 text-purple-600" />;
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
    <div className="flex flex-col bg-white min-h-[500px]">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
        <div>
          <h2 className="text-xl font-bold text-slate-800 tracking-tight">Bulk Actions</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Monitor and track progress of bulk operations, broadcast SMS, and batch tasks.
          </p>
        </div>
        <button
          onClick={load}
          disabled={loading}
          className="flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors shadow-sm disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* Main Content */}
      <div className="p-6">
        {loading ? (
          <div className="flex justify-center py-20">
            <div className="w-7 h-7 border-3 border-[#188bf6]/30 border-t-[#188bf6] rounded-full animate-spin" />
          </div>
        ) : actions.length === 0 ? (
          <div className="text-center py-20 text-slate-500">
            <p className="text-sm font-medium">No bulk actions found.</p>
            <p className="text-xs text-slate-400 mt-1">
              When you send bulk SMS or perform bulk contact updates, they will appear here.
            </p>
          </div>
        ) : (
          <div className="border border-slate-200 rounded-xl overflow-hidden shadow-xs">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold text-xs uppercase tracking-wider">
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
                className="text-slate-400 hover:text-slate-600 p-1 rounded-md cursor-pointer"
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
