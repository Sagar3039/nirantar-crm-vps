import EmailTemplatesView from "./EmailTemplatesView";

/**
 * Marketing → Emails → Templates.
 * Email templates only, like HighLevel. Reusable text / email replies are Snippets (Marketing → Snippets);
 * reusable SMS content is a Text Snippet - there is no separate SMS-template list.
 */
export default function TemplatesHubView({ accountId }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-[80ch] text-[13px] text-ink-3">
        Full emails you reuse in campaigns, bulk email and workflows, with merge tags and trigger links. Short replies for conversations are Snippets.
      </p>
      <EmailTemplatesView accountId={accountId} />
    </div>
  );
}
