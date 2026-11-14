import { useState } from "react";
import { Store, Star, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Page, PageHeader, Toolbar, EmptyState, StatusPill } from "@/components/app/kit";

const apps = [
  { name: "Booking Widget", category: "Scheduling", rating: 4.8, reviews: 320, price: "Free" },
  { name: "ChatBot Builder", category: "AI", rating: 4.7, reviews: 210, price: "$19/mo" },
  { name: "Invoice Generator", category: "Payments", rating: 4.6, reviews: 180, price: "Free" },
  { name: "Social Proof Pop-ups", category: "Marketing", rating: 4.5, reviews: 150, price: "$9/mo" },
  { name: "Loyalty Program", category: "Retention", rating: 4.4, reviews: 95, price: "$29/mo" },
  { name: "Video Testimonials", category: "Marketing", rating: 4.8, reviews: 275, price: "$14/mo" },
];

export default function AppMarketplace() {
  const [search, setSearch] = useState("");

  const filteredApps = apps.filter(
    (a) =>
      a.name.toLowerCase().includes(search.toLowerCase()) ||
      a.category.toLowerCase().includes(search.toLowerCase())
  );

  const handleInstall = (appName) => {
    toast.info(`${appName} installation is available in the upcoming Marketplace release.`);
  };

  return (
    <Page>
      <PageHeader
        title="App Marketplace"
        description="Add apps that extend what your sub-accounts can do."
        actions={<StatusPill tone="neutral">Coming Soon</StatusPill>}
      />

      <Toolbar>
        <div className="flex h-8 w-full items-center gap-2 rounded-lg border border-line-2 bg-surface-2 px-2.5 transition-colors focus-within:border-primary/60 sm:w-72">
          <Search className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" aria-hidden="true" />
          <input
            type="search"
            name="app-search"
            aria-label="Search apps"
            autoComplete="off"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search apps or categories…"
            className="w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-4"
          />
        </div>
        <p className="ml-auto text-[12.5px] tabular-nums text-ink-3">
          {filteredApps.length} {filteredApps.length === 1 ? "app" : "apps"}
        </p>
      </Toolbar>

      {filteredApps.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={Search}
            title="No apps match"
            body={`Nothing matches "${search}". Try a different name or category.`}
            action={<Button variant="outline" size="sm" onClick={() => setSearch("")}>Clear Search</Button>}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filteredApps.map((app) => (
            <article key={app.name} className="panel panel-hover flex flex-col p-4">
              <div className="flex items-start justify-between gap-3">
                <span className="grid h-9 w-9 place-items-center rounded-lg border border-line bg-surface-2">
                  <Store className="h-4 w-4 text-ink-3" aria-hidden="true" />
                </span>
                <span className="text-[12px] font-medium text-ink-3">{app.category}</span>
              </div>
              <h3 className="mt-3 text-[14px] font-semibold text-ink">{app.name}</h3>
              <p className="mt-1 flex items-center gap-1 text-[12.5px] text-ink-3">
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                <span className="font-medium text-ink-2">{app.rating}</span>
                <span className="tabular-nums">({app.reviews} reviews)</span>
              </p>
              <div className="mt-4 flex items-center justify-between border-t border-line pt-3">
                <span className="text-[13.5px] font-semibold text-ink">{app.price}</span>
                <Button size="sm" variant="outline" onClick={() => handleInstall(app.name)}>
                  Install App
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
    </Page>
  );
}
