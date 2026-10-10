import TriggerLinksView from "@/components/conversations/TriggerLinksView";
import { Link2, Zap } from "lucide-react";

export default function MarketingTriggerLinksView({ accountId }) {
  return (
    <div className="space-y-6">
      <div className="bg-primary/5 border border-primary/20 rounded-2xl p-4 flex items-start gap-3">
        <div className="w-8 h-8 rounded-xl bg-primary/10 flex items-center justify-center text-primary shrink-0 mt-0.5">
          <Zap className="w-4 h-4" />
        </div>
        <div>
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
            <Link2 className="w-4 h-4 text-primary" /> Trackable Trigger Links
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Embed intelligent trigger links in your marketing campaigns. When contacts click a trigger link, the system tracks the engagement, increments click metrics, and can initiate automated follow-up workflows.
          </p>
        </div>
      </div>

      <TriggerLinksView accountId={accountId} />
    </div>
  );
}
