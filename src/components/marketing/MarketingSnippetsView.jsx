import SnippetsView from "@/components/conversations/SnippetsView";
import { FileText, Sparkles } from "lucide-react";

export default function MarketingSnippetsView({ accountId }) {
  return (
    <div className="space-y-6">
      <div className="bg-primary/5 border border-primary/20 rounded-2xl p-4 flex items-start gap-3">
        <div className="w-8 h-8 rounded-xl bg-primary/10 flex items-center justify-center text-primary shrink-0 mt-0.5">
          <Sparkles className="w-4 h-4" />
        </div>
        <div>
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
            <FileText className="w-4 h-4 text-primary" /> Reusable Marketing Snippets
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Create snippets for quick insertion into marketing emails, SMS sequences, and workflow campaigns. Snippets can contain formatted text, standard disclosures, and common product descriptions.
          </p>
        </div>
      </div>

      <SnippetsView accountId={accountId} />
    </div>
  );
}
