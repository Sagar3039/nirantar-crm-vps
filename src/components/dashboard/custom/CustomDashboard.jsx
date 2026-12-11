/**
 * A custom dashboard: its widgets for the chosen dates, and "Edit dashboard" (add, change, remove, resize and reorder
 * widgets; nothing is stored until Save). Its name, sharing, copy, default and delete are in the "More" menu.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, GripVertical, LayoutDashboard, Minus, MoreHorizontal, Pencil, Plus, RefreshCw, Settings2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { confirmAction } from "@/components/app/confirm";
import { EmptyState, NativeSelect, Page, PageHeader, Segmented } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { SkeletonChart, SkeletonInline } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { deleteDashboard, duplicateDashboard, getDashboard, setDefaultDashboard, updateDashboard } from "@/lib/dashboardsApi";
import { useTranslation } from "@/i18n/react";
import { cn } from "@/lib/utils";
import { dashboardRange, RANGE_PRESETS } from "../rangeModel";
import DashboardDialog from "./DashboardDialog";
import WidgetDialog from "./WidgetDialog";
import WidgetView, { widgetTitle } from "./WidgetView";
import useWidgetData from "./useWidgetData";
import { MAX_WIDGETS, METRICS, moveWidget, nextWidth, WIDTH_CLASS } from "./widgetCatalog";

const dateClass = "h-8 rounded-lg border border-line-2 bg-surface-1 px-2 text-[13px] text-ink-2";
/** Widgets this version of the page knows (a newer server could have more). */
const known = (layout) => (layout || []).filter((w) => w && METRICS[w.metric]);

/**
 * `picker()` draws the dashboard picker; `options`: { pipelines, team, load() } for the dialogs.
 * onOpen(id | null, dashboard?) shows another dashboard (null = Overview); onChanged() reads the list again.
 */
export default function CustomDashboard({ accountId, id, picker, options, startEditing = false, canCreate, canSetDefault, onOpen, onChanged }) {
  const { t } = useTranslation("dashboard");
  const [dashboard, setDashboard] = useState(null);
  const [failed, setFailed] = useState("");
  const [draft, setDraft] = useState(null); // the widgets while editing
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dialog, setDialog] = useState(null); // { kind: "widget", widget | null } | { kind: "sharing" }
  const [preset, setPreset] = useState("30d");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [refreshKey, setRefreshKey] = useState(0);
  const [drag, setDrag] = useState({ id: null, over: null });
  const [spoken, setSpoken] = useState("");

  const load = useCallback(async () => {
    setFailed("");
    try {
      setDashboard(await getDashboard(accountId, id));
    } catch (err) {
      setFailed(err?.status === 404 ? "gone" : "error");
    }
  }, [accountId, id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (startEditing && dashboard?.can_edit) { options.load(); setDraft((d) => d || known(dashboard.layout)); }
  }, [startEditing, Boolean(dashboard)]);

  const editing = draft !== null;
  const widgets = draft || known(dashboard?.layout);
  const dirty = editing && JSON.stringify(draft) !== JSON.stringify(known(dashboard?.layout));
  const range = useMemo(() => dashboardRange(preset, custom), [preset, custom]);
  const numbers = useWidgetData(accountId, widgets, range, refreshKey);

  // closing the tab with unsaved changes asks first
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const presets = RANGE_PRESETS.map((p) => ({ ...p, label: t(`range.preset.${p.key}`, { defaultValue: p.label }) }));
  const problem = (err) => toast.error(err?.message || t("custom.save_failed"));

  const edit = () => { options.load(); setConflict(false); setDraft(known(dashboard.layout)); };
  const cancel = async () => {
    if (dirty && !(await confirmAction({ title: t("custom.discard.title"), description: t("custom.discard.body"), confirmText: t("custom.discard.confirm"), tone: "danger" }))) return;
    setDraft(null);
    setConflict(false);
  };
  const save = async () => {
    setSaving(true);
    try {
      setDashboard(await updateDashboard(accountId, id, { version: dashboard.version, layout: draft }));
      setDraft(null);
      toast.success(t("custom.saved"));
    } catch (err) {
      if (err?.code === "conflict") setConflict(true);
      else problem(err);
    } finally {
      setSaving(false);
    }
  };
  const loadNewest = async () => { await load(); setDraft(null); setConflict(false); };

  const change = (wid, patch) => setDraft((list) => list.map((w) => (w.id === wid ? { ...w, ...patch } : w)));
  const move = (w, to) => {
    setDraft((list) => moveWidget(list, w.id, to));
    setSpoken(t("custom.edit.moved", { title: widgetTitle(w), place: to + 1, total: draft.length }));
  };
  const saveWidget = (w) => {
    setDraft((list) => (list.some((x) => x.id === w.id) ? list.map((x) => (x.id === w.id ? w : x)) : [...list, w]));
    setDialog(null);
  };
  const drop = (targetId) => {
    const at = draft.findIndex((w) => w.id === targetId);
    if (drag.id && at >= 0) setDraft(moveWidget(draft, drag.id, at));
    setDrag({ id: null, over: null });
  };

  const saveSharing = async ({ name, visibility, shared_with }) => {
    const d = await updateDashboard(accountId, id, { version: dashboard.version, name, visibility, shared_with }).catch(async (err) => {
      if (err?.code === "conflict") await load();
      throw err;
    });
    setDashboard(d);
    setDialog(null);
    toast.success(t("custom.saved"));
    onChanged();
  };
  const duplicate = async () => {
    try {
      const d = await duplicateDashboard(accountId, id, t("custom.copy_name", { name: dashboard.name }).slice(0, 80));
      toast.success(t("custom.copied"));
      onChanged();
      onOpen(d.id);
    } catch (err) { problem(err); }
  };
  const makeDefault = async (on) => {
    try {
      await setDefaultDashboard(accountId, on ? id : null);
      setDashboard((d) => ({ ...d, is_default: on }));
      toast.success(on ? t("custom.default_set") : t("custom.default_cleared"));
      onChanged();
    } catch (err) { problem(err); }
  };
  const remove = async () => {
    if (!(await confirmAction({ title: t("custom.delete.title", { name: dashboard.name }), description: t("custom.delete.body"), confirmText: t("custom.delete.confirm"), tone: "danger" }))) return;
    try {
      await deleteDashboard(accountId, id);
      toast.success(t("custom.deleted"));
      onOpen(null);
      onChanged();
    } catch (err) { problem(err); }
  };

  if (failed) {
    return (
      <Page width="full">
        <PageHeader title={t("header.title")} actions={picker()} />
        <EmptyState
          icon={LayoutDashboard}
          title={failed === "gone" ? t("custom.gone.title") : t("custom.load_failed")}
          body={failed === "gone" ? t("custom.gone.body") : ""}
          action={failed === "gone"
            ? <Button variant="outline" size="sm" onClick={() => onOpen(null)}>{t("custom.gone.action")}</Button>
            : <Button variant="outline" size="sm" onClick={load}>{t("common:actions.try_again")}</Button>}
        />
      </Page>
    );
  }
  const dates = (
      <div className="flex flex-wrap items-center gap-2">
        <Segmented aria-label={t("range.dateRange")} items={presets} value={preset} onChange={setPreset} />
        {preset === "custom" && (
          <>
            <input type="date" aria-label={t("range.from")} value={custom.from} max={custom.to || undefined} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className={dateClass} />
            <input type="date" aria-label={t("range.to")} value={custom.to} min={custom.from || undefined} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className={dateClass} />
          </>
        )}
        <Button size="sm" variant="ghost" onClick={() => setRefreshKey((n) => n + 1)}><RefreshCw aria-hidden="true" />{t("common:actions.refresh")}</Button>
      </div>
  );
  if (!dashboard) {
    return (
      <Page width="full">
        <PageHeader title={t("header.title")} description={<SkeletonInline className="w-56" label={t("common:status.loading")} />} actions={picker()}>{dates}</PageHeader>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="panel h-[320px] p-5"><SkeletonChart className="h-full" /></div>)}</div>
      </Page>
    );
  }

  const addButton = <Button size="sm" variant="outline" disabled={draft?.length >= MAX_WIDGETS} onClick={() => setDialog({ kind: "widget", widget: null })}><Plus aria-hidden="true" />{t("custom.edit.add")}</Button>;

  return (
    <Page width="full">
      <PageHeader
        title={dashboard.name}
        description={[t(`custom.visibility.${dashboard.visibility}`), dashboard.mine ? "" : t("custom.made_by", { name: dashboard.owner_name }), dashboard.is_default ? t("custom.is_default") : ""].filter(Boolean).join(" · ")}
        actions={editing ? (
          <>
            {addButton}
            <Button size="sm" variant="outline" onClick={cancel}>{t("common:actions.cancel")}</Button>
            <Button size="sm" disabled={saving || conflict} onClick={save}>{t("common:actions.save")}</Button>
          </>
        ) : (
          <>
            {picker()}
            {dashboard.can_edit && <Button size="sm" variant="outline" onClick={edit}><Pencil aria-hidden="true" />{t("custom.edit.start")}</Button>}
            {(canCreate || dashboard.can_edit || canSetDefault) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="icon" variant="outline" className="h-8 w-8" aria-label={t("custom.more")}><MoreHorizontal aria-hidden="true" /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {dashboard.can_edit && <DropdownMenuItem onSelect={() => { options.load(); setDialog({ kind: "sharing" }); }}>{t("custom.menu.sharing")}</DropdownMenuItem>}
                  {canCreate && <DropdownMenuItem onSelect={duplicate}>{t("custom.menu.duplicate")}</DropdownMenuItem>}
                  {canSetDefault && (dashboard.is_default
                    ? <DropdownMenuItem onSelect={() => makeDefault(false)}>{t("custom.menu.clear_default")}</DropdownMenuItem>
                    : <DropdownMenuItem disabled={dashboard.visibility !== "everyone"} onSelect={() => makeDefault(true)}>{dashboard.visibility === "everyone" ? t("custom.menu.set_default") : t("custom.menu.set_default_not_yet")}</DropdownMenuItem>)}
                  {dashboard.can_edit && <><DropdownMenuSeparator /><DropdownMenuItem className="text-red-300" onSelect={remove}>{t("custom.menu.delete")}</DropdownMenuItem></>}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        )}
      >
        {dates}
      </PageHeader>

      {conflict && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-300">
          <p>{t("custom.conflict.body")}</p>
          <Button size="sm" variant="outline" onClick={loadNewest}>{t("custom.conflict.action")}</Button>
        </div>
      )}
      {!range && <p role="status" className="text-[13px] text-ink-3">{t("custom.pick_dates")}</p>}
      <p className="sr-only" aria-live="polite">{spoken}</p>

      {widgets.length === 0 ? (
        <div className="panel">
          <EmptyState icon={LayoutDashboard} title={t("custom.empty.title")} body={dashboard.can_edit ? t("custom.empty.body") : t("custom.empty.body_viewer")} action={editing ? addButton : dashboard.can_edit ? <Button size="sm" onClick={edit}>{t("custom.edit.start")}</Button> : null} />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12" data-testid="custom-dashboard">
          {widgets.map((w, i) => (
            <div
              key={w.id}
              className={cn("min-w-0", WIDTH_CLASS[w.width] || WIDTH_CLASS[6], editing && "rounded-xl border border-dashed border-line-2 p-1", drag.id === w.id && "opacity-50", drag.over === w.id && drag.id !== w.id && "ring-2 ring-primary/60")}
              onDragOver={editing && drag.id ? (e) => { e.preventDefault(); if (drag.over !== w.id) setDrag((d) => ({ ...d, over: w.id })); } : undefined}
              onDrop={editing ? (e) => { e.preventDefault(); drop(w.id); } : undefined}
            >
              {editing && (
                <WidgetTools
                  widget={w}
                  first={i === 0}
                  last={i === widgets.length - 1}
                  onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", w.id); setDrag({ id: w.id, over: null }); }}
                  onDragEnd={() => setDrag({ id: null, over: null })}
                  onMove={(step) => move(w, i + step)}
                  onResize={(patch) => change(w.id, patch)}
                  onSettings={() => setDialog({ kind: "widget", widget: w })}
                  onRemove={() => setDraft((list) => list.filter((x) => x.id !== w.id))}
                />
              )}
              <WidgetView widget={w} result={range ? numbers.resultOf(w) : undefined} currency={numbers.currency} />
            </div>
          ))}
        </div>
      )}

      {dialog?.kind === "widget" && <WidgetDialog widget={dialog.widget} pipelines={options.pipelines} team={options.team} onSave={saveWidget} onClose={() => setDialog(null)} />}
      {dialog?.kind === "sharing" && <DashboardDialog dashboard={dashboard} team={options.team.filter((u) => u.id !== dashboard.owner_id)} onSave={saveSharing} onClose={() => setDialog(null)} />}
    </Page>
  );
}

/** The editing bar above a widget: drag, move, size, settings, remove. Every button names the widget it is for. */
function WidgetTools({ widget: w, first, last, onDragStart, onDragEnd, onMove, onResize, onSettings, onRemove }) {
  const { t } = useTranslation("dashboard");
  const title = widgetTitle(w);
  const narrower = nextWidth(w.width, -1);
  const wider = nextWidth(w.width, +1);
  const icon = (label, Icon, onClick, disabled = false, className = "") => (
    <Button type="button" size="icon" variant="ghost" className={cn("h-7 w-7", className)} aria-label={label} title={label} disabled={disabled} onClick={onClick}><Icon aria-hidden="true" /></Button>
  );
  return (
    <div className="flex flex-wrap items-center gap-0.5 pb-1">
      <span draggable onDragStart={onDragStart} onDragEnd={onDragEnd} title={t("custom.edit.drag")} className="hidden h-7 w-7 cursor-grab place-items-center text-ink-4 sm:grid">
        <GripVertical aria-hidden="true" className="h-4 w-4" />
      </span>
      {icon(t("custom.edit.earlier", { title }), ArrowLeft, () => onMove(-1), first)}
      {icon(t("custom.edit.later", { title }), ArrowRight, () => onMove(1), last)}
      {icon(t("custom.edit.narrower", { title }), Minus, () => onResize({ width: narrower }), narrower === null)}
      {icon(t("custom.edit.wider", { title }), Plus, () => onResize({ width: wider }), wider === null)}
      <NativeSelect size="sm" className="w-[104px]" aria-label={t("custom.edit.height", { title })} value={w.height} onChange={(e) => onResize({ height: e.target.value })}>
        {["small", "medium", "large"].map((h) => <option key={h} value={h}>{t(`custom.height.${h}`)}</option>)}
      </NativeSelect>
      <span className="ml-auto" />
      {icon(t("custom.edit.settings", { title }), Settings2, onSettings)}
      {icon(t("custom.edit.remove", { title }), Trash2, onRemove, false, "text-red-300")}
    </div>
  );
}
