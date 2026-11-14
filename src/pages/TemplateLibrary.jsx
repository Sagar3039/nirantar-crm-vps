import { Search, Mail, MessageSquare, LayoutTemplate, Workflow, Share2, FileText } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, PageTabs, Toolbar, EmptyState } from "@/components/app/kit";

const categories = ["All", "Email", "SMS", "Funnels", "Automations", "Social"];

const CATEGORY_ICON = {
  Email: Mail,
  SMS: MessageSquare,
  Funnels: LayoutTemplate,
  Automations: Workflow,
  Social: Share2,
};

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

  const tabs = categories.map((c) => ({
    key: c,
    label: c,
    count: c === "All" ? templates.length : templates.filter((t) => t.category === c).length,
  }));

  return (
    <Page>
      <PageHeader
        title="Template Library"
        description="Ready-made emails, texts, funnels and automations you can copy into any sub-account."
      >
        <PageTabs items={tabs} value={activeCategory} onChange={setActiveCategory} />
      </PageHeader>

      <Toolbar>
        <div className="flex h-8 w-full items-center gap-2 rounded-lg border border-line-2 bg-surface-2 px-2.5 transition-colors focus-within:border-primary/60 sm:w-72">
          <Search className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" aria-hidden="true" />
          <input
            type="search"
            name="template-search"
            aria-label="Search templates"
            autoComplete="off"
            placeholder="Search templates…"
            className="w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-4"
          />
        </div>
        <p className="ml-auto text-[12.5px] text-ink-3 tabular-nums">
          {filtered.length} {filtered.length === 1 ? "template" : "templates"}
        </p>
      </Toolbar>

      {filtered.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={FileText}
            title={`No ${activeCategory} templates yet`}
            body="New templates are added regularly. Pick another category for now."
            action={<Button variant="outline" size="sm" onClick={() => setActiveCategory("All")}>Show All Templates</Button>}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((t) => {
            const Icon = CATEGORY_ICON[t.category] || FileText;
            return (
              <article key={t.name} className="panel panel-hover flex flex-col p-4">
                <div className="flex items-center gap-2 text-[12px] font-medium text-ink-3">
                  <Icon className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" />
                  {t.category}
                </div>
                <h3 className="mt-3 text-[14px] font-semibold text-ink">{t.name}</h3>
                <p className="mt-1 text-[12.5px] text-ink-3 tabular-nums">Used {t.uses.toLocaleString()} times</p>
                <div className="mt-4 border-t border-line pt-3">
                  <Button variant="outline" size="sm" className="w-full">Use Template</Button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </Page>
  );
}
