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
import { pgRequest } from "@/lib/contactsApi";
import { dashboardRange, RANGE_PRESETS } from "./rangeModel";

const STATUS_LABEL = { scheduled: "Scheduled", confirmed: "Confirmed", rescheduled: "Rescheduled", showed: "Showed", completed: "Completed", no_show: "No show", invalid: "Invalid", cancelled: "Cancelled" };

export async function loadDashboardRange(accountId, { from, to, tz, pipelineId = null }) {
  const r = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/dashboard`, { query: { from, to, tz, ...(pipelineId ? { pipeline_id: pipelineId } : {}) } });
  return r.range || null;
}

export default function RangeWidgets({ accountId, money = (v) => String(v) }) {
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
      .catch((err) => { if (alive) setError(err?.message || "The dashboard numbers could not be loaded."); });
    return () => { alive = false; };
  }, [accountId, range?.from, range?.to, pipelineId]);

  const opp = data?.opportunities;
  const stages = (data?.funnel?.stages || []).filter((s) => s.show_in_funnel);
  const maxStage = Math.max(1, ...stages.map((s) => s.count));
  const maxSource = Math.max(1, ...(data?.leadSources || []).map((s) => s.contacts));
  const tasks = data?.tasks;
  const appts = data?.appointments;

  return (
    <div className="space-y-3" data-testid="range-widgets">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[14px] font-semibold text-ink">In this period</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented aria-label="Date range" items={RANGE_PRESETS} value={preset} onChange={setPreset} />
          {preset === "custom" && (
            <>
              <input type="date" aria-label="From" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className="h-8 rounded-lg border border-line-2 bg-surface-1 px-2 text-[13px]" />
              <input type="date" aria-label="To" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className="h-8 rounded-lg border border-line-2 bg-surface-1 px-2 text-[13px]" />
            </>
          )}
        </div>
      </div>
      {error && <p role="alert" className="text-[12.5px] text-red-300">{error}</p>}

      <StatGrid>
        <StatCard label="New opportunities" icon={TrendingUp} value={opp ? opp.created.count.toLocaleString() : "…"} hint={opp ? `${money(opp.created.value)} total value` : ""} to={`/account/${accountId}/opportunities`} />
        <StatCard label="Won" icon={Trophy} value={opp ? money(opp.won.value) : "…"} hint={opp ? `${opp.won.count.toLocaleString()} won` : ""} />
        <StatCard label="Lost" icon={XCircle} value={opp ? money(opp.lost.value) : "…"} hint={opp ? `${opp.lost.count.toLocaleString()} lost` : ""} />
        <StatCard label="Conversion" icon={Target} value={opp ? (opp.conversion === null ? "–" : `${opp.conversion}%`) : "…"} hint="won of won + lost" />
      </StatGrid>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Section
          title="Funnel"
          description={data?.funnel ? `Open opportunities per stage · ${data.funnel.pipeline.name}` : "Open opportunities per stage"}
          actions={data?.funnel?.pipelines?.length > 1 ? (
            <NativeSelect aria-label="Funnel pipeline" value={data.funnel.pipeline.id} onChange={(e) => setPipelineId(e.target.value)}>
              {data.funnel.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </NativeSelect>
          ) : null}
        >
          {stages.length ? (
            <ul className="space-y-1.5" aria-label="Funnel stages">
              {stages.map((s) => (
                <li key={s.id} className="text-[12.5px]">
                  <div className="flex justify-between gap-2 text-ink-2"><span>{s.name}</span><span className="tabular-nums">{s.count} · {money(s.value)}</span></div>
                  <div className="mt-0.5 h-1.5 rounded-full bg-surface-3"><div className="h-1.5 rounded-full bg-primary" style={{ width: `${(s.count / maxStage) * 100}%` }} /></div>
                </li>
              ))}
            </ul>
          ) : <p className="text-[12.5px] text-ink-4">No pipeline stages to show.</p>}
        </Section>

        <Section title="Lead sources" description="New contacts in this period by source">
          {data?.leadSources?.length ? (
            <ul className="space-y-1.5" aria-label="Lead sources">
              {data.leadSources.map((s) => (
                <li key={s.source} className="text-[12.5px]">
                  <div className="flex justify-between gap-2 text-ink-2"><span>{s.source}</span><span className="tabular-nums">{s.contacts.toLocaleString()}</span></div>
                  <div className="mt-0.5 h-1.5 rounded-full bg-surface-3"><div className="h-1.5 rounded-full bg-emerald-500/70" style={{ width: `${(s.contacts / maxSource) * 100}%` }} /></div>
                </li>
              ))}
            </ul>
          ) : <p className="text-[12.5px] text-ink-4">No new contacts in this period.</p>}
        </Section>

        <div className="space-y-3">
          <Section title="Tasks" description="Open tasks by due date" actions={<ListTodo aria-hidden="true" className="h-4 w-4 text-ink-4" />}>
            {tasks ? (
              <dl className="grid grid-cols-3 gap-2 text-center" aria-label="Task counts">
                <div><dt className="text-[11.5px] text-ink-4">Overdue</dt><dd className="text-[18px] font-semibold text-red-300 tabular-nums">{tasks.overdue}</dd></div>
                <div><dt className="text-[11.5px] text-ink-4">Due today</dt><dd className="text-[18px] font-semibold tabular-nums">{tasks.today}</dd></div>
                <div><dt className="text-[11.5px] text-ink-4">Upcoming</dt><dd className="text-[18px] font-semibold tabular-nums">{tasks.upcoming}</dd></div>
              </dl>
            ) : <p className="text-[12.5px] text-ink-4">…</p>}
            <Link to={`/account/${accountId}/contacts?tab=Tasks`} className="mt-2 inline-block text-[12.5px] text-blue-300 hover:underline">Open tasks</Link>
          </Section>
          <Section title="Appointments" description={appts ? `${appts.total.toLocaleString()} in this period` : ""} actions={<CalendarClock aria-hidden="true" className="h-4 w-4 text-ink-4" />}>
            {appts && Object.keys(appts.byStatus).length > 0 && (
              <p className="mb-2 text-[12px] text-ink-3" aria-label="Appointments by status">
                {Object.entries(appts.byStatus).map(([k, n]) => `${STATUS_LABEL[k] || k} ${n}`).join(" · ")}
              </p>
            )}
            {appts?.upcoming?.length ? (
              <ul className="space-y-1 text-[12.5px]" aria-label="Next appointments">
                {appts.upcoming.map((a) => (
                  <li key={a.id} className="flex justify-between gap-2"><span className="truncate text-ink-2">{a.title || a.contact_name || "Appointment"}</span><span className="shrink-0 text-ink-4">{a.start_time ? new Date(a.start_time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}</span></li>
                ))}
              </ul>
            ) : <p className="text-[12.5px] text-ink-4">No upcoming appointments.</p>}
          </Section>
        </div>
      </div>
    </div>
  );
}
