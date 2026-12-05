import { useCallback, useEffect, useState } from "react";
import { BarChart3, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, NativeSelect, Section, StatCard, StatGrid, Toolbar } from "@/components/app/kit";
import { desk } from "@/lib/supportApi";
import { SEVERITY_LABELS } from "@/lib/supportDeskModel";
import { SkeletonRows } from "../parts";

const pct = (v) => (v === null || v === undefined ? "–" : `${v}%`);
const PERIODS = [[7, "Last 7 days"], [30, "Last 30 days"], [90, "Last 90 days"], [365, "Last 12 months"]];

/** The support manager's dashboard: SLA compliance, CSAT, FCR, reopen and escalation rates, backlog by priority. */
export default function DeskReports() {
  const [days, setDays] = useState(30);
  const [state, setState] = useState({ data: null, error: null });
  const load = useCallback(async () => {
    setState((s) => ({ ...s, error: null }));
    try {
      const to = new Date();
      const from = new Date(to.getTime() - days * 86400000);
      setState({ data: await desk.reports(from.toISOString(), to.toISOString()), error: null });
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
        </>
      )}
    </div>
  );
}
