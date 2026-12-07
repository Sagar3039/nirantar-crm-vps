import { BookOpen, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/app/kit";
import { BRAND } from "@/lib/brand";
import { HELP_CENTER_PATH } from "@/lib/helpCenterModel";
import { useTranslation } from "@/i18n/react";

/**
 * What a Free plan sees instead of "Open case" (support desk entitlement, docs/vps/SUPPORT_DESK.md): the help articles
 * and the assistant are theirs; cases with our team come with Gold (business hours) and Platinum (24x7).
 */
export default function UpgradePrompt({ entitlement }) {
  const { t } = useTranslation("support");
  const lapsed = entitlement?.status === "downgraded";
  return (
    <Section>
      <div className="flex flex-col gap-4" role="region" aria-label={t("desk.upgrade.region")}>
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Sparkles aria-hidden="true" className="h-5 w-5" /></span>
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-ink">{lapsed ? t("desk.upgrade.paused_title") : t("desk.upgrade.title")}</h2>
            <p className="mt-1 text-[13px] leading-5 text-ink-3">
              {lapsed
                ? t("desk.upgrade.paused_body")
                : t("desk.upgrade.body", { brand: BRAND.name })}
            </p>
          </div>
        </div>
        <ul className="grid gap-2 text-[12.5px] text-ink-2 sm:grid-cols-3">
          <li className="rounded-lg border border-line px-3 py-2"><b className="block text-ink">{t("desk.upgrade.free")}</b>{t("desk.upgrade.free_body")}</li>
          <li className="rounded-lg border border-line px-3 py-2"><b className="block text-ink">{t("desk.upgrade.gold")}</b>{t("desk.upgrade.gold_body")}</li>
          <li className="rounded-lg border border-line px-3 py-2"><b className="block text-ink">{t("desk.upgrade.platinum")}</b>{t("desk.upgrade.platinum_body")}</li>
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm"><a href={HELP_CENTER_PATH} target="_blank" rel="noopener noreferrer"><BookOpen aria-hidden="true" /> {t("desk.upgrade.browse")}</a></Button>
          <p className="self-center text-[12px] text-ink-3">{t("desk.upgrade.how")}</p>
        </div>
      </div>
    </Section>
  );
}
