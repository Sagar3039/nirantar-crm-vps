import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, RefreshCw, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, StatusPill } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { getPlatformHealth } from "@/lib/agencyApi";
import { catalog as loadCatalog } from "@/lib/billingApi";
import { overviewCards, overviewProblems, relativeTime } from "@/lib/platformSettingsModel";
import ChangeHistorySection from "./ChangeHistorySection";

/**
 * Overview: the health of every platform service at a glance (platformHealth + the billing catalog), what needs
 * attention first, and the latest setting changes. Each card opens its section.
 */
export default function OverviewSection({ onOpen }) {
  const [health, setHealth] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [state, setState] = useState({ loading: true, error: "" });

  const load = useCallback(async () => {
    setState({ loading: true, error: "" });
    const [h, c] = await Promise.allSettled([getPlatformHealth(), loadCatalog()]);
    setHealth(h.status === "fulfilled" ? h.value : null);
    setCatalog(c.status === "fulfilled" ? c.value : null);
    setState({ loading: false, error: h.status === "rejected" ? h.reason?.message || "The platform status could not be loaded." : "" });
  }, []);

  useEffect(() => { load(); }, [load]);

  const cards = overviewCards({ health, catalog });
  const problems = state.loading ? [] : overviewProblems({ health, cards });
  const checked = health?.checked_at ? relativeTime(health.checked_at) : "";

  return (
    <div className="flex flex-col gap-6">
      <Section
        title="Overview"
        description="The state of every platform service. Amber works with a limit (test mode, sandbox); red needs fixing."
        actions={(
          <>
            {checked && !state.loading && <span className="hidden text-[12px] text-ink-4 sm:inline">Checked {checked}</span>}
            <Button type="button" size="sm" variant="outline" onClick={load} disabled={state.loading}>
              <RefreshCw aria-hidden="true" className={state.loading ? "animate-spin motion-reduce:animate-none" : undefined} /> {state.loading ? "Checking…" : "Check Again"}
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
          {!state.loading && (
            problems.length ? (
              <ul aria-label="Needs attention" className="divide-y divide-line">
                {problems.map((p) => (
                  <li key={p.id} className="flex items-start gap-3 px-5 py-3">
                    {p.tone === "red"
                      ? <XCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                      : <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />}
                    <p className="min-w-0 flex-1 text-[13px] leading-5 text-ink-2"><span className="sr-only">{p.tone === "red" ? "Problem: " : "Warning: "}</span>{p.text}</p>
                    {p.section && <Button type="button" size="sm" variant="ghost" onClick={() => onOpen(p.section)} className="shrink-0">Fix</Button>}
                  </li>
                ))}
              </ul>
            ) : !state.error && (
              <p className="flex items-center gap-2 px-5 py-3 text-[13px] text-ink-2">
                <CheckCircle2 aria-hidden="true" className="h-4 w-4 text-emerald-400" /> Nothing needs your attention.
              </p>
            )
          )}
        </div>
      </Section>

      <ul aria-label="Services" aria-busy={state.loading} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((c) => {
          const body = (
            <>
              <span className="flex items-center justify-between gap-3">
                <span className="text-[12.5px] font-medium text-ink-3">{c.label}</span>
                {c.section && <ArrowRight aria-hidden="true" className="h-3.5 w-3.5 text-ink-4 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />}
              </span>
              <span className="mt-2 block">
                {state.loading
                  ? <span className="block h-5 w-24 animate-pulse rounded-full bg-surface-3 motion-reduce:animate-none" />
                  : <StatusPill tone={c.tone}>{c.status}</StatusPill>}
              </span>
              <span className="mt-2 block text-[12.5px] leading-5 text-ink-3 [text-wrap:pretty]">{state.loading ? " " : c.detail}</span>
            </>
          );
          return (
            <li key={c.id} className="min-w-0">
              {c.section ? (
                <button type="button" onClick={() => onOpen(c.section)} className={cn("panel panel-hover group block h-full w-full p-4 text-left")} aria-label={state.loading ? `${c.label}: checking` : `${c.label}: ${c.status}. ${c.detail} Open settings.`}>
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
  const checks = Array.isArray(watchdog.checks) ? watchdog.checks : [];
  const failing = checks.filter((c) => !c.ok && !c.disabled);
  return (
    <Section
      title="Data watchdog"
      description="Daily checks on the last 48 hours of data (new contacts, texts, media, jobs). A failing check e-mails the platform alert address once a day."
      actions={watchdog.checked_at ? <span className="text-[12px] text-ink-4">Checked {relativeTime(watchdog.checked_at)}</span> : null}
      flush
    >
      <div className="border-t border-line">
        {failing.length ? (
          <ul aria-label="Data watchdog findings" className="divide-y divide-line">
            {failing.map((c) => (
              <li key={c.id} className="flex items-start gap-3 px-5 py-3">
                <AlertTriangle aria-hidden="true" className={cn("mt-0.5 h-4 w-4 shrink-0", c.logOnly ? "text-ink-4" : "text-amber-400")} />
                <p className="min-w-0 flex-1 text-[13px] leading-5 text-ink-2">
                  {c.title}: {c.error ? "the check could not run" : c.count}
                  {c.accounts?.length ? <span className="text-ink-3"> ({c.accounts.map((a) => `${a.name} ${a.count}`).join(", ")})</span> : null}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="flex items-center gap-2 px-5 py-3 text-[13px] text-ink-2">
            <CheckCircle2 aria-hidden="true" className="h-4 w-4 text-emerald-400" /> Every data check passed.
          </p>
        )}
      </div>
    </Section>
  );
}
