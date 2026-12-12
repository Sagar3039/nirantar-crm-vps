import { useCallback, useEffect, useState } from "react";
import { BarChart3, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, NativeSelect, Section, StatCard, StatGrid, Toolbar } from "@/components/app/kit";
import { desk, kbDesk } from "@/lib/supportApi";
import { SEVERITY_LABELS } from "@/lib/supportDeskModel";
import { useTranslation } from "@/i18n/react";
import { SkeletonStats, SkeletonTable } from "@/components/ui/skeleton";

const pct = (v) => (v === null || v === undefined ? "–" : `${v}%`);
const PERIODS = [[7, "last_7"], [30, "last_30"], [90, "last_90"], [365, "last_12m"]];

/**
 * The support manager's dashboard: SLA compliance, CSAT, FCR, reopen and escalation rates, backlog by priority, and the
 * Help Center: article views, helpful %, searches with no results, deflection in the support form, the assistant.
 */
export default function DeskReports() {
  const { t } = useTranslation("support");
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
        <NativeSelect size="sm" aria-label={t("deskReports.period")} className="w-[180px]" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {PERIODS.map(([d, k]) => <option key={d} value={d}>{t(`deskReports.periods.${k}`)}</option>)}
        </NativeSelect>
      </Toolbar>
      {state.error ? (
        <Section><EmptyState icon={BarChart3} title={t("deskReports.load_failed")} body={state.error.message} action={<Button size="sm" variant="outline" onClick={load}><RotateCcw aria-hidden="true" /> {t("deskReports.try_again")}</Button>} /></Section>
      ) : !r ? (
        <>
          <SkeletonStats count={7} label={t("deskReports.loading")} />
          <Section title={t("deskReports.backlog.title")} description={t("deskReports.backlog.description")} flush><SkeletonTable rows={4} cols={4} label={t("deskReports.loading")} /></Section>
        </>
      ) : (
        <>
          <StatGrid>
            <StatCard label={t("deskReports.stats.first_response")} value={pct(r.first_response.pct)} hint={t("deskReports.stats.first_response_hint", { met: r.first_response.met, total: r.first_response.total })} />
            <StatCard label={t("deskReports.stats.resolution")} value={pct(r.resolution.pct)} hint={t("deskReports.stats.resolution_hint", { met: r.resolution.met, total: r.resolution.total })} />
            <StatCard label="CSAT" value={r.csat.avg ? `${r.csat.avg} / 5` : "–"} hint={t("deskReports.stats.csat_hint", { count: r.csat.count, pct: pct(r.csat.satisfied_pct) })} />
            <StatCard label={t("deskReports.stats.fcr")} value={pct(r.fcr.pct)} hint={t("deskReports.stats.fcr_hint", { first_contact: r.fcr.first_contact, resolved: r.fcr.resolved })} />
            <StatCard label={t("deskReports.stats.reopen")} value={pct(r.reopen.pct)} hint={t("deskReports.stats.reopen_hint", { reopened: r.reopen.reopened, resolved: r.reopen.resolved })} />
            <StatCard label={t("deskReports.stats.escalation")} value={pct(r.escalation.pct)} hint={t("deskReports.stats.escalation_hint", { escalated: r.escalation.escalated, created: r.escalation.created })} />
            <StatCard label={t("deskReports.stats.mttr")} value={r.mttr_hours === null ? "–" : t("deskReports.stats.mttr_value", { hours: r.mttr_hours })} hint={t("deskReports.stats.mttr_hint")} />
          </StatGrid>
          <Section title={t("deskReports.backlog.title")} description={t("deskReports.backlog.description")} flush>
            <table className="w-full border-collapse text-left text-[13px]" aria-label={t("deskReports.backlog.title")}>
              <thead><tr className="border-b border-line text-[12px] text-ink-3"><th scope="col" className="px-5 py-2 font-medium">{t("deskReports.backlog.priority")}</th><th scope="col" className="px-3 py-2 font-medium">{t("deskReports.backlog.open")}</th><th scope="col" className="px-3 py-2 font-medium">{t("deskReports.backlog.breached")}</th><th scope="col" className="px-5 py-2 font-medium">{t("deskReports.backlog.unassigned")}</th></tr></thead>
              <tbody className="divide-y divide-line">
                {r.backlog.map((b) => (
                  <tr key={b.severity}><td className="px-5 py-2 text-ink">{SEVERITY_LABELS[b.severity]}</td><td className="px-3 text-ink-2">{b.open}</td><td className="px-3 text-ink-2">{b.breached}</td><td className="px-5 text-ink-2">{b.unassigned}</td></tr>
                ))}
              </tbody>
            </table>
          </Section>
          <Section title={t("deskReports.breach.title")} description={t("deskReports.breach.description")} flush>
            {!r.breach_reasons?.length ? <p className="px-5 py-4 text-[13px] text-ink-3">{t("deskReports.breach.empty")}</p> : (
              <table className="w-full border-collapse text-left text-[13px]" aria-label={t("deskReports.breach.title")}>
                <thead><tr className="border-b border-line text-[12px] text-ink-3"><th scope="col" className="px-5 py-2 font-medium">{t("deskReports.breach.reason")}</th><th scope="col" className="px-3 py-2 font-medium">{t("deskReports.breach.first_response")}</th><th scope="col" className="px-3 py-2 font-medium">{t("deskReports.breach.resolution")}</th><th scope="col" className="px-5 py-2 font-medium">{t("deskReports.breach.total")}</th></tr></thead>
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
  const { t } = useTranslation("support");
  const a = h.assistant;
  const d = h.deflection;
  return (
    <>
      <h2 className="pt-2 text-[15px] font-semibold text-ink">{t("deskReports.help.title")}</h2>
      <StatGrid>
        <StatCard label={t("deskReports.help.views")} value={String(h.views)} hint={t("deskReports.help.views_hint")} />
        <StatCard label={t("deskReports.help.helpful")} value={pct(h.helpful.pct)} hint={t("deskReports.help.helpful_hint", { yes: h.helpful.yes, no: h.helpful.no })} />
        <StatCard label={t("deskReports.help.no_results")} value={pct(h.searches.no_results_pct)} hint={t("deskReports.help.no_results_hint", { no_results: h.searches.no_results, total: h.searches.total })} />
        <StatCard label={t("deskReports.help.deflection")} value={pct(d.rate)} hint={t("deskReports.help.deflection_hint", { deflected: d.deflected, cases: d.cases })} />
        <StatCard label={t("deskReports.help.assistant_resolved")} value={pct(a.resolved_pct)} hint={t("deskReports.help.assistant_resolved_hint", { resolved: a.resolved, sessions: a.sessions })} />
        <StatCard label={t("deskReports.help.handed_off")} value={pct(a.handed_off_pct)} hint={t("deskReports.help.handed_off_hint", { handed_off: a.handed_off, unresolved: a.unresolved })} />
      </StatGrid>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title={t("deskReports.top.title")} flush>
          {h.top_articles.length ? (
            <table className="w-full border-collapse text-left text-[13px]" aria-label={t("deskReports.top.title")}>
              <thead><tr className="border-b border-line text-[12px] text-ink-3"><th scope="col" className="px-5 py-2 font-medium">{t("deskReports.top.article")}</th><th scope="col" className="px-3 py-2 font-medium">{t("deskReports.top.views")}</th><th scope="col" className="px-5 py-2 font-medium">{t("deskReports.top.helpful")}</th></tr></thead>
              <tbody className="divide-y divide-line">
                {h.top_articles.map((art) => <tr key={art.id}><td className="px-5 py-2 text-ink">{art.title}</td><td className="px-3 text-ink-2">{art.views}</td><td className="px-5 text-ink-2">{pct(art.helpful_pct)}</td></tr>)}
              </tbody>
            </table>
          ) : <p className="px-5 py-4 text-[13px] text-ink-3">{t("deskReports.top.empty")}</p>}
        </Section>
        <Section title={t("deskReports.gaps.title")} description={t("deskReports.gaps.description")} flush>
          {h.no_result_queries.length ? (
            <table className="w-full border-collapse text-left text-[13px]" aria-label={t("deskReports.gaps.title")}>
              <thead><tr className="border-b border-line text-[12px] text-ink-3"><th scope="col" className="px-5 py-2 font-medium">{t("deskReports.gaps.search")}</th><th scope="col" className="px-5 py-2 font-medium">{t("deskReports.gaps.times")}</th></tr></thead>
              <tbody className="divide-y divide-line">
                {h.no_result_queries.map((q) => <tr key={q.query}><td className="px-5 py-2 text-ink">{q.query}</td><td className="px-5 text-ink-2">{q.times}</td></tr>)}
              </tbody>
            </table>
          ) : <p className="px-5 py-4 text-[13px] text-ink-3">{t("deskReports.gaps.empty")}</p>}
        </Section>
      </div>
    </>
  );
}
