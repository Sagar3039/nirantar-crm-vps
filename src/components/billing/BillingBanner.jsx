import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Clock, XCircle } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { agencyTarget, bill } from "@/lib/billingApi";

/**
 * Global billing status strip shown to agency owners / platform admins above
 * the page content: trial countdown, failed payment, expired / unpaid plan.
 * Silent on any error (billing must never block the app from rendering).
 */
/** Hairline strip with a faint status tint; text stays neutral, only the icon carries the colour. */
const TONE = {
  red: { bar: "border-red-500/20 bg-red-500/[0.06]", icon: "text-red-300" },
  amber: { bar: "border-amber-500/20 bg-amber-500/[0.06]", icon: "text-amber-300" },
  blue: { bar: "border-primary/25 bg-primary/[0.06]", icon: "text-blue-300" },
  neutral: { bar: "border-line bg-surface-2", icon: "text-ink-3" },
};

export default function BillingBanner() {
  const { user } = useAuth();
  const [acc, setAcc] = useState(null);
  const agencyId = user?.agencyId;
  const allowed = Boolean(user?.isAgencyOwner || user?.isPlatformAdmin) && Boolean(agencyId);

  useEffect(() => {
    if (!allowed) return undefined;
    let cancelled = false;
    const load = () => bill(agencyTarget(user), "summary").then((r) => { if (!cancelled) setAcc(r.account ? { ...r.account, provider_name: r.provider?.name || r.account.provider?.name || null } : null); }).catch(() => {});
    load();
    window.addEventListener("billing:changed", load);
    return () => { cancelled = true; window.removeEventListener("billing:changed", load); };
  }, [allowed, agencyId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!acc) return null;
  const s = acc.status;
  const e = acc.entitlements || {};
  const left = e.trial_days_left ?? 0;
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const autopay = acc.provider_name === "razorpay"; // Razorpay accounts pay by AutoPay (card, UPI or eMandate)
  const deletion = e.deletion_at ? ` All data will be permanently deleted in ${plural(e.deletion_days_left, "day")} unless you reactivate.` : "";
  let tone = null;
  let text = null;
  let Icon = Clock;
  if (s === "incomplete") return null; // the start-trial screen already says what to do
  if (e.lock_reason === "platform_suspended" || s === "suspended") { tone = TONE.red; Icon = XCircle; text = "Your account is suspended. Contact support to restore access."; }
  else if (s === "trialing" && left <= 7) { tone = TONE.blue; text = `Your free trial ends in ${plural(left, "day")}. Your ${autopay ? "AutoPay method" : "card"} will be charged for ${acc.plan_name || "your plan"} unless you cancel.`; }
  else if (s === "past_due" && e.state === "grace") { tone = TONE.amber; Icon = AlertTriangle; text = `Your last payment failed. ${autopay ? "Pay the open invoice" : "Update your card"} within ${plural(e.grace_days_left, "day")} to avoid losing access to your agency and sub-accounts.`; }
  else if (s === "past_due" || s === "unpaid") { tone = TONE.red; Icon = XCircle; text = `Your account is locked because a payment failed.${deletion}`; }
  else if (s === "paused") { tone = TONE.neutral; text = "Your account is paused. Reactivate to restore access for your team and sub-accounts."; }
  else if (["canceled", "trial_expired"].includes(s)) { tone = TONE.red; Icon = XCircle; text = `${s === "trial_expired" ? "Your free trial has ended." : "Your subscription is cancelled."}${deletion}`; }
  else if (acc.cancel_at_period_end) { tone = TONE.amber; Icon = AlertTriangle; text = `Your subscription ends on ${new Date(acc.current_period_end).toLocaleDateString()}. Resume it to keep access.`; }
  else if (acc.wallet && acc.wallet.balance_micros <= 0 && acc.wallet.block_on_empty) { tone = TONE.amber; Icon = AlertTriangle; text = "Your wallet is empty, so SMS, calls and email are paused. Add funds to keep sending."; }
  if (!tone) return null;

  return (
    <div role="status" className={`flex min-h-9 items-center gap-2.5 border-b px-4 py-1.5 text-[12.5px] ${tone.bar}`}>
      <Icon aria-hidden="true" className={`w-3.5 h-3.5 shrink-0 ${tone.icon}`} />
      <span className="flex-1 text-ink-2">{text}</span>
      <Link to="/settings?tab=billing" className="whitespace-nowrap rounded-md px-2 py-1 font-medium text-ink transition-colors hover:bg-surface-3">Manage Billing</Link>
    </div>
  );
}
