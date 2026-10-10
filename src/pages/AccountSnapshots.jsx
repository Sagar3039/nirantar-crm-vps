import { Camera, Plus, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";

const mockSnapshots = [
  { name: "Dental Practice Starter", accounts: 12, updated: "2 days ago" },
  { name: "Real Estate Pro", accounts: 8, updated: "1 week ago" },
  { name: "Restaurant Bundle", accounts: 5, updated: "3 weeks ago" },
];

export default function AccountSnapshots() {
  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Account Snapshots</h1>
          <p className="text-sm text-muted-foreground mt-1">Pre-built configurations you can deploy to sub-accounts</p>
        </div>
        <Button className="gap-2 rounded-xl"><Plus className="w-4 h-4" /> Create Snapshot</Button>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {mockSnapshots.map((s) => (
          <div key={s.name} className="bg-card border border-border rounded-2xl p-5 hover:shadow-md transition-all">
            <div className="flex items-start justify-between mb-4">
              <div className="w-10 h-10 bg-primary/10 rounded-xl flex items-center justify-center">
                <Camera className="w-5 h-5 text-primary" />
              </div>
              <Button variant="ghost" size="icon" className="w-8 h-8 rounded-lg"><Copy className="w-4 h-4" /></Button>
            </div>
            <h3 className="font-semibold text-foreground">{s.name}</h3>
            <p className="text-xs text-muted-foreground mt-1">{s.accounts} accounts using this • Updated {s.updated}</p>
            <Button variant="outline" size="sm" className="mt-4 w-full rounded-xl">Deploy Snapshot</Button>
          </div>
        ))}
      </div>
    </div>
  );
}