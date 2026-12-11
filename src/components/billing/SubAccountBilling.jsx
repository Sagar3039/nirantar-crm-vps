import { useMemo, useRef, useState } from "react";
import { AlertTriangle, Info, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonCards } from "@/components/ui/skeleton";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { subTarget, bill, catalog as fetchCatalog } from "@/lib/billingApi";
import { billingCurrency, catalogCurrency, isRazorpay, normalizeProvider, providerFrom, stillProcessing } from "@/lib/billingProviderModel";
import { PaymentMethodsPanel, InvoicesPanel, WalletPanel, UsagePanel, BillingDetailsPanel } from "./panels";
import { Panel, Loading, ErrorBox, Notice, StatusBadge, useAsync, fmtMoney, fmtDate } from "./shared";
import { ProcessingNotice, STAGE_LABEL, TestModeNotice, busyButtonProps, useChargeAction, usePendingRefresh } from "./razorpay";
import { PageHeader as KitPageHeader, PageTabs } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { useTranslation } from "@/i18n/react";

/**
 * Settings -> Billing inside a sub-account (GoHighLevel "Company Billing"):
 * wallet + auto-recharge, usage, payment methods, invoices, and the SaaS plan
 * this sub-account is subscribed to (if the agency sold it one).
 * Razorpay accounts pay in Razorpay Checkout (AutoPay, top-ups, Pay Now); Stripe / mock keep the card form.
 */
const TABS = [
  { id: "wallet", labelKey: "agency.tabs.wallet" },
  { id: "usage", labelKey: "agency.tabs.usage" },
  { id: "plan", labelKey: "sub.tabs.subscription" },
  { id: "payment-methods", labelKey: "agency.tabs.payment_methods" },
  { id: "history", labelKey: "agency.tabs.invoices" },
  { id: "details", labelKey: "agency.tabs.details" },
];

function SubscriptionTab({ account, canManage, target, selfCancel, reload, currency = "USD", provider = null, invoices = [] }) {
  const { t } = useTranslation("billing");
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
    <Panel title={t("sub.plan.title")} desc={t("sub.plan.description")}>
      {!hasPlan ? (
        <p className="border-t border-line pt-4 text-[13px] text-ink-2">{t("sub.plan.no_plan")}</p>
      ) : (
        <div className="border-t border-line pt-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2"><h3 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">{account.plan_name}</h3><StatusBadge status={account.status} /></div>
              <p className="mt-1 text-[13px] text-ink-2 tabular-nums">
                {account.interval === "yearly" ? t("agency.plan.price_per_year", { price: fmtMoney(account.price_cents, currency) }) : t("agency.plan.price_per_month", { price: fmtMoney(account.price_cents, currency) })}
                {account.status === "trialing" && <span className="text-ink-3"> · {t("sub.plan.trial_ends", { date: fmtDate(account.trial_end) })}</span>}
                {account.status === "active" && <span className={account.cancel_at_period_end ? "text-red-300" : "text-ink-3"}> · {account.cancel_at_period_end ? t("sub.plan.ends", { date: fmtDate(account.current_period_end) }) : t("sub.plan.renews", { date: fmtDate(account.current_period_end) })}</span>}
              </p>
            </div>
            {canManage && (
              <div className="flex flex-wrap gap-2">
                {(["canceled", "unpaid", "past_due"].includes(account.status) || account.cancel_at_period_end) && (
                  <Button ref={reactivateRef} size="sm" {...busyButtonProps(busy)}
                    onClick={() => act("saas_reactivate", t("sub.plan.reactivated"), null, reactivateRef.current)}>
                    {busy && <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />}
                    {charge.paying ? STAGE_LABEL[charge.stage] : account.status === "past_due" ? t("agency.plan.retry_payment") : account.cancel_at_period_end ? t("sub.plan.keep_my_subscription") : t("lock.reactivate_subscription")}
                  </Button>
                )}
                {selfCancel && ["active", "trialing"].includes(account.status) && !account.cancel_at_period_end && (
                  <Button size="sm" variant="outline" disabled={busy} className="text-red-300 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-200"
                    onClick={() => act("saas_cancel", t("agency.plan.toasts.cancellation_scheduled"), { title: t("sub.plan.cancel_title"), description: t("sub.plan.cancel_body", { date: fmtDate(account.current_period_end) }), confirmText: t("agency.plan.cancel_subscription"), cancelText: t("sub.plan.keep_subscription") })}>{t("agency.plan.cancel_subscription")}</Button>
                )}
              </div>
            )}
          </div>
          {processing && <ProcessingNotice onRefresh={reload} className="mt-4" />}
          {account.status === "past_due" && (
            <Notice tone="amber" icon={AlertTriangle} className="mt-4">
              {isRazorpay(provider) ? t("sub.plan.past_due_razorpay") : t("sub.plan.past_due_card")}
            </Notice>
          )}
          {(!canManage || !selfCancel) && <p className="mt-4 text-[12.5px] text-ink-3">{t("sub.plan.contact_agency")}</p>}
        </div>
      )}
    </Panel>
  );
}

export default function SubAccountBilling({ accountId, canManage = true }) {
  const { t } = useTranslation("billing");
  const target = useMemo(() => subTarget(accountId), [accountId]);
  const ent = useEntitlements();
  // GHL: a sub-account only has its own wallet/usage when its usage is rebilled to it; otherwise the agency wallet pays.
  // `agencyRebilling` comes from the server's own decision for THIS sub-account (billing payerFor): the agency's
  // setting, or the SaaS plan's rebilling override, and only while the agency's plan includes rebilling.
  const tabs = ent.agencyRebilling ? TABS : TABS.filter((x) => !["wallet", "usage"].includes(x.id));
  const [tab, setTab] = useState(ent.agencyRebilling ? "wallet" : "plan");
  const { data, loading, error, reload } = useAsync(async () => {
    const [overview, cat, summary] = await Promise.all([bill(target, "overview"), fetchCatalog(), bill(target, "summary").catch(() => null)]);
    return { overview, cat, summary };
  }, [accountId]);

  const activeTab = tabs.some((x) => x.id === tab) ? tab : tabs[0].id;
  const header = (
    <KitPageHeader title={t("agency.title")} description={t("sub.description")}>
      <PageTabs items={tabs.map((x) => ({ key: x.id, label: t(x.labelKey) }))} value={activeTab} onChange={setTab} />
    </KitPageHeader>
  );
  if (loading && !data) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <SkeletonCards count={2} grid="grid gap-3 lg:grid-cols-2" label={t("agency.loading")} />
        <Loading label={t("agency.loading")} />
      </div>
    );
  }
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const { overview, cat, summary } = data;
  const account = overview.account;
  const provider = normalizeProvider(providerFrom(summary, overview), cat);
  const currency = billingCurrency({ provider, account });
  const common = {
    target, account, methods: overview.payment_methods, testCards: cat.test_cards, rateCard: cat.rate_card, reload,
    provider, currency, canManage, accountId,
  };

  return (
    <div className="flex flex-col gap-6">
      {header}
      <TestModeNotice provider={provider} />
      {!ent.agencyRebilling && <Notice tone="neutral" icon={Info}>{t("sub.agency_pays")}</Notice>}
      {tab === "wallet" && <WalletPanel {...common} isAgency={false} walletLimits={cat.prices?.wallet || null} canChangeSpendBlock={Boolean(ent.agencyWide || ent.isPlatformAdmin)} />}
      {tab === "usage" && <UsagePanel target={target} rateCard={cat.rate_card} isAgency={false} currency={currency} rateCurrency={catalogCurrency(cat, provider)} usageBilling={cat.usage_billing || null} />}
      {tab === "plan" && <SubscriptionTab account={account} canManage={canManage} target={target} selfCancel={ent.saasSelfCancel} reload={reload} currency={currency} provider={provider} invoices={overview.invoices || []} />}
      {tab === "payment-methods" && <PaymentMethodsPanel {...common} />}
      {tab === "history" && <InvoicesPanel target={target} account={account} onChanged={reload} provider={provider} currency={currency} canManage={canManage} accountId={accountId} />}
      {tab === "details" && <BillingDetailsPanel target={target} account={account} reload={reload} />}
    </div>
  );
}
