/**
 * The Dashboard page of a sub-account: the built-in Overview, or one of the custom dashboards, and the picker between
 * them. The chosen one is in the address (?dashboard=<id> | overview), so it survives a reload and can be shared as a
 * link; without it the sub-account's default opens, else the Overview.
 */
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Check, ChevronDown, Globe, LayoutDashboard, Lock, Plus, Users } from "lucide-react";
import { Page, PageHeader } from "@/components/app/kit";
import { SkeletonChart, SkeletonInline, SkeletonList, SkeletonStats } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { createDashboard, listDashboards } from "@/lib/dashboardsApi";
import { listAssignees } from "@/lib/crmApi";
import { pgListPipelines } from "@/lib/opportunitiesApi";
import { useAuth } from "@/lib/AuthContext";
import { useTranslation } from "@/i18n/react";
import CustomDashboard from "./CustomDashboard";
import DashboardDialog from "./DashboardDialog";
import { starterWidgets } from "./widgetCatalog";

const NONE = { dashboards: [], can_create: false, can_set_default: false };
const OVERVIEW = "overview";
const ICONS = { private: Lock, people: Users, everyone: Globe };

/** `overview(picker)` draws the built-in dashboard with the picker in its header. */
export default function DashboardHome({ accountId, overview }) {
  const { t } = useTranslation("dashboard");
  const { user } = useAuth() || {};
  const [params, setParams] = useSearchParams();
  const [list, setList] = useState(null); // null = not read yet
  const [creating, setCreating] = useState(false);
  const [fresh, setFresh] = useState(null); // the dashboard just made: it opens in edit mode
  const [options, setOptions] = useState({ pipelines: [], team: [] });

  const reload = useCallback(() => listDashboards(accountId).then(
    (r) => setList({ ...NONE, ...r, dashboards: r.dashboards || [] }),
    (err) => { console.warn("Dashboards:", err?.message || err); setList((cur) => cur || NONE); }, // the Overview still works
  ), [accountId]);
  useEffect(() => { reload(); }, [reload]);

  /** The pipelines and people the dialogs offer, read when one is first needed. */
  const loadOptions = useCallback(async () => {
    const [pipelines, team] = await Promise.all([pgListPipelines(accountId).catch(() => []), listAssignees(accountId)]);
    setOptions({ pipelines: (Array.isArray(pipelines) ? pipelines : []).filter((p) => p && !p.deleted_at), team: team || [] });
  }, [accountId]);

  const open = (id) => {
    const next = new URLSearchParams(params);
    next.set("dashboard", id || OVERVIEW);
    setParams(next);
  };
  const create = async ({ name, visibility, shared_with, starter }) => {
    const d = await createDashboard(accountId, { name, visibility, shared_with, layout: starter ? starterWidgets() : [] });
    setCreating(false);
    setFresh(d.id);
    reload();
    open(d.id);
  };

  const asked = params.get("dashboard");
  const current = asked ? (asked === OVERVIEW ? null : asked) : list?.dashboards.find((d) => d.is_default)?.id || null;

  const picker = () => {
    if (!list || (!list.dashboards.length && !list.can_create)) return null;
    const name = current ? list.dashboards.find((d) => d.id === current)?.name || t("custom.picker.choose") : t("custom.overview");
    return (
      <>
        {list.dashboards.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" aria-label={t("custom.picker.label", { name })}>
                <LayoutDashboard aria-hidden="true" />
                <span className="max-w-[180px] truncate">{name}</span>
                <ChevronDown aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-[60vh] w-64 overflow-y-auto">
              <PickerItem label={t("custom.overview")} icon={LayoutDashboard} on={!current} onSelect={() => open(null)} />
              <DropdownMenuSeparator />
              {list.dashboards.map((d) => <PickerItem key={d.id} label={d.name} note={d.is_default ? t("custom.picker.default") : ""} icon={ICONS[d.visibility] || Lock} on={d.id === current} onSelect={() => open(d.id)} />)}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {list.can_create && (
          <Button size="sm" variant="outline" onClick={() => { loadOptions(); setCreating(true); }}>
            <Plus aria-hidden="true" />
            {t("custom.new")}
          </Button>
        )}
      </>
    );
  };

  let page;
  if (current) {
    page = (
      <CustomDashboard
        key={current}
        accountId={accountId}
        id={current}
        picker={picker}
        options={{ ...options, load: loadOptions }}
        startEditing={fresh === current}
        canCreate={Boolean(list?.can_create)}
        canSetDefault={Boolean(list?.can_set_default)}
        onOpen={(id) => { setFresh(null); open(id); }}
        onChanged={reload}
      />
    );
  } else if (!asked && !list) {
    // the default dashboard is not known yet
    page = (
      <Page width="full">
        <PageHeader title={t("header.title")} description={<SkeletonInline className="w-56" label={t("common:status.loading")} />} />
        <SkeletonStats />
        <div className="grid gap-3 lg:grid-cols-[1.6fr_1fr]">
          <div className="panel p-5"><SkeletonChart /></div>
          <div className="panel py-2"><SkeletonList rows={4} divided={false} /></div>
        </div>
      </Page>
    );
  } else page = overview(picker());

  return (
    <>
      {page}
      {creating && <DashboardDialog dashboard={null} team={options.team.filter((u) => u.id !== user?.uid)} onSave={create} onClose={() => setCreating(false)} />}
    </>
  );
}

function PickerItem({ label, note = "", icon: Icon, on, onSelect }) {
  return (
    <DropdownMenuItem onSelect={onSelect} aria-current={on ? "page" : undefined}>
      <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {note && <span className="text-[11.5px] text-ink-3">{note}</span>}
      {on && <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-blue-300" />}
    </DropdownMenuItem>
  );
}
