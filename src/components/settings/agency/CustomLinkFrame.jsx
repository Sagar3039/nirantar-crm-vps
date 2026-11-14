import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { ExternalLink, Link2 } from "lucide-react";
import { doc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { Page, EmptyState } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import useAgencyBranding from "./useAgencyBranding";
import { isSafeUrl } from "./customLinks";

/**
 * Embedded Custom Menu Link. Routes: `/custom/:linkId` (agency layout) and
 * `/account/:accountId/custom/:linkId` (sub-account layout). The link comes from the agency doc of the
 * current agency (for a sub-account: the sub-account's agency).
 */
export default function CustomLinkFrame() {
  const { linkId, accountId } = useParams();
  const { user } = useAuth();
  const [subAgencyId, setSubAgencyId] = useState(null);
  const [subLoaded, setSubLoaded] = useState(!accountId);

  useEffect(() => {
    if (!accountId) { setSubLoaded(true); return; }
    let alive = true;
    getDoc(doc(db, "SubAccount", accountId))
      .then((snap) => { if (alive) setSubAgencyId(snap.exists() ? snap.data().agency_id || null : null); })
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
    return <div className="p-8 text-[13px] text-ink-3">Loading…</div>;
  }

  if (!link || !allowedHere || !isSafeUrl(link.url)) {
    return (
      <Page width="narrow">
        <EmptyState icon={Link2} title="This link is not available" body="It may have been removed or changed. Ask your agency admin to check Settings → Custom Menu Links." />
      </Page>
    );
  }

  return (
    <div className="flex h-full min-h-[calc(100vh-56px)] flex-col">
      <div className="flex h-10 flex-shrink-0 items-center justify-between gap-3 border-b border-line px-4">
        <p className="truncate text-[13px] font-medium text-ink">{link.label}</p>
        <Button asChild variant="ghost" size="sm">
          <a href={link.url} target="_blank" rel="noopener noreferrer">
            <ExternalLink aria-hidden="true" /> Open in New Tab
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
        Blank? Some sites refuse to be embedded. Use Open in New Tab instead.
      </p>
    </div>
  );
}
