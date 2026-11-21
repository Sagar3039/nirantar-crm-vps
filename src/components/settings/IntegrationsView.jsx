import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  Search, Calendar, Mail, Facebook, Linkedin, MessageSquare, Megaphone, MessageCircle,
  Instagram, CreditCard, Target, Receipt, BookOpen, ArrowRight
} from "lucide-react";
import { PageHeader, PageTabs, Section, EmptyState, StatusPill } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { MetaConnectCard, useMetaIntegration } from "@/components/settings/integrations/MetaConnect";
import MetaConnectPagePicker from "@/components/settings/integrations/MetaConnectPagePicker";
import { LeadAdsCard, useLeadAds } from "@/components/settings/integrations/LeadAds";

/**
 * Settings > Integrations: a directory of the apps this sub-account can connect.
 * Every "available" card opens the screen where that connection really lives (and is used by the
 * product). Integrations that are not built yet are listed as "Coming soon" with no connect button,
 * so nothing here pretends to connect. Facebook and Instagram (`meta`) connect right here
 * (integrations/MetaConnect.jsx); one Facebook Page connection serves both cards, and Facebook & Instagram Lead Ads
 * (`leadAds`, integrations/LeadAds.jsx) once the platform admin has turned them on.
 */
const INTEGRATIONS = [
  {
    id: "calendars",
    name: "Google Calendar & Outlook",
    description: "Two-way sync appointments with your team's Google or Microsoft calendars, and block booked time.",
    icon: Calendar,
    category: "native",
    to: (a) => `/account/${a}/settings?tab=calendars&section=connections`,
    where: "Settings → Calendars → Connections",
  },
  {
    id: "email-sync",
    name: "Gmail & Outlook Email",
    description: "Send and receive email from your own mailbox inside Conversations.",
    icon: Mail,
    category: "native",
    to: (a) => `/account/${a}/settings?tab=email-sync`,
    where: "Settings → Email Sync",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    description: "Send and receive WhatsApp messages in Conversations through your Twilio WhatsApp sender.",
    icon: MessageCircle,
    category: "messaging",
    to: (a) => `/account/${a}/settings?tab=whatsapp`,
    where: "Settings → WhatsApp",
  },
  {
    id: "stripe",
    name: "Stripe Payments",
    description: "Take card payments for invoices, payment links, subscriptions and order forms.",
    icon: CreditCard,
    category: "payments",
    to: (a) => `/account/${a}/payments?tab=settings`,
    where: "Payments → Settings",
  },
  { id: "facebook", name: "Facebook Messenger", description: "Receive and reply to your Facebook Page's Messenger messages in Conversations.", icon: Facebook, category: "messaging", meta: "facebook" },
  { id: "instagram", name: "Instagram Direct Messages", description: "Receive and reply to Instagram DMs in Conversations, through the Facebook Page linked to your Instagram account.", icon: Instagram, category: "messaging", meta: "instagram" },
  { id: "facebook-lead-ads", name: "Facebook & Instagram Lead Ads", description: "Leads from your Facebook and Instagram lead ad forms become contacts instantly, with their answers, tags and the ad they came from.", icon: Megaphone, category: "lead-sources", leadAds: true },
  { id: "linkedin", name: "LinkedIn Lead Ads", description: "Bring leads from LinkedIn lead generation forms into the CRM.", icon: Linkedin, category: "lead-sources" },
  { id: "tiktok-messaging", name: "TikTok Messaging", description: "Sync TikTok business messages to Conversations.", icon: MessageSquare, category: "messaging" },
  { id: "tiktok-lead-ads", name: "TikTok Lead Ads", description: "Bring leads from TikTok lead generation ads into the CRM.", icon: Megaphone, category: "lead-sources" },
  { id: "google-lead-ads", name: "Google Lead Ads", description: "Sync leads from Google Ads lead forms into the CRM.", icon: Target, category: "lead-sources" },
  { id: "xero", name: "Xero", description: "Sync contacts and invoices with Xero.", icon: Receipt, category: "payments" },
  { id: "quickbooks", name: "QuickBooks", description: "Sync invoices and payments with QuickBooks.", icon: BookOpen, category: "payments" },
];

const TABS = [
  { id: "all", label: "All Integrations" },
  { id: "native", label: "Native" },
  { id: "lead-sources", label: "Lead Sources" },
  { id: "messaging", label: "Messaging" },
  { id: "payments", label: "Payments" },
];

export default function IntegrationsView() {
  const { accountId } = useParams();
  const [activeTab, setActiveTab] = useState("all");
  const [search, setSearch] = useState("");
  const meta = useMetaIntegration(accountId);
  const leads = useLeadAds(accountId);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return INTEGRATIONS.filter((i) => {
      if (activeTab !== "all" && i.category !== activeTab) return false;
      if (q && !i.name.toLowerCase().includes(q) && !i.description.toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => Number(Boolean(b.to || b.meta || b.leadAds)) - Number(Boolean(a.to || a.meta || a.leadAds)));
  }, [activeTab, search]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Integrations"
        description="Apps this sub-account can connect. Facebook, Instagram and their lead ads connect right here; the others open their own settings screen."
        actions={
          <div className="relative w-full sm:w-72">
            <Search aria-hidden="true" className="w-4 h-4 text-ink-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              aria-label="Search integrations"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search integrations"
              className="w-full h-8 pl-9 pr-3 text-[13px] text-ink bg-surface-1 border border-line rounded-lg placeholder:text-ink-4 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            />
          </div>
        }
      >
        <PageTabs value={activeTab} onChange={setActiveTab} items={TABS.map((t) => ({ key: t.id, label: t.label }))} />
      </PageHeader>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
        {filtered.map((item) => {
          if (item.meta) return <MetaConnectCard key={item.id} kind={item.meta} item={item} meta={meta} />;
          if (item.leadAds) return <LeadAdsCard key={item.id} item={item} meta={meta} leads={leads} />;
          const Icon = item.icon;
          const available = Boolean(item.to);
          return (
            <div key={item.id} className="panel p-5 flex flex-col">
              <div className="flex items-center gap-3 mb-3">
                <div className="w-9 h-9 rounded-lg border border-line bg-surface-2 flex items-center justify-center flex-shrink-0">
                  <Icon aria-hidden="true" className="w-[18px] h-[18px] text-ink-2" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-ink text-[14px] leading-tight">{item.name}</p>
                  {!available && (
                    <div className="mt-1">
                      <StatusPill tone="neutral" dot={false}>Coming soon</StatusPill>
                    </div>
                  )}
                </div>
              </div>
              <p className="text-[13px] text-ink-3 leading-relaxed flex-1 mb-4 line-clamp-4">{item.description}</p>
              {available ? (
                <Button asChild size="sm" variant="outline" className="w-full">
                  <Link to={item.to(accountId)} title={`Set up in ${item.where}`}>
                    Set Up
                    <ArrowRight aria-hidden="true" />
                  </Link>
                </Button>
              ) : (
                <p className="text-[12px] text-ink-4">Not available yet.</p>
              )}
            </div>
          );
        })}

        {filtered.length === 0 && (
          <Section className="col-span-full">
            <EmptyState icon={Search} title="No integrations match" body="Try another name, or switch to All Integrations." />
          </Section>
        )}
      </div>

      {meta.pickerNonce && (
        <MetaConnectPagePicker
          open
          accountId={accountId}
          nonce={meta.pickerNonce}
          onClose={meta.closePicker}
          onConnected={() => { meta.reload(); leads.reload(); }}
          onRetry={() => { meta.closePicker(); meta.connect(); }}
        />
      )}
    </div>
  );
}
