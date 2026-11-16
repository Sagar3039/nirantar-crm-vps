import { useState, useEffect, useCallback, useMemo } from "react";
import { Clock, RotateCcw, FileSpreadsheet, Layers } from "lucide-react";
import { Button } from "@/components/ui/button";
import { collection, query, where, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Section, EmptyState, StatusPill, Segmented } from "@/components/app/kit";

const isImport = (a) => String(a.channel || a.type || "") === "opportunity_import";

const KINDS = [
  { key: "all", label: "All" },
  { key: "import", label: "CSV Imports" },
  { key: "edit", label: "Bulk Edits" }
];

function statusOf(item) {
  const s = String(item.status || "completed").toLowerCase();
  if (s === "failed") return { tone: "red", label: "Failed" };
  if (Number(item.failed_count) > 0) return { tone: "amber", label: "Partly done" };
  return { tone: "green", label: s === "completed" ? "Completed" : s };
}

/**
 * History of opportunity CSV imports and bulk edits (status, stage, pipeline, owner, tags, workflow, delete) of this
 * sub-account. `refreshKey` reloads it (the board bumps it after a bulk action).
 */
export default function BulkActionsTab({ accountId, activePipeline, refreshKey = 0 }) {
  const [actionsList, setActionsList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [kind, setKind] = useState("all");

  const loadBulkActions = useCallback(async () => {
    if (!accountId) {
      setActionsList([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError("");
    try {
      const snap = await getDocs(query(collection(db, "BulkAction"), where("sub_account_id", "==", accountId)));
      // Only opportunity operations belong here (contact messaging jobs live under Contacts > Bulk Actions).
      const items = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((a) => String(a.channel || a.type || "").startsWith("opportunity"));
      items.sort((a, b) => new Date(b.executed_at || b.created_at || 0) - new Date(a.executed_at || a.created_at || 0));
      setActionsList(items);
    } catch (err) {
      console.warn("Failed to query BulkAction collection:", err);
      setActionsList([]);
      setLoadError(err?.code === "permission-denied" ? "You do not have access to this history." : "The history could not be loaded. Try Refresh.");
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => {
    loadBulkActions();
  }, [loadBulkActions, refreshKey]);

  const shown = useMemo(
    () => actionsList.filter((a) => kind === "all" || (kind === "import" ? isImport(a) : !isImport(a))),
    [actionsList, kind]
  );

  return (
    <Section
      flush
      title="Bulk Action History"
      description="CSV imports and bulk edits applied to opportunities in this account."
      actions={
        <>
          <Segmented aria-label="Show" items={KINDS} value={kind} onChange={setKind} />
          <Button variant="outline" size="sm" onClick={loadBulkActions} disabled={loading}>
            <RotateCcw aria-hidden="true" className={loading ? "animate-spin" : undefined} />
            {loading ? "Refreshing…" : "Refresh"}
          </Button>
        </>
      }
    >
      {shown.length === 0 ? (
        <div className="border-t border-line">
          <EmptyState
            icon={Clock}
            title={loading ? "Loading History…" : loadError ? "History Unavailable" : "No Bulk Actions Yet"}
            body={
              loading
                ? undefined
                : loadError ||
                  (kind === "import"
                    ? "When you import opportunities from a CSV file, each run is listed here."
                    : kind === "edit"
                      ? "Select opportunities on the board or in the list, then change their status, stage, owner or tags in one go. Each run is listed here."
                      : "CSV imports and bulk edits of opportunities are listed here.")
            }
          />
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead className="border-y border-line text-[12px] text-ink-3">
              <tr className="h-9 whitespace-nowrap">
                <th scope="col" className="px-5 font-medium">Operation</th>
                <th scope="col" className="px-3 font-medium">Pipeline</th>
                <th scope="col" className="px-3 text-right font-medium">Records</th>
                <th scope="col" className="px-3 font-medium">Status</th>
                <th scope="col" className="px-5 text-right font-medium">Run At</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((item) => {
                const Icon = isImport(item) ? FileSpreadsheet : Layers;
                const st = statusOf(item);
                const failed = Number(item.failed_count) || 0;
                return (
                  <tr key={item.id} className="h-12 transition-colors hover:bg-surface-2">
                    <td className="px-5 py-2">
                      <div className="flex items-center gap-2.5">
                        <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                        <div className="min-w-0">
                          <p className="truncate font-medium text-ink">{item.action_name || item.name || "Bulk action"}</p>
                          <p className="truncate text-[12px] text-ink-3">
                            {[isImport(item) ? "CSV import" : "Bulk edit", item.details, item.user_email].filter(Boolean).join(" · ")}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 text-ink-2">{item.pipeline_name || activePipeline?.name || "All Pipelines"}</td>
                    <td className="px-3 text-right text-ink tabular-nums">
                      {item.count ?? item.stats?.total ?? 0}
                      {failed > 0 && <span className="block text-[11.5px] text-amber-300">{failed} not changed</span>}
                    </td>
                    <td className="px-3">
                      <StatusPill tone={st.tone} className="capitalize">{st.label}</StatusPill>
                    </td>
                    <td className="px-5 text-right text-[12.5px] text-ink-3 tabular-nums">
                      {item.executed_at || item.created_at
                        ? new Date(item.executed_at || item.created_at).toLocaleString([], {
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                            hour: "2-digit",
                            minute: "2-digit"
                          })
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
