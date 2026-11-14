import { Handshake, Copy, DollarSign, Users, TrendingUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Page, PageHeader, Section, StatCard, StatGrid, EmptyState, StatusPill } from "@/components/app/kit";

export default function AffiliatePortal() {
  const referralLink = "https://nirantarcrm.com/ref/YOUR_ID";

  const handleCopy = () => {
    navigator.clipboard?.writeText(referralLink);
    toast.success("Referral link copied to clipboard");
  };

  return (
    <Page>
      <PageHeader
        title="Affiliate Portal"
        description="Earn a commission for every customer you refer."
        actions={<StatusPill tone="neutral">Coming Soon</StatusPill>}
      />

      <Section title="Your Referral Link" description="Share it anywhere. Sign-ups through it are credited to you.">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-[12.5px] text-ink-2">
            {referralLink}
          </code>
          <Button variant="outline" size="sm" className="flex-shrink-0" onClick={handleCopy}>
            <Copy aria-hidden="true" /> Copy Link
          </Button>
        </div>
      </Section>

      <StatGrid className="lg:grid-cols-3">
        <StatCard label="Total Earnings" value="$0.00" hint="Paid and pending" icon={DollarSign} />
        <StatCard label="Referrals" value="0" hint="Sign-ups from your link" icon={Users} />
        <StatCard label="Conversion Rate" value="0%" hint="Sign-ups that became paid" icon={TrendingUp} />
      </StatGrid>

      <Section title="Referrals" flush>
        <EmptyState
          icon={Handshake}
          title="No referrals yet"
          body="Share your referral link. People who sign up through it will appear here."
        />
      </Section>
    </Page>
  );
}
