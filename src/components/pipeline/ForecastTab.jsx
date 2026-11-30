/**
 * Forecast tab of the Opportunities board (GoHighLevel's "opportunity dashboard", and more): pick a pipeline and a
 * date range, see open value, weighted forecast, won / lost / abandoned, win rate, deal size, days to close, the
 * funnel, stage mix, stage-to-stage conversion, time in stage, lost reasons, revenue by source, an owner leaderboard,
 * created vs won per month, stale opportunities and the next expected closes.
 *
 * Open figures are "right now"; won / lost figures count opportunities CLOSED in the dates picked (won_at / lost_at),
 * conversion counts those CREATED in them. All maths is in ./forecast/forecastMath.js (unit tested).
 *
 * Props (from PipelineBoard): pipeline, stages, deals (the open pipeline's deals, already limited for "only assigned
 * data" staff), currency, onOpenOpportunity. Optional: subAccount (currency), pipelines (for the pipeline picker;
 * loaded here when absent), accountId (defaults to the pipeline's sub-account), assignees (owner names).
 * Other pipelines' deals are read with forecast/dealReads (owner / follower queries for restricted staff).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { collection, getDocs, query, where } from "firebase/firestore";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";
import {
  TrendingUp, DollarSign, Trophy, Sparkles, Hash, Calendar, XCircle, Timer, AlertTriangle, Users, GitBranch, Filter, BarChart3,
} from "lucide-react";
import { db } from "@/lib/firebase";
import { scopedList } from "@/lib/accountDocs";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";
import { useAuth } from "@/lib/AuthContext";
import { currencyFor, formatMoney } from "@/lib/pipelineOps";
import { StatCard, StatGrid, Section, EmptyState, StatusPill, NativeSelect, Toolbar, Segmented, fieldClass } from "@/components/app/kit";
import { ChartLegend, DataTable, tick, tooltipProps } from "@/components/marketing/reporting/ReportViews";
import {
  FORECAST_RANGES, resolveForecastRange, prepareStages, forecastReport, stageMovesByDeal, findStage, defaultPipelineOf,
  dealValue, statusOf, calendarDate,
} from "./forecast/forecastMath";
import { loadAccountDeals, dealLoadMessage } from "./forecast/dealReads";
import { BarRows, WidgetNote, stageColor, share } from "./forecast/ForecastWidgets";

const MAX_HISTORY_DEALS = 300; // stage history (Activity) is read for at most this many deals (10 queries of 30)

const byDefaultThenName = (a, b) => Number(b.is_default === true) - Number(a.is_default === true) || String(a.name || "").localeCompare(String(b.name || ""));
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const pctText = (v) => (v === null || v === undefined ? "—" : `${v}%`);
const daysText = (v) => (v === null || v === undefined ? "—" : `${v} ${v === 1 ? "day" : "days"}`);

export default function ForecastTab({
  pipeline = null,
  stages = [],
  deals = [],
  currency = null,
  subAccount = null,
  pipelines: pipelinesProp = null,
  accountId: accountIdProp = null,
  assignees = [],
  onOpenOpportunity,
}) {
  const { user } = useAuth() || {};
  const uid = user?.uid || null;
  const accountId = accountIdProp || pipeline?.sub_account_id || subAccount?.id || null;
  const cur = currency || currencyFor(subAccount);
  const money = (v) => formatMoney(v, cur);
  const compact = (v) => formatMoney(v, cur, { compact: true });

  /* ── pipelines for the picker ── */
  const [loadedPipelines, setLoadedPipelines] = useState(null);
  useEffect(() => {
    if (pipelinesProp || !accountId) return undefined;
    let alive = true;
    // Firestore, or the VPS API for a sub-account on the VPS (src/lib/accountDocs.js)
    scopedList("Pipeline", accountId)
      .then((list) => { if (alive) setLoadedPipelines(list); })
      .catch((err) => console.warn("Forecast: pipelines could not be loaded (only the open pipeline is offered):", err?.code || err));
    return () => { alive = false; };
  }, [pipelinesProp, accountId]);

  const pipelineList = useMemo(() => {
    const list = (pipelinesProp || loadedPipelines || []).filter((p) => p && !p.deleted_at);
    const merged = list.map((p) => (pipeline && p.id === pipeline.id ? pipeline : p));
    if (pipeline && !merged.some((p) => p.id === pipeline.id)) merged.push(pipeline);
    return merged.sort(byDefaultThenName);
  }, [pipelinesProp, loadedPipelines, pipeline]);

  const [selectedId, setSelectedId] = useState(pipeline?.id || null);
  useEffect(() => { setSelectedId(pipeline?.id || null); }, [pipeline?.id]);
  const selected = pipelineList.find((p) => p.id === selectedId) || pipeline || null;
  const usingBoard = !selected || !pipeline || selected.id === pipeline.id;
  const defaultPipe = defaultPipelineOf(pipelineList);
  const selectedIsDefault = Boolean(selected && defaultPipe && selected.id === defaultPipe.id);

  /* ── deals of another pipeline (the board only holds the open one) ── */
  const [other, setOther] = useState({ key: null, status: "idle", list: [], error: null });
  const otherKey = !usingBoard && accountId && selected ? `${accountId}:${selected.id}:${uid || ""}` : null;
  useEffect(() => {
    if (!otherKey) return undefined;
    let alive = true;
    setOther({ key: otherKey, status: "loading", list: [], error: null });
    const reads = [loadAccountDeals(user, accountId, [["pipeline_id", selected.id]])];
    if (selectedIsDefault) {
      // Very old deals were saved without a pipeline: they belong to the default one.
      for (const empty of ["", null]) reads.push(loadAccountDeals(user, accountId, [["pipeline_id", empty]]).catch(() => []));
    }
    Promise.all(reads)
      .then((parts) => {
        if (!alive) return;
        const byId = new Map();
        for (const d of parts.flat()) byId.set(d.id, d);
        setOther({ key: otherKey, status: "ready", list: [...byId.values()], error: null });
      })
      .catch((error) => {
        console.error("Forecast: opportunities of this pipeline could not be loaded:", error);
        if (alive) setOther({ key: otherKey, status: "error", list: [], error });
      });
    return () => { alive = false; };
    // `user` is read through the key (uid); the profile object itself changes too often to be a dependency.
  }, [otherKey, selectedIsDefault]);

  const otherReady = other.key === otherKey && other.status === "ready";
  const sourceDeals = useMemo(() => (usingBoard ? deals || [] : otherReady ? other.list : []), [usingBoard, deals, otherReady, other.list]);
  const sourceStages = useMemo(() => prepareStages(usingBoard ? stages : selected?.stages || []), [usingBoard, stages, selected]);

  /* ── stage history (Activity "Stage changed" entries) for time in stage / conversion ── */
  const [history, setHistory] = useState({ key: null, moves: null, failed: false });
  const idsRef = useRef([]);
  idsRef.current = sourceDeals.map((d) => d.id).filter(Boolean);
  const historyKey = accountId && selected && sourceDeals.length ? `${accountId}:${selected.id}` : null;
  useEffect(() => {
    if (!historyKey) return undefined;
    let alive = true;
    const ids = idsRef.current.slice(0, MAX_HISTORY_DEALS);
    const chunks = [];
    for (let i = 0; i < ids.length; i += 30) chunks.push(ids.slice(i, i + 30));
    // VPS: one request for all of them (POST .../deals/stage-history)
    (accountOnVps(accountId)
      ? vpsRequest("POST", `/v1/accounts/${encodeURIComponent(accountId)}/deals/stage-history`, { body: { deal_ids: ids } }).then((r) => [r.activities || []])
      : Promise.all(
      chunks.map((chunk) =>
        getDocs(query(collection(db, "Activity"), where("sub_account_id", "==", accountId), where("deal_id", "in", chunk)))
          .then((snap) => snap.docs.map((d) => d.data()))
      )
    ))
      .then((parts) => { if (alive) setHistory({ key: historyKey, moves: stageMovesByDeal(parts.flat()), failed: false }); })
      .catch((err) => {
        console.warn("Forecast: stage history could not be loaded; time in stage uses the current stage only:", err?.code || err);
        if (alive) setHistory({ key: historyKey, moves: null, failed: true });
      });
    return () => { alive = false; };
  }, [historyKey, accountId]);
  const moves = history.key === historyKey ? history.moves : null;

  /* ── date range ── */
  const [rangeKey, setRangeKey] = useState("30d");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const range = useMemo(() => resolveForecastRange(rangeKey, { from: customFrom, to: customTo }), [rangeKey, customFrom, customTo]);
  const rangeLabel = FORECAST_RANGES.find((r) => r.key === rangeKey)?.label.toLowerCase() || "these dates";

  const ownerNames = useMemo(
    () => Object.fromEntries((assignees || []).map((a) => [a.id || a.uid, a.name || a.full_name || a.display_name || a.email || ""]).filter(([id, n]) => id && n)),
    [assignees]
  );

  const r = useMemo(
    () => forecastReport({ deals: sourceDeals, stages: sourceStages, range, now: new Date(), moves, ownerNames }),
    [sourceDeals, sourceStages, range, moves, ownerNames]
  );

  const upcoming = useMemo(
    () => sourceDeals
      .filter((d) => statusOf(d) === "open" && d.close_date && !Number.isNaN(Date.parse(d.close_date)))
      .sort((a, b) => Date.parse(a.close_date) - Date.parse(b.close_date))
      .slice(0, 8),
    [sourceDeals]
  );

  const stageName = (d) => findStage(d, sourceStages)?.name || d.stage || "No stage";
  const open = (deal) => onOpenOpportunity?.(deal);

  const [forecastView, setForecastView] = useState("summary"); // "summary" | "timeline"

  const timelineBuckets = useMemo(() => {
    const now = new Date();
    const months = [];
    for (let i = 0; i < 6; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const label = d.toLocaleDateString([], { month: "short", year: "numeric" });
      months.push({ key, label, deals: [], value: 0, weighted: 0 });
    }
    const noDate = { key: "no_date", label: "No Close Date", deals: [], value: 0, weighted: 0 };

    const openDeals = sourceDeals.filter((d) => statusOf(d) === "open");
    openDeals.forEach((d) => {
      const dateStr = d.close_date || d.expected_close_date;
      const val = dealValue(d);
      const stage = findStage(d, sourceStages);
      const prob = d.probability !== undefined && d.probability !== null && d.probability !== "" ? Number(d.probability) : (stage?.probability ?? 50);
      const weight = Math.round(val * (prob / 100));

      if (!dateStr || Number.isNaN(Date.parse(dateStr))) {
        noDate.deals.push(d);
        noDate.value += val;
        noDate.weighted += weight;
      } else {
        const ym = dateStr.slice(0, 7);
        const match = months.find((m) => m.key === ym);
        if (match) {
          match.deals.push(d);
          match.value += val;
          match.weighted += weight;
        } else {
          noDate.deals.push(d);
          noDate.value += val;
          noDate.weighted += weight;
        }
      }
    });

    return [noDate, ...months];
  }, [sourceDeals, sourceStages]);

  /* ── controls ── */
  const controls = (
    <Toolbar>
      <Segmented
        value={forecastView}
        onChange={setForecastView}
        items={[
          { key: "summary", label: "Summary" },
          { key: "timeline", label: "Forecast Timeline" }
        ]}
      />
      {pipelineList.length > 1 && (
        <NativeSelect size="sm" aria-label="Pipeline" className="w-52" value={selected?.id || ""} onChange={(e) => setSelectedId(e.target.value)}>
          {pipelineList.map((p) => <option key={p.id} value={p.id}>{p.name || "Untitled pipeline"}{p.is_default ? " (default)" : ""}</option>)}
        </NativeSelect>
      )}
      <NativeSelect size="sm" aria-label="Date range" className="w-40" value={rangeKey} onChange={(e) => setRangeKey(e.target.value)}>
        {FORECAST_RANGES.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
      </NativeSelect>
      {rangeKey === "custom" && (
        <>
          <label className="sr-only" htmlFor="forecast-from">From</label>
          <input id="forecast-from" type="date" value={customFrom} max={customTo || undefined} onChange={(e) => setCustomFrom(e.target.value)} className={`${fieldClass} h-8 w-[150px]`} />
          <span className="text-[12px] text-ink-3" aria-hidden="true">to</span>
          <label className="sr-only" htmlFor="forecast-to">To</label>
          <input id="forecast-to" type="date" value={customTo} min={customFrom || undefined} onChange={(e) => setCustomTo(e.target.value)} className={`${fieldClass} h-8 w-[150px]`} />
        </>
      )}
      <p className="basis-full text-[12px] text-ink-4 sm:basis-auto">
        Open figures are as of now. Won, lost and win rate count opportunities closed in {rangeLabel === "custom dates" ? "the dates picked" : rangeLabel}.
      </p>
    </Toolbar>
  );

  if (!usingBoard && other.key === otherKey && other.status === "error") {
    return (
      <div className="flex flex-col gap-4">
        {controls}
        <Section>
          <EmptyState compact icon={AlertTriangle} title="This pipeline could not be loaded" body={dealLoadMessage(other.error)} />
        </Section>
      </div>
    );
  }
  if (!usingBoard && !otherReady) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        {controls}
        <StatGrid>{[0, 1, 2, 3].map((i) => <div key={i} className="panel h-[106px] animate-pulse" />)}</StatGrid>
        <div className="grid gap-3 lg:grid-cols-2">{[0, 1].map((i) => <div key={i} className="panel h-64 animate-pulse" />)}</div>
      </div>
    );
  }

  const funnelMax = Math.max(0, ...r.funnel.map((s) => s.value));
  const funnelCountMax = Math.max(0, ...r.funnel.map((s) => s.count));
  const timeMax = Math.max(0, ...r.timeInStage.rows.map((s) => s.avgDays || 0));
  const lostMax = Math.max(0, ...r.lostReasons.map((x) => x.count));
  const sourceMax = Math.max(0, ...r.bySource.map((x) => x.value));
  const pieTotal = r.pie.reduce((t, s) => t + s.count, 0);
  const colorOf = (id, name) => {
    const i = sourceStages.findIndex((s) => (id && s.id === id) || s.name === name);
    return stageColor(sourceStages[i], Math.max(0, i));
  };
  const ownerCols = [
    { key: "name", label: "Owner" },
    { key: "won", label: "Won", num: true },
    { key: "wonValue", label: "Won value", num: true, format: money },
    { key: "lost", label: "Lost", num: true },
    { key: "winRate", label: "Win rate", num: true, format: pctText },
    { key: "open", label: "Open now", num: true },
    { key: "openValue", label: "Open value", num: true, format: money },
  ];
  const leaderboard = r.byOwner.filter((o) => o.won || o.lost || o.open);

  return (
    <div className="flex flex-col gap-4">
      {controls}

      {forecastView === "timeline" ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h3 className="text-[14px] font-semibold text-ink">Forecast Timeline</h3>
            <span className="text-xs text-ink-3">Open opportunities grouped by expected close month</span>
          </div>
          <div className="flex gap-3 overflow-x-auto pb-4 pt-1">
            {timelineBuckets.map((bucket) => (
              <div
                key={bucket.key}
                className="w-72 shrink-0 rounded-xl border border-line bg-surface-1 flex flex-col max-h-[640px]"
              >
                <div className="p-3 border-b border-line bg-surface-2/60 rounded-t-xl">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[13.5px] text-ink">{bucket.label}</span>
                    <span className="rounded-full bg-surface-3 px-2 py-0.5 text-[11px] font-medium tabular-nums text-ink-3">
                      {bucket.deals.length}
                    </span>
                  </div>
                  <div className="mt-1 flex items-baseline justify-between text-[12px]">
                    <span className="font-semibold text-ink tabular-nums">{money(bucket.value)}</span>
                    <span className="text-ink-4 text-[11px] tabular-nums">Weighted: {money(bucket.weighted)}</span>
                  </div>
                </div>

                <div className="p-2 space-y-2 overflow-y-auto flex-1">
                  {bucket.deals.length === 0 ? (
                    <p className="py-8 text-center text-[12px] text-ink-4">No deals closing in this period</p>
                  ) : (
                    bucket.deals.map((d) => {
                      const st = findStage(d, sourceStages);
                      return (
                        <div
                          key={d.id}
                          onClick={() => open(d)}
                          className="panel p-3 cursor-pointer hover:border-primary/50 transition-colors space-y-1.5 border border-line bg-surface-1"
                        >
                          <div className="flex items-start justify-between gap-1">
                            <h4 className="font-semibold text-[13px] text-ink line-clamp-1">{d.title || d.name || "Deal"}</h4>
                            <span className="font-semibold text-[12px] text-ink tabular-nums">{money(dealValue(d))}</span>
                          </div>
                          {d.contact_name && (
                            <p className="text-[11.5px] text-ink-3 truncate">{d.contact_name}</p>
                          )}
                          <div className="flex items-center justify-between pt-1 border-t border-line/60 text-[11px]">
                            <span
                              className="px-1.5 py-0.5 rounded text-[10.5px] font-medium"
                              style={{
                                backgroundColor: `${stageColor(st, 0)}20`,
                                color: stageColor(st, 0)
                              }}
                            >
                              {st?.name || "Stage"}
                            </span>
                            <span className="text-ink-4">
                              {d.close_date ? new Date(d.close_date).toLocaleDateString([], { month: "short", day: "numeric" }) : "No date"}
                            </span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
          {/* KPIs */}
          <StatGrid>
        <StatCard label="Open Pipeline Value" icon={DollarSign} value={money(r.open.value)} hint={`${plural(r.open.count, "open opportunity", "open opportunities")}`} />
        <StatCard label="Weighted Forecast" icon={Sparkles} value={money(r.open.weighted)} hint="Open value × each opportunity's win chance" />
        <StatCard label="Won Revenue" icon={Trophy} value={money(r.won.value)} hint={`${plural(r.won.count, "opportunity", "opportunities")} won`} />
        <StatCard label="Lost Value" icon={XCircle} value={money(r.lost.value)} hint={`${r.lost.count} lost${r.abandoned.count ? ` · ${r.abandoned.count} abandoned (${compact(r.abandoned.value)})` : ""}`} />
        <StatCard label="Win Rate" icon={TrendingUp} value={pctText(r.winRate)} hint={r.winRate === null ? "Nothing won or lost in these dates" : `${r.won.count} won of ${r.won.count + r.lost.count} decided${r.abandoned.count ? " · abandoned not counted" : ""}`} />
        <StatCard label="Average Deal Size" icon={Hash} value={r.avgDealSize === null ? "—" : money(r.avgDealSize)} hint="Per won opportunity" />
        <StatCard label="Average Time to Close" icon={Timer} value={daysText(r.avgDaysToClose)} hint="From created to won" />
        <StatCard label="New Opportunities" icon={GitBranch} value={r.createdCount.toLocaleString()} hint="Created in these dates" />
      </StatGrid>

      {/* Funnel + stage mix */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Section
          className="lg:col-span-2"
          title="Open Pipeline by Stage"
          description="Open opportunities in each stage right now, with their weighted value. Stages hidden from the funnel in the pipeline settings are left out."
          actions={<StatusPill tone="neutral" dot={false}>{selected?.name || "Pipeline"}</StatusPill>}
        >
          {r.funnel.length === 0 ? (
            <EmptyState compact icon={Filter} title="No stages to show" body="Add stages to this pipeline, or turn on “Show in funnel” for them in the pipeline settings." />
          ) : (
            <>
              <BarRows
                rows={r.funnel.map((s) => ({
                  key: s.id || s.name,
                  label: s.name,
                  color: colorOf(s.id, s.name),
                  secondary: `${plural(s.count, "deal")} · ${s.probability}% chance`,
                  primary: (
                    <>
                      {money(s.value)}
                      {s.weighted > 0 && <span className="ml-2 text-[12px] font-normal text-ink-3">{compact(s.weighted)} weighted</span>}
                    </>
                  ),
                  pct: funnelMax ? share(s.value, funnelMax) : share(s.count, funnelCountMax),
                }))}
              />
              {r.unstaged.count > 0 && (
                <p className="mt-4 text-[12px] text-ink-4">
                  {plural(r.unstaged.count, "open opportunity", "open opportunities")} ({money(r.unstaged.value)}) sit in a stage this pipeline no longer has. Open them to pick a stage.
                </p>
              )}
            </>
          )}
        </Section>

        <Section title="Stage Mix" description="Share of open opportunities per stage">
          {r.pie.length === 0 ? (
            <EmptyState compact icon={BarChart3} title="No open opportunities" body="Open opportunities in stages shown in the pie chart appear here." />
          ) : (
            <>
              <div className="h-44 w-full" role="img" aria-label={`Open opportunities by stage: ${r.pie.map((s) => `${s.name} ${s.count}`).join(", ")}`}>
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={r.pie} cx="50%" cy="50%" innerRadius={50} outerRadius={72} dataKey="count" nameKey="name" paddingAngle={2} stroke="none">
                      {r.pie.map((s) => <Cell key={s.id || s.name} fill={colorOf(s.id, s.name)} />)}
                    </Pie>
                    <Tooltip {...tooltipProps} formatter={(v, name) => [`${v} (${Math.round((v / (pieTotal || 1)) * 100)}%)`, name]} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <ul className="mt-2 divide-y divide-line border-t border-line">
                {r.pie.map((s) => (
                  <li key={s.id || s.name} className="flex items-center justify-between gap-3 py-2 text-[13px]">
                    <span className="flex min-w-0 items-center gap-2 text-ink-2">
                      <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: colorOf(s.id, s.name) }} />
                      <span className="truncate">{s.name}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-ink">
                      {s.count} <span className="ml-1 text-ink-3">{Math.round((s.count / (pieTotal || 1)) * 100)}%</span>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>
      </div>

      {/* Conversion + time in stage */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Section title="Stage Conversion" description={`Of the ${plural(r.conversion.total, "opportunity", "opportunities")} created in these dates, the share that reached the next stage`}>
          {r.conversion.total === 0 || r.conversion.rows.length === 0 ? (
            <EmptyState compact icon={Filter} title="Nothing created in these dates" body="Pick a wider date range to see how opportunities move through the stages." />
          ) : (
            <BarRows
              rows={r.conversion.rows.map((c) => ({
                key: `${c.from}->${c.to}`,
                label: `${c.from} → ${c.to}`,
                secondary: `${c.fromCount} → ${c.toCount}`,
                primary: pctText(c.pct),
                pct: c.pct || 0,
                color: c.to === "Won" ? "#10b981" : undefined,
              }))}
            />
          )}
        </Section>

        <Section
          title="Average Time in Stage"
          description={r.timeInStage.source === "history"
            ? "From the stage moves recorded on each opportunity, plus the time in its current stage"
            : "How long opportunities have been in their current stage (no stage moves recorded yet)"}
        >
          {timeMax === 0 && !r.timeInStage.rows.some((s) => s.samples) ? (
            <EmptyState compact icon={Timer} title="No stage times yet" body="Times appear once opportunities have spent a day or more in a stage." />
          ) : (
            <BarRows
              rows={r.timeInStage.rows.map((s, i) => ({
                key: s.id || s.name,
                label: s.name,
                color: stageColor(sourceStages[i], i),
                secondary: s.samples ? plural(s.samples, "stay") : "no data",
                primary: daysText(s.avgDays),
                pct: share(s.avgDays || 0, timeMax),
              }))}
            />
          )}
          {history.failed && history.key === historyKey && (
            <div className="mt-3"><WidgetNote tone="neutral">The stage history could not be loaded, so only each opportunity&apos;s current stage is counted.</WidgetNote></div>
          )}
          {idsRef.current.length > MAX_HISTORY_DEALS && r.timeInStage.source === "history" && (
            <p className="mt-3 text-[12px] text-ink-4">Stage history is read for the first {MAX_HISTORY_DEALS} opportunities; the others count their current stage only.</p>
          )}
        </Section>
      </div>

      {/* Created vs won per month */}
      <Section
        title="Created vs Won"
        description="Opportunities created each month, and opportunities won each month (by the date they were won)"
        actions={<ChartLegend items={[{ label: "Created", color: "hsl(var(--chart-quiet))" }, { label: "Won", color: "#10b981" }]} />}
      >
        {r.monthly.some((m) => m.created || m.won) ? (
          <>
            <div className="h-60 w-full" aria-hidden="true">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={r.monthly} margin={{ top: 8, right: 0, left: -16, bottom: 0 }} barGap={2}>
                  <CartesianGrid stroke="hsl(var(--line))" vertical={false} />
                  <XAxis dataKey="month" tick={tick} tickLine={false} axisLine={false} dy={6} />
                  <YAxis tick={tick} tickLine={false} axisLine={false} allowDecimals={false} />
                  <Tooltip
                    {...tooltipProps}
                    formatter={(v, name, item) => [`${v} (${money(name === "Won" ? item?.payload?.wonValue : item?.payload?.createdValue)})`, name]}
                  />
                  <Bar dataKey="created" name="Created" fill="hsl(var(--chart-quiet))" radius={[3, 3, 0, 0]} maxBarSize={26} />
                  <Bar dataKey="won" name="Won" fill="#10b981" radius={[3, 3, 0, 0]} maxBarSize={26} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <table className="sr-only">
              <caption>Opportunities created and won per month</caption>
              <thead><tr><th scope="col">Month</th><th scope="col">Created</th><th scope="col">Created value</th><th scope="col">Won</th><th scope="col">Won value</th></tr></thead>
              <tbody>
                {r.monthly.map((m) => (
                  <tr key={m.key}><td>{m.month}</td><td>{m.created}</td><td>{money(m.createdValue)}</td><td>{m.won}</td><td>{money(m.wonValue)}</td></tr>
                ))}
              </tbody>
            </table>
          </>
        ) : (
          <EmptyState compact icon={BarChart3} title="Nothing created or won yet" body="Monthly totals appear as opportunities are added and won." />
        )}
      </Section>

      {/* Lost reasons + source */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Section title="Lost Reasons" description="Why opportunities closed in these dates were lost">
          {r.lostReasons.length === 0 ? (
            <EmptyState compact icon={XCircle} title="Nothing lost in these dates" body="When an opportunity is marked lost, its reason is counted here." />
          ) : (
            <BarRows
              rows={r.lostReasons.map((x) => ({
                key: x.key,
                label: x.name,
                secondary: money(x.value),
                primary: plural(x.count, "deal"),
                pct: share(x.count, lostMax),
                color: "#ef4444",
              }))}
            />
          )}
        </Section>

        <Section title="Won Revenue by Source" description="Where the opportunities won in these dates came from">
          {r.bySource.length === 0 ? (
            <EmptyState compact icon={Trophy} title="Nothing won in these dates" body="Won opportunities are grouped by their source here." />
          ) : (
            <BarRows
              rows={r.bySource.map((x) => ({
                key: x.key,
                label: x.name,
                secondary: plural(x.count, "deal"),
                primary: money(x.value),
                pct: share(x.value, sourceMax),
                color: "#10b981",
              }))}
            />
          )}
        </Section>
      </div>

      {/* Owners */}
      <Section title="Leaderboard" description="Won and lost in these dates, and what each owner has open now" flush>
        <DataTable
          columns={ownerCols}
          rows={leaderboard}
          empty={<EmptyState compact icon={Users} title="No opportunities yet" body="Assign opportunities to team members to compare their results." />}
        />
      </Section>

      {/* Stale + closing next */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Section title="Stale Opportunities" description="Open opportunities that have stayed in a stage longer than its “stale after” days" flush>
          {r.stale.length === 0 ? (
            <EmptyState compact icon={AlertTriangle} title="Nothing is stale" body="Set “stale after” days on a stage in the pipeline settings to get warned about stuck opportunities." />
          ) : (
            <>
              <ul className="divide-y divide-line border-t border-line">
                {r.stale.slice(0, 10).map(({ deal, stage, days }) => (
                  <li key={deal.id}>
                    <button
                      type="button"
                      onClick={() => open(deal)}
                      disabled={!onOpenOpportunity}
                      className="flex w-full items-center justify-between gap-3 px-5 py-2.5 text-left transition-colors hover:bg-surface-2 disabled:cursor-default disabled:hover:bg-transparent"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-medium text-ink">{deal.title || "Untitled opportunity"}</span>
                        <span className="block truncate text-[12px] text-ink-3">{deal.contact_name || "No contact"} · {stage?.name}</span>
                      </span>
                      <span className="shrink-0 text-right tabular-nums">
                        <span className="block text-[13px] font-medium text-amber-300">{daysText(days)}</span>
                        <span className="block text-[12px] text-ink-3">stale after {stage?.rot_days}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {r.stale.length > 10 && <p className="px-5 py-2 text-[12px] text-ink-4">and {r.stale.length - 10} more. Filter the board by “Stale” to see them all.</p>}
            </>
          )}
        </Section>

        <Section title="Closing Next" description="Open opportunities ordered by expected close date" flush>
          {upcoming.length === 0 ? (
            <EmptyState compact icon={Calendar} title="No close dates set" body="Add an expected close date to an open opportunity to see it here." />
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {upcoming.map((deal) => (
                <li key={deal.id}>
                  <button
                    type="button"
                    onClick={() => open(deal)}
                    disabled={!onOpenOpportunity}
                    className="flex w-full items-center justify-between gap-3 px-5 py-2.5 text-left transition-colors hover:bg-surface-2 disabled:cursor-default disabled:hover:bg-transparent"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-medium text-ink">{deal.title || "Untitled opportunity"}</span>
                      <span className="block truncate text-[12px] text-ink-3">{deal.contact_name || "No contact"} · {stageName(deal)}</span>
                    </span>
                    <span className="shrink-0 text-right tabular-nums">
                      <span className="block text-[13px] font-medium text-ink">{money(dealValue(deal))}</span>
                      <span className="block text-[12px] text-ink-3">
                        {calendarDate(deal.close_date)?.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
      </>
      )}
    </div>
  );
}
