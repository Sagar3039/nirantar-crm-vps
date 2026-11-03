import { useState } from "react";
import { toast } from "sonner";
import { Loader2, CheckCircle2, Link2Off, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/lib/AuthContext";
import { agencyTarget, bill } from "@/lib/billingApi";
import { PageHeader, Panel, Loading, ErrorBox, useAsync, fmtDate } from "./shared";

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
    <Panel title="Stripe connection" desc={`Lets ${who} accept payments from customers. Money goes straight to your own Stripe account.`}>
      {connected ? (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="w-8 h-8 text-emerald-600" />
            <div>
              <p className="text-sm font-bold text-slate-900">Connected{status.business_name ? ` · ${status.business_name}` : ""}</p>
              <p className="text-xs text-slate-500 font-mono">{status.account_id}</p>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3 text-xs">
            <div className="bg-slate-50 rounded-lg p-3"><p className="text-slate-500">Charges</p><p className="font-bold text-emerald-700">{status.charges_enabled ? "Enabled" : "Disabled"}</p></div>
            <div className="bg-slate-50 rounded-lg p-3"><p className="text-slate-500">Payouts</p><p className="font-bold text-emerald-700">{status.payouts_enabled ? "Enabled" : "Disabled"}</p></div>
            <div className="bg-slate-50 rounded-lg p-3"><p className="text-slate-500">Mode</p><p className="font-bold text-amber-700">Test (mock)</p></div>
          </div>
          <p className="text-[11px] text-slate-500">Connected {fmtDate(status.connected_at)}</p>
          <Button variant="outline" size="sm" className="text-red-600 border-red-200 hover:bg-red-50" onClick={() => run("stripe_disconnect", "Stripe disconnected")} disabled={busy}>
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2Off className="w-3.5 h-3.5" />} Disconnect
          </Button>
        </div>
      ) : (
        <div className="text-center py-8">
          <div className="w-12 h-12 mx-auto rounded-xl bg-[#635BFF] text-white flex items-center justify-center font-black text-xl mb-3">S</div>
          <p className="text-sm font-bold text-slate-900">Connect your Stripe account</p>
          <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">Required to sell SaaS plans, send invoices and take payments. Takes about a minute.</p>
          <Button className="mt-4 bg-[#635BFF] hover:bg-[#5249e0]" onClick={() => setOpen(true)}>Connect with Stripe</Button>
        </div>
      )}
      <Dialog open={open} onOpenChange={(v) => !busy && setOpen(v)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Connect with Stripe (test mode)</DialogTitle>
            <DialogDescription>This simulates the Stripe Connect authorization screen. In production you are redirected to Stripe to sign in and approve access.</DialogDescription>
          </DialogHeader>
          <div className="text-xs text-slate-600 space-y-1.5"><p className="flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-emerald-600" /> Read account details</p><p className="flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-emerald-600" /> Create charges and subscriptions</p><p className="flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-emerald-600" /> Issue refunds</p></div>
          <DialogFooter><Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button><Button onClick={() => run("stripe_connect", "Stripe connected")} disabled={busy} className="bg-[#635BFF] hover:bg-[#5249e0]">{busy && <Loader2 className="w-4 h-4 animate-spin" />} Authorize</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

export default function StripeConnectPanel() {
  const { user } = useAuth();
  const target = agencyTarget(user);
  const { data, loading, error, reload } = useAsync(() => bill(target, "summary"), [target.agencyId]);
  if (!target.agencyId) return <ErrorBox message="No agency selected." />;
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <div className="max-w-2xl">
      <PageHeader title="Stripe" desc="Connect your Stripe account to resell plans (SaaS mode) and charge your own customers." />
      <ConnectCard target={target} status={data.account.stripe_connect} onChanged={reload} />
    </div>
  );
}
