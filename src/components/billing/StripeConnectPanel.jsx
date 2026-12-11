import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2, CheckCircle2, Link2Off, ShieldCheck, CreditCard, ExternalLink, FlaskConical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/lib/AuthContext";
import { agencyTarget, bill, payHub } from "@/lib/billingApi";
import { confirmAction } from "@/components/app/confirm";
import { Panel, ErrorBox, useAsync, fmtDate } from "./shared";
import { SkeletonDetail } from "@/components/ui/skeleton";
import { Page, PageHeader as KitPageHeader, EmptyState, StatusPill } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";

/**
 * Settings -> Stripe (agency). "Connect with Stripe" (Stripe Connect OAuth).
 * Live Stripe on the server: the billing function returns Stripe's authorize URL and we go there; the OAuth
 * callback stores the connected account and sends the owner back to Settings -> Stripe.
 * Test mode (mock provider): the connection is simulated.
 */
export function ConnectCard({ target, status, onChanged, who = null }) {
  const { t } = useTranslation("billing");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const connected = status?.connected;

  const run = async (action, ok) => {
    setBusy(true);
    try {
      const res = await bill(target, action, {});
      if (res?.url) { window.location.assign(res.url); return; } // live: continue on Stripe
      toast.success(ok); setOpen(false); await onChanged();
    }
    catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };
  const isLive = Boolean(status?.livemode);

  return (
    <Panel
      title={t("connect.title")}
      desc={t("connect.agency.description", { who: who || t("connect.agency.your_agency") })}
      actions={connected ? <StatusPill tone="green">{t("connect.connected")}</StatusPill> : <StatusPill tone="neutral">{t("connect.not_connected")}</StatusPill>}
    >
      {connected ? (
        <div className="space-y-4">
          <div className="flex items-center gap-3 border-t border-line pt-4">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-surface-2">
              <CheckCircle2 aria-hidden="true" className="w-[18px] h-[18px] text-emerald-400" />
            </div>
            <div className="min-w-0">
              <p className="text-[13.5px] font-medium text-ink">{status.business_name || t("connect.stripe_account")}</p>
              <p className="truncate font-mono text-[12px] text-ink-3">{status.account_id}</p>
            </div>
          </div>
          <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-line bg-line text-[12.5px]">
            <div className="bg-surface-1 px-3 py-2.5"><dt className="text-ink-3">{t("connect.charges")}</dt><dd className="mt-0.5 font-medium text-ink">{status.charges_enabled ? t("connect.enabled") : t("connect.disabled")}</dd></div>
            <div className="bg-surface-1 px-3 py-2.5"><dt className="text-ink-3">{t("connect.payouts")}</dt><dd className="mt-0.5 font-medium text-ink">{status.payouts_enabled ? t("connect.enabled") : t("connect.disabled")}</dd></div>
            <div className="bg-surface-1 px-3 py-2.5"><dt className="text-ink-3">{t("connect.mode")}</dt><dd className={`mt-0.5 font-medium ${isLive ? "text-emerald-300" : "text-amber-300"}`}>{isLive ? t("connect.live") : t("connect.test")}</dd></div>
          </dl>
          <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
            <p className="text-[12px] text-ink-3">{t("connect.connected_on", { date: fmtDate(status.connected_at) })}</p>
            <Button variant="outline" size="sm" className="text-red-300 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-200" onClick={() => run("stripe_disconnect", t("connect.toasts.disconnected"))} disabled={busy}>
              {busy ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Link2Off aria-hidden="true" className="w-3.5 h-3.5" />} {t("connect.disconnect")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="border-t border-line">
          <EmptyState
            compact
            icon={CreditCard}
            title={t("connect.empty_title")}
            body={t("connect.agency.empty_body")}
            action={<Button onClick={() => setOpen(true)}>{t("connect.agency.connect")}</Button>}
          />
        </div>
      )}
      <Dialog open={open} onOpenChange={(v) => !busy && setOpen(v)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("connect.agency.connect")}</DialogTitle>
            <DialogDescription>{t("connect.agency.dialog_description")}</DialogDescription>
          </DialogHeader>
          <ul className="space-y-2 text-[12.5px] text-ink-2">
            <li className="flex items-center gap-2"><ShieldCheck aria-hidden="true" className="w-4 h-4 text-ink-3" /> {t("connect.agency.scope_read")}</li>
            <li className="flex items-center gap-2"><ShieldCheck aria-hidden="true" className="w-4 h-4 text-ink-3" /> {t("connect.agency.scope_charges")}</li>
            <li className="flex items-center gap-2"><ShieldCheck aria-hidden="true" className="w-4 h-4 text-ink-3" /> {t("connect.agency.scope_refunds")}</li>
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>{t("common:actions.cancel")}</Button>
            <Button onClick={() => run("stripe_connect", t("connect.toasts.connected"))} disabled={busy}>{busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {t("connect.agency.continue")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

/**
 * Sub-account Payments -> Settings: Stripe Connect (Standard) for one sub-account.
 * Live path: "Connect with Stripe" asks the `paymentsHub` callable for the OAuth URL, Stripe redirects to the
 * `paymentsStripeOAuthCallback` function, which stores the connected account id server-side and sends the user back.
 * Without Stripe keys on the server the account can only use Test mode (mock provider, test cards only).
 */
export function SubAccountStripeConnect({ accountId, connection, stripe, isAdmin, onChanged }) {
  const { t } = useTranslation("billing");
  const [busy, setBusy] = useState("");
  const c = connection || { connected: false };
  const live = c.mode === "stripe" && c.connected;
  const canOAuth = Boolean(stripe?.connect_ready);

  const startOAuth = async () => {
    setBusy("oauth");
    try { const { url } = await payHub(accountId, "stripe_connect_url"); window.location.assign(url); }
    catch (e) { toast.error(e.message); setBusy(""); }
  };
  const connectTest = async () => {
    setBusy("test");
    try { await payHub(accountId, "connect_test"); toast.success(t("connect.toasts.test_on")); await onChanged?.(); }
    catch (e) { toast.error(e.message); } finally { setBusy(""); }
  };
  const disconnect = async () => {
    const ok = await confirmAction({
      title: live ? t("connect.sub.disconnect_title") : t("connect.sub.test_off_title"),
      description: live ? t("connect.sub.disconnect_body") : t("connect.sub.test_off_body"),
      confirmText: live ? t("connect.disconnect") : t("connect.sub.turn_off"), tone: "danger",
    });
    if (!ok) return;
    setBusy("off");
    try { await payHub(accountId, "disconnect"); toast.success(live ? t("connect.toasts.disconnected") : t("connect.toasts.test_off")); await onChanged?.(); }
    catch (e) { toast.error(e.message); } finally { setBusy(""); }
  };

  return (
    <Panel
      title={t("connect.title")}
      desc={t("connect.sub.description")}
      actions={c.connected ? <StatusPill tone={live ? "green" : "amber"}>{live ? (c.livemode ? t("connect.live") : t("connect.sub.stripe_test_keys")) : t("connect.sub.test_mode")}</StatusPill> : <StatusPill tone="neutral">{t("connect.not_connected")}</StatusPill>}
    >
      {c.connected ? (
        <div className="space-y-4">
          <div className="flex items-center gap-3 border-t border-line pt-4">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-surface-2">
              {live ? <CheckCircle2 aria-hidden="true" className="w-[18px] h-[18px] text-emerald-400" /> : <FlaskConical aria-hidden="true" className="w-[18px] h-[18px] text-amber-300" />}
            </div>
            <div className="min-w-0">
              <p className="text-[13.5px] font-medium text-ink">{c.business_name || (live ? t("connect.stripe_account") : t("connect.sub.test_mode_no_money"))}</p>
              <p className="truncate font-mono text-[12px] text-ink-3">{c.account_id}</p>
            </div>
          </div>
          <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-line bg-line text-[12.5px]">
            <div className="bg-surface-1 px-3 py-2.5"><dt className="text-ink-3">{t("connect.charges")}</dt><dd className="mt-0.5 font-medium text-ink">{c.charges_enabled ? t("connect.enabled") : t("connect.pending")}</dd></div>
            <div className="bg-surface-1 px-3 py-2.5"><dt className="text-ink-3">{t("connect.payouts")}</dt><dd className="mt-0.5 font-medium text-ink">{c.payouts_enabled ? t("connect.enabled") : t("connect.pending")}</dd></div>
            <div className="bg-surface-1 px-3 py-2.5"><dt className="text-ink-3">{t("connect.mode")}</dt><dd className={`mt-0.5 font-medium ${live && c.livemode ? "text-ink" : "text-amber-300"}`}>{live ? (c.livemode ? t("connect.live") : t("connect.sub.stripe_test")) : t("connect.sub.test_mock")}</dd></div>
          </dl>
          {live && !c.server_ready && <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-300">{t("connect.sub.keys_missing", { key: "STRIPE_SECRET_KEY" })}</p>}
          {live && c.charges_enabled === false && <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-300">{t("connect.sub.charges_not_enabled")}</p>}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <p className="text-[12px] text-ink-3">{c.connected_at ? t("connect.connected_on", { date: fmtDate(c.connected_at) }) : ""}</p>
            {isAdmin && (
              <div className="flex gap-2">
                {!live && canOAuth && <Button size="sm" onClick={startOAuth} disabled={Boolean(busy)}>{busy === "oauth" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <ExternalLink aria-hidden="true" />} {t("connect.sub.connect_with_stripe")}</Button>}
                <Button variant="outline" size="sm" className="text-red-300 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-200" onClick={disconnect} disabled={Boolean(busy)}>
                  {busy === "off" ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Link2Off aria-hidden="true" className="w-3.5 h-3.5" />} {live ? t("connect.disconnect") : t("connect.sub.turn_off_test_mode")}
                </Button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="border-t border-line">
          <EmptyState
            compact
            icon={CreditCard}
            title={t("connect.empty_title")}
            body={canOAuth ? t("connect.sub.empty_body_oauth") : t("connect.sub.empty_body_test")}
            action={isAdmin ? (
              canOAuth
                ? <Button onClick={startOAuth} disabled={Boolean(busy)}>{busy === "oauth" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <ExternalLink aria-hidden="true" />} {t("connect.sub.connect_with_stripe")}</Button>
                : <Button variant="outline" onClick={connectTest} disabled={Boolean(busy)}>{busy === "test" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <FlaskConical aria-hidden="true" />} {t("connect.sub.use_test_mode")}</Button>
            ) : <p className="text-[12.5px] text-ink-3">{t("connect.sub.ask_admin")}</p>}
          />
        </div>
      )}
    </Panel>
  );
}

export default function StripeConnectPanel() {
  const { t } = useTranslation("billing");
  const { user } = useAuth();
  const target = agencyTarget(user);
  const { data, loading, error, reload } = useAsync(() => bill(target, "summary"), [target.agencyId]);
  // Back from Stripe's OAuth screen (?stripe=connected | ?stripe=error&reason=...).
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const result = p.get("stripe");
    if (!result) return;
    if (result === "connected") toast.success(t("connect.toasts.connected"));
    else toast.error(p.get("reason") ? t("connect.toasts.not_connected_reason", { reason: p.get("reason").replace(/_/g, " ") }) : t("connect.toasts.not_connected"));
    p.delete("stripe"); p.delete("reason");
    window.history.replaceState(null, "", `${window.location.pathname}${p.toString() ? `?${p}` : ""}`);
  }, []);
  const header = <KitPageHeader title="Stripe" description={t("connect.page_description")} />;
  if (!target.agencyId) return <Page width="narrow">{header}<ErrorBox message={t("connect.no_agency")} /></Page>;
  if (loading && !data) {
    return (
      <Page width="narrow">
        {header}
        <Panel title={t("connect.title")} desc={t("connect.agency.description", { who: t("connect.agency.your_agency") })}>
          <div className="border-t border-line pt-4"><SkeletonDetail rows={3} /></div>
        </Panel>
      </Page>
    );
  }
  if (error) return <Page width="narrow">{header}<ErrorBox message={error} onRetry={reload} /></Page>;
  return (
    <Page width="narrow">
      {header}
      <ConnectCard target={target} status={data.account.stripe_connect} onChanged={reload} />
    </Page>
  );
}
