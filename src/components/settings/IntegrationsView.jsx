import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { toast } from "sonner";
import {
  Search, Calendar, Globe, Facebook, Linkedin, MessageSquare,
  Megaphone, MessageCircle, Instagram, CreditCard, Target,
  Receipt, BookOpen, MoreVertical, Link2, SlidersHorizontal, Check
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PageHeader, PageTabs, Section, EmptyState } from "@/components/app/kit";
import ConnectorCard from "@/components/settings/ConnectorCard";
import { _updateDoc, _getDoc } from "@/lib/firestoreCrud";

const INTEGRATIONS = [
  {
    id: "google-calendar",
    name: "Google Calendar",
    description: "Connect your Google Calendar to sync events and appointments and view your upcoming events directly in the CRM.",
    icon: Calendar,
    category: "native",
    connectorId: "6a856eeb105518ccc6346448",
    fetchFn: "getGoogleCalendarEvents"
  },
  {
    id: "google",
    name: "Google",
    description: "Connect your Google account to access Drive, Sheets, Gmail, Analytics, and more. Browse your recent Drive files from the CRM.",
    icon: Globe,
    category: "native",
    connectorId: "6a856edb2c96e6b1027365d2",
    fetchFn: "getGoogleDriveFiles"
  },
  {
    id: "facebook",
    name: "Facebook",
    description: "Auto-sync ad leads, manage DMs, and handle reviews and comments across all your Facebook Pages and Instagram.",
    icon: Facebook,
    category: "lead-sources",
    connected: false
  },
  {
    id: "linkedin",
    name: "LinkedIn",
    description: "Connect to get leads from your LinkedIn lead generation ads into your CRM.",
    icon: Linkedin,
    category: "lead-sources",
    connected: false
  },
  {
    id: "tiktok-messaging",
    name: "TikTok Messaging",
    description: "Connect your business account to sync messages to CRM and set up automations.",
    icon: MessageSquare,
    category: "messaging",
    connected: false
  },
  {
    id: "tiktok-lead-ads",
    name: "TikTok Lead Ads",
    description: "Connect to get leads from your TikTok lead generation ads into your CRM.",
    icon: Megaphone,
    category: "lead-sources",
    connected: false
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    description: "Integrate WhatsApp to connect with over 2 billion customers on their favorite messaging app, and accelerate your sales and support.",
    icon: MessageCircle,
    category: "messaging",
    connected: false
  },
  {
    id: "instagram",
    name: "Instagram",
    description: "Sync messages and setup automations to efficiently manage and engage with potential leads.",
    icon: Instagram,
    category: "messaging",
    connected: false
  },
  {
    id: "payments-checkout",
    name: "Payments and Checkout",
    description: "Configure and manage all your payment provider integrations in one place. Support for Stripe, PayPal, Square, and more.",
    icon: CreditCard,
    category: "payments",
    connected: true
  },
  {
    id: "google-lead-ads",
    name: "Google Lead Ads",
    description: "Integrate with Google Ads account and automatically sync leads to the CRM.",
    icon: Target,
    category: "lead-sources",
    connected: true
  },
  {
    id: "xero",
    name: "Xero",
    description: "Sync Xero contacts without manual data entry or messy, time-consuming imports.",
    icon: Receipt,
    category: "payments",
    connected: true
  },
  {
    id: "quickbooks",
    name: "QuickBooks",
    description: "Forget about lengthy accounting processes and simplify your invoice creation with the QuickBooks integration.",
    icon: BookOpen,
    category: "payments",
    connected: true
  }
];

const TABS = [
  { id: "all", label: "All Integrations" },
  { id: "native", label: "Native" },
  { id: "lead-sources", label: "Lead Sources" },
  { id: "messaging", label: "Messaging" },
  { id: "payments", label: "Payments" },
  { id: "private", label: "Private Apps" }
];

export default function IntegrationsView() {
  const { accountId } = useParams();
  const [activeTab, setActiveTab] = useState("all");
  const [search, setSearch] = useState("");
  const [connected, setConnected] = useState(() =>
    INTEGRATIONS.filter(i => i.connected).map(i => i.id)
  );
  const [openMenu, setOpenMenu] = useState(null);

  useEffect(() => {
    if (!accountId) return;
    _getDoc("SubAccount", accountId).then(res => {
      const saved = res?.connected_apps;
      if (Array.isArray(saved) && saved.length) setConnected(saved);
    }).catch((err) => {
      console.warn("IntegrationsView: failed to fetch connected_apps:", err);
    });
  }, [accountId]);

  const persist = async (next) => {
    setConnected(next);
    if (!accountId) return;
    try {
      await _updateDoc("SubAccount", accountId, { connected_apps: next });
    } catch (e) {
      console.warn("IntegrationsView: failed to persist connected_apps:", e);
    }
  };

  const filtered = useMemo(() => {
    return INTEGRATIONS.filter(i => {
      if (activeTab === "private") return false;
      if (activeTab !== "all" && i.category !== activeTab) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        if (!i.name.toLowerCase().includes(q) && !i.description.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [activeTab, search]);

  const handleConnect = (item) => {
    if (connected.includes(item.id)) {
      toast.success(`Opening manage view for ${item.name}`);
      return;
    }
    const next = [...connected, item.id];
    persist(next);
    toast.success(`${item.name} connected successfully`);
  };

  const handleDisconnect = (item) => {
    const next = connected.filter(id => id !== item.id);
    persist(next);
    setOpenMenu(null);
    toast.success(`${item.name} disconnected`);
  };

  const renderCalendarPreview = (data) => {
    const events = data?.events || [];
    if (!events.length) return <p className="text-[12.5px] text-ink-3">No upcoming events.</p>;
    return (
      <div className="space-y-1.5">
        <p className="text-[10px] font-semibold uppercase text-ink-3 tracking-wide">Upcoming events</p>
        {events.slice(0, 3).map(ev => (
          <div key={ev.id} className="text-xs">
            <p className="font-medium text-ink truncate">{ev.summary || "(No title)"}</p>
            <p className="text-[11px] text-ink-3">
              {ev.start?.dateTime
                ? new Date(ev.start.dateTime).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
                : ev.start?.date || ""}
            </p>
          </div>
        ))}
      </div>
    );
  };

  const renderDrivePreview = (data) => {
    const files = data?.files || [];
    if (!files.length) return <p className="text-[12.5px] text-ink-3">No files found.</p>;
    return (
      <div className="space-y-1.5">
        <p className="text-[10px] font-semibold uppercase text-ink-3 tracking-wide">Recent files ({files.length})</p>
        {files.slice(0, 3).map(f => (
          <a key={f.id} href={f.webViewLink} target="_blank" rel="noreferrer" className="block text-xs text-blue-400 hover:underline truncate">
            {f.iconLink && <img src={f.iconLink} alt="" className="w-3 h-3 inline mr-1 align-middle" />}
            {f.name}
          </a>
        ))}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Integrations"
        description="Connect the apps this sub-account uses for calendars, leads, messaging and payments."
        actions={
          <div className="relative w-full sm:w-72">
            <Search aria-hidden="true" className="w-4 h-4 text-ink-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              aria-label="Search integrations"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search integrations"
              className="w-full h-8 pl-9 pr-3 text-[13px] text-ink bg-surface-1 border border-line rounded-lg placeholder:text-ink-4 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            />
          </div>
        }
      >
        <PageTabs
          value={activeTab}
          onChange={setActiveTab}
          items={TABS.map(t => ({ key: t.id, label: t.label }))}
        />
      </PageHeader>

      {/* Private Apps empty state */}
      {activeTab === "private" ? (
        <Section>
          <EmptyState
            icon={Link2}
            title="No private apps yet"
            body="Register your own OAuth app to connect a service that is not listed as a shared integration."
          />
        </Section>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {filtered.map(item => {
            const isConnected = connected.includes(item.id);
            const Icon = item.icon;
            if (item.connectorId) {
              return (
                <ConnectorCard
                  key={item.id}
                  item={item}
                  openMenu={openMenu}
                  onMenuToggle={setOpenMenu}
                  onDisconnect={() => {}}
                  renderPreview={item.id === "google-calendar" ? renderCalendarPreview : renderDrivePreview}
                />
              );
            }
            return (
              <div
                key={item.id}
                className="relative panel p-5 flex flex-col transition-colors hover:border-line-2"
              >
                {/* Three-dot menu */}
                <button aria-label="More actions"
                  type="button"
                  onClick={() => setOpenMenu(openMenu === item.id ? null : item.id)}
                  className="absolute top-3 right-3 p-1 text-ink-4 hover:text-ink hover:bg-surface-3 rounded-md transition-colors"
                >
                  <MoreVertical aria-hidden="true" className="w-4 h-4" />
                </button>
                {openMenu === item.id && (
                  <div className="absolute top-9 right-3 z-20 bg-surface-2 border border-line-2 rounded-lg py-1 w-40">
                    <button
                      type="button"
                      onClick={() => handleDisconnect(item)}
                      disabled={!isConnected}
                      className={cn(
                        "w-full text-left px-3 py-1.5 text-[13px] text-ink-2 hover:bg-surface-3 hover:text-ink",
                        !isConnected && "text-ink-4 cursor-not-allowed"
                      )}
                    >
                      Disconnect
                    </button>
                    <button
                      type="button"
                      onClick={() => { setOpenMenu(null); toast.message("Settings coming soon"); }}
                      className="w-full text-left px-3 py-1.5 text-[13px] text-ink-2 hover:bg-surface-3 hover:text-ink"
                    >
                      Settings
                    </button>
                  </div>
                )}

                {/* Header */}
                <div className="flex items-center gap-3 mb-3 pr-6">
                  <div className="w-9 h-9 rounded-lg border border-line bg-surface-2 flex items-center justify-center flex-shrink-0">
                    <Icon aria-hidden="true" className="w-[18px] h-[18px] text-ink-2" />
                  </div>
                  <div className="min-w-0">
                    <p className="font-semibold text-ink text-[14px] leading-tight truncate">{item.name}</p>
                    {isConnected && (
                      <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-emerald-400 mt-0.5">
                        <Check aria-hidden="true" className="w-3 h-3" /> Connected
                      </span>
                    )}
                  </div>
                </div>

                {/* Body */}
                <p className="text-[13px] text-ink-3 leading-relaxed flex-1 mb-4 line-clamp-4">
                  {item.description}
                </p>

                {/* Footer button */}
                <button
                  type="button"
                  onClick={() => handleConnect(item)}
                  className={cn(
                    "w-full flex items-center justify-center gap-1.5 h-8 rounded-lg text-[13px] font-medium border transition-colors",
                    isConnected
                      ? "border-line-2 bg-surface-2 text-ink-2 hover:bg-surface-3 hover:text-ink"
                      : "border-line-2 bg-surface-2 text-ink hover:bg-surface-3"
                  )}
                >
                  {isConnected ? (
                    <><SlidersHorizontal aria-hidden="true" className="w-3.5 h-3.5" /> Manage</>
                  ) : (
                    <><Link2 aria-hidden="true" className="w-3.5 h-3.5" /> Connect</>
                  )}
                </button>
              </div>
            );
          })}

          {filtered.length === 0 && (
            <Section className="col-span-full">
              <EmptyState icon={Search} title="No integrations match" body="Try another name, or switch to All Integrations." />
            </Section>
          )}
        </div>
      )}
    </div>
  );
}