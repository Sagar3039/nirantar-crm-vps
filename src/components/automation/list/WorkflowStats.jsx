/** Overview tab of the Workflows page: totals, the busiest workflows and the failures of the last 7 days. */
import { useMemo } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, RotateCcw, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, StatCard, StatGrid, EmptyState } from "@/components/app/kit";
import { SkeletonInline, SkeletonList } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";
import { StatusPill, formatDateTime } from "@/components/automation/ui";
import { isPublished } from "@/components/automation/workflowModel";
import { workflowCounts } from "./workflowListModel.js";
import { isFailedRun } from "./workflowData.js";

const WEEK = 7 * 86400000;

/**
 * props: accountId, workflows (not deleted), runs (recent runs or null while loading), runsError, onReload,
 *        reviewCount, onShowReview
 */
export default function WorkflowStats({ accountId, workflows, runs, runsError, onReload, reviewCount, onShowReview }) {
  const { t } = useTranslation("automation");
  const totals = useMemo(() => workflows.reduce((acc, w) => {
    const c = workflowCounts(w);
    acc.enrolled += c.enrolled; acc.active += c.active; acc.completed += c.completed; acc.goal += c.goal;
    if (isPublished(w)) acc.published += 1;
    return acc;
  }, { enrolled: 0, active: 0, completed: 0, goal: 0, published: 0 }), [workflows]);

  const weekAgo = new Date(Date.now() - WEEK).toISOString();
  const week = useMemo(() => (runs || []).filter((r) => String(r.created_at || "") >= weekAgo), [runs, weekAgo]);
  const failures = useMemo(() => week.filter(isFailedRun), [week]);
  const byId = useMemo(() => Object.fromEntries(workflows.map((w) => [w.id, w])), [workflows]);

  const top = useMemo(() => {
    const recent = {};
    for (const r of week) if (r.automation_id) recent[r.automation_id] = (recent[r.automation_id] || 0) + 1;
    return [...workflows]
      .map((w) => ({ w, total: workflowCounts(w).enrolled, recent: recent[w.id] || 0 }))
      .filter((x) => x.total > 0 || x.recent > 0)
      .sort((a, b) => b.total - a.total || b.recent - a.recent)
      .slice(0, 8);
  }, [workflows, week]);
  const max = Math.max(1, ...top.map((x) => x.total));

  const builder = (id, tab) => `/account/${accountId}/automation/${id}${tab ? `?tab=${tab}` : ""}`;

  return (
    <>
      <StatGrid>
        <StatCard label={t("list.stats.workflows")} value={workflows.length} hint={t("list.stats.split", { published: totals.published, draft: workflows.length - totals.published })} />
        <StatCard label={t("list.stats.enrolled")} value={formatNumber(totals.enrolled)} hint={t("list.stats.activeNow", { n: formatNumber(totals.active) })} />
        <StatCard label={t("list.stats.completed")} value={`${formatNumber(totals.completed)} · ${formatNumber(totals.goal)}`} hint={t("list.stats.allTime")} />
        <StatCard label={t("list.stats.failed")} value={runs || runsError ? (runs ? failures.length : "…") : <SkeletonInline className="w-10" />} hint={t("list.stats.week", { n: runs ? week.length : "…" })} />
      </StatGrid>

      {reviewCount > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-200">
          <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
          <span className="flex-1">{t("list.stats.review", { count: reviewCount })}</span>
          <Button size="sm" variant="outline" onClick={onShowReview}>{t("list.stats.showThem")}</Button>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title={t("list.stats.top")} description={t("list.stats.topBody")} flush>
          {top.length === 0 ? (
            <EmptyState compact icon={Zap} title={t("list.stats.noEnrollments")} body={t("list.stats.noEnrollmentsBody")} />
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {top.map(({ w, total, recent }) => (
                <li key={w.id} className="px-5 py-2.5">
                  <div className="flex items-center gap-3 text-[13px]">
                    <Link to={builder(w.id)} className="min-w-0 flex-1 truncate font-medium text-ink underline-offset-2 hover:underline">{w.name || t("list.stats.untitled")}</Link>
                    <StatusPill status={isPublished(w) ? "published" : "draft"}>{isPublished(w) ? t("list.stats.published") : t("list.stats.draft")}</StatusPill>
                    <span className="w-16 text-right tabular-nums text-ink-2">{total.toLocaleString()}</span>
                    <span className="w-12 text-right tabular-nums text-ink-3" title={t("list.stats.last7")}>+{recent}</span>
                  </div>
                  <div className="mt-1.5 h-1 rounded-full bg-surface-3" aria-hidden="true"><div className="h-1 rounded-full bg-primary/70" style={{ width: `${Math.max(2, Math.round((total / max) * 100))}%` }} /></div>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section
          title={t("list.stats.failures")}
          description={t("list.stats.failuresBody")}
          actions={<Button variant="ghost" size="sm" onClick={onReload} aria-label={t("list.stats.reload")}><RotateCcw aria-hidden="true" className="!size-3.5" /></Button>}
          flush
        >
          {runsError ? (
            <EmptyState compact icon={Zap} title={t("list.stats.loadFailed")} body={t("list.stats.loadFailedBody")} />
          ) : !runs ? (
            <SkeletonList rows={4} avatar={false} label={t("list.stats.loading")} className="border-t border-line" />
          ) : failures.length === 0 ? (
            <EmptyState compact icon={Zap} title={t("list.stats.noFailed")} body={t("list.stats.noFailedBody")} />
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {failures.slice(0, 25).map((r) => {
                const message = (r.steps || []).filter((s) => s.status === "failed").map((s) => s.message).filter(Boolean).join(" · ");
                return (
                  <li key={r.id} className="px-5 py-2.5 text-[13px]">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      {r.automation_id ? (
                        <Link to={builder(r.automation_id, "logs")} className="font-medium text-ink underline-offset-2 hover:underline">{byId[r.automation_id]?.name || r.automation_name || t("list.stats.workflow")}</Link>
                      ) : <span className="font-medium text-ink">{r.automation_name || t("list.stats.workflow")}</span>}
                      {r.contact_id ? (
                        <Link to={`/account/${accountId}/contacts/${r.contact_id}`} className="text-ink-2 underline-offset-2 hover:underline">{r.contact_name || t("list.stats.contact")}</Link>
                      ) : <span className="text-ink-2">{r.contact_name || "—"}</span>}
                      <span className="ml-auto text-[12px] tabular-nums text-ink-3">{formatDateTime(r.created_at)}</span>
                    </div>
                    {message && <p className="mt-0.5 line-clamp-2 text-[12px] text-red-300/90">{message}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      </div>
    </>
  );
}
