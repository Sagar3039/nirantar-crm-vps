import { Search } from "lucide-react";
import { useState } from "react";

const categories = ["All", "Email", "SMS", "Funnels", "Automations", "Social"];

const templates = [
  { name: "Welcome Email Sequence", category: "Email", uses: 2340 },
  { name: "Lead Nurture Drip", category: "Email", uses: 1820 },
  { name: "Appointment Reminder SMS", category: "SMS", uses: 3100 },
  { name: "Review Request Flow", category: "Automations", uses: 980 },
  { name: "Sales Funnel Starter", category: "Funnels", uses: 1500 },
  { name: "Re-engagement Campaign", category: "Email", uses: 760 },
];

export default function TemplateLibrary() {
  const [activeCategory, setActiveCategory] = useState("All");
  const filtered = activeCategory === "All" ? templates : templates.filter(t => t.category === activeCategory);

  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Template Library</h1>
        <p className="text-sm text-muted-foreground mt-1">Ready-to-use templates for your campaigns and automations</p>
      </div>

      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-2 bg-muted rounded-xl px-3 py-2 w-56">
          <Search className="w-4 h-4 text-muted-foreground" />
          <input placeholder="Search templates..." className="bg-transparent text-sm outline-none w-full placeholder:text-muted-foreground" />
        </div>
        {categories.map(c => (
          <button
            key={c}
            onClick={() => setActiveCategory(c)}
            className={`px-4 py-2 rounded-xl text-sm font-medium transition-colors ${activeCategory === c ? "bg-primary text-white" : "bg-card border border-border text-muted-foreground hover:text-foreground"}`}
          >{c}</button>
        ))}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {filtered.map(t => (
          <div key={t.name} className="bg-card border border-border rounded-2xl p-5 hover:shadow-md transition-all">
            <div className="flex items-start justify-between mb-3">
              <span className="text-xs bg-accent text-accent-foreground px-2.5 py-1 rounded-full font-medium">{t.category}</span>
            </div>
            <h3 className="font-semibold text-foreground">{t.name}</h3>
            <p className="text-xs text-muted-foreground mt-1 mb-4">{t.uses.toLocaleString()} uses</p>
            <button className="w-full text-center text-sm font-medium text-primary hover:underline">Use Template</button>
          </div>
        ))}
      </div>
    </div>
  );
}