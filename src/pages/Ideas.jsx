import { ChevronUp, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, StatusPill } from "@/components/app/kit";

const ideas = [
  { title: "Dark mode for sub-account dashboard", votes: 142, status: "planned", author: "Jane D." },
  { title: "Bulk import contacts via CSV", votes: 98, status: "in-progress", author: "Mark S." },
  { title: "Two-factor authentication", votes: 87, status: "completed", author: "Alex R." },
  { title: "Mobile app for agency owners", votes: 76, status: "planned", author: "Sarah K." },
  { title: "Webhook triggers for deal stages", votes: 64, status: "in-progress", author: "Tom W." },
];

const STATUS = {
  planned: { label: "Planned", tone: "blue" },
  "in-progress": { label: "In Progress", tone: "amber" },
  completed: { label: "Completed", tone: "green" },
};

export default function Ideas() {
  return (
    <Page width="narrow">
      <PageHeader
        title="Ideas"
        description="Suggest features and vote on what we build next."
        actions={<Button size="sm"><Plus aria-hidden="true" /> Submit Idea</Button>}
      />
      <Section flush>
        <ul className="divide-y divide-line">
          {ideas.map((idea) => {
            const st = STATUS[idea.status] || STATUS.planned;
            return (
              <li key={idea.title} className="flex items-center gap-4 px-4 py-3">
                <button
                  type="button"
                  aria-label={`Vote for ${idea.title}, ${idea.votes} votes`}
                  className="flex w-12 flex-shrink-0 flex-col items-center rounded-lg border border-line bg-surface-2 py-1.5 text-ink-3 transition-colors hover:border-line-2 hover:text-ink"
                >
                  <ChevronUp className="h-4 w-4" aria-hidden="true" />
                  <span className="text-[12px] font-semibold tabular-nums">{idea.votes}</span>
                </button>
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-[13.5px] font-medium text-ink">{idea.title}</h3>
                  <p className="mt-0.5 text-[12px] text-ink-3">Suggested by {idea.author}</p>
                </div>
                <StatusPill tone={st.tone}>{st.label}</StatusPill>
              </li>
            );
          })}
        </ul>
      </Section>
    </Page>
  );
}
