import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { ChevronLeft, ChevronRight, Download, Eye, Lock, RefreshCw, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, NativeSelect, PageHeader, PageTabs, SearchInput, Section, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { resolveTimeZone } from "@/lib/localeDefaults";
import catalog from "@/lib/auditCatalog";
import { createAuditExport, isPermissionDenied, listAuditActors, listAuditEntries, listAuditSubAccounts } from "@/lib/auditLogApi";
import {
  PAGE_SIZE, actionOptions, actorView, buildListFilters, formatAuditTime, hasActiveFilters, initialFilters, emptyFilters,
  moduleLabel, moduleOptions, withModule, zoneAbbr,
} from "@/lib/auditLogModel";
import AuditUserSelect from "./AuditUserSelect";
import AuditLogDrawer from "./AuditLogDrawer";
import AuditExportsTab from "./AuditExportsTab";
import { AVATAR_TONE, actionLook, moduleIcon } from "./auditIcons";
import { useTranslation } from "@/i18n/react";

// Labels: audit:logs.tabs.<key>.
const TAB_KEYS = ["logs", "exports"];

/**
 * Settings > Audit Logs, GoHighLevel style: who did what to which record. Shared by the sub-account settings
 * (scope "sub_account") and the agency settings (scope "agency", with a sub-account filter).
 * Data: the auditLogs callable (functions/src/wave/audit.js) - filtered and paged on the server; only admins of the
 * sub-account (or the agency owner / platform admins) get anything, everyone else sees a plain note.
 * Times are shown in `timeZone` (the account's, else the viewer's) as "Nov 21, 2026 at 8:48 PM IST".
 */
export default function AuditLogsView({ scope = "sub_account", accountId, agencyId, timeZone, title: titleProp, description: descriptionProp }) {
  const { t } = useTranslation("audit");
  const title = titleProp ?? t("logs.title");
  const description = descriptionProp ?? t("logs.description");
  const TABS = TAB_KEYS.map((key) => ({ key, label: t(`logs.tabs.${key}`) }));
  const tz = resolveTimeZone(timeZone);
  const target = useMemo(() => (scope === "agency" ? { scope: "agency", agencyId } : { scope: "sub_account", accountId }), [scope, agencyId, accountId]);
  const ready = scope === "agency" ? Boolean(agencyId) : Boolean(accountId);

  const location = useLocation();
  const [tab, setTab] = useState("logs");
  // ?audit_search=<id> (Bulk Actions > "View in Audit Log") opens the log filtered to that record.
  const [filters, setFilters] = useState(() => initialFilters(location.search, tz));
  const [docInput, setDocInput] = useState(filters.documentId);
  const [cursors, setCursors] = useState([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [data, setData] = useState({ items: [], nextCursor: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [denied, setDenied] = useState(false);
  const [actors, setActors] = useState([]);
  const [actorsLoading, setActorsLoading] = useState(false);
  const [subAccounts, setSubAccounts] = useState([]);
  const [open, setOpen] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [exportsKey, setExportsKey] = useState(0);

  // Document id box: debounced into the filters.
  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.documentId === docInput.trim() ? f : { ...f, documentId: docInput.trim() })), 400);
    return () => clearTimeout(t);
  }, [docInput]);

  const load = useCallback(async (cursor) => {
    if (!ready) { setLoading(false); return; }
    let request;
    try {
      request = buildListFilters(filters, tz);
    } catch (err) {
      setError(err.message);
      setData({ items: [], nextCursor: null });
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await listAuditEntries(target, { filters: request, cursor, pageSize: PAGE_SIZE });
      setData({ items: Array.isArray(res.items) ? res.items : [], nextCursor: res.nextCursor || null });
      setDenied(false);
    } catch (err) {
      setData({ items: [], nextCursor: null });
      if (isPermissionDenied(err)) setDenied(true);
      else setError(err?.message || t("logs.load_failed"));
    } finally {
      setLoading(false);
    }
  }, [ready, target, filters, tz, t]);

  // Filters changed: back to page 1.
  useEffect(() => {
    setCursors([null]);
    setPageIndex(0);
    load(null);
  }, [load]);

  const loadChoices = useCallback(async () => {
    if (!ready) return;
    setActorsLoading(true);
    try {
      const res = await listAuditActors(target);
      setActors(Array.isArray(res.actors) ? res.actors : []);
    } catch {
      setActors([]);
    } finally {
      setActorsLoading(false);
    }
    if (scope === "agency") {
      listAuditSubAccounts(target).then((res) => setSubAccounts(Array.isArray(res.subAccounts) ? res.subAccounts : [])).catch(() => setSubAccounts([]));
    }
  }, [ready, target, scope]);

  useEffect(() => { loadChoices(); }, [loadChoices]);

  const goNext = () => {
    if (!data.nextCursor) return;
    setCursors((c) => [...c.slice(0, pageIndex + 1), data.nextCursor]);
    setPageIndex(pageIndex + 1);
    load(data.nextCursor);
  };
  const goPrev = () => {
    if (pageIndex === 0) return;
    const i = pageIndex - 1;
    setPageIndex(i);
    load(cursors[i]);
  };
  const refresh = () => {
    if (tab === "exports") setExportsKey((k) => k + 1);
    else load(cursors[pageIndex]);
  };

  const startExport = async () => {
    let request;
    try {
      request = buildListFilters(filters, tz);
    } catch (err) {
      toast.error(err.message);
      return;
    }
    setExporting(true);
    try {
      await createAuditExport(target, { filters: request, timeZone: tz });
      toast.success(t("logs.toast.export_started"));
      setTab("exports");
      setExportsKey((k) => k + 1);
    } catch (err) {
      toast.error(isPermissionDenied(err) ? t("logs.toast.export_admins_only") : err?.message || t("logs.toast.export_failed"));
    } finally {
      setExporting(false);
    }
  };

  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));
  const clearAll = () => { setDocInput(""); setFilters(emptyFilters(tz)); };
  const modules = moduleOptions(catalog);
  const actions = actionOptions(catalog, filters.module);
  const active = hasActiveFilters(filters, tz);

  return (
    <>
      <PageHeader
        title={title}
        description={description}
        actions={!denied && (
          <>
            <Button variant="outline" size="sm" onClick={startExport} disabled={exporting || !ready}>
              <Download aria-hidden="true" /> {exporting ? t("logs.actions.exporting") : t("logs.actions.export")}
            </Button>
            <Button size="sm" onClick={refresh} disabled={!ready}>
              <RefreshCw aria-hidden="true" className={loading && tab === "logs" ? "animate-spin" : undefined} /> {t("common:actions.refresh")}
            </Button>
          </>
        )}
      >
        {!denied && <PageTabs items={TABS} value={tab} onChange={setTab} />}
      </PageHeader>

      {denied ? (
        <Section>
          <EmptyState icon={Lock} title={t("logs.denied.title")} body={t("logs.denied.body")} />
        </Section>
      ) : tab === "exports" ? (
        <AuditExportsTab target={target} timeZone={tz} refreshKey={exportsKey} />
      ) : (
        <Section flush>
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
            <SearchInput size="sm" value={docInput} onChange={setDocInput} placeholder={t("logs.filters.search_document")} className="w-full sm:w-56" />
            <AuditUserSelect options={actors} value={filters.actors} onChange={(v) => set({ actors: v })} loading={actorsLoading} className="w-full sm:w-52" />
            <NativeSelect size="sm" aria-label={t("logs.filters.module")} className="w-full sm:w-48" value={filters.module} onChange={(e) => setFilters((f) => withModule(f, e.target.value, catalog))}>
              {modules.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </NativeSelect>
            <NativeSelect size="sm" aria-label={t("logs.filters.action")} className="w-full sm:w-52" value={filters.action} onChange={(e) => set({ action: e.target.value })}>
              {actions.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
            </NativeSelect>
            {scope === "agency" && (
              <NativeSelect size="sm" aria-label={t("logs.filters.sub_account")} className="w-full sm:w-48" value={filters.subAccountId} onChange={(e) => set({ subAccountId: e.target.value })}>
                <option value="">{t("logs.filters.all_sub_accounts")}</option>
                {subAccounts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </NativeSelect>
            )}
            <div className="flex items-center gap-1">
              <input type="date" aria-label={t("logs.filters.from")} value={filters.from} max={filters.to || undefined} onChange={(e) => set({ from: e.target.value })} className={cn(fieldClass, "h-8 w-[150px] tabular-nums")} />
              <input type="date" aria-label={t("logs.filters.to")} value={filters.to} min={filters.from || undefined} onChange={(e) => set({ to: e.target.value })} className={cn(fieldClass, "h-8 w-[150px] tabular-nums")} />
            </div>
            {active && <Button variant="ghost" size="sm" onClick={clearAll}>{t("logs.filters.clear")}</Button>}
            <span className="ml-auto text-[11.5px] text-ink-4">{t("logs.filters.times_in", { zone: zoneAbbr(tz) })}</span>
          </div>

          {error ? (
            <EmptyState compact icon={ScrollText} title={t("logs.error_title")} body={error} action={<Button size="sm" variant="outline" onClick={() => load(cursors[pageIndex])}>{t("logs.actions.try_again")}</Button>} />
          ) : loading ? (
            <div>
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="flex h-14 items-center gap-4 border-b border-line px-5 last:border-0">
                  <div className="h-3 w-48 animate-pulse rounded bg-surface-3" />
                  <div className="h-3 w-24 animate-pulse rounded bg-surface-3" />
                  <div className="ml-auto h-3 w-28 animate-pulse rounded bg-surface-3" />
                </div>
              ))}
              <span className="sr-only">{t("logs.loading")}</span>
            </div>
          ) : data.items.length === 0 ? (
            <EmptyState
              compact
              icon={ScrollText}
              title={active ? t("logs.empty.filtered_title") : t("logs.empty.none_title")}
              body={active ? t("logs.empty.filtered_body") : t("logs.empty.none_body")}
              action={active ? <Button size="sm" variant="outline" onClick={clearAll}>{t("logs.filters.clear")}</Button> : null}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left" aria-label={t("logs.table.label")}>
                <thead>
                  <tr className="border-b border-line text-[12.5px] text-ink-2">
                    <th scope="col" className="px-5 py-2.5 font-semibold">{t("logs.table.name")}</th>
                    <th scope="col" className="px-3 py-2.5 font-semibold">{t("logs.table.module")}</th>
                    <th scope="col" className="px-3 py-2.5 font-semibold">{t("logs.table.action")}</th>
                    <th scope="col" className="px-3 py-2.5 font-semibold">{t("logs.table.done_by")}</th>
                    <th scope="col" className="px-3 py-2.5 font-semibold">{t("logs.table.date_time")}</th>
                    <th scope="col" className="w-12 px-3 py-2.5"><span className="sr-only">{t("logs.table.details")}</span></th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((e) => <EntryRow key={e.id} entry={e} timeZone={tz} onOpen={() => setOpen(e)} />)}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[12.5px] text-ink-3">
            <span className="tabular-nums">{data.items.length ? t("logs.page_entries", { page: pageIndex + 1, count: data.items.length }) : t("logs.page", { page: pageIndex + 1 })}</span>
            <div className="flex items-center gap-1">
              <Button variant="outline" size="icon" className="h-8 w-8" aria-label={t("common:pagination.previous_page_short")} disabled={loading || pageIndex === 0} onClick={goPrev}>
                <ChevronLeft aria-hidden="true" />
              </Button>
              <Button variant="outline" size="icon" className="h-8 w-8" aria-label={t("common:pagination.next_page_short")} disabled={loading || !data.nextCursor} onClick={goNext}>
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
          </div>
        </Section>
      )}

      <AuditLogDrawer entry={open} timeZone={tz} onClose={() => setOpen(null)} />
    </>
  );
}

function EntryRow({ entry, timeZone, onOpen }) {
  const { t } = useTranslation("audit");
  const ModuleIcon = moduleIcon(entry.module);
  const look = actionLook(entry.action_kind);
  const ActionIcon = look.icon;
  const who = actorView(entry.actor);
  const when = formatAuditTime(entry.created_at, timeZone);
  return (
    <tr className="border-b border-line last:border-0 hover:bg-surface-2">
      <td className="max-w-[280px] px-5 py-2.5 align-middle">
        <p className="truncate text-[13.5px] text-ink">{entry.document_name || entry.summary || entry.action_label}</p>
        {entry.document_id && <p className="truncate font-mono text-[11.5px] text-ink-3">{entry.document_id}</p>}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 align-middle text-[13px] text-ink-2">
        <span className="inline-flex items-center gap-2"><ModuleIcon aria-hidden="true" className="h-4 w-4 text-ink-3" />{moduleLabel(catalog, entry.module)}</span>
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 align-middle">
        <span className={cn("inline-flex items-center gap-2 text-[13px] font-medium", look.className)}><ActionIcon aria-hidden="true" className="h-4 w-4" />{entry.action_label}</span>
      </td>
      <td className="max-w-[240px] px-3 py-2.5 align-middle">
        <span className="flex items-center gap-2.5">
          <span aria-hidden="true" className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-full text-[11px] font-semibold", AVATAR_TONE[who.kind] || AVATAR_TONE.system)}>{who.initials}</span>
          <span className="min-w-0">
            <span className="block truncate text-[13px] text-ink">{who.name}</span>
            <span className="block truncate text-[11.5px] text-ink-3">{who.subtitle}</span>
          </span>
        </span>
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 align-middle">
        <span className="block text-[13px] tabular-nums text-ink">{when.date}</span>
        <span className="block text-[11.5px] tabular-nums text-ink-3">{when.time}</span>
      </td>
      <td className="px-3 py-2.5 text-right align-middle">
        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("logs.view_details", { action: entry.action_label, name: entry.document_name || "" }).trim()} onClick={onOpen}>
          <Eye aria-hidden="true" />
        </Button>
      </td>
    </tr>
  );
}
