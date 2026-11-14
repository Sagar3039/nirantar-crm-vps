import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AlertCircle, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, PageTabs, Toolbar, EmptyState, SearchInput } from "@/components/app/kit";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { listSnapshots } from "@/lib/snapshotsApi";
import DeploySnapshotDialog, { SnapshotContents, useAgencySubAccounts } from "@/components/snapshots/DeploySnapshotDialog";

/**
 * Template Library: every template is a real snapshot (the platform's industry templates plus the
 * agency's own snapshots). "Use Template" installs it into the sub-accounts you choose.
 */
export default function TemplateLibrary() {
  const { activeAgencyId, user } = useAuth();
  const ent = useEntitlements();
  const agencyId = activeAgencyId || user?.agencyId || user?.agency_id;
  const subs = useAgencySubAccounts(agencyId);

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("all");
  const [search, setSearch] = useState("");
  const [using, setUsing] = useState(null);

  const canUse = !ent.ready || ent.hasFeature("snapshots");

  const load = async () => {
    if (!agencyId) return;
    setLoading(true);
    setError("");
    try {
      const res = await listSnapshots(agencyId);
      setItems(res.snapshots || []);
    } catch (err) {
      setError(err.message || "Could not load templates.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, [agencyId]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((t) => {
      if (tab === "industry" && !t.is_prebuilt) return false;
      if (tab === "yours" && t.is_prebuilt) return false;
      return !q || `${t.name} ${t.description || ""}`.toLowerCase().includes(q);
    });
  }, [items, tab, search]);

  const prebuilt = items.filter((t) => t.is_prebuilt).length;

  return (
    <Page>
      <PageHeader
        title="Template Library"
        description="Ready-made setups (pipelines, workflows, templates, calendars and more) you can install into any sub-account."
        actions={<Button asChild size="sm" variant="outline"><Link to="/snapshots">Manage Snapshots</Link></Button>}
      >
        <PageTabs
          items={[
            { key: "all", label: "All", count: items.length },
            { key: "industry", label: "Industry Templates", count: prebuilt },
            { key: "yours", label: "Your Snapshots", count: items.length - prebuilt },
          ]}
          value={tab}
          onChange={setTab}
        />
      </PageHeader>

      {!canUse && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
          <p className="text-[13px] text-amber-200">Installing templates needs a plan that includes snapshots. Upgrade in Settings → Billing.</p>
        </div>
      )}

      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Search templates…" className="w-full sm:w-72" />
        <p className="ml-auto text-[12.5px] tabular-nums text-ink-3">{filtered.length} {filtered.length === 1 ? "template" : "templates"}</p>
      </Toolbar>

      {loading ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-label="Loading templates…">
          {[0, 1, 2].map((i) => <div key={i} className="panel h-[200px] animate-pulse" />)}
        </div>
      ) : error ? (
        <div className="panel">
          <EmptyState icon={AlertCircle} title="Templates could not be loaded" body={error} action={<Button size="sm" variant="outline" onClick={load}>Try Again</Button>} />
        </div>
      ) : filtered.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={FileText}
            title={search ? "No templates match" : tab === "yours" ? "You have no snapshots yet" : "No templates"}
            body={search ? `Nothing matches "${search}".` : "Capture a sub-account's setup as a snapshot to reuse it here."}
            action={tab === "yours" ? <Button asChild size="sm" variant="outline"><Link to="/snapshots">Create Snapshot</Link></Button> : undefined}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((t) => (
            <article key={t.id} className="panel flex flex-col p-4">
              <p className="text-[12px] font-medium text-ink-3">{t.is_prebuilt ? "Industry template" : "Your snapshot"}</p>
              <h3 className="mt-2 text-[14px] font-semibold text-ink">{t.name}</h3>
              <p className="mt-1 line-clamp-2 text-[12.5px] text-ink-3">{t.description}</p>
              <SnapshotContents stats={t.stats} className="mt-3 flex-1 content-start border-t border-line pt-3" />
              <div className="mt-4 border-t border-line pt-3">
                <Button variant="outline" size="sm" className="w-full" disabled={!canUse || subs.loading} onClick={() => setUsing(t)}>Use Template</Button>
              </div>
            </article>
          ))}
        </div>
      )}

      <DeploySnapshotDialog
        open={Boolean(using)}
        onOpenChange={(v) => !v && setUsing(null)}
        agencyId={agencyId}
        snapshot={using}
        subAccounts={subs.items}
        onDeployed={load}
      />
    </Page>
  );
}
