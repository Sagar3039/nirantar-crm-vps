import { ThumbsUp, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";

const ideas = [
  { title: "Dark mode for sub-account dashboard", votes: 142, status: "planned", author: "Jane D." },
  { title: "Bulk import contacts via CSV", votes: 98, status: "in-progress", author: "Mark S." },
  { title: "Two-factor authentication", votes: 87, status: "completed", author: "Alex R." },
  { title: "Mobile app for agency owners", votes: 76, status: "planned", author: "Sarah K." },
  { title: "Webhook triggers for deal stages", votes: 64, status: "in-progress", author: "Tom W." },
];

const statusColors = { planned: "bg-blue-100 text-blue-700", "in-progress": "bg-yellow-100 text-yellow-700", completed: "bg-green-100 text-green-700" };

export default function Ideas() {
  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Ideas</h1>
          <p className="text-sm text-muted-foreground mt-1">Submit and vote on feature ideas</p>
        </div>
        <Button className="gap-2 rounded-xl"><Plus className="w-4 h-4" /> Submit Idea</Button>
      </div>
      <div className="space-y-3">
        {ideas.map(idea => (
          <div key={idea.title} className="bg-card border border-border rounded-2xl p-4 flex items-center gap-4">
            <button className="flex flex-col items-center gap-1 text-muted-foreground hover:text-primary transition-colors min-w-[48px]">
              <ThumbsUp className="w-4 h-4" />
              <span className="text-xs font-semibold">{idea.votes}</span>
            </button>
            <div className="flex-1">
              <h3 className="font-medium text-foreground">{idea.title}</h3>
              <p className="text-xs text-muted-foreground mt-0.5">by {idea.author}</p>
            </div>
            <span className={`text-xs px-2.5 py-1 rounded-full font-medium capitalize ${statusColors[idea.status]}`}>{idea.status}</span>
          </div>
        ))}
      </div>
    </div>
  );
}