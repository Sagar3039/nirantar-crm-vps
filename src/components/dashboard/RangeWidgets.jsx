/**
 * The dashboard widgets that follow a date range (GHL dashboard), for a sub-account on the VPS: one
 * GET /v1/accounts/:a/dashboard?from&to&tz (server/src/admin/reports.js rangeNumbers), counted by PostgreSQL:
 *   opportunities created / won / lost and the conversion rate, the open pipeline funnel per stage, lead sources,
 *   tasks (overdue / due today / upcoming) and appointments (by status + the next five).
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarClock, ListTodo, Target, TrendingUp, Trophy, XCircle } from "lucide-react";
import { Section, Segmented, StatCard, StatGrid, NativeSelect } from "@/components/app/kit";
import { Skeleton, SkeletonGroup, SkeletonInline } from "@/components/ui/skeleton";
import { pgRequest } from "@/lib/contactsApi";
import { dashboardRange, RANGE_PRESETS } from "./rangeModel";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatNumber, formatDateTime } from "@/i18n/format";

const STATUS_KEYS = new Set(["scheduled", "confirmed", "rescheduled", "showed", "completed", "no_show", "invalid", "cancelled"]);
const statusLabel = (k) => (STATUS_KEYS.has(k) ? tr(`dashboard:range.status.${k}`) : k);

export async function loadDashboardRange(accountId, { from, to, tz, pipelineId = null }) {
  const r = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/dashboard`, { query: { from, to, tz, ...(pipelineId ? { pipeline_id: pipelineId } : {}) } });
  return r.range || null;
}

/** Names with a bar under each: the funnel and the sources while they load. */
const BarsLoading = () => (
  <SkeletonGroup className="flex flex-col gap-2.5">
    {["w-24", "w-32", "w-20", "w-28", "w-16"].map((w) => (
      <div key={w} className="space-y-1.5">
        <div className="flex justify-between gap-2"><Skeleton className={`h-2.5 ${w}`} /><Skeleton className="h-2.5 w-12" /></div>
        <Skeleton className="h-1.5 w-full rounded-full opacity-60" />
      </div>
    ))}
  </SkeletonGroup>
);

export default function RangeWidgets({ accountId, money = (v) => String(v) }) {
  const { t } = useTranslation("dashboard");
  const presets = RANGE_PRESETS.map((p) => ({ ...p, label: t(`range.preset.${p.key}`, { defaultValue: p.label }) }));
  const [preset, setPreset] = useState("30d");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [pipelineId, setPipelineId] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const range = useMemo(() => dashboardRange(preset, custom), [preset, custom]);

  useEffect(() => {
    if (!accountId || !range) return undefined;
    let alive = true;
    setError("");
    loadDashboardRange(accountId, { ...range, pipelineId })
      .then((r) => { if (alive) setData(r); })
      .catch((err) => { if (alive) setError(err?.message || tr("dashboard:range.loadFailed")); });
    return () => { alive = false; };
  }, [accountId, range?.from, range?.to, pipelineId]);

  const waiting = !data && !error && Boolean(range); // nothing to show yet
  const blank = waiting ? <SkeletonInline className="w-20" /> : "–";
  const hint = waiting ? <SkeletonInline className="w-24 opacity-60" /> : "";
  const opp = data?.opportunities;
  const stages = (data?.funnel?.stages || []).filter((s) => s.show_in_funnel);
  const maxStage = Math.max(1, ...stages.map((s) => s.count));
  const maxSource = Math.max(1, ...(data?.leadSources || []).map((s) => s.contacts));
  const tasks = data?.tasks;
  const appts = data?.appointments;

  return (
    <div className="space-y-3" data-testid="range-widgets">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[14px] font-semibold text-ink">{t("range.title")}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented aria-label={t("range.dateRange")} items={presets} value={preset} onChange={setPreset} />
          {preset === "custom" && (
            <>
              <input type="date" aria-label={t("range.from")} value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className="h-8 rounded-lg border border-line-2 bg-surface-1 px-2 text-[13px]" />
              <input type="date" aria-label={t("range.to")} value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className="h-8 rounded-lg border border-line-2 bg-surface-1 px-2 text-[13px]" />
            </>
          )}
        </div>
      </div>
      {error && <p role="alert" className="text-[12.5px] text-red-300">{error}</p>}

      <StatGrid>
        <StatCard label={t("range.newOpps")} icon={TrendingUp} value={opp ? formatNumber(opp.created.count) : blank} hint={opp ? t("range.totalValue", { value: money(opp.created.value) }) : hint} to={`/account/${accountId}/opportunities`} />
        <StatCard label={t("range.won")} icon={Trophy} value={opp ? money(opp.won.value) : blank} hint={opp ? t("range.wonN", { count: opp.won.count, n: formatNumber(opp.won.count) }) : hint} />
        <StatCard label={t("range.lost")} icon={XCircle} value={opp ? money(opp.lost.value) : blank} hint={opp ? t("range.lostN", { count: opp.lost.count, n: formatNumber(opp.lost.count) }) : hint} />
        <StatCard label={t("range.conversion")} icon={Target} value={opp ? (opp.conversion === null ? "–" : t("range.percent", { n: formatNumber(opp.conversion) })) : blank} hint={t("range.conversionHint")} />
      </StatGrid>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Section
          title={t("range.funnel")}
          description={data?.funnel ? `${t("range.funnelBody")} · ${data.funnel.pipeline.name}` : t("range.funnelBody")}
          actions={data?.funnel?.pipelines?.length > 1 ? (
            <NativeSelect aria-label={t("range.funnelPipeline")} value={data.funnel.pipeline.id} onChange={(e) => setPipelineId(e.target.value)}>
              {data.funnel.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </NativeSelect>
          ) : null}
        >
          {stages.length ? (
            <ul className="space-y-1.5" aria-label={t("range.funnelStages")}>
              {stages.map((s) => (
                <li key={s.id} className="text-[12.5px]">
                  <div className="flex justify-between gap-2 text-ink-2"><span>{s.name}</span><span className="tabular-nums">{s.count} · {money(s.value)}</span></div>
                  <div className="mt-0.5 h-1.5 rounded-full bg-surface-3"><div className="h-1.5 rounded-full bg-primary" style={{ width: `${(s.count / maxStage) * 100}%` }} /></div>
                </li>
              ))}
            </ul>
          ) : waiting ? <BarsLoading /> : <p className="text-[12.5px] text-ink-4">{t("range.noStages")}</p>}
        </Section>

        <Section title={t("range.sources")} description={t("range.sourcesBody")}>
          {data?.leadSources?.length ? (
            <ul className="space-y-1.5" aria-label={t("range.sources")}>
              {data.leadSources.map((s) => (
                <li key={s.source} className="text-[12.5px]">
                  <div className="flex justify-between gap-2 text-ink-2"><span>{s.source}</span><span className="tabular-nums">{s.contacts.toLocaleString()}</span></div>
                  <div className="mt-0.5 h-1.5 rounded-full bg-surface-3"><div className="h-1.5 rounded-full bg-emerald-500/70" style={{ width: `${(s.contacts / maxSource) * 100}%` }} /></div>
                </li>
              ))}
            </ul>
          ) : waiting ? <BarsLoading /> : <p className="text-[12.5px] text-ink-4">{t("range.noContacts")}</p>}
        </Section>

        <div className="space-y-3">
          <Section title={t("range.tasks")} description={t("range.tasksBody")} actions={<ListTodo aria-hidden="true" className="h-4 w-4 text-ink-4" />}>
            {tasks ? (
              <dl className="grid grid-cols-3 gap-2 text-center" aria-label={t("range.taskCounts")}>
                <div><dt className="text-[11.5px] text-ink-4">{t("range.overdue")}</dt><dd className="text-[18px] font-semibold text-red-300 tabular-nums">{tasks.overdue}</dd></div>
                <div><dt className="text-[11.5px] text-ink-4">{t("range.dueToday")}</dt><dd className="text-[18px] font-semibold tabular-nums">{tasks.today}</dd></div>
                <div><dt className="text-[11.5px] text-ink-4">{t("range.upcoming")}</dt><dd className="text-[18px] font-semibold tabular-nums">{tasks.upcoming}</dd></div>
              </dl>
            ) : waiting ? (
              <SkeletonGroup className="grid grid-cols-3 gap-2">
                {[0, 1, 2].map((i) => <div key={i} className="flex flex-col items-center gap-2.5 py-1"><Skeleton className="h-2.5 w-14 opacity-60" /><Skeleton className="h-4 w-6" /></div>)}
              </SkeletonGroup>
            ) : <p className="text-[12.5px] text-ink-4">–</p>}
            <Link to={`/account/${accountId}/contacts?tab=Tasks`} className="mt-2 inline-block text-[12.5px] text-blue-300 hover:underline">{t("range.openTasks")}</Link>
          </Section>
          <Section title={t("range.appointments")} description={appts ? t("range.inPeriod", { n: formatNumber(appts.total) }) : hint} actions={<CalendarClock aria-hidden="true" className="h-4 w-4 text-ink-4" />}>
            {appts && Object.keys(appts.byStatus).length > 0 && (
              <p className="mb-2 text-[12px] text-ink-3" aria-label={t("range.apptsByStatus")}>
                {Object.entries(appts.byStatus).map(([k, n]) => `${statusLabel(k)} ${formatNumber(n)}`).join(" · ")}
              </p>
            )}
            {appts?.upcoming?.length ? (
              <ul className="space-y-1 text-[12.5px]" aria-label={t("range.nextAppts")}>
                {appts.upcoming.map((a) => (
                  <li key={a.id} className="flex justify-between gap-2"><span className="truncate text-ink-2">{a.title || a.contact_name || t("range.appointment")}</span><span className="shrink-0 text-ink-4">{a.start_time ? formatDateTime(a.start_time, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}</span></li>
                ))}
              </ul>
            ) : waiting ? (
              <SkeletonGroup className="flex flex-col gap-2.5">
                {["w-1/2", "w-2/5", "w-3/5"].map((w) => <div key={w} className="flex items-center justify-between gap-2"><Skeleton className={`h-3 ${w}`} /><Skeleton className="h-2.5 w-16 opacity-60" /></div>)}
              </SkeletonGroup>
            ) : <p className="text-[12.5px] text-ink-4">{t("range.noAppts")}</p>}
          </Section>
        </div>
      </div>
    </div>
  );
}
