import { useEffect, useState } from "react";
import { Handshake, Copy, Users, UserCheck, Check } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, StatCard, StatGrid, EmptyState, StatusPill } from "@/components/app/kit";
import { Skeleton, SkeletonGroup, SkeletonInline, SkeletonTable } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/AuthContext";
import { agencyAffiliate } from "@/lib/agencyApi";
import { useTranslation, Trans } from "@/i18n/react";
import { formatDate } from "@/i18n/format";

/**
 * Agency referral link. Agencies that sign up through /signup?ref=<code> are attributed to this agency
 * (Agency.referred_by_agency_id, set server-side in ensureUserProfile). Commission payouts are not automated.
 */
export default function AffiliatePortal() {
  const { t } = useTranslation("pages");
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
      toast.success(t("agency.affiliate.copied_toast"));
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t("agency.affiliate.copy_failed"));
    }
  };

  return (
    <Page>
      <PageHeader
        title={t("agency.affiliate.title")}
        description={t("agency.affiliate.desc")}
      />

      {loading ? (
        <>
          <StatGrid className="lg:grid-cols-2">
            <StatCard label={t("agency.affiliate.stat_signups")} value={<SkeletonInline />} icon={Users} />
            <StatCard label={t("agency.affiliate.stat_active")} value={<SkeletonInline />} icon={UserCheck} />
          </StatGrid>
          <Section title={t("agency.affiliate.link_title")} description={t("agency.affiliate.link_desc")}>
            <SkeletonGroup label={t("agency.affiliate.loading")}>
              <Skeleton className="h-9 w-full rounded-lg" />
              <Skeleton className="mt-3 h-2.5 w-56 max-w-full opacity-60" />
            </SkeletonGroup>
          </Section>
          <Section title={t("agency.affiliate.referred")} flush>
            <SkeletonTable rows={4} cols={3} />
          </Section>
        </>
      ) : error ? (
        <Section><EmptyState icon={Handshake} title={t("agency.affiliate.load_failed")} body={t("agency.affiliate.load_failed_body", { error })} /></Section>
      ) : (
        <>
          <StatGrid className="lg:grid-cols-2">
            <StatCard label={t("agency.affiliate.stat_signups")} value={data.total} icon={Users} />
            <StatCard label={t("agency.affiliate.stat_active")} value={data.active} icon={UserCheck} />
          </StatGrid>

          <Section title={t("agency.affiliate.link_title")} description={t("agency.affiliate.link_desc")}>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <label htmlFor="ref-link" className="sr-only">{t("agency.affiliate.link_label")}</label>
              <input
                id="ref-link"
                readOnly
                value={link}
                onFocus={(e) => e.target.select()}
                className="h-9 flex-1 rounded-lg border border-line-2 bg-surface-3 px-3 font-mono text-[12.5px] text-ink"
              />
              <Button size="sm" onClick={copy}>
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />} {copied ? t("agency.affiliate.copied") : t("agency.affiliate.copy")}
              </Button>
            </div>
            <p className="mt-2 text-[12.5px] text-ink-3">
              <Trans t={t} i18nKey="agency.affiliate.code_note" values={{ code: data.code }} components={{ code: <span className="font-mono text-ink-2" /> }} />
            </p>
          </Section>

          <Section title={t("agency.affiliate.referred")} flush>
            {data.signups.length === 0 ? (
              <EmptyState icon={Handshake} title={t("agency.affiliate.none")} body={t("agency.affiliate.none_body")} />
            ) : (
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-line">
                    <th scope="col" className="px-5 py-2.5 text-[12px] font-medium text-ink-3">{t("agency.affiliate.col_agency")}</th>
                    <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">{t("agency.affiliate.col_status")}</th>
                    <th scope="col" className="px-5 py-2.5 text-right text-[12px] font-medium text-ink-3">{t("agency.affiliate.col_signed")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.signups.map((s, i) => (
                    <tr key={`${s.agency_name}-${i}`} className="h-11 border-b border-line last:border-0">
                      <td className="px-5 text-[13px] text-ink">{s.agency_name}</td>
                      <td className="px-3"><StatusPill tone={s.status === "active" ? "green" : "amber"}>{s.status === "active" ? t("agency.affiliate.active") : t("agency.affiliate.suspended")}</StatusPill></td>
                      <td className="px-5 text-right text-[12.5px] tabular-nums text-ink-3">{s.created_at ? formatDate(s.created_at, { year: "numeric", month: "numeric", day: "numeric" }) : "—"}</td>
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
