import { Monitor, Download, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Page, PageHeader, Section, StatusPill } from "@/components/app/kit";

export default function DesktopApp() {
  const handleDownload = (os) => {
    toast.info(`Nirantar Desktop for ${os} is currently in private beta.`);
  };

  return (
    <Page width="narrow">
      <PageHeader
        title="Desktop App"
        description="A native app for macOS and Windows with desktop notifications."
        actions={<StatusPill tone="neutral">Coming Soon</StatusPill>}
      />
      <Section>
        <div className="flex flex-col items-start gap-6 sm:flex-row sm:items-center">
          <span className="grid h-20 w-20 flex-shrink-0 place-items-center rounded-xl border border-line bg-surface-2">
            <Monitor className="h-8 w-8 text-ink-3" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[16px] font-semibold text-ink">Nirantar Desktop</h2>
            <p className="mt-1 text-[13.5px] text-ink-2">Faster to open, works offline for recent records, and notifies you without a browser tab.</p>
            <p className="mt-2 flex items-center gap-1.5 text-[12.5px] text-ink-3">
              <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
              <span className="font-medium text-ink-2">4.9</span> from 850 reviews
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => handleDownload("macOS")}>
                <Download aria-hidden="true" /> Download for Mac
              </Button>
              <Button size="sm" variant="outline" onClick={() => handleDownload("Windows")}>
                <Download aria-hidden="true" /> Download for Windows
              </Button>
            </div>
          </div>
        </div>
      </Section>
    </Page>
  );
}
