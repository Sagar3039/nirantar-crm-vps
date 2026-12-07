import { BookOpen, Clock, ExternalLink, Mail, MessageCircle, Phone } from "lucide-react";
import { Section } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";

const ICONS = { email: Mail, phone: Phone, whatsapp: MessageCircle, help: BookOpen };

/** Who to contact, only what is set up (supportModel.contactGroups): the agency first, then Inasuitcase. */
export default function ContactCard({ groups }) {
  const { t } = useTranslation("support");
  if (!groups.length) return null;
  return (
    <Section title={t("request.contact.title")} flush>
      <div className="divide-y divide-line border-t border-line">
        {groups.map((g) => (
          <div key={g.key} className="px-5 py-4">
            <h3 className="break-words text-[12.5px] font-medium text-ink-3">{g.title}</h3>
            <ul className="mt-1.5">
              {g.items.map((i) => {
                const Icon = ICONS[i.key];
                return (
                  <li key={i.key}>
                    <a
                      href={i.href}
                      {...(i.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                      className="-mx-2 flex min-h-[44px] items-center gap-3 rounded-lg px-2 py-1.5 text-[13.5px] text-ink hover:bg-surface-2"
                    >
                      <Icon aria-hidden="true" className="h-4 w-4 flex-shrink-0 text-ink-4" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[11.5px] text-ink-3">{i.label}</span>
                        <span className="block break-all">{i.value}</span>
                      </span>
                      {i.external && <><ExternalLink aria-hidden="true" className="h-3 w-3 flex-shrink-0 text-ink-4" /><span className="sr-only">{t("request.contact.new_tab")}</span></>}
                    </a>
                  </li>
                );
              })}
            </ul>
            {g.hours && <p className="mt-2 flex items-start gap-2 text-[12.5px] text-ink-3"><Clock aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-ink-4" /> {g.hours}</p>}
          </div>
        ))}
      </div>
    </Section>
  );
}
