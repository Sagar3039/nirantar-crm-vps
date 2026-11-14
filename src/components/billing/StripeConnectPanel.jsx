import { useState } from "react";
import { toast } from "sonner";
import { Loader2, CheckCircle2, Link2Off, ShieldCheck, CreditCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/lib/AuthContext";
import { agencyTarget, bill } from "@/lib/billingApi";
import { Panel, Loading, ErrorBox, useAsync, fmtDate } from "./shared";
import { Page, PageHeader as KitPageHeader, EmptyState, StatusPill } from "@/components/app/kit";

/**
 * Settings -> Stripe (agency). Mock of "Connect with Stripe" (Stripe Connect OAuth).
 * Real flow: redirect to Stripe's authorize URL -> callback stores the connected account id.
 */
export function ConnectCard({ target, status, onChanged, who = "your agency" }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const connected = status?.connected;

  const run = async (action, ok) => {
    setBusy(true);
    try { await bill(target, action, {}); toast.success(ok); setOpen(false); await onChanged(); }
    catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };

  return (
    <Panel
      title="Stripe Connection"
      desc={`Lets ${who} accept payments from customers. Money goes straight to your own Stripe account.`}
      actions={connected ? <StatusPill tone="green">Connected</StatusPill> : <StatusPill tone="neutral">Not connected</StatusPill>}
    >
      {connected ? (
        <div className="space-y-4">
          <div className="flex items-center gap-3 border-t border-line pt-4">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-surface-2">
              <CheckCircle2 aria-hidden="true" className="w-[18px] h-[18px] text-emerald-400" />
            </div>
            <div className="min-w-0">
              <p className="text-[13.5px] font-medium text-ink">{status.business_name || "Stripe account"}</p>
              <p className="truncate font-mono text-[12px] text-ink-3">{status.account_id}</p>
            </div>
          </div>
          <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-line bg-line text-[12.5px]">
            <div className="bg-surface-1 px-3 py-2.5"><dt className="text-ink-3">Charges</dt><dd className="mt-0.5 font-medium text-ink">{status.charges_enabled ? "Enabled" : "Disabled"}</dd></div>
            <div className="bg-surface-1 px-3 py-2.5"><dt className="text-ink-3">Payouts</dt><dd className="mt-0.5 font-medium text-ink">{status.payouts_enabled ? "Enabled" : "Disabled"}</dd></div>
            <div className="bg-surface-1 px-3 py-2.5"><dt className="text-ink-3">Mode</dt><dd className="mt-0.5 font-medium text-amber-300">Test (mock)</dd></div>
          </dl>
          <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
            <p className="text-[12px] text-ink-3">Connected {fmtDate(status.connected_at)}</p>
            <Button variant="outline" size="sm" className="text-red-300 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-200" onClick={() => run("stripe_disconnect", "Stripe disconnected")} disabled={busy}>
              {busy ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Link2Off aria-hidden="true" className="w-3.5 h-3.5" />} Disconnect Stripe
            </Button>
          </div>
        </div>
      ) : (
        <div className="border-t border-line">
          <EmptyState
            compact
            icon={CreditCard}
            title="Stripe is not connected"
            body="Connect Stripe to sell SaaS plans, send invoices and take payments. It takes about a minute."
            action={<Button onClick={() => setOpen(true)}>Connect Stripe</Button>}
          />
        </div>
      )}
      <Dialog open={open} onOpenChange={(v) => !busy && setOpen(v)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Connect Stripe (Test Mode)</DialogTitle>
            <DialogDescription>This simulates the Stripe Connect authorization screen. In production you are sent to Stripe to sign in and approve access.</DialogDescription>
          </DialogHeader>
          <ul className="space-y-2 text-[12.5px] text-ink-2">
            <li className="flex items-center gap-2"><ShieldCheck aria-hidden="true" className="w-4 h-4 text-ink-3" /> Read account details</li>
            <li className="flex items-center gap-2"><ShieldCheck aria-hidden="true" className="w-4 h-4 text-ink-3" /> Create charges and subscriptions</li>
            <li className="flex items-center gap-2"><ShieldCheck aria-hidden="true" className="w-4 h-4 text-ink-3" /> Issue refunds</li>
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
            <Button onClick={() => run("stripe_connect", "Stripe connected")} disabled={busy}>{busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} Authorize Stripe</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

export default function StripeConnectPanel() {
  const { user } = useAuth();
  const target = agencyTarget(user);
  const { data, loading, error, reload } = useAsync(() => bill(target, "summary"), [target.agencyId]);
  const header = <KitPageHeader title="Stripe" description="Connect your Stripe account to resell plans (SaaS mode) and charge your own customers." />;
  if (!target.agencyId) return <Page width="narrow">{header}<ErrorBox message="No agency selected. Pick an agency to connect Stripe." /></Page>;
  if (loading && !data) return <Page width="narrow">{header}<Loading /></Page>;
  if (error) return <Page width="narrow">{header}<ErrorBox message={error} onRetry={reload} /></Page>;
  return (
    <Page width="narrow">
      {header}
      <ConnectCard target={target} status={data.account.stripe_connect} onChanged={reload} />
    </Page>
  );
}
