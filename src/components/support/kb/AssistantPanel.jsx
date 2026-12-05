import { useState } from "react";
import { BookOpen } from "lucide-react";
import { toast } from "sonner";
import { Section } from "@/components/app/kit";
import { kb } from "@/lib/supportApi";
import { HELP_CENTER_PATH } from "@/lib/helpCenterModel";
import AssistantChat from "./AssistantChat";
import ArticleDialog from "./ArticleDialog";

/**
 * "Ask the Assistant" on the Customer Support page: answers from the articles this person's plan can read. Gold and
 * Platinum can hand the conversation to the team ("Talk to a Person" = a case with the transcript); Free gets articles.
 * onCase(requestId): the case was opened.
 */
export default function AssistantPanel({ accountId = "", onCase = () => {} }) {
  const [reading, setReading] = useState(null);
  const link = (a, children) => <button type="button" className="text-left text-primary underline-offset-2 hover:underline" onClick={() => setReading(a.id)}>{children}</button>;
  return (
    <Section
      title="Ask the Assistant"
      description="Quick answers from our help articles, any time."
      actions={<a className="inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink" href={HELP_CENTER_PATH} target="_blank" rel="noopener noreferrer"><BookOpen aria-hidden="true" className="h-3.5 w-3.5" /> Help Center</a>}
    >
      <AssistantChat
        ask={(sessionId, q) => kb.ask(sessionId, q, accountId || undefined)}
        feedback={(sessionId, helpful) => kb.feedback(sessionId, helpful)}
        articleLink={link}
        onHandoff={async (sessionId, message) => {
          const r = await kb.handoff(sessionId, message, accountId || undefined);
          toast.success(r.case?.number ? `Case #${r.case.number} is open.` : "Sent to our support team.");
          onCase(r.request?.id);
          return r;
        }}
        noHandoff={<p className="text-[12.5px] text-ink-3">Talking to a person comes with Gold and Platinum support. Ask your agency about upgrading, or browse the help articles.</p>}
      />
      <ArticleDialog articleId={reading} accountId={accountId} onClose={() => setReading(null)} />
    </Section>
  );
}
