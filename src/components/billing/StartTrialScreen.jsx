import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { toast } from "sonner";
import { Check, Clock, LogOut, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { agencyTarget, bill, catalog as fetchCatalog } from "@/lib/billingApi";
import { CardDialog, fmtDate, fmtUsd, Loading } from "./shared";
import { Segmented, StatusPill } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import RequestAccessButton from "@/components/access/RequestAccessButton";

/**
 * GoHighLevel signup step 2: pick a plan and add a card to start the free trial.
 * Nothing is charged today; the chosen plan is billed automatically when the trial ends
 * unless the agency cancels first. Shown to agency owners until a card is on file; anyone else who lands here
 * (they cannot start the trial) is told who can and gets a one-click "Tell the agency owner".
 */
export default function StartTrialScreen() {
  const { user, logout } = useAuth();
  const { accountId = null } = useParams();
  const ent = useEntitlements();
  const [cat, setCat] = useState(null);
  const [planId, setPlanId] = useState("unlimited");
  const [interval, setInterval_] = useState("monthly");
  const [cardOpen, setCardOpen] = useState(false);
  const canStart = Boolean(user?.isAgencyOwner || user?.isPlatformAdmin);

  const [founding, setFounding] = useState(null);
  const [joining, setJoining] = useState(false);
  useEffect(() => {
    if (!canStart) return;
    fetchCatalog().then(setCat).catch((e) => toast.error(e.message));
    bill(agencyTarget(user), "founding_offer").then(setFounding).catch(() => setFounding(null));
  }, [canStart, user]);
  if (!canStart) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center px-5 py-10">
        <div className="w-full max-w-[440px] text-center">
          <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-xl border border-line bg-surface-2">
            <Clock aria-hidden="true" className="h-5 w-5 text-ink-3" />
          </div>
          <h1 className="text-[20px] font-semibold leading-7 tracking-[-0.02em] text-ink">Your agency hasn&rsquo;t started its subscription yet</h1>
          <p className="mx-auto mt-2 max-w-[46ch] text-[13.5px] leading-6 text-ink-3">
            Nothing can be used until the agency owner picks a plan and starts the free trial. Let them know you&rsquo;re waiting; you&rsquo;ll get in as soon as they do.
          </p>
          <div className="mt-6 flex flex-col items-center gap-2">
            <RequestAccessButton accountId={accountId} kind="plan" requestKey="billing:start_trial" label="Start the free trial" className="w-full max-w-[280px]">
              Tell the agency owner
            </RequestAccessButton>
            <Button variant="ghost" size="sm" onClick={() => logout?.()}><LogOut aria-hidden="true" className="w-3.5 h-3.5" /> Log Out</Button>
          </div>
        </div>
      </div>
    );
  }
  if (!cat) return <Loading label="Loading plans…" />;

  const plan = cat.plans.find((p) => p.id === planId) || cat.plans[0];
  const price = interval === "yearly" ? plan.price_yearly : plan.price_monthly;
  const trialDays = cat.trial_days || 14;
  const firstCharge = new Date(Date.now() + trialDays * 86400000).toISOString();

  const start = async (card) => {
    await bill(agencyTarget(user), "start_trial", { planId: plan.id, interval, card });
    toast.success(`Your ${trialDays}-day free trial has started`);
    ent.refresh?.();
  };

  const joinFounding = async () => {
    setJoining(true);
    try {
      await bill(agencyTarget(user), "start_trial", { planId: plan.id, interval, founding: true });
      toast.success("Welcome, founding member! Your free year has started.");
      ent.refresh?.();
    } catch (e) { toast.error(e.message); } finally { setJoining(false); }
  };
  const showFounding = founding?.enabled && founding.left > 0;

  return (
    <div className="flex min-h-[80vh] items-center justify-center px-5 py-10">
      <div className="w-full max-w-[880px]">
        {showFounding && (
          <div className="panel mb-8 flex flex-col items-start justify-between gap-4 border-primary/40 p-5 sm:flex-row sm:items-center">
            <div className="text-[13px] text-ink-2">
              <p className="text-[15px] font-semibold text-ink">Founding member offer: {founding.days / 365 >= 1 ? "1 year" : `${founding.days} days`} free, no card needed</p>
              <p className="mt-1 text-[12.5px] text-ink-3">
                <span className="tabular-nums text-ink">{founding.left}</span> of {founding.seats} places left. You get the {plan.name} plan free for a year. We remind you before it ends; you add a card only if you stay, and you can export your data any time.
              </p>
            </div>
            <Button className="shrink-0" disabled={joining} onClick={joinFounding}>{joining ? "Starting…" : "Claim My Free Year"}</Button>
          </div>
        )}
        <div className="mx-auto max-w-[480px] text-center">
          <h1 className="text-[22px] font-semibold leading-7 tracking-[-0.02em] text-ink">Start Your {trialDays}-Day Free Trial</h1>
          <p className="mt-2 text-[13.5px] leading-6 text-ink-3">Pick a plan and add a card. You pay $0 today and can cancel any time before {fmtDate(firstCharge)}.</p>
          <div className="mt-5 flex justify-center">
            <Segmented
              value={interval}
              onChange={setInterval_}
              items={[{ key: "monthly", label: "Monthly" }, { key: "yearly", label: `Yearly · ${cat.yearly_discount_months} months free` }]}
            />
          </div>
        </div>

        <div role="radiogroup" aria-label="Plan" className="mt-8 grid gap-3 md:grid-cols-3">
          {cat.plans.map((p) => {
            const selected = p.id === plan.id;
            const amt = interval === "yearly" ? p.price_yearly : p.price_monthly;
            return (
              <button key={p.id} type="button" role="radio" aria-checked={selected} onClick={() => setPlanId(p.id)}
                className={cn(
                  "flex flex-col rounded-xl border p-5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                  selected ? "border-primary/60 bg-surface-2" : "border-line bg-surface-1 hover:border-line-2 hover:bg-surface-2"
                )}>
                <span className="flex items-center justify-between gap-2">
                  <span className="text-[15px] font-semibold text-ink">{p.name}</span>
                  {p.id === "unlimited" && <StatusPill tone="neutral" dot={false}>Most Popular</StatusPill>}
                </span>
                <span className="mt-1 min-h-10 text-[12.5px] text-ink-3">{p.tagline}</span>
                <span className="mt-4 flex items-baseline gap-1">
                  <span className="text-[26px] font-semibold leading-8 tracking-[-0.02em] text-ink tabular-nums">{fmtUsd(amt).replace(".00", "")}</span>
                  <span className="text-[12.5px] text-ink-3">/ {interval === "yearly" ? "year" : "month"} after trial</span>
                </span>
                <span className="mt-4 flex flex-col gap-1.5 border-t border-line pt-4 text-[12.5px] text-ink-2">
                  <span className="flex items-center gap-2"><Check aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />{p.limits.sub_accounts === -1 ? "Unlimited sub-accounts" : `Up to ${p.limits.sub_accounts} sub-accounts`}</span>
                  <span className="flex items-center gap-2"><Check aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />Unlimited users and contacts</span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="panel mt-6 flex flex-col items-start justify-between gap-4 p-5 sm:flex-row sm:items-center">
          <div className="text-[13px] text-ink-2">
            <p><span className="font-semibold text-ink">{plan.name}</span> · <span className="tabular-nums">{fmtUsd(price)} / {interval === "yearly" ? "year" : "month"}</span></p>
            <p className="mt-0.5 text-[12.5px] text-ink-3">Due today: <span className="text-ink tabular-nums">$0.00</span>. First charge on {fmtDate(firstCharge)} unless you cancel. Your wallet pays for usage (SMS, calls, email).</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="ghost" onClick={() => logout?.()}><LogOut aria-hidden="true" className="w-4 h-4" /> Log Out</Button>
            <Button onClick={() => setCardOpen(true)}>Add Card and Start Trial</Button>
          </div>
        </div>
        <p className="mt-3 flex items-center justify-center gap-1.5 text-[12px] text-ink-3"><ShieldCheck aria-hidden="true" className="w-3.5 h-3.5" /> We verify your card but do not charge it until your trial ends.</p>
      </div>

      <CardDialog open={cardOpen} onClose={() => setCardOpen(false)} onSubmit={start} testCards={cat.test_cards}
        title={`Start Your ${trialDays}-Day Free Trial`} cta="Start Free Trial" />
    </div>
  );
}
