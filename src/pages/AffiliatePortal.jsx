import { useEffect, useState } from "react";
import { Handshake, Copy, Users, UserCheck, Check } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, StatCard, StatGrid, EmptyState, StatusPill } from "@/components/app/kit";
import { useAuth } from "@/lib/AuthContext";
import { agencyAffiliate } from "@/lib/agencyApi";

/**
 * Agency referral link. Agencies that sign up through /signup?ref=<code> are attributed to this agency
 * (Agency.referred_by_agency_id, set server-side in ensureUserProfile). Commission payouts are not automated.
 */
export default function AffiliatePortal() {
  const { user, activeAgencyId } = useAuth();
  const agencyId = activeAgencyId || user?.agency_id || null;
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await agencyAffiliate("get", user?.isPlatformAdmin && agencyId ? { agencyId } : {});
        if (alive) setData(res);
      } catch (err) {
        if (alive) setError(err.message);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [agencyId, user?.isPlatformAdmin]);

  const link = data ? `${window.location.origin}${data.link}` : "";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      toast.success("Referral link copied.");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy. Select the link and copy it by hand.");
    }
  };

  return (
    <Page>
      <PageHeader
        title="Affiliate Portal"
        description="Share your referral link. Agencies that sign up with it are credited to you."
      />

      {loading ? (
        <Section><p className="text-[13px] text-ink-3">Loading…</p></Section>
      ) : error ? (
        <Section><EmptyState icon={Handshake} title="Could not load your referral link" body={`${error} Refresh the page to try again.`} /></Section>
      ) : (
        <>
          <StatGrid className="lg:grid-cols-2">
            <StatCard label="Referred sign-ups" value={data.total} icon={Users} />
            <StatCard label="Active referred agencies" value={data.active} icon={UserCheck} />
          </StatGrid>

          <Section title="Your referral link" description="Anyone who creates an agency from this link is attributed to you.">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <label htmlFor="ref-link" className="sr-only">Referral link</label>
              <input
                id="ref-link"
                readOnly
                value={link}
                onFocus={(e) => e.target.select()}
                className="h-9 flex-1 rounded-lg border border-line-2 bg-surface-3 px-3 font-mono text-[12.5px] text-ink"
              />
              <Button size="sm" onClick={copy}>
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />} {copied ? "Copied" : "Copy Link"}
              </Button>
            </div>
            <p className="mt-2 text-[12.5px] text-ink-3">
              Code <span className="font-mono text-ink-2">{data.code}</span>. Commissions are not paid out automatically: use this list to settle referrals with your partners.
            </p>
          </Section>

          <Section title="Referred agencies" flush>
            {data.signups.length === 0 ? (
              <EmptyState icon={Handshake} title="No referrals yet" body="Share your link. Agencies that sign up with it appear here." />
            ) : (
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-line">
                    <th scope="col" className="px-5 py-2.5 text-[12px] font-medium text-ink-3">Agency</th>
                    <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">Status</th>
                    <th scope="col" className="px-5 py-2.5 text-right text-[12px] font-medium text-ink-3">Signed up</th>
                  </tr>
                </thead>
                <tbody>
                  {data.signups.map((s, i) => (
                    <tr key={`${s.agency_name}-${i}`} className="h-11 border-b border-line last:border-0">
                      <td className="px-5 text-[13px] text-ink">{s.agency_name}</td>
                      <td className="px-3"><StatusPill tone={s.status === "active" ? "green" : "amber"}>{s.status === "active" ? "Active" : "Suspended"}</StatusPill></td>
                      <td className="px-5 text-right text-[12.5px] tabular-nums text-ink-3">{s.created_at ? new Date(s.created_at).toLocaleDateString() : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
        </>
      )}
    </Page>
  );
}
