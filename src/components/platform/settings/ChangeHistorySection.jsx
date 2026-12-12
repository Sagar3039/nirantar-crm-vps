import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, History, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, NativeSelect, Section } from "@/components/app/kit";
import { SkeletonList } from "@/components/ui/skeleton";
import AuditLogDrawer from "@/components/audit/AuditLogDrawer";
import { useAuth } from "@/lib/AuthContext";
import { resolveTimeZone } from "@/lib/localeDefaults";
import { isPermissionDenied, listAuditEntries } from "@/lib/auditLogApi";
import { actorView, formatAuditTime } from "@/lib/auditLogModel";
import { historyFilter, historyFiltersList, historyLine } from "@/lib/platformSettingsModel";
import { LoadError } from "./parts";
import { useTranslation } from "@/i18n/react";

const TARGET = { scope: "agency", agencyId: "platform" };
const PAGE = 20;

/**
 * Change History: who changed which platform setting, and when. The platform's audit log (AuditLog with agency_id
 * "platform", the auditLogs callable; platform admins only). Settings documents are logged by triggers
 * (agencyAuditPlatform: SystemSettings, platformSecretAudit: the Meta / WhatsApp / Lead Ads apps) with the changed
 * fields; secrets show as "[hidden]", never their value.
 */
export default function ChangeHistorySection({ compact = false, onOpenAll }) {
  const { t } = useTranslation("platform");
  const { t: tm } = useTranslation("settings"); // model texts: settings:platformModel.*
  const { user } = useAuth();
  const tz = resolveTimeZone(user?.timezone);
  const [filter, setFilter] = useState("settings");
  const [cursors, setCursors] = useState([null]);
  const [page, setPage] = useState(0);
  const [data, setData] = useState({ items: [], nextCursor: null });
  const [state, setState] = useState({ loading: true, error: "" });
  const [open, setOpen] = useState(null);

  const load = useCallback(async (cursor) => {
    setState({ loading: true, error: "" });
    try {
      const res = await listAuditEntries(TARGET, { filters: historyFilter(filter), cursor, pageSize: compact ? 5 : PAGE });
      setData({ items: Array.isArray(res.items) ? res.items : [], nextCursor: res.nextCursor || null });
      setState({ loading: false, error: "" });
    } catch (err) {
      setState({ loading: false, error: isPermissionDenied(err) ? t("settings.history.admins_only") : err?.message || t("settings.history.load_failed") });
    }
  }, [filter, compact, t]);

  useEffect(() => { setCursors([null]); setPage(0); load(null); }, [load]);

  const next = () => { if (!data.nextCursor) return; setCursors((c) => [...c.slice(0, page + 1), data.nextCursor]); setPage(page + 1); load(data.nextCursor); };
  const prev = () => { if (page === 0) return; setPage(page - 1); load(cursors[page - 1]); };

  const list = state.loading ? <SkeletonList rows={compact ? 3 : 6} label={t("settings.history.loading")} />
    : state.error ? <LoadError message={state.error} onRetry={() => load(cursors[page])} />
      : !data.items.length ? (
        <EmptyState compact icon={History} title={t("settings.history.empty_title")} body={compact ? t("settings.history.empty_compact") : t("settings.history.empty_body")} />
      ) : (
        <ul className="divide-y divide-line">
          {data.items.map((e) => {
            const who = actorView(e.actor);
            const when = formatAuditTime(e.created_at, tz);
            const line = historyLine(e, tm);
            return (
              <li key={e.id}>
                <button type="button" onClick={() => setOpen(e)} className="flex w-full items-start gap-3 px-5 py-3 text-left transition-colors hover:bg-surface-2 focus-visible:bg-surface-2">
                  <span aria-hidden="true" className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full border border-line bg-surface-3 text-[11px] font-semibold text-ink-2">{who.initials}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] text-ink"><span className="font-medium">{who.name}</span> <span className="text-ink-2">{line.what}</span></span>
                    {line.fields && <span className="mt-0.5 block truncate text-[12px] text-ink-3">{line.fields}</span>}
                  </span>
                  <time dateTime={e.created_at} className="shrink-0 whitespace-nowrap text-[12px] tabular-nums text-ink-3" title={when.full}>{when.date}</time>
                </button>
              </li>
            );
          })}
        </ul>
      );

  if (compact) {
    return (
      <div className="panel">
        <div className="flex items-center justify-between gap-3 px-5 pb-2 pt-4">
          <h3 className="text-[14px] font-semibold text-ink">{t("settings.history.recent")}</h3>
          {onOpenAll && <Button type="button" variant="ghost" size="sm" onClick={onOpenAll}>{t("settings.history.view_all")}</Button>}
        </div>
        {list}
        <AuditLogDrawer entry={open} timeZone={tz} onClose={() => setOpen(null)} />
      </div>
    );
  }

  return (
    <Section
      title={t("settings.history.title")}
      description={t("settings.history.description")}
      actions={<Button type="button" variant="outline" size="sm" onClick={() => load(cursors[page])} disabled={state.loading}><RefreshCw aria-hidden="true" className={state.loading ? "animate-spin motion-reduce:animate-none" : undefined} /> {t("common:actions.refresh")}</Button>}
      flush
    >
      <div className="flex flex-wrap items-center gap-2 border-y border-line px-5 py-3">
        <label htmlFor="ps-history-filter" className="text-[12.5px] text-ink-3">{t("settings.history.show")}</label>
        <NativeSelect id="ps-history-filter" size="sm" className="w-full sm:w-64" value={filter} onChange={(e) => setFilter(e.target.value)}>
          {historyFiltersList(tm).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
        </NativeSelect>
        <span className="ml-auto text-[11.5px] text-ink-4">{t("settings.history.your_time_zone")}</span>
      </div>
      {list}
      {(page > 0 || data.nextCursor) && (
        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-2.5 text-[12.5px] text-ink-3">
          <span className="tabular-nums">{t("settings.history.page", { page: page + 1 })}</span>
          <Button variant="outline" size="icon" className="h-8 w-8" aria-label={t("common:pagination.previous_page_short")} disabled={page === 0 || state.loading} onClick={prev}><ChevronLeft aria-hidden="true" /></Button>
          <Button variant="outline" size="icon" className="h-8 w-8" aria-label={t("common:pagination.next_page_short")} disabled={!data.nextCursor || state.loading} onClick={next}><ChevronRight aria-hidden="true" /></Button>
        </div>
      )}
      <AuditLogDrawer entry={open} timeZone={tz} onClose={() => setOpen(null)} />
    </Section>
  );
}
