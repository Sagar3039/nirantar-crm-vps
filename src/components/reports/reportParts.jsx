import { useEffect, useRef, useState } from "react";
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer } from "recharts";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { tooltipProps } from "@/components/marketing/reporting/ReportViews";
import { downloadCsv, toCsv } from "@/components/marketing/reporting/reportData";
import { useTranslation } from "@/i18n/react";
import { formatNumber, formatPercent } from "@/i18n/format";
import { toast } from "sonner";
import { loadReportPart } from "./reportsApi";

/** Loads one part of a report again whenever its range or filters change: { data, loading, error }. */
export function useReportPart(accountId, part, range, filters, version = 0) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const key = JSON.stringify([accountId, part, range?.from?.getTime(), range?.to?.getTime(), filters, version]);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    loadReportPart(accountId, part, range, filters)
      .then((data) => { if (alive) setState({ data, loading: false, error: null }); })
      .catch((error) => { if (alive) setState({ data: null, loading: false, error }); });
    return () => { alive = false; };
    // `key` holds everything the request depends on.
  }, [key]);
  return state;
}

export function LoadError({ error }) {
  const { t } = useTranslation("marketing");
  if (!error) return null;
  return <div role="alert" className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-300">{error.status === 400 || error.status === 403 ? error.message : t("callReport.load_failed")}</div>;
}

/** A donut with its total in the middle and a legend that gives every figure as text. slices: [{ key, label, n, color }]. */
export function DonutCard({ title, slices, total, footer, empty, loading = false }) {
  const { t } = useTranslation("marketing");
  return (
    <Section title={title}>
      {total ? (
        <div className="flex flex-col items-center gap-4 sm:flex-row sm:justify-center">
          <div className="relative h-[170px] w-[170px] shrink-0" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={slices} dataKey="n" nameKey="label" innerRadius={54} outerRadius={78} paddingAngle={2} stroke="none" isAnimationActive={false}>
                  {slices.map((s) => <Cell key={s.key} fill={s.color} />)}
                </Pie>
                <Tooltip {...tooltipProps} />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 grid place-items-center text-[22px] font-semibold tabular-nums text-ink">{formatNumber(total)}</div>
          </div>
          <ul className="w-full max-w-[240px] space-y-1.5 text-[12.5px]">
            {slices.map((s) => (
              <li key={s.key} className="flex items-center gap-2">
                <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: s.color }} />
                <span className="min-w-0 flex-1 truncate text-ink-2">{s.label}</span>
                <span className="tabular-nums text-ink">{formatNumber(s.n)}</span>
                <span className="w-12 text-right tabular-nums text-ink-3">{formatPercent(s.n / total, { maximumFractionDigits: 0 })}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : loading ? (
        <SkeletonGroup label={t("callReport.loading")} className="flex flex-col items-center gap-4 sm:flex-row sm:justify-center">
          <div className="relative h-[170px] w-[170px] shrink-0 p-[7px]"><Skeleton className="h-full w-full rounded-full" /><span className="absolute inset-[31px] rounded-full bg-surface-1" /></div>
          <div className="w-full max-w-[240px] space-y-3">
            {["w-24", "w-16", "w-28", "w-20"].map((w) => <div key={w} className="flex items-center gap-2"><Skeleton className="h-2.5 w-2.5 rounded-sm" /><Skeleton className={`h-2.5 ${w}`} /><Skeleton className="ml-auto h-2.5 w-10" /></div>)}
          </div>
        </SkeletonGroup>
      ) : <p className="py-10 text-center text-[13px] text-ink-3">{empty}</p>}
      {total && footer ? <p className="mt-4 rounded-lg bg-surface-2 px-3 py-2 text-center text-[12.5px] text-ink-2">{footer}</p> : null}
    </Section>
  );
}

/** Downloads a whole list as CSV (`load` -> rows). */
export function DownloadButton({ filename, columns, load, disabled }) {
  const { t } = useTranslation("marketing");
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const run = async () => {
    setBusy(true);
    try { downloadCsv(filename, toCsv(await load(), columns)); } catch { toast.error(t("callReport.download_failed")); } finally { if (mounted.current) setBusy(false); }
  };
  return (
    <Button type="button" variant="outline" size="sm" disabled={disabled || busy} onClick={run}>
      {busy ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Download aria-hidden="true" className="h-3.5 w-3.5" />} {t("reports.exportCsv")}
    </Button>
  );
}
