import { useEffect, useState } from "react";
import { Loader2, AlertCircle } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { buildCampaignStats } from "@/lib/campaignStatsModel";
import { pgCampaignStats } from "@/lib/marketingApi";
import { useTranslation } from "@/i18n/react";
import { formatDateTime, formatNumber } from "@/i18n/format";

/** Per-campaign results (the data comes from the VPS API, which checks the caller's access). */
export default function CampaignStatsDialog({ campaign, accountId, onClose }) {
  const { t } = useTranslation("marketing");
  const [state, setState] = useState({ loading: true, error: null, view: null, raw: null });

  useEffect(() => {
    if (!campaign) return undefined;
    let alive = true;
    setState({ loading: true, error: null, view: null, raw: null });
    // GET /v1/accounts/:a/campaigns/:id/stats on the VPS (Firebase-zero: no getCampaignStats function)
    const load = pgCampaignStats(accountId, campaign.id).then((data) => ({ data }));
    load
      .then((res) => { if (alive) setState({ loading: false, error: null, view: buildCampaignStats(res.data), raw: res.data }); })
      .catch((err) => { if (alive) setState({ loading: false, error: err?.message || t("campaigns.stats.loadFailed"), view: null, raw: null }); });
    return () => { alive = false; };
  }, [campaign, accountId, t]);

  const { loading, error, view, raw } = state;
  const ab = raw?.ab_test?.enabled ? raw.ab_test : null;
  return (
    <Dialog open={Boolean(campaign)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] max-w-lg flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="truncate text-[15px] font-semibold text-ink">{t("campaigns.stats.title", { name: campaign?.name || t("campaigns.stats.campaign") })}</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
            {view ? t("campaigns.stats.recipients", { count: view.total, formatted: formatNumber(view.total) }) : t("campaigns.stats.subtitle")}
          </DialogDescription>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {loading && (
            <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-ink-3" role="status">
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-ink-4" />
              {t("campaigns.stats.loading")}
            </div>
          )}
          {error && (
            <p className="flex items-start gap-2 rounded-lg border border-red-500/25 bg-red-500/10 p-3 text-[12.5px] text-red-300" role="alert">
              <AlertCircle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {error}
            </p>
          )}

          {view && (
            <div className="space-y-4">
              <ul className="grid grid-cols-2 gap-3" aria-label={t("campaigns.stats.funnel")}>
                {view.funnel.map((row) => (
                  <li key={row.key} className="panel p-4">
                    <p className="text-[12.5px] font-medium text-ink-3">{row.label}</p>
                    <p className="mt-1.5 text-[22px] font-semibold leading-7 tabular-nums text-ink">{formatNumber(row.count)}</p>
                    <p className="mt-0.5 text-[12px] tabular-nums text-ink-3">
                      {row.key === "sent" ? t("campaigns.stats.messagesSent") : t("campaigns.stats.percentOfSent", { percent: formatNumber(row.percent) })}
                    </p>
                    <div className="mt-3 h-1 overflow-hidden rounded-full bg-surface-3" aria-hidden="true">
                      <div className="h-full rounded-full bg-primary" style={{ width: `${row.percent}%` }} />
                    </div>
                  </li>
                ))}
              </ul>

              {view.problems.length > 0 && (
                <div className="rounded-xl border border-line">
                  <p className="border-b border-line px-4 py-2.5 text-[12.5px] font-medium text-amber-300">{t("campaigns.stats.needsAttention")}</p>
                  <ul className="divide-y divide-line">
                    {view.problems.map((p) => (
                      <li key={p.key} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                        <span className="text-ink-2">{p.label}</span>
                        <span className="font-medium tabular-nums text-ink">{formatNumber(p.count)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {view.reasons.length > 0 && (
                <div className="rounded-xl border border-line">
                  <p className="border-b border-line px-4 py-2.5 text-[12.5px] font-medium text-amber-300">{t("campaigns.stats.whyNotSent")}</p>
                  <ul className="divide-y divide-line">
                    {view.reasons.map((r) => (
                      <li key={`${r.status}-${r.code || r.text}`} className="flex items-start justify-between gap-3 px-4 py-2.5 text-[13px]">
                        <span className="min-w-0 break-words text-ink-2">{r.code ? t(`campaigns.reasons.${r.code}`) : r.text}</span>
                        <span className="shrink-0 font-medium tabular-nums text-ink">{formatNumber(r.count)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {ab && (
                <div className="rounded-xl border border-line">
                  <p className="border-b border-line px-4 py-2.5 text-[12.5px] font-medium text-ink-2">
                    {ab.winner ? t("campaigns.stats.abWon", { variant: ab.winner }) : ab.status === "testing" ? (ab.decide_at ? t("campaigns.stats.abPickedAt", { when: formatDateTime(ab.decide_at) }) : t("campaigns.stats.abPickedSoon")) : t("campaigns.stats.abTitle")}
                  </p>
                  <ul className="divide-y divide-line">
                    {["A", "B"].map((v) => {
                      const st = ab.stats?.[v];
                      const rate = st && st.sent ? Math.round((st.opened / st.sent) * 1000) / 10 : null;
                      return (
                        <li key={v} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                          <span className="min-w-0 truncate text-ink-2"><span className="font-medium text-ink">{v}:</span> {v === "A" ? campaign?.subject || campaign?.name : ab.subject_b}</span>
                          <span className="shrink-0 tabular-nums text-ink-3">{rate === null ? t("campaigns.stats.inTest", { count: (v === "A" ? ab.sent_a : ab.sent_b) || 0 }) : t("campaigns.stats.percentOpened", { percent: formatNumber(rate) })}</span>
                        </li>
                      );
                    })}
                  </ul>
                  {raw.held > 0 && <p className="border-t border-line px-4 py-2.5 text-[12px] text-ink-3">{t("campaigns.stats.held", { count: raw.held, formatted: formatNumber(raw.held) })}</p>}
                </div>
              )}
              {raw?.spam > 0 && <p className="text-[12px] text-amber-300">{t("campaigns.stats.spam", { count: raw.spam, formatted: formatNumber(raw.spam) })}</p>}
              {view.notes.map((n) => <p key={n} className="text-[12px] leading-5 text-ink-3">{n}</p>)}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="outline" onClick={onClose}>{t("common:actions.close")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
