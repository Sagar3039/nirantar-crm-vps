import { useEffect, useMemo, useState } from "react";
import { Timer } from "lucide-react";
import { StatCard, Section, EmptyState, Segmented } from "@/components/app/kit";
import { SkeletonInline, SkeletonTable } from "@/components/ui/skeleton";
import { getResponseStats } from "@/lib/inboxApi";
import { slaDuration } from "@/lib/inboxSla";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

/**
 * Conversations analytics: response times and SLA, like GoHighLevel's (first response, average response, overdue, per
 * user and per channel, in a date range). Counted by the VPS (server/src/conversations/inbox.js responseStats); left
 * out when the sub-account is not on the VPS.
 */
const DAY = 86_400_000;
const PRESETS = [7, 30, 90];
const dayStart = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export default function ResponseTimeSection({ accountId, members = [] }) {
  const { t } = useTranslation("conversations");
  const [preset, setPreset] = useState("30");
  const [from, setFrom] = useState(() => ymd(new Date(Date.now() - 29 * DAY)));
  const [to, setTo] = useState(() => ymd(new Date()));
  const [data, setData] = useState(null); // null loading | false unavailable | stats
  const [error, setError] = useState("");

  const range = useMemo(() => {
    if (preset !== "custom") {
      const end = new Date();
      return { from: dayStart(Date.now() - (Number(preset) - 1) * DAY).toISOString(), to: end.toISOString() };
    }
    const f = new Date(`${from}T00:00:00`);
    const e = new Date(`${to}T00:00:00`);
    return { from: f.toISOString(), to: new Date(e.getTime() + DAY).toISOString() };
  }, [preset, from, to]);

  useEffect(() => {
    let live = true;
    setError("");
    getResponseStats(accountId, range)
      .then((r) => live && setData(r && r.totals ? r : false))
      .catch((err) => {
        if (!live) return;
        if (err?.status === 400) { setError(err.message); return; }
        setData(false);
      });
    return () => { live = false; };
  }, [accountId, range]);

  if (data === false) return null;
  const time = (ms) => (ms == null ? "—" : slaDuration(ms));
  const who = (uid) => {
    if (!uid) return t("tools.response.automated_or_unknown");
    const m = members.find((p) => (p.uid || p.id) === uid);
    return m?.name || m?.display_name || m?.email || t("tools.response.team_member");
  };
  const totals = data?.totals;
  const pending = error ? "—" : <SkeletonInline className="w-16" />;

  return (
    <Section
      title={t("tools.response.title")}
      description={t("tools.response.description")}
      actions={(
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            aria-label={t("tools.response.range")}
            value={preset}
            onChange={setPreset}
            items={[...PRESETS.map((n) => ({ key: String(n), label: t("tools.response.last_days", { count: n }) })), { key: "custom", label: t("tools.response.custom") }]}
          />
          {preset === "custom" && (
            <span className="flex items-center gap-1.5 text-[12px] text-ink-3">
              <input type="date" aria-label={t("tools.response.from")} value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="h-8 rounded-md border border-line-2 bg-surface-2 px-2 text-[12px] text-ink" />
              –
              <input type="date" aria-label={t("tools.response.to")} value={to} min={from} onChange={(e) => setTo(e.target.value)} className="h-8 rounded-md border border-line-2 bg-surface-2 px-2 text-[12px] text-ink" />
            </span>
          )}
        </div>
      )}
    >
      <div className="space-y-4" data-response-stats="">
        {error && <p role="alert" className="text-[12.5px] text-red-300">{error}</p>}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label={t("tools.response.first_response")} value={data ? time(totals.first_response_ms) : pending} hint={t("tools.response.first_response_hint")} />
          <StatCard label={t("tools.response.avg_response")} value={data ? time(totals.avg_response_ms) : pending} />
          <StatCard label={t("tools.response.overdue")} value={data ? formatNumber(totals.overdue) : pending} hint={t("tools.response.overdue_hint")} />
          <StatCard label={t("tools.response.unanswered")} value={data ? formatNumber(totals.unanswered) : pending} />
        </div>
        {data?.sla_enabled && (
          <p className="text-[12.5px] text-ink-3" data-open-sla="">
            {t("tools.response.open_sla", { overdue: formatNumber(data.open_sla.overdue), due_soon: formatNumber(data.open_sla.due_soon), on_track: formatNumber(data.open_sla.on_track) })}
          </p>
        )}
        {!data && !error && (
          <div className="grid gap-4 lg:grid-cols-2">
            {["by_user", "by_channel"].map((k) => <SkeletonTable key={k} rows={4} cols={4} className="rounded-lg border border-line" />)}
          </div>
        )}
        {data && totals.waits === 0 ? (
          <EmptyState compact icon={Timer} title={t("tools.response.empty_title")} body={t("tools.response.empty_body")} />
        ) : data && (
          <div className="grid gap-4 lg:grid-cols-2">
            <StatsTable
              caption={t("tools.response.by_user")}
              head={t("tools.response.user")}
              rows={data.by_user.map((r) => ({ key: r.uid || "-", name: who(r.uid), ...r }))}
              time={time}
            />
            <StatsTable
              caption={t("tools.response.by_channel")}
              head={t("tools.response.channel")}
              rows={data.by_channel.map((r) => ({ key: r.channel, name: t(`inbox.channels.${r.channel}`, { defaultValue: r.channel }), ...r }))}
              time={time}
            />
          </div>
        )}
      </div>
    </Section>
  );
}

function StatsTable({ caption, head, rows, time }) {
  const { t } = useTranslation("conversations");
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className="w-full text-[12.5px]">
        <caption className="border-b border-line px-3 py-2 text-left text-[12.5px] font-medium text-ink-2">{caption}</caption>
        <thead>
          <tr className="text-ink-4">
            <th scope="col" className="px-3 py-1.5 text-left font-medium">{head}</th>
            <th scope="col" className="px-3 py-1.5 text-right font-medium">{t("tools.response.replies")}</th>
            <th scope="col" className="px-3 py-1.5 text-right font-medium">{t("tools.response.first_response")}</th>
            <th scope="col" className="px-3 py-1.5 text-right font-medium">{t("tools.response.avg_response")}</th>
            <th scope="col" className="px-3 py-1.5 text-right font-medium">{t("tools.response.overdue")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row" className="truncate px-3 py-1.5 text-left font-normal text-ink">{r.name}</th>
              <td className="px-3 py-1.5 text-right tabular-nums text-ink-2">{formatNumber(r.answered)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-ink-2">{time(r.first_response_ms)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-ink-2">{time(r.avg_response_ms)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-ink-2">{formatNumber(r.overdue)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
