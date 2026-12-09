/**
 * Conversations right rail: the open contact's opportunities (GHL "Opportunities"): pipeline, stage, value, status,
 * Add (the same opportunity window as the Opportunities page) and a stage menu per open deal. The contact page's
 * Opportunities section (components/pipeline/modal/ContactOpportunities.jsx) in the narrow panel, so saves, stage-move
 * timeline entries and permissions stay in one place. Deals are read for this contact only.
 */
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import ContactOpportunities from "@/components/pipeline/modal/ContactOpportunities";
import { useTranslation } from "@/i18n/react";
import { PanelShell } from "./PanelShell";
import useRailContact from "./useRailContact";

export default function OpportunitiesPanel({ accountId, contactId, contact: given = null, subAccount = null, onClose }) {
  const { t } = useTranslation("conversations");
  const { contact, loading, error } = useRailContact(accountId, contactId, given);
  if (loading || error || !contact) {
    return <PanelShell title={t("rail.opportunities.title")} onClose={onClose} loading={loading} error={error || !contact ? t("rail.common.contact_failed") : ""} />;
  }
  const close = onClose ? (
    <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label={t("rail.common.close")} title={t("rail.common.close")} onClick={onClose}>
      <X aria-hidden="true" className="!size-3.5" />
    </Button>
  ) : null;
  return (
    <section aria-label={t("rail.opportunities.title")} className="h-full min-h-0 overflow-y-auto bg-surface-1 px-3 py-2.5">
      <ContactOpportunities accountId={accountId} contact={contact} subAccount={subAccount} inlineStage headerExtra={close} />
    </section>
  );
}
