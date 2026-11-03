import { useMemo, useState } from "react";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { subTarget, bill, catalog as fetchCatalog } from "@/lib/billingApi";
import { PaymentMethodsPanel, InvoicesPanel, WalletPanel, UsagePanel, BillingDetailsPanel } from "./panels";
import { PageHeader, Panel, Loading, ErrorBox, StatusBadge, SubTabs, useAsync, fmtUsd, fmtDate } from "./shared";

/**
 * Settings -> Billing inside a sub-account (GoHighLevel "Company Billing"):
 * wallet + auto-recharge, usage, payment methods, invoices, and the SaaS plan
 * this sub-account is subscribed to (if the agency sold it one).
 */
const TABS = [
  { id: "wallet", label: "Wallet & Transactions" },
  { id: "usage", label: "Usage" },
  { id: "plan", label: "Subscription" },
  { id: "payment-methods", label: "Payment Methods" },
  { id: "history", label: "Billing History" },
  { id: "details", label: "Billing Details" },
];

function SubscriptionTab({ account, canManage }) {
  const hasPlan = account.plan_kind === "saas" && account.status !== "none";
  return (
    <Panel title="Your plan" desc="This subscription is provided by your agency.">
      {!hasPlan ? (
        <p className="text-sm text-slate-600">Your agency manages your access, so there is no separate subscription on this account. You only pay for usage from your wallet.</p>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-2"><h3 className="text-lg font-bold text-slate-900">{account.plan_name}</h3><StatusBadge status={account.status} /></div>
          <p className="text-sm text-slate-600">{fmtUsd(account.price_cents)} / {account.interval === "yearly" ? "year" : "month"}</p>
          {account.status === "trialing" && <p className="text-sm text-slate-600">Trial ends {fmtDate(account.trial_end)}</p>}
          {account.status === "active" && <p className="text-sm text-slate-600">{account.cancel_at_period_end ? `Ends ${fmtDate(account.current_period_end)}` : `Renews ${fmtDate(account.current_period_end)}`}</p>}
          {account.status === "past_due" && <p className="text-sm text-amber-700">Your last payment failed. Update your card in Payment Methods and retry from Billing History.</p>}
          {!canManage && <p className="text-xs text-slate-500">Contact your agency to change or cancel this plan.</p>}
        </div>
      )}
    </Panel>
  );
}

export default function SubAccountBilling({ accountId, canManage = true }) {
  const target = useMemo(() => subTarget(accountId), [accountId]);
  const ent = useEntitlements();
  // GHL: a sub-account only has its own wallet/usage when the agency rebills; otherwise the agency wallet pays.
  const tabs = ent.agencyRebilling ? TABS : TABS.filter((t) => !["wallet", "usage"].includes(t.id));
  const [tab, setTab] = useState(ent.agencyRebilling ? "wallet" : "plan");
  const { data, loading, error, reload } = useAsync(async () => {
    const [overview, cat] = await Promise.all([bill(target, "overview"), fetchCatalog()]);
    return { overview, cat };
  }, [accountId]);

  if (loading && !data) return <Loading label="Loading billing..." />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const { overview, cat } = data;
  const account = overview.account;
  const common = { target, account, methods: overview.payment_methods, testCards: cat.test_cards, rateCard: cat.rate_card, reload };

  return (
    <div>
      <PageHeader title="Billing" desc="Your wallet, usage and payment methods for this account." />
      <SubTabs tabs={tabs} value={tabs.some((t) => t.id === tab) ? tab : tabs[0].id} onChange={setTab} />
      {!ent.agencyRebilling && <p className="text-xs text-slate-500 mb-4">Usage such as SMS, calls and email is paid by your agency, so there is no wallet to manage here.</p>}
      {tab === "wallet" && <WalletPanel {...common} isAgency={false} />}
      {tab === "usage" && <UsagePanel target={target} rateCard={cat.rate_card} isAgency={false} />}
      {tab === "plan" && <SubscriptionTab account={account} canManage={canManage} />}
      {tab === "payment-methods" && <PaymentMethodsPanel {...common} />}
      {tab === "history" && <InvoicesPanel target={target} account={account} onChanged={reload} />}
      {tab === "details" && <BillingDetailsPanel target={target} account={account} reload={reload} />}
    </div>
  );
}
