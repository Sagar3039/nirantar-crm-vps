import EmailTemplatesView from "./EmailTemplatesView";

/**
 * Marketing → Emails → Templates.
 * Email templates only, like HighLevel. Reusable text / email replies are Snippets (Marketing → Snippets);
 * reusable SMS content is a Text Snippet - there is no separate SMS-template list.
 */
export default function TemplatesHubView({ accountId }) {
  return (
    <div className="space-y-6">
      <div className="border-b border-border pb-4">
        <h2 className="text-base font-semibold text-foreground">Email Templates</h2>
        <p className="text-xs text-muted-foreground mt-0.5">
          Full emails you reuse in campaigns, bulk email and workflows, with merge tags and trigger links. Short replies for conversations are Snippets.
        </p>
      </div>
      <EmailTemplatesView accountId={accountId} />
    </div>
  );
}
