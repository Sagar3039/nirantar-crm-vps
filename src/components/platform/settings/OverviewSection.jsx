import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, RefreshCw, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, StatusPill } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { getPlatformHealth } from "@/lib/agencyApi";
import { catalog as loadCatalog } from "@/lib/billingApi";
import { overviewCards, overviewProblems, relativeTime } from "@/lib/platformSettingsModel";
import ChangeHistorySection from "./ChangeHistorySection";
import { useTranslation } from "@/i18n/react";

/**
 * Overview: the health of every platform service at a glance (platformHealth + the billing catalog), what needs
 * attention first, and the latest setting changes. Each card opens its section.
 */
export default function OverviewSection({ onOpen }) {
  const { t } = useTranslation("platform");
  const { t: tm } = useTranslation("settings"); // model texts: settings:platformModel.*
  const [health, setHealth] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [state, setState] = useState({ loading: true, error: "" });

  const load = useCallback(async () => {
    setState({ loading: true, error: "" });
    const [h, c] = await Promise.allSettled([getPlatformHealth(), loadCatalog()]);
    setHealth(h.status === "fulfilled" ? h.value : null);
    setCatalog(c.status === "fulfilled" ? c.value : null);
    setState({ loading: false, error: h.status === "rejected" ? h.reason?.message || t("settings.overview.load_failed") : "" });
  }, [t]);

  useEffect(() => { load(); }, [load]);

  const cards = overviewCards({ health, catalog, t: tm });
  const problems = state.loading ? [] : overviewProblems({ health, cards, t: tm });
  const checked = health?.checked_at ? relativeTime(health.checked_at, Date.now(), tm) : "";

  return (
    <div className="flex flex-col gap-6">
      <Section
        title={t("settings.overview.title")}
        description={t("settings.overview.description")}
        actions={(
          <>
            {checked && !state.loading && <span className="hidden text-[12px] text-ink-4 sm:inline">{t("settings.overview.checked", { when: checked })}</span>}
            <Button type="button" size="sm" variant="outline" onClick={load} disabled={state.loading}>
              <RefreshCw aria-hidden="true" className={state.loading ? "animate-spin motion-reduce:animate-none" : undefined} /> {state.loading ? t("settings.overview.checking") : t("settings.overview.check_again")}
            </Button>
          </>
        )}
        flush
      >
        <div aria-live="polite" className="border-t border-line">
          {state.error && (
            <p role="alert" className="flex items-start gap-2 border-b border-line px-5 py-3 text-[12.5px] text-red-300">
              <XCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" /> {state.error}
            </p>
          )}
          {state.loading ? (
            <SkeletonGroup label={t("settings.overview.checking")} className="flex items-center gap-2 px-5 py-3.5">
              <Skeleton className="h-4 w-4 rounded-full" /><Skeleton className="h-3 w-64 max-w-[70%]" />
            </SkeletonGroup>
          ) : (
            problems.length ? (
              <ul aria-label={t("settings.overview.needs_attention")} className="divide-y divide-line">
                {problems.map((p) => (
                  <li key={p.id} className="flex items-start gap-3 px-5 py-3">
                    {p.tone === "red"
                      ? <XCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                      : <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />}
                    <p className="min-w-0 flex-1 text-[13px] leading-5 text-ink-2"><span className="sr-only">{p.tone === "red" ? t("settings.overview.problem_prefix") : t("settings.overview.warning_prefix")}</span>{p.text}</p>
                    {p.section && <Button type="button" size="sm" variant="ghost" onClick={() => onOpen(p.section)} className="shrink-0">{t("settings.overview.fix")}</Button>}
                  </li>
                ))}
              </ul>
            ) : !state.error && (
              <p className="flex items-center gap-2 px-5 py-3 text-[13px] text-ink-2">
                <CheckCircle2 aria-hidden="true" className="h-4 w-4 text-emerald-400" /> {t("settings.overview.all_good")}
              </p>
            )
          )}
        </div>
      </Section>

      <ul aria-label={t("settings.overview.services")} aria-busy={state.loading} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((c) => {
          const body = (
            <>
              <span className="flex items-center justify-between gap-3">
                <span className="text-[12.5px] font-medium text-ink-3">{c.label}</span>
                {c.section && <ArrowRight aria-hidden="true" className="h-3.5 w-3.5 text-ink-4 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />}
              </span>
              {state.loading ? (
                <SkeletonGroup as="span" label={t("settings.overview.checking")} className="mt-2 block">
                  <Skeleton className="h-5 w-24 rounded-full" />
                  <Skeleton className="mb-1 mt-3.5 h-2.5 w-4/5 opacity-60" />
                </SkeletonGroup>
              ) : (
                <>
                  <span className="mt-2 block"><StatusPill tone={c.tone}>{c.status}</StatusPill></span>
                  <span className="mt-2 block text-[12.5px] leading-5 text-ink-3 [text-wrap:pretty]">{c.detail}</span>
                </>
              )}
            </>
          );
          return (
            <li key={c.id} className="min-w-0">
              {c.section ? (
                <button type="button" onClick={() => onOpen(c.section)} className={cn("panel panel-hover group block h-full w-full p-4 text-left")} aria-label={state.loading ? t("settings.overview.card_checking", { label: c.label }) : t("settings.overview.card_label", { label: c.label, status: c.status, detail: c.detail })}>
                  {body}
                </button>
              ) : (
                <div className="panel h-full p-4">{body}</div>
              )}
            </li>
          );
        })}
      </ul>

      {health?.watchdog && <WatchdogSection watchdog={health.watchdog} />}

      <ChangeHistorySection compact onOpenAll={() => onOpen("history")} />
    </div>
  );
}

/**
 * The daily production watchdog (server/src/ops/watchdog.js): data checks on the last 48 hours of rows. Failing checks
 * with the sub-accounts involved; log-only checks are shown in grey and never count as a problem.
 */
function WatchdogSection({ watchdog }) {
  const { t } = useTranslation("platform");
  const { t: tm } = useTranslation("settings"); // model texts: settings:platformModel.*
  const checks = Array.isArray(watchdog.checks) ? watchdog.checks : [];
  const failing = checks.filter((c) => !c.ok && !c.disabled);
  return (
    <Section
      title={t("settings.overview.watchdog.title")}
      description={t("settings.overview.watchdog.description")}
      actions={watchdog.checked_at ? <span className="text-[12px] text-ink-4">{t("settings.overview.checked", { when: relativeTime(watchdog.checked_at, Date.now(), tm) })}</span> : null}
      flush
    >
      <div className="border-t border-line">
        {failing.length ? (
          <ul aria-label={t("settings.overview.watchdog.findings")} className="divide-y divide-line">
            {failing.map((c) => (
              <li key={c.id} className="flex items-start gap-3 px-5 py-3">
                <AlertTriangle aria-hidden="true" className={cn("mt-0.5 h-4 w-4 shrink-0", c.logOnly ? "text-ink-4" : "text-amber-400")} />
                <p className="min-w-0 flex-1 text-[13px] leading-5 text-ink-2">
                  {c.error ? t("settings.overview.watchdog.could_not_run", { title: c.title }) : t("settings.overview.watchdog.count", { title: c.title, count: c.count })}
                  {c.accounts?.length ? <span className="text-ink-3"> ({c.accounts.map((a) => `${a.name} ${a.count}`).join(", ")})</span> : null}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="flex items-center gap-2 px-5 py-3 text-[13px] text-ink-2">
            <CheckCircle2 aria-hidden="true" className="h-4 w-4 text-emerald-400" /> {t("settings.overview.watchdog.all_passed")}
          </p>
        )}
      </div>
    </Section>
  );
}
