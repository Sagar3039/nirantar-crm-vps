/**
 * An AI insight panel (docs/vps/AI_ASSIST.md): contact summary, deal insights, the dashboard's daily briefing.
 * Runs only when the person clicks Generate (each run is metered), then shows the result with Refresh.
 *
 * Props: kind ("contact_summary" | "deal_insights" | "daily_briefing"), accountId, contactId, dealId, records (facts
 * the page shows, sent for Firestore sub-accounts; Postgres sub-accounts load their own), title, className.
 */
import React, { useEffect, useRef, useState } from "react";
import { Loader2, RotateCcw, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { errorText } from "@/lib/aiAssistModel";
import { runAiAction } from "@/lib/aiAssistApi";
import { useAiAssistStatus } from "./useAiAssist";
import { useTranslation } from "@/i18n/react";

// Titles and intros: ai:assist.insight.titles.<kind> / assist.insight.intro.<kind>.
const RISK = { low: "text-emerald-300", medium: "text-amber-300", high: "text-red-300" };

export default function AiInsightCard({ kind, accountId, contactId, dealId, records, title, className = "" }) {
  const { t } = useTranslation("ai");
  const { flag, accountId: acc, reason } = useAiAssistStatus(accountId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const abortRef = useRef(null);
  const key = `${kind}:${contactId || ""}:${dealId || ""}`;
  useEffect(() => { abortRef.current?.abort(); setResult(null); setError(""); }, [key]);
  useEffect(() => () => abortRef.current?.abort(), []);
  if (!flag || !acc) return null;

  const run = async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusy(true);
    setError("");
    try {
      // the server reads the records itself (every sub-account is on the VPS): the page's copies are not sent
      const body = { action: kind, surface: kind === "deal_insights" ? "opportunities" : kind === "daily_briefing" ? "dashboard" : "contacts", contactId, dealId };
      const out = await runAiAction(acc, body, { signal: ctrl.signal });
      if (out.status === "refused") setError(out.message);
      else setResult(out.result || null);
    } catch (err) {
      if (err?.name !== "AbortError") setError(errorText(err));
    } finally {
      if (abortRef.current === ctrl) setBusy(false);
    }
  };

  return (
    <section className={cn("rounded-xl border border-line bg-surface-1 p-4", className)} aria-label={title || t(`assist.insight.titles.${kind}`)} aria-busy={busy}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-ink"><Sparkles aria-hidden="true" className="h-4 w-4 text-ink-3" />{title || t(`assist.insight.titles.${kind}`)}</h3>
        <Button size="sm" variant={result ? "ghost" : "outline"} disabled={busy || Boolean(reason)} title={reason || undefined} onClick={run}>
          {busy ? <Loader2 aria-hidden="true" className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : result ? <RotateCcw aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" /> : null}
          {busy ? t("assist.insight.working") : result ? t("common:actions.refresh") : t("assist.insight.generate")}
        </Button>
      </div>
      {reason && !result ? <p className="mt-1.5 text-[12.5px] text-ink-3">{reason}</p> : null}
      {!reason && !result && !busy && !error ? <p className="mt-1.5 text-[12.5px] text-ink-3">{kind === "daily_briefing" ? t("assist.insight.intro.daily_briefing") : kind === "deal_insights" ? t("assist.insight.intro.deal_insights") : t("assist.insight.intro.contact_summary")}</p> : null}
      {error && <p role="alert" className="mt-1.5 text-[12.5px] text-red-300">{error}</p>}
      {result && <Result kind={kind} r={result} />}
    </section>
  );
}

function Result({ kind, r }) {
  const { t } = useTranslation("ai");
  return (
    <div className="mt-2 space-y-2 text-[13px] text-ink-2" aria-live="polite">
      {kind === "daily_briefing" && r.headline ? <p className="font-medium text-ink">{r.headline}</p> : null}
      {r.summary ? <p>{r.summary}</p> : null}
      {kind === "deal_insights" && (
        <p className="text-[12.5px]"><span className="text-ink-3">{t("assist.insight.risk")} </span><span className={cn("font-medium capitalize", RISK[r.risk_level])}>{RISK[r.risk_level] ? t(`assist.insight.risk_levels.${r.risk_level}`) : r.risk_level}</span></p>
      )}
      {kind === "deal_insights" && r.next_step ? <p className="text-[12.5px]"><span className="text-ink-3">{t("assist.insight.next_step")} </span>{r.next_step}</p> : null}
      {kind === "daily_briefing" && r.priorities?.length > 0 && (
        <ol className="list-decimal space-y-1 pl-5">{r.priorities.map((p, i) => <li key={i}><span className="font-medium text-ink">{p.title}</span>{p.detail ? ` — ${p.detail}` : ""}</li>)}</ol>
      )}
      <Items title={t("assist.insight.highlights")} items={r.highlights} />
      <Items title={t("assist.insight.open_items")} items={r.open_items} />
      <Items title={t("assist.insight.risks")} items={r.risks} />
      <Items title={t("assist.insight.watch_out")} items={r.watch_out} />
      <Items title={t("assist.insight.next_steps")} items={kind === "deal_insights" ? r.next_steps : r.next_steps} />
      <p className="text-[11.5px] text-ink-4">{t("assist.insight.note")}</p>
    </div>
  );
}

function Items({ title, items }) {
  if (!Array.isArray(items) || !items.length) return null;
  return (
    <div>
      <p className="mb-0.5 text-[12px] font-medium text-ink-3">{title}</p>
      <ul className="list-disc space-y-0.5 pl-5">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  );
}
