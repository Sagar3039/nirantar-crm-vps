import { Smartphone, Download, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, StatusPill } from "@/components/app/kit";

export default function MobileApp() {
  return (
    <Page width="narrow">
      <PageHeader
        title="Mobile App"
        description="Manage your agency and clients from your phone."
        actions={<StatusPill tone="blue">New</StatusPill>}
      />
      <Section>
        <div className="flex flex-col items-start gap-6 sm:flex-row sm:items-center">
          <span className="grid h-20 w-20 flex-shrink-0 place-items-center rounded-xl border border-line bg-surface-2">
            <Smartphone className="h-8 w-8 text-ink-3" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[16px] font-semibold text-ink">Nirantar for iOS and Android</h2>
            <p className="mt-1 text-[13.5px] text-ink-2">Contacts, conversations and pipelines on the go, with push notifications for new leads and messages.</p>
            <p className="mt-2 flex items-center gap-1.5 text-[12.5px] text-ink-3">
              <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
              <span className="font-medium text-ink-2">4.8</span> from 1,200 reviews
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <Button size="sm"><Download aria-hidden="true" /> Get It on the App Store</Button>
              <Button size="sm" variant="outline"><Download aria-hidden="true" /> Get It on Google Play</Button>
            </div>
          </div>
        </div>
      </Section>
    </Page>
  );
}
