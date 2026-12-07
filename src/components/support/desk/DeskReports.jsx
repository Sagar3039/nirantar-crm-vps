import { useCallback, useEffect, useState } from "react";
import { BarChart3, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, NativeSelect, Section, StatCard, StatGrid, Toolbar } from "@/components/app/kit";
import { desk, kbDesk } from "@/lib/supportApi";
import { SEVERITY_LABELS } from "@/lib/supportDeskModel";
import { SkeletonRows } from "../parts";

const pct = (v) => (v === null || v === undefined ? "–" : `${v}%`);
const PERIODS = [[7, "Last 7 days"], [30, "Last 30 days"], [90, "Last 90 days"], [365, "Last 12 months"]];

/**
 * The support manager's dashboard: SLA compliance, CSAT, FCR, reopen and escalation rates, backlog by priority, and the
 * Help Center: article views, helpful %, searches with no results, deflection in the support form, the assistant.
 */
export default function DeskReports() {
  const [days, setDays] = useState(30);
  const [state, setState] = useState({ data: null, error: null });
  const load = useCallback(async () => {
    setState((s) => ({ ...s, error: null }));
    try {
      const to = new Date();
      const from = new Date(to.getTime() - days * 86400000);
      const [cases, help] = await Promise.all([
        desk.reports(from.toISOString(), to.toISOString()),
        kbDesk.reports(from.toISOString(), to.toISOString()).catch(() => null), // the Help Center part is optional
      ]);
      setState({ data: { ...cases, help }, error: null });
    } catch (error) {
      setState({ data: null, error });
    }
  }, [days]);
  useEffect(() => { load(); }, [load]);
  const r = state.data;
  return (
    <div className="space-y-4">
      <Toolbar>
        <NativeSelect size="sm" aria-label="Period" className="w-[180px]" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {PERIODS.map(([d, l]) => <option key={d} value={d}>{l}</option>)}
        </NativeSelect>
      </Toolbar>
      {state.error ? (
        <Section><EmptyState icon={BarChart3} title="Could not load the reports" body={state.error.message} action={<Button size="sm" variant="outline" onClick={load}><RotateCcw aria-hidden="true" /> Try Again</Button>} /></Section>
      ) : !r ? (
        <Section flush><SkeletonRows label="Loading reports…" /></Section>
      ) : (
        <>
          <StatGrid>
            <StatCard label="First-response SLA" value={pct(r.first_response.pct)} hint={`${r.first_response.met} of ${r.first_response.total} on time · target 95%`} />
            <StatCard label="Resolution SLA" value={pct(r.resolution.pct)} hint={`${r.resolution.met} of ${r.resolution.total} on time · target 92%`} />
            <StatCard label="CSAT" value={r.csat.avg ? `${r.csat.avg} / 5` : "–"} hint={`${r.csat.count} ratings · ${pct(r.csat.satisfied_pct)} rated 4-5`} />
            <StatCard label="First-contact resolution" value={pct(r.fcr.pct)} hint={`${r.fcr.first_contact} of ${r.fcr.resolved} resolved cases`} />
            <StatCard label="Reopen rate" value={pct(r.reopen.pct)} hint={`${r.reopen.reopened} of ${r.reopen.resolved} resolved cases · target ≤5%`} />
            <StatCard label="Escalation rate" value={pct(r.escalation.pct)} hint={`${r.escalation.escalated} of ${r.escalation.created} new cases reached L2+`} />
            <StatCard label="Mean time to resolution" value={r.mttr_hours === null ? "–" : `${r.mttr_hours} h`} hint="Opened to resolved" />
          </StatGrid>
          <Section title="Backlog by priority" description="Open cases now." flush>
            <table className="w-full border-collapse text-left text-[13px]" aria-label="Backlog by priority">
              <thead><tr className="border-b border-line text-[12px] text-ink-3"><th scope="col" className="px-5 py-2 font-medium">Priority</th><th scope="col" className="px-3 py-2 font-medium">Open</th><th scope="col" className="px-3 py-2 font-medium">SLA breached</th><th scope="col" className="px-5 py-2 font-medium">Unassigned</th></tr></thead>
              <tbody className="divide-y divide-line">
                {r.backlog.map((b) => (
                  <tr key={b.severity}><td className="px-5 py-2 text-ink">{SEVERITY_LABELS[b.severity]}</td><td className="px-3 text-ink-2">{b.open}</td><td className="px-3 text-ink-2">{b.breached}</td><td className="px-5 text-ink-2">{b.unassigned}</td></tr>
                ))}
              </tbody>
            </table>
          </Section>
          <Section title="SLA breach reasons" description="Why SLAs were missed in this period, as the agents gave them." flush>
            {!r.breach_reasons?.length ? <p className="px-5 py-4 text-[13px] text-ink-3">No SLA breaches in this period.</p> : (
              <table className="w-full border-collapse text-left text-[13px]" aria-label="SLA breach reasons">
                <thead><tr className="border-b border-line text-[12px] text-ink-3"><th scope="col" className="px-5 py-2 font-medium">Reason</th><th scope="col" className="px-3 py-2 font-medium">First response</th><th scope="col" className="px-3 py-2 font-medium">Resolution</th><th scope="col" className="px-5 py-2 font-medium">Total</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {r.breach_reasons.map((b) => (
                    <tr key={b.reason || "none"}><td className={`px-5 py-2 ${b.reason ? "text-ink" : "italic text-ink-3"}`}>{b.label}</td><td className="px-3 text-ink-2">{b.first_response}</td><td className="px-3 text-ink-2">{b.resolution}</td><td className="px-5 text-ink-2">{b.total}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
          {r.help && <HelpCenterReport h={r.help} />}
        </>
      )}
    </div>
  );
}

/** Self-service numbers (docs/vps/HELP_CENTER.md): what the help center and the assistant answered without a case. */
function HelpCenterReport({ h }) {
  const a = h.assistant;
  const d = h.deflection;
  return (
    <>
      <h2 className="pt-2 text-[15px] font-semibold text-ink">Help Center</h2>
      <StatGrid>
        <StatCard label="Article views" value={String(h.views)} hint="Help center and in-app reader" />
        <StatCard label="Helpful" value={pct(h.helpful.pct)} hint={`${h.helpful.yes} yes · ${h.helpful.no} no`} />
        <StatCard label="Searches with no results" value={pct(h.searches.no_results_pct)} hint={`${h.searches.no_results} of ${h.searches.total} searches`} />
        <StatCard label="Deflection rate" value={pct(d.rate)} hint={`${d.deflected} answered by an article · ${d.cases} sent a case anyway`} />
        <StatCard label="Assistant resolved" value={pct(a.resolved_pct)} hint={`${a.resolved} of ${a.sessions} conversations · target 40%`} />
        <StatCard label="Assistant handed off" value={pct(a.handed_off_pct)} hint={`${a.handed_off} became cases · ${a.unresolved} unresolved`} />
      </StatGrid>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Top articles" flush>
          {h.top_articles.length ? (
            <table className="w-full border-collapse text-left text-[13px]" aria-label="Top articles">
              <thead><tr className="border-b border-line text-[12px] text-ink-3"><th scope="col" className="px-5 py-2 font-medium">Article</th><th scope="col" className="px-3 py-2 font-medium">Views</th><th scope="col" className="px-5 py-2 font-medium">Helpful</th></tr></thead>
              <tbody className="divide-y divide-line">
                {h.top_articles.map((t) => <tr key={t.id}><td className="px-5 py-2 text-ink">{t.title}</td><td className="px-3 text-ink-2">{t.views}</td><td className="px-5 text-ink-2">{pct(t.helpful_pct)}</td></tr>)}
              </tbody>
            </table>
          ) : <p className="px-5 py-4 text-[13px] text-ink-3">No article views in this period.</p>}
        </Section>
        <Section title="Searches with no results" description="Gaps in the knowledge base: write these articles next." flush>
          {h.no_result_queries.length ? (
            <table className="w-full border-collapse text-left text-[13px]" aria-label="Searches with no results">
              <thead><tr className="border-b border-line text-[12px] text-ink-3"><th scope="col" className="px-5 py-2 font-medium">Search</th><th scope="col" className="px-5 py-2 font-medium">Times</th></tr></thead>
              <tbody className="divide-y divide-line">
                {h.no_result_queries.map((q) => <tr key={q.query}><td className="px-5 py-2 text-ink">{q.query}</td><td className="px-5 text-ink-2">{q.times}</td></tr>)}
              </tbody>
            </table>
          ) : <p className="px-5 py-4 text-[13px] text-ink-3">Every search found something.</p>}
        </Section>
      </div>
    </>
  );
}
