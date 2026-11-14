import { useEffect, useMemo, useState } from "react";
import { collection, getDocs, query, where } from "firebase/firestore";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { FormDialog, SearchInput, Segmented, StatusPill } from "@/components/app/kit";
import { deploySnapshotMany, describeDeploy, SNAPSHOT_STAT_LABELS } from "@/lib/snapshotsApi";

/** Sub-accounts of one agency (live ones first, deleted/pending-deletion ones hidden). */
export function useAgencySubAccounts(agencyId) {
  const [state, setState] = useState({ loading: true, items: [], error: null });
  const load = async () => {
    if (!agencyId) {
      setState({ loading: false, items: [], error: null });
      return;
    }
    setState((s) => ({ ...s, loading: true }));
    try {
      const snap = await getDocs(query(collection(db, "SubAccount"), where("agency_id", "==", agencyId)));
      const items = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((s) => !["deleted", "pending_deletion"].includes(s.lifecycle_status))
        .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
      setState({ loading: false, items, error: null });
    } catch (err) {
      setState({ loading: false, items: [], error: err?.message || "Could not load sub-accounts." });
    }
  };
  useEffect(() => { load(); }, [agencyId]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, reload: load };
}

/** "3 workflows · 2 pipelines …" from a snapshot's stats. */
export function SnapshotContents({ stats, className }) {
  const rows = SNAPSHOT_STAT_LABELS.filter(([k]) => (stats?.[k] || 0) > 0);
  if (!rows.length) return <p className={className ? `${className} text-[12.5px] text-ink-3` : "text-[12.5px] text-ink-3"}>This snapshot is empty.</p>;
  return (
    <dl className={`grid grid-cols-2 gap-x-4 gap-y-1 text-[12.5px] ${className || ""}`}>
      {rows.map(([k, label]) => (
        <div key={k} className="flex items-center justify-between gap-2">
          <dt className="text-ink-3">{label}</dt>
          <dd className="tabular-nums text-ink">{stats[k]}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Deploys a snapshot into one or many sub-accounts. Items that already exist by name are skipped
 * or overwritten. Shows the per-sub-account result after the run.
 */
export default function DeploySnapshotDialog({ open, onOpenChange, agencyId, snapshot, subAccounts = [], initialTargets = [], onDeployed }) {
  const [selected, setSelected] = useState(new Set());
  const [onConflict, setOnConflict] = useState("skip");
  const [search, setSearch] = useState("");
  const [deploying, setDeploying] = useState(false);
  const [results, setResults] = useState(null);

  useEffect(() => {
    if (open) {
      setSelected(new Set(initialTargets));
      setOnConflict("skip");
      setSearch("");
      setResults(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? subAccounts.filter((s) => `${s.name || ""} ${s.email || ""}`.toLowerCase().includes(q)) : subAccounts;
  }, [subAccounts, search]);

  const toggle = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const allVisibleSelected = visible.length > 0 && visible.every((s) => selected.has(s.id));
  const toggleAll = () => setSelected((prev) => {
    const next = new Set(prev);
    visible.forEach((s) => (allVisibleSelected ? next.delete(s.id) : next.add(s.id)));
    return next;
  });

  const nameOf = (id) => subAccounts.find((s) => s.id === id)?.name || id;

  const submit = async () => {
    if (!snapshot) return;
    if (selected.size === 0) {
      toast.error("Choose at least one sub-account.");
      return;
    }
    setDeploying(true);
    try {
      const res = await deploySnapshotMany(agencyId, snapshot.id, Array.from(selected), onConflict);
      setResults(res.results || []);
      if (res.failed === 0) toast.success(`Deployed "${snapshot.name}" to ${res.succeeded} sub-account${res.succeeded === 1 ? "" : "s"}.`);
      else toast.error(`${res.failed} of ${res.results.length} deployments failed. See the details in the dialog.`);
      onDeployed?.(res);
    } catch (err) {
      toast.error(err.message || "Deployment failed.");
    } finally {
      setDeploying(false);
    }
  };

  if (results) {
    return (
      <FormDialog open={open} onOpenChange={onOpenChange} title="Deployment Results" description={snapshot?.name} hideFooter={false} cancelText="Close">
        <ul className="divide-y divide-line rounded-lg border border-line">
          {results.map((r) => (
            <li key={r.target_sub_account_id} className="flex items-start justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-[13px] font-medium text-ink">{r.target_sub_account_name || nameOf(r.target_sub_account_id)}</p>
                <p className="mt-0.5 text-[12px] text-ink-3">{r.ok ? describeDeploy(r) : r.error}</p>
              </div>
              <StatusPill tone={r.ok ? "green" : "red"}>{r.ok ? "Deployed" : "Failed"}</StatusPill>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[12px] text-ink-3">Workflows are added as drafts. Review and publish them inside each sub-account.</p>
      </FormDialog>
    );
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => !deploying && onOpenChange?.(v)}
      title="Deploy Snapshot"
      description={snapshot ? `Copy "${snapshot.name}" into one or more sub-accounts.` : ""}
      onSubmit={submit}
      submitting={deploying}
      submitDisabled={subAccounts.length === 0}
      submitText={deploying ? "Deploying…" : selected.size > 1 ? `Deploy to ${selected.size} Sub-Accounts` : "Deploy Snapshot"}
    >
      <div className="space-y-5">
        {snapshot && (
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="mb-2 text-[12.5px] font-medium text-ink-2">Included</p>
            <SnapshotContents stats={snapshot.stats} />
          </div>
        )}

        <fieldset className="space-y-2">
          <legend className="text-[12.5px] font-medium text-ink-2">When an item with the same name already exists</legend>
          <Segmented
            aria-label="When an item already exists"
            value={onConflict}
            onChange={setOnConflict}
            items={[{ key: "skip", label: "Skip it" }, { key: "overwrite", label: "Overwrite it" }]}
          />
          <p className="text-[12px] text-ink-3">
            {onConflict === "skip"
              ? "Existing items are left as they are; new workflows point at them."
              : "Existing items are replaced with the snapshot's version (overwritten workflows are set back to draft)."}
          </p>
        </fieldset>

        <fieldset className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <legend className="text-[12.5px] font-medium text-ink-2">Deploy into</legend>
            <span className="text-[12px] tabular-nums text-ink-3">{selected.size} selected</span>
          </div>
          {subAccounts.length === 0 ? (
            <p className="text-[12.5px] text-ink-3">No sub-accounts yet. Create a sub-account first.</p>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <SearchInput value={search} onChange={setSearch} placeholder="Search sub-accounts…" className="flex-1" />
                <button type="button" onClick={toggleAll} className="h-8 rounded-lg px-2.5 text-[12.5px] font-medium text-ink-2 hover:bg-surface-3 hover:text-ink">
                  {allVisibleSelected ? "Clear" : "Select All"}
                </button>
              </div>
              <ul className="max-h-60 divide-y divide-line overflow-y-auto rounded-lg border border-line">
                {visible.map((s) => {
                  const id = `deploy-target-${s.id}`;
                  return (
                    <li key={s.id}>
                      <label htmlFor={id} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-[13px] hover:bg-surface-2">
                        <input id={id} type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} className="h-3.5 w-3.5 accent-[#2563eb]" />
                        <span className="min-w-0 flex-1 truncate text-ink">{s.name || "Untitled sub-account"}</span>
                        {s.email && <span className="hidden truncate text-[12px] text-ink-3 sm:inline">{s.email}</span>}
                      </label>
                    </li>
                  );
                })}
                {visible.length === 0 && <li className="px-3 py-3 text-[12.5px] text-ink-3">No sub-accounts match.</li>}
              </ul>
            </>
          )}
        </fieldset>
      </div>
    </FormDialog>
  );
}
