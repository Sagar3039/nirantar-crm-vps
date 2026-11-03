import { useState } from "react";
import { Store, Star, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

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
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">App Marketplace</h1>
            <span className="text-xs bg-muted text-muted-foreground px-2 py-0.5 rounded font-medium">Coming Soon</span>
          </div>
          <p className="text-sm text-muted-foreground mt-1">Discover and install apps to extend your platform</p>
        </div>
      </div>
      <div className="flex items-center gap-2 bg-muted rounded-xl px-3 py-2 w-72">
        <Search className="w-4 h-4 text-muted-foreground" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search apps..."
          className="bg-transparent text-sm outline-none w-full placeholder:text-muted-foreground"
        />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {filteredApps.map((app) => (
          <div key={app.name} className="bg-card border border-border rounded-2xl p-5 hover:shadow-md transition-all">
            <div className="flex items-start justify-between mb-3">
              <div className="w-10 h-10 bg-primary/10 rounded-xl flex items-center justify-center">
                <Store className="w-5 h-5 text-primary" />
              </div>
              <span className="text-xs bg-muted text-muted-foreground px-2 py-0.5 rounded-full">{app.category}</span>
            </div>
            <h3 className="font-semibold text-foreground">{app.name}</h3>
            <div className="flex items-center gap-1 mt-1 mb-3">
              <Star className="w-3.5 h-3.5 fill-yellow-400 text-yellow-400" />
              <span className="text-xs font-medium">{app.rating}</span>
              <span className="text-xs text-muted-foreground">({app.reviews})</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-foreground">{app.price}</span>
              <Button size="sm" className="rounded-xl" onClick={() => handleInstall(app.name)}>
                Install
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}