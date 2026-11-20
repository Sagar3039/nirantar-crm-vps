import { useMemo, useRef, useState } from "react";
import { AlertTriangle, Info, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { subTarget, bill, catalog as fetchCatalog } from "@/lib/billingApi";
import { billingCurrency, catalogCurrency, isRazorpay, normalizeProvider, providerFrom, stillProcessing } from "@/lib/billingProviderModel";
import { PaymentMethodsPanel, InvoicesPanel, WalletPanel, UsagePanel, BillingDetailsPanel } from "./panels";
import { Panel, Loading, ErrorBox, Notice, StatusBadge, useAsync, fmtMoney, fmtDate } from "./shared";
import { ProcessingNotice, STAGE_LABEL, TestModeNotice, busyButtonProps, useChargeAction, usePendingRefresh } from "./razorpay";
import { PageHeader as KitPageHeader, PageTabs } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";

/**
 * Settings -> Billing inside a sub-account (GoHighLevel "Company Billing"):
 * wallet + auto-recharge, usage, payment methods, invoices, and the SaaS plan
 * this sub-account is subscribed to (if the agency sold it one).
 * Razorpay accounts pay in Razorpay Checkout (AutoPay, top-ups, Pay Now); Stripe / mock keep the card form.
 */
const TABS = [
  { id: "wallet", label: "Wallet" },
  { id: "usage", label: "Usage" },
  { id: "plan", label: "Subscription" },
  { id: "payment-methods", label: "Payment Methods" },
  { id: "history", label: "Invoices" },
  { id: "details", label: "Billing Details" },
];

function SubscriptionTab({ account, canManage, target, selfCancel, reload, currency = "USD", provider = null, invoices = [] }) {
  const hasPlan = account.plan_kind === "saas" && account.status !== "none";
  const [busy, setBusy] = useState(false);
  const reactivateRef = useRef(null);
  // Reactivating bills the plan: with Razorpay that can need Checkout or still be processing.
  const charge = useChargeAction({ target, provider, onDone: () => reload() });
  const processing = stillProcessing(charge.pendingInvoice, invoices);
  usePendingRefresh(processing, reload);
  const act = async (action, ok, confirmOpts, returnFocusTo) => {
    if (busy) return;
    if (confirmOpts && !(await confirmAction(confirmOpts))) return;
    setBusy(true);
    try { await charge.run(() => bill(target, action), { success: ok, returnFocusTo }); } finally { setBusy(false); }
  };
  return (
    <Panel title="Your Plan" desc="Your agency provides this subscription.">
      {!hasPlan ? (
        <p className="border-t border-line pt-4 text-[13px] text-ink-2">Your agency manages your access, so this account has no separate subscription to manage.</p>
      ) : (
        <div className="border-t border-line pt-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2"><h3 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">{account.plan_name}</h3><StatusBadge status={account.status} /></div>
              <p className="mt-1 text-[13px] text-ink-2 tabular-nums">
                {fmtMoney(account.price_cents, currency)} / {account.interval === "yearly" ? "year" : "month"}
                {account.status === "trialing" && <span className="text-ink-3"> · Trial ends {fmtDate(account.trial_end)}</span>}
                {account.status === "active" && <span className={account.cancel_at_period_end ? "text-red-300" : "text-ink-3"}> · {account.cancel_at_period_end ? `Ends ${fmtDate(account.current_period_end)}` : `Renews ${fmtDate(account.current_period_end)}`}</span>}
              </p>
            </div>
            {canManage && (
              <div className="flex flex-wrap gap-2">
                {(["canceled", "unpaid", "past_due"].includes(account.status) || account.cancel_at_period_end) && (
                  <Button ref={reactivateRef} size="sm" {...busyButtonProps(busy)}
                    onClick={() => act("saas_reactivate", "Subscription reactivated", null, reactivateRef.current)}>
                    {busy && <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />}
                    {charge.paying ? STAGE_LABEL[charge.stage] : account.status === "past_due" ? "Retry Payment" : account.cancel_at_period_end ? "Keep My Subscription" : "Reactivate Subscription"}
                  </Button>
                )}
                {selfCancel && ["active", "trialing"].includes(account.status) && !account.cancel_at_period_end && (
                  <Button size="sm" variant="outline" disabled={busy} className="text-red-300 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-200"
                    onClick={() => act("saas_cancel", "Cancellation scheduled", { title: "Cancel your subscription?", description: `You keep access until ${fmtDate(account.current_period_end)}.`, confirmText: "Cancel Subscription", cancelText: "Keep Subscription" })}>Cancel Subscription</Button>
                )}
              </div>
            )}
          </div>
          {processing && <ProcessingNotice onRefresh={reload} className="mt-4" />}
          {account.status === "past_due" && (
            <Notice tone="amber" icon={AlertTriangle} className="mt-4">
              {isRazorpay(provider)
                ? "Your last payment didn't go through. Pay the open invoice with Pay Now in Invoices, or set up AutoPay again in Payment Methods."
                : "Your last payment failed. Update your card in Payment Methods, then retry from Invoices."}
            </Notice>
          )}
          {(!canManage || !selfCancel) && <p className="mt-4 text-[12.5px] text-ink-3">Contact your agency to change or cancel this plan.</p>}
        </div>
      )}
    </Panel>
  );
}

export default function SubAccountBilling({ accountId, canManage = true }) {
  const target = useMemo(() => subTarget(accountId), [accountId]);
  const ent = useEntitlements();
  // GHL: a sub-account only has its own wallet/usage when its usage is rebilled to it; otherwise the agency wallet pays.
  // `agencyRebilling` comes from the server's own decision for THIS sub-account (billing payerFor): the agency's
  // setting, or the SaaS plan's rebilling override, and only while the agency's plan includes rebilling.
  const tabs = ent.agencyRebilling ? TABS : TABS.filter((t) => !["wallet", "usage"].includes(t.id));
  const [tab, setTab] = useState(ent.agencyRebilling ? "wallet" : "plan");
  const { data, loading, error, reload } = useAsync(async () => {
    const [overview, cat, summary] = await Promise.all([bill(target, "overview"), fetchCatalog(), bill(target, "summary").catch(() => null)]);
    return { overview, cat, summary };
  }, [accountId]);

  if (loading && !data) return <Loading label="Loading billing…" />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const { overview, cat, summary } = data;
  const account = overview.account;
  const provider = normalizeProvider(providerFrom(summary, overview), cat);
  const currency = billingCurrency({ provider, account });
  const common = {
    target, account, methods: overview.payment_methods, testCards: cat.test_cards, rateCard: cat.rate_card, reload,
    provider, currency, canManage, accountId,
  };

  const activeTab = tabs.some((t) => t.id === tab) ? tab : tabs[0].id;
  return (
    <div className="flex flex-col gap-6">
      <KitPageHeader title="Billing" description="Your wallet, usage and payment methods for this account.">
        <PageTabs items={tabs.map((t) => ({ key: t.id, label: t.label }))} value={activeTab} onChange={setTab} />
      </KitPageHeader>
      <TestModeNotice provider={provider} />
      {!ent.agencyRebilling && <Notice tone="neutral" icon={Info}>Your agency pays for platform usage such as AI replies and premium workflow actions, so this account has no wallet to manage. SMS and calls are billed by the Twilio account they run on.</Notice>}
      {tab === "wallet" && <WalletPanel {...common} isAgency={false} walletLimits={cat.prices?.wallet || null} canChangeSpendBlock={Boolean(ent.agencyWide || ent.isPlatformAdmin)} />}
      {tab === "usage" && <UsagePanel target={target} rateCard={cat.rate_card} isAgency={false} currency={currency} rateCurrency={catalogCurrency(cat, provider)} usageBilling={cat.usage_billing || null} />}
      {tab === "plan" && <SubscriptionTab account={account} canManage={canManage} target={target} selfCancel={ent.saasSelfCancel} reload={reload} currency={currency} provider={provider} invoices={overview.invoices || []} />}
      {tab === "payment-methods" && <PaymentMethodsPanel {...common} />}
      {tab === "history" && <InvoicesPanel target={target} account={account} onChanged={reload} provider={provider} currency={currency} canManage={canManage} accountId={accountId} />}
      {tab === "details" && <BillingDetailsPanel target={target} account={account} reload={reload} />}
    </div>
  );
}
