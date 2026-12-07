import EmailTemplatesView from "./EmailTemplatesView";
import { useTranslation } from "@/i18n/react";

/**
 * Marketing → Emails → Templates.
 * Email templates only, like HighLevel. Reusable text / email replies are Snippets (Marketing → Snippets);
 * reusable SMS content is a Text Snippet - there is no separate SMS-template list.
 */
export default function TemplatesHubView({ accountId }) {
  const { t } = useTranslation("marketing");
  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-[80ch] text-[13px] text-ink-3">
        {t("templates.hubIntro")}
      </p>
      <EmailTemplatesView accountId={accountId} />
    </div>
  );
}
