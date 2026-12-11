import { Building2, ExternalLink, Mail, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonInline } from "@/components/ui/skeleton";
import { contactDisplayName, contactInitials } from "./opportunityForm";
import { useTranslation } from "@/i18n/react";

/** The opportunity's contact at a glance: name, email, phone, company, "Open contact" and "Change". */
export default function ContactQuickView({ contact, onOpen, onChange, loading = false }) {
  const { t } = useTranslation("pipeline");
  if (!contact) return null;
  const name = contactDisplayName(contact);
  return (
    <div className="flex items-start gap-3 rounded-xl border border-line bg-surface-2 p-3">
      <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface-4 text-[12px] font-semibold text-ink-2">
        {contactInitials(contact)}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-semibold text-ink">{name}</p>
        <ul className="mt-1 space-y-0.5 text-[12.5px] text-ink-3">
          {contact.email ? (
            <li className="flex min-w-0 items-center gap-1.5">
              <Mail aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
              <span className="sr-only">{t("modal.quick.email")}</span>
              <a href={`mailto:${contact.email}`} className="truncate hover:text-ink hover:underline">{contact.email}</a>
            </li>
          ) : null}
          {contact.phone ? (
            <li className="flex min-w-0 items-center gap-1.5">
              <Phone aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
              <span className="sr-only">{t("modal.quick.phone")}</span>
              <a href={`tel:${contact.phone}`} className="truncate tabular-nums hover:text-ink hover:underline">{contact.phone}</a>
            </li>
          ) : null}
          {contact.company ? (
            <li className="flex min-w-0 items-center gap-1.5">
              <Building2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
              <span className="sr-only">{t("modal.quick.company")}</span>
              <span className="truncate">{contact.company}</span>
            </li>
          ) : null}
          {!contact.email && !contact.phone && !contact.company && <li>{loading && contact._stub ? <SkeletonInline className="w-40" /> : t("modal.quick.none")}</li>}
        </ul>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center">
        {onOpen && (
          <Button type="button" variant="ghost" size="sm" onClick={onOpen} aria-label={t("modal.quick.open_label", { name })}>
            <ExternalLink aria-hidden="true" />
            {t("modal.quick.open")}
          </Button>
        )}
        {onChange && (
          <Button type="button" variant="outline" size="sm" onClick={onChange} aria-label={t("modal.quick.change_label", { name })}>
            {t("modal.quick.change")}
          </Button>
        )}
      </div>
    </div>
  );
}
