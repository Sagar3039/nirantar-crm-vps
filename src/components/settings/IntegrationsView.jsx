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
import { useTranslation } from "@/i18n/react";

/**
 * Settings > Integrations: a directory of the apps this sub-account can connect.
 * Every "available" card opens the screen where that connection really lives (and is used by the
 * product). Integrations that are not built yet are listed as "Coming soon" with no connect button,
 * so nothing here pretends to connect. Facebook and Instagram (`meta`) connect right here
 * (integrations/MetaConnect.jsx); one Facebook Page connection serves both cards, and Facebook & Instagram Lead Ads
 * (`leadAds`, integrations/LeadAds.jsx) once the platform admin has turned them on.
 */
// Names, descriptions and "where" texts: settings:integrations.directory.items.<id>.{name,description,where}.
const INTEGRATIONS = [
  { id: "calendars", icon: Calendar, category: "native", to: (a) => `/account/${a}/settings?tab=calendars&section=connections`, where: true },
  { id: "email-sync", icon: Mail, category: "native", to: (a) => `/account/${a}/settings?tab=email-sync`, where: true },
  { id: "whatsapp", icon: MessageCircle, category: "messaging", to: (a) => `/account/${a}/settings?tab=whatsapp`, where: true },
  { id: "stripe", icon: CreditCard, category: "payments", to: (a) => `/account/${a}/payments?tab=settings`, where: true },
  { id: "facebook", icon: Facebook, category: "messaging", meta: "facebook" },
  { id: "instagram", icon: Instagram, category: "messaging", meta: "instagram" },
  { id: "facebook-lead-ads", icon: Megaphone, category: "lead-sources", leadAds: true },
  { id: "linkedin", icon: Linkedin, category: "lead-sources" },
  { id: "tiktok-messaging", icon: MessageSquare, category: "messaging" },
  { id: "tiktok-lead-ads", icon: Megaphone, category: "lead-sources" },
  { id: "google-lead-ads", icon: Target, category: "lead-sources" },
  { id: "xero", icon: Receipt, category: "payments" },
  { id: "quickbooks", icon: BookOpen, category: "payments" },
];

// Labels: settings:integrations.directory.tabs.<id>
const TABS = ["all", "native", "lead-sources", "messaging", "payments"];

export default function IntegrationsView() {
  const { t } = useTranslation("settings");
  const { accountId } = useParams();
  const [activeTab, setActiveTab] = useState("all");
  const [search, setSearch] = useState("");
  const meta = useMetaIntegration(accountId);
  const leads = useLeadAds(accountId);

  const items = useMemo(() => INTEGRATIONS.map((i) => ({
    ...i,
    name: t(`integrations.directory.items.${i.id}.name`),
    description: t(`integrations.directory.items.${i.id}.description`),
    where: i.where ? t(`integrations.directory.items.${i.id}.where`) : undefined,
  })), [t]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((i) => {
      if (activeTab !== "all" && i.category !== activeTab) return false;
      if (q && !i.name.toLowerCase().includes(q) && !i.description.toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => Number(Boolean(b.to || b.meta || b.leadAds)) - Number(Boolean(a.to || a.meta || a.leadAds)));
  }, [items, activeTab, search]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("integrations.directory.title")}
        description={t("integrations.directory.description")}
        actions={
          <div className="relative w-full sm:w-72">
            <Search aria-hidden="true" className="w-4 h-4 text-ink-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              aria-label={t("integrations.directory.search")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("integrations.directory.search")}
              className="w-full h-8 pl-9 pr-3 text-[13px] text-ink bg-surface-1 border border-line rounded-lg placeholder:text-ink-4 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            />
          </div>
        }
      >
        <PageTabs value={activeTab} onChange={setActiveTab} items={TABS.map((id) => ({ key: id, label: t(`integrations.directory.tabs.${id}`) }))} />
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
                      <StatusPill tone="neutral" dot={false}>{t("integrations.directory.coming_soon")}</StatusPill>
                    </div>
                  )}
                </div>
              </div>
              <p className="text-[13px] text-ink-3 leading-relaxed flex-1 mb-4 line-clamp-4">{item.description}</p>
              {available ? (
                <Button asChild size="sm" variant="outline" className="w-full">
                  <Link to={item.to(accountId)} title={t("integrations.directory.set_up_in", { where: item.where })}>
                    {t("integrations.directory.set_up")}
                    <ArrowRight aria-hidden="true" />
                  </Link>
                </Button>
              ) : (
                <p className="text-[12px] text-ink-4">{t("integrations.directory.not_available")}</p>
              )}
            </div>
          );
        })}

        {filtered.length === 0 && (
          <Section className="col-span-full">
            <EmptyState icon={Search} title={t("integrations.directory.empty_title")} body={t("integrations.directory.empty_body")} />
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
