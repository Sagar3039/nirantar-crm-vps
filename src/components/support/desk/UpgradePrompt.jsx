import { BookOpen, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/app/kit";
import { BRAND } from "@/lib/brand";
import { HELP_CENTER_PATH } from "@/lib/helpCenterModel";

/**
 * What a Free plan sees instead of "Open case" (support desk entitlement, docs/vps/SUPPORT_DESK.md): the help articles
 * and the assistant are theirs; cases with our team come with Gold (business hours) and Platinum (24x7).
 */
export default function UpgradePrompt({ entitlement }) {
  const lapsed = entitlement?.status === "downgraded";
  return (
    <Section>
      <div className="flex flex-col gap-4" role="region" aria-label="Upgrade for support cases">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Sparkles aria-hidden="true" className="h-5 w-5" /></span>
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-ink">{lapsed ? "Support cases are paused" : "Support cases come with Gold and Platinum"}</h2>
            <p className="mt-1 text-[13px] leading-5 text-ink-3">
              {lapsed
                ? "Your plan's payment is overdue, so new cases with our team are paused. Help articles and the assistant stay open to you; once the payment is made, cases open again."
                : `Your plan includes the ${BRAND.name} Help Center and the assistant above. Upgrade to Gold for cases with our team in business hours, or to Platinum for 24x7 help with the fastest response times.`}
            </p>
          </div>
        </div>
        <ul className="grid gap-2 text-[12.5px] text-ink-2 sm:grid-cols-3">
          <li className="rounded-lg border border-line px-3 py-2"><b className="block text-ink">Free</b>Help articles + assistant</li>
          <li className="rounded-lg border border-line px-3 py-2"><b className="block text-ink">Gold</b>Cases + chat, business hours, response times</li>
          <li className="rounded-lg border border-line px-3 py-2"><b className="block text-ink">Platinum</b>24x7, phone, fastest response times</li>
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm"><a href={HELP_CENTER_PATH} target="_blank" rel="noopener noreferrer"><BookOpen aria-hidden="true" /> Browse Help Articles</a></Button>
          <p className="self-center text-[12px] text-ink-3">To upgrade, ask your agency or write to us from the contact details on this page.</p>
        </div>
      </div>
    </Section>
  );
}
