import { ExternalLink } from "lucide-react";

const partners = [
  { name: "Stripe", category: "Payments", desc: "Accept payments and manage subscriptions", logo: "💳" },
  { name: "Twilio", category: "SMS & Voice", desc: "SMS, voice calls, and phone number provisioning", logo: "📱" },
  { name: "Mailgun", category: "Email", desc: "Transactional and bulk email delivery", logo: "📧" },
  { name: "Google Ads", category: "Advertising", desc: "Manage and track Google ad campaigns", logo: "🎯" },
  { name: "Facebook Ads", category: "Advertising", desc: "Facebook and Instagram ad integration", logo: "📘" },
  { name: "Zapier", category: "Automation", desc: "Connect to 5,000+ apps", logo: "⚡" },
];

export default function Partners() {
  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Partners</h1>
        <p className="text-sm text-muted-foreground mt-1">Integrations and technology partners</p>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {partners.map(p => (
          <div key={p.name} className="bg-card border border-border rounded-2xl p-5 hover:shadow-md transition-all">
            <div className="flex items-start justify-between mb-3">
              <div className="text-3xl">{p.logo}</div>
              <ExternalLink className="w-4 h-4 text-muted-foreground" />
            </div>
            <h3 className="font-semibold text-foreground">{p.name}</h3>
            <span className="text-xs bg-muted text-muted-foreground px-2 py-0.5 rounded-full">{p.category}</span>
            <p className="text-xs text-muted-foreground mt-2">{p.desc}</p>
          </div>
        ))}
      </div>
    </div>
  );
}