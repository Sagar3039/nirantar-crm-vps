import { ExternalLink, CreditCard, Phone, Mail, Target, Megaphone, Zap } from "lucide-react";
import { Page, PageHeader } from "@/components/app/kit";

const partners = [
  { name: "Stripe", category: "Payments", desc: "Accept payments and manage subscriptions.", icon: CreditCard },
  { name: "Twilio", category: "SMS & Voice", desc: "SMS, voice calls and phone number provisioning.", icon: Phone },
  { name: "Mailgun", category: "Email", desc: "Transactional and bulk email delivery.", icon: Mail },
  { name: "Google Ads", category: "Advertising", desc: "Manage and track Google ad campaigns.", icon: Target },
  { name: "Facebook Ads", category: "Advertising", desc: "Facebook and Instagram ad integration.", icon: Megaphone },
  { name: "Zapier", category: "Automation", desc: "Connect to 5,000+ apps.", icon: Zap },
];

export default function Partners() {
  return (
    <Page>
      <PageHeader title="Partners" description="Integrations and technology partners that work with Nirantar." />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {partners.map((p) => (
          <article key={p.name} className="panel panel-hover flex flex-col p-4">
            <div className="flex items-start justify-between gap-3">
              <span className="grid h-9 w-9 place-items-center rounded-lg border border-line bg-surface-2">
                <p.icon className="h-4 w-4 text-ink-3" aria-hidden="true" />
              </span>
              <ExternalLink className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" />
            </div>
            <h3 className="mt-3 text-[14px] font-semibold text-ink">{p.name}</h3>
            <p className="text-[12px] font-medium text-ink-3">{p.category}</p>
            <p className="mt-2 text-[13px] text-ink-2">{p.desc}</p>
          </article>
        ))}
      </div>
    </Page>
  );
}
