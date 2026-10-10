import { PuzzleIcon, Check } from "lucide-react";
import { Button } from "@/components/ui/button";

const addons = [
  { name: "Email Marketing Pro", desc: "Advanced email sequences and A/B testing", price: "$49/mo", active: true },
  { name: "SMS Marketing", desc: "Bulk SMS campaigns and automation", price: "$29/mo", active: false },
  { name: "Review Management", desc: "Monitor and respond to reviews across platforms", price: "$19/mo", active: true },
  { name: "Call Tracking", desc: "Track and record inbound calls", price: "$39/mo", active: false },
  { name: "AI Content Writer", desc: "Generate copy for emails, ads, and pages", price: "$59/mo", active: false },
  { name: "White-Label App", desc: "Custom branded mobile app for clients", price: "$99/mo", active: false },
];

export default function AddOns() {
  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Add-Ons</h1>
        <p className="text-sm text-muted-foreground mt-1">Extend your platform with powerful add-ons</p>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {addons.map((a) => (
          <div key={a.name} className="bg-card border border-border rounded-2xl p-5">
            <div className="flex items-start justify-between mb-3">
              <div className="w-10 h-10 bg-primary/10 rounded-xl flex items-center justify-center">
                <PuzzleIcon className="w-5 h-5 text-primary" />
              </div>
              {a.active && <span className="text-xs bg-green-100 text-green-700 px-2 py-1 rounded-full font-medium flex items-center gap-1"><Check className="w-3 h-3" />Active</span>}
            </div>
            <h3 className="font-semibold text-foreground">{a.name}</h3>
            <p className="text-xs text-muted-foreground mt-1 mb-4">{a.desc}</p>
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-foreground">{a.price}</span>
              <Button variant={a.active ? "outline" : "default"} size="sm" className="rounded-xl">
                {a.active ? "Manage" : "Enable"}
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}