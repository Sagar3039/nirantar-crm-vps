import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AlertCircle, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, PageTabs, Toolbar, EmptyState, SearchInput } from "@/components/app/kit";
import { SkeletonCards, SkeletonInline } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { listSnapshots } from "@/lib/snapshotsApi";
import { useTranslation } from "@/i18n/react";
import DeploySnapshotDialog, { SnapshotContents, useAgencySubAccounts } from "@/components/snapshots/DeploySnapshotDialog";

/**
 * Template Library: every template is a real snapshot (the platform's industry templates plus the
 * agency's own snapshots). "Use Template" installs it into the sub-accounts you choose.
 */
export default function TemplateLibrary() {
  const { t } = useTranslation("pages");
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
      setError(err.message || t("agency.templates.load_failed_body"));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, [agencyId]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((tpl) => {
      if (tab === "industry" && !tpl.is_prebuilt) return false;
      if (tab === "yours" && tpl.is_prebuilt) return false;
      return !q || `${tpl.name} ${tpl.description || ""}`.toLowerCase().includes(q);
    });
  }, [items, tab, search]);

  const prebuilt = items.filter((tpl) => tpl.is_prebuilt).length;

  return (
    <Page>
      <PageHeader
        title={t("agency.templates.title")}
        description={t("agency.templates.desc")}
        actions={<Button asChild size="sm" variant="outline"><Link to="/snapshots">{t("agency.templates.manage")}</Link></Button>}
      >
        <PageTabs
          items={[
            { key: "all", label: t("agency.templates.tab_all"), count: items.length },
            { key: "industry", label: t("agency.templates.tab_industry"), count: prebuilt },
            { key: "yours", label: t("agency.templates.tab_yours"), count: items.length - prebuilt },
          ]}
          value={tab}
          onChange={setTab}
        />
      </PageHeader>

      {!canUse && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
          <p className="text-[13px] text-amber-200">{t("agency.templates.needs_plan")}</p>
        </div>
      )}

      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder={t("agency.templates.search")} className="w-full sm:w-72" />
        <p className="ml-auto text-[12.5px] tabular-nums text-ink-3">{loading ? <SkeletonInline className="w-20" /> : <>{filtered.length} {filtered.length === 1 ? "template" : "templates"}</>}</p>
      </Toolbar>

      {loading ? (
        <SkeletonCards count={6} lines={4} grid="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" className="[&>.panel]:min-h-[200px]" label={t("agency.templates.loading")} />
      ) : error ? (
        <div className="panel">
          <EmptyState icon={AlertCircle} title={t("agency.templates.load_failed")} body={error} action={<Button size="sm" variant="outline" onClick={load}>{t("agency.templates.try_again")}</Button>} />
        </div>
      ) : filtered.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={FileText}
            title={search ? t("agency.templates.no_match") : tab === "yours" ? t("agency.templates.no_snapshots") : t("agency.templates.none")}
            body={search ? t("agency.templates.no_match_body", { search }) : t("agency.templates.none_body")}
            action={tab === "yours" ? <Button asChild size="sm" variant="outline"><Link to="/snapshots">{t("agency.templates.create")}</Link></Button> : undefined}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((tpl) => (
            <article key={tpl.id} className="panel flex flex-col p-4">
              <p className="text-[12px] font-medium text-ink-3">{tpl.is_prebuilt ? t("agency.templates.industry") : t("agency.templates.yours")}</p>
              <h3 className="mt-2 text-[14px] font-semibold text-ink">{tpl.name}</h3>
              <p className="mt-1 line-clamp-2 text-[12.5px] text-ink-3">{tpl.description}</p>
              <SnapshotContents stats={tpl.stats} className="mt-3 flex-1 content-start border-t border-line pt-3" />
              <div className="mt-4 border-t border-line pt-3">
                <Button variant="outline" size="sm" className="w-full" disabled={!canUse || subs.loading} onClick={() => setUsing(tpl)}>{t("agency.templates.use")}</Button>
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
