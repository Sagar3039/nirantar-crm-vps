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
export default function BillingBanner() {
  const { user } = useAuth();
  const [acc, setAcc] = useState(null);
  const agencyId = user?.agencyId;
  const allowed = Boolean(user?.isAgencyOwner || user?.isPlatformAdmin) && Boolean(agencyId);

  useEffect(() => {
    if (!allowed) return undefined;
    let cancelled = false;
    bill(agencyTarget(user), "summary").then((r) => { if (!cancelled) setAcc(r.account); }).catch(() => {});
    return () => { cancelled = true; };
  }, [allowed, agencyId]);  

  if (!acc) return null;
  const s = acc.status;
  const left = acc.entitlements?.trial_days_left ?? 0;
  let tone = null;
  let text = null;
  let Icon = Clock;
  if (s === "trialing" && left <= 7) { tone = "bg-blue-50 border-blue-200 text-blue-900"; text = `Your free trial ends in ${left} day${left === 1 ? "" : "s"}.`; }
  else if (s === "past_due") { tone = "bg-amber-50 border-amber-200 text-amber-900"; text = "Your last payment failed. Update your card to avoid interruption."; Icon = AlertTriangle; }
  else if (["unpaid", "canceled", "trial_expired"].includes(s)) { tone = "bg-red-50 border-red-200 text-red-900"; Icon = XCircle; text = s === "trial_expired" ? "Your free trial has ended. Choose a plan to continue." : "Your subscription is inactive. Sending is paused until you reactivate."; }
  else if (acc.wallet && acc.wallet.balance_micros <= 0 && acc.wallet.block_on_empty) { tone = "bg-amber-50 border-amber-200 text-amber-900"; Icon = AlertTriangle; text = "Your wallet is empty and sending is paused."; }
  if (!tone) return null;

  return (
    <div className={`border-b px-4 py-2 text-xs font-medium flex items-center gap-2 ${tone}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span className="flex-1">{text}</span>
      <Link to="/settings?tab=billing" className="font-bold underline underline-offset-2 whitespace-nowrap">Manage billing</Link>
    </div>
  );
}
