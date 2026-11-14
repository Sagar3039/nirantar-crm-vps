import { useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { Loader2, AlertCircle } from "lucide-react";
import { functions } from "@/lib/firebase";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { buildCampaignStats } from "@/lib/campaignStatsModel";

const BAR = { sent: "bg-ink-4", delivered: "bg-sky-500", opened: "bg-blue-600", clicked: "bg-emerald-500" };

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
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="truncate">{campaign?.name || "Campaign"} - results</DialogTitle>
          <DialogDescription>{view ? `${view.total.toLocaleString()} recipient${view.total === 1 ? "" : "s"}` : "How this campaign performed"}</DialogDescription>
        </DialogHeader>

        {loading && <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-ink-3" aria-label="Loading" /></div>}
        {error && <p className="flex items-start gap-2 rounded-lg bg-rose-500/10 p-3 text-xs text-rose-300" role="alert"><AlertCircle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />{error}</p>}

        {view && (
          <div className="space-y-4">
            <ul className="space-y-2.5" aria-label="Engagement funnel">
              {view.funnel.map((row) => (
                <li key={row.key}>
                  <div className="mb-1 flex items-baseline justify-between text-xs">
                    <span className="font-medium text-ink">{row.label}</span>
                    <span className="tabular-nums text-ink-3"><strong className="text-ink">{row.count.toLocaleString()}</strong>{row.key !== "sent" && ` · ${row.percent}%`}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-surface-3"><div className={`h-full rounded-full ${BAR[row.key]}`} style={{ width: `${row.percent}%` }} /></div>
                </li>
              ))}
            </ul>

            {view.problems.length > 0 && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-amber-300">Needs attention</p>
                <ul className="space-y-1 text-xs text-amber-300">
                  {view.problems.map((p) => <li key={p.key} className="flex justify-between"><span>{p.label}</span><strong className="tabular-nums">{p.count.toLocaleString()}</strong></li>)}
                </ul>
              </div>
            )}
            {view.notes.map((n) => <p key={n} className="text-[11px] leading-relaxed text-ink-3">{n}</p>)}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
