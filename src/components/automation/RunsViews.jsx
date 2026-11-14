import { useCallback, useEffect, useMemo, useState } from "react";
import { collection, getDocs, limit, orderBy, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { db, functions } from "@/lib/firebase";
import { TRIGGER_BY_TYPE } from "./workflowModel";
import { NativeSelect, StatusPill, TextInput, formatDateTime } from "./ui";
import { confirmAction } from "@/components/app/confirm";

/** Runs of one workflow (AutomationRun docs = one contact's enrollment each). Refreshes every 20s. */
export function useWorkflowRuns(accountId, workflowId, { max = 300 } = {}) {
  const [runs, setRuns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!accountId || !workflowId) return;
    const base = [collection(db, "AutomationRun"), where("sub_account_id", "==", accountId), where("automation_id", "==", workflowId)];
    try {
      let snap;
      try {
        snap = await getDocs(query(...base, orderBy("created_at", "desc"), limit(max)));
      } catch {
        // composite index still building - fall back to sorting in the browser
        snap = await getDocs(query(...base, limit(max)));
      }
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
      setRuns(list);
      setError("");
    } catch (err) {
      console.error("Failed to load workflow runs:", err);
      setError("Could not load history. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }, [accountId, workflowId, max]);

  useEffect(() => {
    setLoading(true);
    load();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [load]);

  return { runs, loading, error, reload: load };
}

function Toolbar({ children, onReload, loading }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      {children}
      <button type="button" onClick={onReload} className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-line-2 bg-surface-1 px-3 py-2 text-sm text-ink-2 hover:bg-surface-2">
        <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
      </button>
    </div>
  );
}

function Empty({ loading, error, children }) {
  if (loading) return <div className="flex items-center justify-center gap-2 py-16 text-sm text-ink-3"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading…</div>;
  if (error) return <p className="py-16 text-center text-sm text-red-400">{error}</p>;
  return <p className="py-16 text-center text-sm text-ink-3">{children}</p>;
}

const th = "px-4 py-3 text-left text-xs font-semibold text-ink-3";
const td = "px-4 py-3 text-sm text-ink-2 align-top";

export function EnrollmentHistory({ accountId, workflowId, workflow }) {
  const { runs, loading, error, reload } = useWorkflowRuns(accountId, workflowId);
  const [status, setStatus] = useState("all");
  const [q, setQ] = useState("");
  const [stopping, setStopping] = useState(null);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return runs.filter((r) => (status === "all" || r.status === status) && (!needle || String(r.contact_name || "").toLowerCase().includes(needle)));
  }, [runs, status, q]);

  const stepNameById = useMemo(() => {
    const map = {};
    const walk = (list) => (list || []).forEach((s) => { map[s.id] = s.name || s.type || s.kind; if (s.kind === "if_else") { s.branches.forEach((b) => walk(b.steps)); walk(s.else_steps); } });
    walk(workflow?.steps);
    return map;
  }, [workflow]);

  const stop = async (run) => {
    if (!(await confirmAction({ title: `Remove ${run.contact_name || "this contact"} from the workflow?`, description: "They will not receive the remaining steps.", confirmText: "Remove Contact" }))) return;
    setStopping(run.id);
    try {
      await httpsCallable(functions, "stopWorkflowEnrollment")({ accountId, runId: run.id });
      toast.success("Contact removed from workflow");
      reload();
    } catch (err) {
      toast.error(err?.message || "Could not remove contact.");
    } finally {
      setStopping(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl p-6">
      <Toolbar onReload={reload} loading={loading}>
        <TextInput className="!w-64" placeholder="Search by contact" value={q} onChange={(e) => setQ(e.target.value)} />
        <NativeSelect className="!w-44" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status filter">
          <option value="all">All statuses</option>
          {["waiting", "running", "success", "partial", "failed", "stopped", "skipped"].map((s) => <option key={s} value={s}>{s}</option>)}
        </NativeSelect>
      </Toolbar>
      {rows.length === 0 ? (
        <Empty loading={loading} error={error}>{runs.length ? "No enrollments match these filters." : "No contacts have entered this workflow yet."}</Empty>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface-1">
          <table className="w-full min-w-[820px]">
            <thead className="border-b border-line bg-surface-2"><tr>
              <th className={th}>Contact</th><th className={th}>Trigger</th><th className={th}>Status</th><th className={th}>Enrolled</th><th className={th}>Next step / finished</th><th className={th} />
            </tr></thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-surface-2/60">
                  <td className={td}>
                    <span className="font-medium text-ink">{r.contact_name || "—"}</span>
                    {r.is_test && <span className="ml-2 rounded bg-surface-3 px-1.5 py-0.5 text-[11px] text-ink-2">test</span>}
                  </td>
                  <td className={td}>{TRIGGER_BY_TYPE[r.trigger_type]?.label || (r.trigger_type === "manual_test" ? "Test run" : r.trigger_type === "manual_bulk_enroll" ? "Added from Conversations" : r.trigger_type)}</td>
                  <td className={td}><StatusPill status={r.status} /></td>
                  <td className={td}>{formatDateTime(r.created_at)}</td>
                  <td className={td}>
                    {r.status === "waiting"
                      ? <>Resumes {formatDateTime(r.resume_at)}{r.current_node_id && stepNameById[r.current_node_id] ? <span className="block text-xs text-ink-3">then: {stepNameById[r.current_node_id]}</span> : null}</>
                      : formatDateTime(r.finished_at)}
                  </td>
                  <td className={`${td} text-right`}>
                    {r.status === "waiting" && (
                      <button type="button" disabled={stopping === r.id} onClick={() => stop(r)} className="text-sm font-medium text-red-400 hover:text-red-300 disabled:opacity-50">
                        {stopping === r.id ? "Removing…" : "Remove"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ExecutionLogs({ accountId, workflowId }) {
  const { runs, loading, error, reload } = useWorkflowRuns(accountId, workflowId);
  const [status, setStatus] = useState("all");
  const [q, setQ] = useState("");

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = [];
    for (const r of runs) {
      for (const s of r.steps || []) {
        if (status !== "all" && s.status !== status) continue;
        if (needle && !String(r.contact_name || "").toLowerCase().includes(needle) && !String(s.message || "").toLowerCase().includes(needle)) continue;
        out.push({ key: `${r.id}_${s.index}`, run: r, step: s });
      }
    }
    return out.sort((a, b) => String(b.step.at || "").localeCompare(String(a.step.at || "")));
  }, [runs, status, q]);

  return (
    <div className="mx-auto max-w-6xl p-6">
      <Toolbar onReload={reload} loading={loading}>
        <TextInput className="!w-64" placeholder="Search contact or message" value={q} onChange={(e) => setQ(e.target.value)} />
        <NativeSelect className="!w-44" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Step status filter">
          <option value="all">All results</option>
          {["success", "failed", "waiting", "skipped", "stopped"].map((s) => <option key={s} value={s}>{s}</option>)}
        </NativeSelect>
      </Toolbar>
      {rows.length === 0 ? (
        <Empty loading={loading} error={error}>{runs.length ? "No log entries match these filters." : "Nothing has run yet. Publish the workflow, or use Test workflow."}</Empty>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface-1">
          <table className="w-full min-w-[820px]">
            <thead className="border-b border-line bg-surface-2"><tr>
              <th className={th}>Time</th><th className={th}>Contact</th><th className={th}>Step</th><th className={th}>Result</th><th className={th}>Details</th>
            </tr></thead>
            <tbody className="divide-y divide-line">
              {rows.map(({ key, run, step }) => (
                <tr key={key} className="hover:bg-surface-2/60">
                  <td className={`${td} whitespace-nowrap`}>{formatDateTime(step.at)}</td>
                  <td className={td}>{run.contact_name || "—"}{run.is_test && <span className="ml-2 rounded bg-surface-3 px-1.5 py-0.5 text-[11px] text-ink-2">test</span>}</td>
                  <td className={td}>{step.name || step.type || step.kind}</td>
                  <td className={td}><StatusPill status={step.status} /></td>
                  <td className={`${td} max-w-md break-words text-ink-2`}>{step.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
