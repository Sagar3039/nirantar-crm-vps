/**
 * One dashboard widget: its title and its numbers as a number, a line / column chart over time, bars, a donut with its
 * list, a funnel, a table, or the person's own text. What the numbers are: server/src/dashboards/metrics.js.
 */
import { useId } from "react";
import { AlertCircle, Lock } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { tick, tooltipProps } from "@/components/marketing/reporting/ReportViews";
import { formatMoney } from "@/lib/pipelineOps";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatDate, formatNumber } from "@/i18n/format";
import { cn } from "@/lib/utils";
import { Skeleton, SkeletonChart, SkeletonGroup } from "@/components/ui/skeleton";
import { HEIGHT_CLASS, METRICS, NOT_IN_RANGE } from "./widgetCatalog";

/** Good / bad outcomes keep their colours; everything else takes the next one of the list. */
const KEY_COLORS = { won: "#10b981", __won: "#10b981", lost: "#ef4444", abandoned: "#94a3b8", overdue: "#ef4444", answered: "#10b981", missed: "#ef4444", showed: "#10b981", completed: "#10b981", no_show: "#ef4444", cancelled: "#94a3b8", churned: "#ef4444", customer: "#10b981" };
const COLORS = ["#2563eb", "hsl(var(--chart-pale))", "#0ea5e9", "#14b8a6", "hsl(var(--chart-quiet))", "#1e40af", "#f59e0b"];
const DONUT_PARTS = 7;
const MONEY_COLUMNS = new Set(["amount"]);
const colorOf = (key, i) => KEY_COLORS[key] || COLORS[i % COLORS.length];

/** The name of a row the server left to us (a status, a channel, an empty source). */
function rowLabel(metric, row) {
  if (row.label) return row.label;
  if (row.key === "__won") return tr("dashboard:custom.rows.won");
  if (row.key === "__none") return tr("dashboard:custom.rows.no_stage");
  if (row.key === "__rest") return tr("dashboard:custom.rows.rest");
  if (row.key === "") return tr("dashboard:custom.rows.unknown");
  if (metric === "appointments") return tr(`dashboard:range.status.${row.key}`, { defaultValue: row.key });
  return tr(`dashboard:custom.rows.${row.key}`, { defaultValue: row.key });
}

export const widgetTitle = (w) => w.title || tr(`dashboard:custom.metric.${w.metric}`);

function useFormats(currency) {
  const { t } = useTranslation("dashboard");
  const show = (v, unit, own) => {
    if (v === null || v === undefined) return t("custom.no_value");
    if (unit === "money") return formatMoney(v, own || currency || "USD");
    return unit === "percent" ? t("range.percent", { n: formatNumber(v) }) : formatNumber(v);
  };
  return { t, show, column: (col, row) => show(row[col] || 0, MONEY_COLUMNS.has(col) ? "money" : "count", row.currency) };
}

const Nothing = ({ children }) => <p className="grid h-full place-items-center px-4 text-center text-[12.5px] text-ink-3">{children}</p>;

function NumberWidget({ w, data, f }) {
  const { t, show } = f;
  const hint = data.unit === "percent" ? t("custom.hint.won_of", { won: formatNumber(data.won), n: formatNumber(data.count) })
    : w.metric === "payments" ? t("custom.hint.payments", { n: formatNumber(data.count) })
      : data.unit === "money" ? t("custom.hint.opportunities", { n: formatNumber(data.count) }) : "";
  const others = (data.amounts || []).slice(1);
  return (
    <div className="flex h-full flex-col justify-center">
      <p className="stat-value text-[26px] font-semibold leading-8 tracking-[-0.02em] tabular-nums text-ink">{show(data.value, data.unit, data.currency)}</p>
      {others.map((a) => <p key={a.currency} className="text-[13px] font-medium tabular-nums text-ink-2">{show(a.value, "money", a.currency)}</p>)}
      {hint && <p className="mt-1 text-[12px] text-ink-3">{hint}</p>}
    </div>
  );
}

/** "2026-06-10" as a day / month of the person's language (no time zone: it already is their day). */
function stepLabel(step, bucket) {
  const [y, m, d] = step.split("-").map(Number);
  return formatDate(new Date(y, m - 1, d), bucket === "month" ? { month: "short", year: "2-digit" } : { month: "short", day: "numeric" });
}

function TimeWidget({ w, data, f }) {
  const { t, show } = f;
  const money = data.unit === "money";
  const total = data.points.reduce((n, p) => n + p.value, 0);
  const points = data.points.map((p) => ({ ...p, label: stepLabel(p.t, data.bucket) }));
  const name = tr(`dashboard:custom.metric.${w.metric}`);
  const value = (v) => show(v, data.unit, data.currency);
  const Chart = w.chart === "line" ? LineChart : BarChart;
  return (
    <div className="flex h-full flex-col">
      <p className="text-[12.5px] text-ink-3">{t("custom.total", { value: value(total) })}</p>
      {data.left_out?.length > 0 && <p className="text-[12px] text-ink-3">{t("custom.left_out", { currency: data.currency, others: data.left_out.join(", ") })}</p>}
      <div className="mt-2 min-h-0 flex-1" role="img" aria-label={t("custom.chart_label", { title: widgetTitle(w), value: value(total) })}>
        <ResponsiveContainer width="100%" height="100%">
          <Chart data={points} margin={{ top: 6, right: 8, left: money ? 0 : -16, bottom: 0 }}>
            <CartesianGrid stroke="hsl(var(--line))" vertical={false} />
            <XAxis dataKey="label" tick={tick} tickLine={false} axisLine={false} minTickGap={24} dy={4} />
            <YAxis tick={tick} tickLine={false} axisLine={false} width={money ? 64 : 48} allowDecimals={money} tickFormatter={(v) => (money ? formatMoney(v, data.currency || f.currency || "USD", { compact: true }) : formatNumber(v))} />
            <Tooltip {...tooltipProps} formatter={(v) => [value(v), name]} />
            {w.chart === "line"
              ? <Line type="monotone" dataKey="value" stroke="#2563eb" strokeWidth={2} dot={points.length < 3} isAnimationActive={false} />
              : <Bar dataKey="value" fill="#2563eb" radius={[4, 4, 0, 0]} maxBarSize={40} isAnimationActive={false} />}
          </Chart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function BarsWidget({ w, data, f }) {
  const max = Math.max(1, ...data.rows.map((r) => r[data.main]));
  const second = data.columns.find((c) => c !== data.main && c === (data.main === "amount" ? "count" : "amount"));
  const first = data.rows[0]?.[data.main] || 0;
  return (
    <ul className="space-y-2.5">
      {data.rows.map((r, i) => (
        <li key={r.key} className="text-[12.5px]">
          <div className="flex justify-between gap-3">
            <span className="min-w-0 truncate text-ink-2">{rowLabel(w.metric, r)}</span>
            <span className="shrink-0 tabular-nums text-ink-3">
              <span className="font-medium text-ink">{f.column(data.main, r)}</span>
              {second ? ` · ${f.column(second, r)}` : ""}
              {w.chart === "funnel" && i > 0 && first > 0 ? ` · ${f.t("range.percent", { n: formatNumber(Math.round((r[data.main] / first) * 100)) })}` : ""}
            </span>
          </div>
          <div aria-hidden="true" className={cn("mt-1 h-2 rounded-full bg-surface-3", w.chart === "funnel" && "flex justify-center bg-transparent")}>
            <div className="h-2 rounded-full" style={{ width: `${(r[data.main] / max) * 100}%`, backgroundColor: KEY_COLORS[r.key] || "#2563eb" }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function DonutWidget({ w, data, f }) {
  const rows = data.rows.filter((r) => r[data.main] > 0).sort((a, b) => b[data.main] - a[data.main]);
  const rest = rows.slice(DONUT_PARTS);
  const parts = rest.length > 1 ? [...rows.slice(0, DONUT_PARTS), { key: "__rest", label: null, [data.main]: rest.reduce((n, r) => n + r[data.main], 0) }] : rows;
  const total = parts.reduce((n, r) => n + r[data.main], 0);
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 sm:flex-row sm:items-center">
      <div className="relative h-36 w-full shrink-0 sm:h-full sm:max-h-52 sm:w-2/5" aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={parts} dataKey={data.main} nameKey="key" innerRadius="62%" outerRadius="92%" paddingAngle={2} stroke="none" isAnimationActive={false}>
              {parts.map((r, i) => <Cell key={r.key} fill={colorOf(r.key, i)} />)}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        <span className="pointer-events-none absolute inset-0 grid place-items-center text-[15px] font-semibold tabular-nums text-ink">{f.column(data.main, { [data.main]: total })}</span>
      </div>
      <ul className="min-w-0 flex-1 space-y-1.5 self-center text-[12.5px]">
        {parts.map((r, i) => (
          <li key={r.key} className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-2 text-ink-2">
              <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: colorOf(r.key, i) }} />
              <span className="truncate">{rowLabel(w.metric, r)}</span>
            </span>
            <span className="shrink-0 tabular-nums text-ink">{f.column(data.main, r)} <span className="text-ink-3">{f.t("range.percent", { n: formatNumber(Math.round((r[data.main] / total) * 100)) })}</span></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TableWidget({ w, data, f }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b border-line text-left text-[12px] text-ink-3">
            <th scope="col" className="py-1.5 pr-3 font-medium">{f.t("custom.column.name")}</th>
            {data.columns.map((c) => <th key={c} scope="col" className="whitespace-nowrap py-1.5 pl-3 text-right font-medium">{f.t(`custom.column.${c}`)}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {data.rows.map((r) => (
            <tr key={r.key}>
              <th scope="row" className="max-w-[220px] truncate py-1.5 pr-3 text-left font-normal text-ink-2">{rowLabel(w.metric, r)}</th>
              {data.columns.map((c) => <td key={c} className="whitespace-nowrap py-1.5 pl-3 text-right tabular-nums text-ink">{f.column(c, r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Failed({ code }) {
  const { t } = useTranslation("dashboard");
  const noAccess = code === "permission-denied";
  const Icon = noAccess ? Lock : AlertCircle;
  return (
    <div role={noAccess ? undefined : "alert"} className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-[12.5px] text-ink-3">
      <Icon aria-hidden="true" className="h-4 w-4" />
      <p>{noAccess ? t("custom.no_access") : code === "not-found" ? t("custom.no_pipeline") : t("custom.widget_failed")}</p>
    </div>
  );
}

/** The outline of a widget whose numbers are on their way. */
function Waiting({ w, label }) {
  const charts = METRICS[w.metric]?.charts || [];
  if (w.chart === "number") return <SkeletonGroup label={label} className="flex h-full flex-col justify-center gap-3"><Skeleton className="h-6 w-28" /><Skeleton className="h-2.5 w-36 opacity-60" /></SkeletonGroup>;
  if (w.chart === "line" || (w.chart === "bar" && charts.includes("line") && !charts.includes("donut"))) return <SkeletonChart label={label} className="h-full" />;
  const lines = ["w-2/5", "w-3/5", "w-1/3", "w-1/2"];
  if (w.chart === "donut") {
    return (
      <SkeletonGroup label={label} className="flex h-full items-center gap-6">
        <div className="relative h-36 w-36 shrink-0"><Skeleton className="h-full w-full rounded-full" /><span className="absolute inset-[22px] rounded-full bg-surface-1" /></div>
        <div className="min-w-0 flex-1 space-y-3">{lines.map((l) => <div key={l} className="flex justify-between gap-3"><Skeleton className={cn("h-2.5", l)} /><Skeleton className="h-2.5 w-8" /></div>)}</div>
      </SkeletonGroup>
    );
  }
  return (
    <SkeletonGroup label={label} className="flex flex-col gap-3.5">
      {lines.map((l) => (
        <div key={l} className="space-y-2">
          <div className="flex justify-between gap-3"><Skeleton className={cn("h-2.5", l)} /><Skeleton className="h-2.5 w-12" /></div>
          {w.chart !== "table" && <Skeleton className="h-2 w-full rounded-full opacity-60" />}
        </div>
      ))}
    </SkeletonGroup>
  );
}

function Body({ w, result, f }) {
  const { t } = f;
  if (w.metric === "text") return w.text ? <p className="whitespace-pre-wrap break-words text-[13.5px] leading-5 text-ink-2">{w.text}</p> : <Nothing>{t("custom.no_text")}</Nothing>;
  if (!result) return <Waiting w={w} label={t("common:status.loading")} />;
  if (result.error) return <Failed code={result.error.code} />;
  const { data } = result;
  if (data.kind === "number") return <NumberWidget w={w} data={data} f={f} />;
  const empty = data.kind === "series" ? data.points.every((p) => !p.value) : data.rows.every((r) => data.columns.every((c) => !r[c]));
  if (empty) return <Nothing>{NOT_IN_RANGE.has(w.metric) ? t("custom.nothing_now") : t("custom.nothing")}</Nothing>;
  if (data.kind === "series") return <TimeWidget w={w} data={data} f={f} />;
  if (w.chart === "table") return <TableWidget w={w} data={data} f={f} />;
  return w.chart === "donut" ? <DonutWidget w={w} data={data} f={f} /> : <BarsWidget w={w} data={data} f={f} />;
}

export default function WidgetView({ widget: w, result, currency }) {
  const formats = useFormats(currency);
  const { t } = formats;
  const id = useId();
  const pipeline = result?.data?.pipeline;
  const note = [pipeline, NOT_IN_RANGE.has(w.metric) ? t("custom.right_now") : ""].filter(Boolean).join(" · ");
  const heading = w.metric !== "text" || w.title;
  return (
    <section aria-labelledby={heading ? id : undefined} data-widget={w.metric} className={cn("panel flex min-w-0 flex-col", HEIGHT_CLASS[w.height] || HEIGHT_CLASS.medium)}>
      {heading && (
        <header className="px-5 pb-2 pt-4">
          <h2 id={id} className="truncate text-[14px] font-semibold text-ink">{widgetTitle(w)}</h2>
          {note && <p className="truncate text-[12px] text-ink-3">{note}</p>}
        </header>
      )}
      <div className={cn("min-h-0 flex-1 overflow-y-auto px-5 pb-4", !heading && "pt-4")}>
        <Body w={w} result={result} f={{ ...formats, currency }} />
      </div>
    </section>
  );
}
