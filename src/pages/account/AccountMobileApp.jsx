import { Smartphone, ArrowUpRight } from "lucide-react";
import { Page, PageHeader, Section } from "@/components/app/kit";

const STORES = [
  { href: "https://apple.com/app-store", eyebrow: "Download on the", name: "App Store" },
  { href: "https://play.google.com", eyebrow: "Get it on", name: "Google Play" },
];

export default function AccountMobileApp() {
  return (
    <Page width="narrow">
      <PageHeader title="Mobile App" description="Work with leads and conversations from your phone." />

      <Section>
        <div className="flex items-start gap-4">
          <div className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-line bg-surface-2">
            <Smartphone aria-hidden="true" className="h-5 w-5 text-ink-3" />
          </div>
          <div className="min-w-0">
            <h2 className="text-[14px] font-semibold text-ink">Nirantar for iOS and Android</h2>
            <p className="mt-1 max-w-[60ch] text-[13.5px] leading-6 text-ink-2">
              Get notified about new messages, reply to conversations, check reports and move deals along while you are away from your desk.
            </p>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-3 border-t border-line pt-5 sm:grid-cols-2">
          {STORES.map((s) => (
            <a
              key={s.name}
              href={s.href}
              target="_blank"
              rel="noopener noreferrer"
              className="panel panel-hover group flex items-center justify-between gap-3 px-4 py-3"
            >
              <span>
                <span className="block text-[11.5px] text-ink-3">{s.eyebrow}</span>
                <span className="block text-[14px] font-semibold text-ink">{s.name}</span>
              </span>
              <ArrowUpRight aria-hidden="true" className="h-4 w-4 text-ink-4 transition-colors group-hover:text-ink-2" />
            </a>
          ))}
        </div>
      </Section>
    </Page>
  );
}
