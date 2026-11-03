import { Handshake, Copy, DollarSign, Users, TrendingUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

export default function AffiliatePortal() {
  const referralLink = "https://nirantarcrm.com/ref/YOUR_ID";

  const handleCopy = () => {
    navigator.clipboard?.writeText(referralLink);
    toast.success("Referral link copied to clipboard");
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">Affiliate Portal</h1>
            <span className="text-xs bg-muted text-muted-foreground px-2 py-0.5 rounded font-medium">Coming Soon</span>
          </div>
          <p className="text-sm text-muted-foreground mt-1">Earn commissions by referring new customers</p>
        </div>
      </div>

      <div className="bg-card border border-border rounded-2xl p-6">
        <h2 className="font-semibold text-foreground mb-3">Your Referral Link</h2>
        <div className="flex items-center gap-3">
          <div className="flex-1 bg-muted rounded-xl px-4 py-2.5 text-sm text-muted-foreground font-mono truncate">{referralLink}</div>
          <Button variant="outline" className="gap-2 rounded-xl flex-shrink-0" onClick={handleCopy}>
            <Copy className="w-4 h-4" />Copy
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {[
          { label: "Total Earnings", value: "$0.00", icon: DollarSign },
          { label: "Referrals", value: "0", icon: Users },
          { label: "Conversion Rate", value: "0%", icon: TrendingUp },
        ].map((s) => (
          <div key={s.label} className="bg-card border border-border rounded-2xl p-5 text-center">
            <s.icon className="w-6 h-6 mx-auto mb-2 text-primary" />
            <p className="text-2xl font-bold text-foreground">{s.value}</p>
            <p className="text-xs text-muted-foreground mt-1">{s.label}</p>
          </div>
        ))}
      </div>

      <div className="bg-card border border-border rounded-2xl p-8 text-center">
        <Handshake className="w-10 h-10 mx-auto mb-3 text-muted-foreground opacity-30" />
        <p className="font-medium text-foreground">No referrals yet</p>
        <p className="text-sm text-muted-foreground mt-1">Share your link to start earning commissions</p>
      </div>
    </div>
  );
}