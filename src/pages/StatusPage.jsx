import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, WifiOff, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/app/kit";
import { usePageHead } from "@/hooks/usePageHead";
import { NOINDEX } from "@/lib/seo";
import { endpointUrl } from "@/lib/errorReporting";
import { fetchHealth, interpretHealth, RECHECK_EVERY_MS } from "@/lib/statusModel";
import { cn } from "@/lib/utils";
import { BRAND } from "@/lib/brand";
import { BrandMark } from "@/components/brand/BrandMark";
import { Trans, useTranslation } from "@/i18n/react";
import { formatTime } from "@/i18n/format";

const OVERALL = {
  ok: { Icon: CheckCircle2, tone: "text-emerald-400", ring: "border-emerald-500/25 bg-emerald-500/10" },
  degraded: { Icon: AlertTriangle, tone: "text-amber-400", ring: "border-amber-500/25 bg-amber-500/10" },
  down: { Icon: XCircle, tone: "text-red-400", ring: "border-red-500/25 bg-red-500/10" },
  offline: { Icon: WifiOff, tone: "text-ink-3", ring: "border-line-2 bg-surface-3" },
};

const ROW_TONE = { ok: "green", problem: "red", unknown: "neutral" };

const clock = (date) => formatTime(date, { hour: "numeric", minute: "2-digit", second: "2-digit" });

/** Public page (no sign-in): is the app up right now? Asks the healthz endpoint and re-checks every minute. */
export default function StatusPage() {
  const { t } = useTranslation("pages");
  usePageHead({ title: t("misc.status.head_title", { brand: BRAND.name }), description: "", path: "/status", robots: NOINDEX, canonical: false, image: "" }, "/status");

  const [view, setView] = useState(null);
  const [checkedAt, setCheckedAt] = useState(null);
  const [checking, setChecking] = useState(true);
  const lastRun = useRef(0);
  const running = useRef(false);

  const check = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setChecking(true);
    const answer = await fetchHealth(endpointUrl("systemHealth"));
    lastRun.current = Date.now();
    setView(interpretHealth({ ...answer, online: typeof navigator === "undefined" ? true : navigator.onLine !== false }));
    setCheckedAt(new Date());
    setChecking(false);
    running.current = false;
  }, []);

  useEffect(() => {
    check();
    const timer = setInterval(() => { if (document.visibilityState === "visible") check(); }, RECHECK_EVERY_MS);
    // Coming back to the tab (or back online) after a while: do not show a stale answer.
    const refreshIfStale = () => { if (document.visibilityState === "visible" && Date.now() - lastRun.current > RECHECK_EVERY_MS) check(); };
    document.addEventListener("visibilitychange", refreshIfStale);
    window.addEventListener("online", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshIfStale);
      window.removeEventListener("online", check);
    };
  }, [check]);

  const overall = view ? OVERALL[view.overall] : null;

  return (
    <main className="flex min-h-screen flex-col items-center bg-canvas px-4 py-10 sm:py-16">
      <div className="w-full max-w-xl">
        <header className="mb-6 flex items-center justify-between gap-3">
          <Link to="/" className="flex items-center gap-2 rounded-lg text-[14px] font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60">
            <BrandMark size={22} />
            {BRAND.name}
          </Link>
          <Button variant="outline" size="sm" onClick={check} disabled={checking}>
            {checking ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />}
            {checking ? t("misc.status.checking") : t("misc.status.check_again")}
          </Button>
        </header>

        <section className="panel p-5 sm:p-6" aria-labelledby="status-title">
          <p className="eyebrow">{t("misc.status.eyebrow")}</p>
          <div className="mt-3 flex items-start gap-3" role="status" aria-live="polite">
            <div className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-lg border", overall ? overall.ring : "border-line bg-surface-2")}>
              {overall
                ? <overall.Icon aria-hidden="true" className={cn("h-5 w-5", overall.tone)} />
                : <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin text-ink-3" />}
            </div>
            <div className="min-w-0">
              <h1 id="status-title" className="text-[20px] font-semibold leading-7 tracking-[-0.02em] text-ink">
                {view ? view.headline : t("misc.status.checking_app")}
              </h1>
              <p className="mt-1 text-[13.5px] leading-5 text-ink-3">
                {view ? view.detail : t("misc.status.checking_body")}
              </p>
            </div>
          </div>
        </section>

        <section className="panel mt-3" aria-label={t("misc.status.what")}>
          <ul className="divide-y divide-line">
            {(view ? view.rows : []).map((r) => (
              <li key={r.key} className="flex items-center justify-between gap-4 px-5 py-3.5">
                <div className="min-w-0">
                  <p className="text-[13.5px] font-medium text-ink">{r.label}</p>
                  <p className="mt-0.5 text-[12.5px] text-ink-3">{r.description}</p>
                  {r.note ? <p className="mt-0.5 text-[12.5px] tabular-nums text-ink-3">{r.note}</p> : null}
                </div>
                <StatusPill tone={ROW_TONE[r.state]} className="shrink-0">{t(`misc.status.pill.${r.state}`)}</StatusPill>
              </li>
            ))}
            {!view && ["website", "functions", "firestore"].map((key) => (
              <li key={key} className="flex items-center justify-between gap-4 px-5 py-3.5">
                <p className="text-[13.5px] font-medium text-ink">{t(`misc.status.row_${key}`)}</p>
                <StatusPill tone="neutral" dot={false} className="shrink-0">{t("misc.status.checking")}</StatusPill>
              </li>
            ))}
          </ul>
        </section>

        <p className="mt-4 text-center text-[12.5px] text-ink-3">
          {checkedAt ? <Trans t={t} i18nKey="misc.status.last_checked" values={{ time: clock(checkedAt) }} components={{ time: <span className="tabular-nums text-ink-2" /> }} /> : null}{checkedAt ? " " : null}
          {t("misc.status.every_minute")}
        </p>

        <nav aria-label={t("misc.status.other_pages")} className="mt-6 flex items-center justify-center gap-2">
          <Button variant="outline" size="sm" asChild><Link to="/">{t("misc.status.home")}</Link></Button>
          <Button variant="outline" size="sm" asChild><Link to="/login">{t("misc.status.sign_in")}</Link></Button>
        </nav>
      </div>
    </main>
  );
}
