import { useCallback, useEffect, useMemo, useState } from "react";
import { Inbox } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";
import { EmptyState, NativeSelect, SearchInput, Section, StatusPill, Toolbar } from "@/components/app/kit";
import { SkeletonTable } from "@/components/ui/skeleton";
import { LoadError } from "./parts";
import { CHANNEL_LABELS, CHANNEL_ORDER, STATUS_LABELS, STATUS_TONES } from "@/lib/platformEventsModel";
import { deliveryLog } from "@/lib/platformEventsApi";

const fmt = (iso) => (iso ? formatDateTime(iso, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const SOURCES = ["rule", "broadcast", "test"]; // saved source ids; labels are deliveryLog.sources.*

/**
 * Platform Settings > Delivery Log: every message the platform sent on its own (System workflows, broadcasts, tests),
 * one row per person and channel: queued, sent, failed (with the reason), skipped (preferences / unsubscribed) or read.
 */
export default function DeliveryLogSection({ api = null }) {
  const { t } = useTranslation("platform");
  // The model's English labels (src/lib/platformEventsModel.js) are the fallback; shown by id in the person's language.
  const statusLabel = (id) => t(`deliveryLog.statuses.${id}`, { defaultValue: STATUS_LABELS[id] || id });
  const channelLabel = (id) => t(`deliveryLog.channels.${id}`, { defaultValue: CHANNEL_LABELS[id] || id });
  const io = useMemo(() => api || { deliveryLog }, [api]);
  const [filters, setFilters] = useState({ status: "", channel: "", source: "", q: "" });
  const [rows, setRows] = useState(null);
  const [cursor, setCursor] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (more = null) => {
    setLoading(true);
    setError("");
    try {
      const r = await io.deliveryLog({ ...filters, cursor: more || undefined, limit: 50 });
      setRows((cur) => (more ? [...(cur || []), ...r.messages] : r.messages));
      setCursor(r.nextCursor || null);
    } catch (err) {
      setError(err?.message || t("deliveryLog.load_failed"));
    } finally {
      setLoading(false);
    }
  }, [io, filters, t]);
  useEffect(() => {
    const timer = setTimeout(() => load(), filters.q ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, filters.q]);

  const set = (k) => (e) => setFilters((f) => ({ ...f, [k]: e.target.value }));

  return (
    <Section title={t("deliveryLog.title")} description={t("deliveryLog.description")} flush>
      <Toolbar className="px-5 pb-3">
        <SearchInput value={filters.q} onChange={(v) => setFilters((f) => ({ ...f, q: v }))} placeholder={t("deliveryLog.search_placeholder")} aria-label={t("deliveryLog.search_label")} className="w-64" />
        <NativeSelect aria-label={t("deliveryLog.filters.status")} size="sm" value={filters.status} onChange={set("status")} className="w-36">
          <option value="">{t("deliveryLog.filters.any_status")}</option>
          {Object.keys(STATUS_LABELS).map((id) => <option key={id} value={id}>{statusLabel(id)}</option>)}
        </NativeSelect>
        <NativeSelect aria-label={t("deliveryLog.filters.channel")} size="sm" value={filters.channel} onChange={set("channel")} className="w-48">
          <option value="">{t("deliveryLog.filters.any_channel")}</option>
          {CHANNEL_ORDER.map((c) => <option key={c} value={c}>{channelLabel(c)}</option>)}
        </NativeSelect>
        <NativeSelect aria-label={t("deliveryLog.filters.source")} size="sm" value={filters.source} onChange={set("source")} className="w-44">
          <option value="">{t("deliveryLog.filters.any_source")}</option>
          {SOURCES.map((id) => <option key={id} value={id}>{t(`deliveryLog.sources.${id}`)}</option>)}
        </NativeSelect>
      </Toolbar>
      {error ? <LoadError message={error} onRetry={() => load()} /> : !rows ? <SkeletonTable rows={6} cols={6} className="border-t border-line" label={t("common:status.loading")} /> : rows.length === 0 ? (
        <EmptyState icon={Inbox} title={t("deliveryLog.empty.title")} body={t("deliveryLog.empty.body")} compact />
      ) : (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full text-[12.5px]" aria-label={t("deliveryLog.table_label")}>
            <thead>
              <tr className="text-left text-ink-3">
                <th className="px-5 py-2 font-medium">{t("deliveryLog.cols.when")}</th><th className="px-2 py-2 font-medium">{t("deliveryLog.cols.to")}</th><th className="px-2 py-2 font-medium">{t("deliveryLog.cols.channel")}</th>
                <th className="px-2 py-2 font-medium">{t("deliveryLog.cols.message")}</th><th className="px-2 py-2 font-medium">{t("deliveryLog.cols.from")}</th><th className="px-5 py-2 font-medium">{t("deliveryLog.cols.status")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id} className="border-t border-line align-top text-ink-2">
                  <td className="whitespace-nowrap px-5 py-2">{fmt(m.sent_at || m.send_at || m.created_at)}</td>
                  <td className="px-2 py-2"><span className="text-ink">{m.user_name || m.email || m.user_id}</span>{m.user_name && m.email ? <span className="block text-ink-3">{m.email}</span> : null}</td>
                  <td className="whitespace-nowrap px-2 py-2">{channelLabel(m.channel)}</td>
                  <td className="max-w-[320px] px-2 py-2"><span className="line-clamp-2">{m.title}</span></td>
                  <td className="px-2 py-2">{m.rule_name || m.broadcast_title || (m.source ? t(`deliveryLog.sources.${m.source}`, { defaultValue: m.source }) : "")}</td>
                  <td className="px-5 py-2">
                    <StatusPill tone={STATUS_TONES[m.status] || "neutral"}>{statusLabel(m.status)}</StatusPill>
                    {m.error && (m.status === "failed" || m.status === "skipped") ? <span className="mt-1 block max-w-[260px] text-[11.5px] text-ink-3">{m.error}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {cursor && (
            <div className="border-t border-line px-5 py-3">
              <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => load(cursor)}>{t("deliveryLog.load_more")}</Button>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
