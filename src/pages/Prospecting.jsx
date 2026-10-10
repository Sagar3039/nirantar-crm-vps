import { UserSearch, Search, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function Prospecting() {
  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Prospecting</h1>
        <p className="text-sm text-muted-foreground mt-1">Find and qualify new leads for your sub-accounts</p>
      </div>
      <div className="bg-card border border-border rounded-2xl p-6">
        <div className="flex gap-3 mb-6">
          <div className="flex-1 flex items-center gap-2 bg-muted rounded-xl px-3 py-2">
            <Search className="w-4 h-4 text-muted-foreground" />
            <input placeholder="Search businesses by name, industry..." className="bg-transparent text-sm outline-none w-full placeholder:text-muted-foreground" />
          </div>
          <div className="flex items-center gap-2 bg-muted rounded-xl px-3 py-2 w-48">
            <MapPin className="w-4 h-4 text-muted-foreground" />
            <input placeholder="City, State..." className="bg-transparent text-sm outline-none w-full placeholder:text-muted-foreground" />
          </div>
          <Button className="rounded-xl">Search</Button>
        </div>
        <div className="text-center py-20 text-muted-foreground">
          <UserSearch className="w-12 h-12 mx-auto mb-4 opacity-20" />
          <p className="font-medium">Start prospecting</p>
          <p className="text-sm mt-1">Search for businesses to add as leads</p>
        </div>
      </div>
    </div>
  );
}