import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Clock, XCircle } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { agencyTarget, bill } from "@/lib/billingApi";
import { useTranslation } from "@/i18n/react";
import { formatDate, formatNumber } from "@/i18n/format";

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
  const { t } = useTranslation("billing");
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
  const days = (n) => ({ count: n, n: formatNumber(n) });
  // Razorpay accounts pay by AutoPay (card, UPI or eMandate); "manual" ones get an invoice and have no card at all.
  const how = acc.provider_name === "razorpay" ? "autopay" : acc.provider_name === "manual" ? "invoice" : "card";
  const deletion = e.deletion_at ? ` ${t("banner.deletion", days(e.deletion_days_left))}` : "";
  let tone = null;
  let text = null;
  let Icon = Clock;
  if (s === "incomplete") return null; // the start-trial screen already says what to do
  if (e.lock_reason === "platform_suspended" || s === "suspended") { tone = TONE.red; Icon = XCircle; text = t("banner.suspended"); }
  else if (s === "trialing" && left <= 7) { tone = TONE.blue; text = t(`banner.trial_ends_${how}`, { ...days(left), plan: acc.plan_name || t("banner.your_plan") }); }
  else if (s === "past_due" && e.state === "grace") { tone = TONE.amber; Icon = AlertTriangle; text = t(`banner.grace_${how}`, days(e.grace_days_left)); }
  else if (s === "past_due" || s === "unpaid") { tone = TONE.red; Icon = XCircle; text = `${t("banner.locked")}${deletion}`; }
  else if (s === "paused") { tone = TONE.neutral; text = t("banner.paused"); }
  else if (["canceled", "trial_expired"].includes(s)) { tone = TONE.red; Icon = XCircle; text = `${s === "trial_expired" ? t("banner.trial_ended") : t("banner.cancelled")}${deletion}`; }
  else if (acc.cancel_at_period_end) { tone = TONE.amber; Icon = AlertTriangle; text = t("banner.ends_on", { date: formatDate(acc.current_period_end) }); }
  // Not on a free trial: every new customer starts with an empty wallet, and what needs one says so when it is used.
  else if (s !== "trialing" && acc.wallet && acc.wallet.balance_micros <= 0 && acc.wallet.block_on_empty) { tone = TONE.amber; Icon = AlertTriangle; text = t("banner.wallet_empty"); }
  if (!tone) return null;

  return (
    <div role="status" className={`flex min-h-9 items-center gap-2.5 border-b px-4 py-1.5 text-[12.5px] ${tone.bar}`}>
      <Icon aria-hidden="true" className={`w-3.5 h-3.5 shrink-0 ${tone.icon}`} />
      <span className="flex-1 text-ink-2">{text}</span>
      <Link to="/settings?tab=billing" className="whitespace-nowrap rounded-md px-2 py-1 font-medium text-ink transition-colors hover:bg-surface-3">{t("banner.manage")}</Link>
    </div>
  );
}
