import { UserSearch, Search, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, Toolbar, EmptyState } from "@/components/app/kit";

const fieldCls =
  "flex h-9 items-center gap-2 rounded-lg border border-line-2 bg-surface-2 px-3 transition-colors focus-within:border-primary/60";

export default function Prospecting() {
  return (
    <Page>
      <PageHeader
        title="Prospecting"
        description="Find local businesses and add them as leads for your sub-accounts."
      />
      <Section flush>
        <Toolbar className="border-b border-line p-4">
          <div className={`${fieldCls} min-w-[220px] flex-1`}>
            <Search className="h-4 w-4 flex-shrink-0 text-ink-4" aria-hidden="true" />
            <input
              type="search"
              name="business-search"
              aria-label="Search businesses"
              autoComplete="off"
              placeholder="Business name or industry…"
              className="w-full bg-transparent text-[13.5px] text-ink outline-none placeholder:text-ink-4"
            />
          </div>
          <div className={`${fieldCls} w-full sm:w-56`}>
            <MapPin className="h-4 w-4 flex-shrink-0 text-ink-4" aria-hidden="true" />
            <input
              name="location"
              aria-label="Location"
              autoComplete="off"
              placeholder="City, State…"
              className="w-full bg-transparent text-[13.5px] text-ink outline-none placeholder:text-ink-4"
            />
          </div>
          <Button>
            <Search aria-hidden="true" />
            Search Businesses
          </Button>
        </Toolbar>
        <EmptyState
          icon={UserSearch}
          title="No search yet"
          body="Enter a business type and a city, then search. Results you pick become leads in a sub-account."
        />
      </Section>
    </Page>
  );
}
