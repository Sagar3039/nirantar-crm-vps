import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { ExternalLink, Link2 } from "lucide-react";
import { readSubAccount } from "@/lib/tenancyWrites";
import { useAuth } from "@/lib/AuthContext";
import { Page, EmptyState } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import useAgencyBranding from "./useAgencyBranding";
import { isSafeUrl } from "./customLinks";
import { useTranslation } from "@/i18n/react";

/**
 * Embedded Custom Menu Link. Routes: `/custom/:linkId` (agency layout) and
 * `/account/:accountId/custom/:linkId` (sub-account layout). The link comes from the agency doc of the
 * current agency (for a sub-account: the sub-account's agency).
 */
export default function CustomLinkFrame() {
  const { t } = useTranslation("settings");
  const { linkId, accountId } = useParams();
  const { user } = useAuth();
  const [subAgencyId, setSubAgencyId] = useState(null);
  const [subLoaded, setSubLoaded] = useState(!accountId);

  useEffect(() => {
    if (!accountId) { setSubLoaded(true); return; }
    let alive = true;
    readSubAccount(accountId)
      .then((sub) => { if (alive) setSubAgencyId(sub ? sub.agency_id || null : null); })
      .catch(() => {})
      .finally(() => { if (alive) setSubLoaded(true); });
    return () => { alive = false; };
  }, [accountId]);

  const agencyId = accountId ? subAgencyId : user?.agency_id;
  const { agency, loading } = useAgencyBranding(subLoaded ? agencyId : null);
  const link = (agency?.custom_menu_links || []).find((l) => l.id === linkId);
  const allowedHere = link && (accountId
    ? (link.show_in === "sub_accounts" || link.show_in === "both") &&
      (!(link.sub_account_ids || []).length || link.sub_account_ids.includes(accountId))
    : link.show_in === "agency" || link.show_in === "both");

  if (!subLoaded || loading) {
    return (
      <SkeletonGroup label={t("common:status.loading")} className="flex h-full min-h-[calc(100vh-56px)] flex-col">
        <div className="flex h-10 flex-shrink-0 items-center justify-between gap-3 border-b border-line px-4">
          <Skeleton className="h-3 w-32" />
          <Skeleton className="h-3 w-24" />
        </div>
        <div className="flex flex-1 p-4"><Skeleton className="w-full flex-1 rounded-xl" /></div>
      </SkeletonGroup>
    );
  }

  if (!link || !allowedHere || !isSafeUrl(link.url)) {
    return (
      <Page width="narrow">
        <EmptyState icon={Link2} title={t("agency.link_frame.unavailable_title")} body={t("agency.link_frame.unavailable_body")} />
      </Page>
    );
  }

  return (
    <div className="flex h-full min-h-[calc(100vh-56px)] flex-col">
      <div className="flex h-10 flex-shrink-0 items-center justify-between gap-3 border-b border-line px-4">
        <p className="truncate text-[13px] font-medium text-ink">{link.label}</p>
        <Button asChild variant="ghost" size="sm">
          <a href={link.url} target="_blank" rel="noopener noreferrer">
            <ExternalLink aria-hidden="true" /> {t("agency.link_frame.open_new_tab")}
          </a>
        </Button>
      </div>
      <iframe
        title={link.label}
        src={link.url}
        className="w-full flex-1 border-0 bg-white"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
        referrerPolicy="no-referrer"
      />
      <p className="flex-shrink-0 border-t border-line px-4 py-1.5 text-[11.5px] text-ink-4">
        {t("agency.link_frame.blank_hint")}
      </p>
    </div>
  );
}
