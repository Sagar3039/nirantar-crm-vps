import { useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { Loader2, AlertCircle } from "lucide-react";
import { functions } from "@/lib/firebase";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { buildCampaignStats } from "@/lib/campaignStatsModel";

/** Per-campaign results (the data comes from the getCampaignStats Cloud Function, which checks the caller's access). */
export default function CampaignStatsDialog({ campaign, accountId, onClose }) {
  const [state, setState] = useState({ loading: true, error: null, view: null });

  useEffect(() => {
    if (!campaign) return undefined;
    let alive = true;
    setState({ loading: true, error: null, view: null });
    httpsCallable(functions, "getCampaignStats")({ accountId, campaignId: campaign.id })
      .then((res) => { if (alive) setState({ loading: false, error: null, view: buildCampaignStats(res.data) }); })
      .catch((err) => { if (alive) setState({ loading: false, error: err?.message || "Could not load statistics.", view: null }); });
    return () => { alive = false; };
  }, [campaign, accountId]);

  const { loading, error, view } = state;
  return (
    <Dialog open={Boolean(campaign)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] max-w-lg flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="truncate text-[15px] font-semibold text-ink">{campaign?.name || "Campaign"} Results</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
            {view ? `${view.total.toLocaleString()} recipient${view.total === 1 ? "" : "s"}` : "How this campaign performed"}
          </DialogDescription>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {loading && (
            <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-ink-3" role="status">
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-ink-4" />
              Loading statistics…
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
              <ul className="grid grid-cols-2 gap-3" aria-label="Engagement funnel">
                {view.funnel.map((row) => (
                  <li key={row.key} className="panel p-4">
                    <p className="text-[12.5px] font-medium text-ink-3">{row.label}</p>
                    <p className="mt-1.5 text-[22px] font-semibold leading-7 tabular-nums text-ink">{row.count.toLocaleString()}</p>
                    <p className="mt-0.5 text-[12px] tabular-nums text-ink-3">
                      {row.key === "sent" ? "Messages sent" : `${row.percent}% of sent`}
                    </p>
                    <div className="mt-3 h-1 overflow-hidden rounded-full bg-surface-3" aria-hidden="true">
                      <div className="h-full rounded-full bg-primary" style={{ width: `${row.percent}%` }} />
                    </div>
                  </li>
                ))}
              </ul>

              {view.problems.length > 0 && (
                <div className="rounded-xl border border-line">
                  <p className="border-b border-line px-4 py-2.5 text-[12.5px] font-medium text-amber-300">Needs Attention</p>
                  <ul className="divide-y divide-line">
                    {view.problems.map((p) => (
                      <li key={p.key} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                        <span className="text-ink-2">{p.label}</span>
                        <span className="font-medium tabular-nums text-ink">{p.count.toLocaleString()}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {view.notes.map((n) => <p key={n} className="text-[12px] leading-5 text-ink-3">{n}</p>)}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="outline" onClick={onClose}>Close</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
