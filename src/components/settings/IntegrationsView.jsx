import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { toast } from "sonner";
import {
  Search, Calendar, Globe, Facebook, Linkedin, MessageSquare,
  Megaphone, MessageCircle, Instagram, CreditCard, Target,
  Receipt, BookOpen, MoreVertical, Link2, SlidersHorizontal, Check
} from "lucide-react";
import { cn } from "@/lib/utils";
import ConnectorCard from "@/components/settings/ConnectorCard";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";


const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, '==', v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};
const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};
const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};
const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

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
    }).catch(() => {});
  }, [accountId]);

  const persist = async (next) => {
    setConnected(next);
    if (!accountId) return;
    try {
      await _updateDoc("SubAccount", accountId, { connected_apps: next });
    } catch (e) { /* ignore */ }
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
    if (!events.length) return <p className="text-xs text-muted-foreground">No upcoming events.</p>;
    return (
      <div className="space-y-1.5">
        <p className="text-[10px] font-bold uppercase text-muted-foreground tracking-wide">Upcoming events</p>
        {events.slice(0, 3).map(ev => (
          <div key={ev.id} className="text-xs">
            <p className="font-medium text-foreground truncate">{ev.summary || "(No title)"}</p>
            <p className="text-[11px] text-muted-foreground">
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
    if (!files.length) return <p className="text-xs text-muted-foreground">No files found.</p>;
    return (
      <div className="space-y-1.5">
        <p className="text-[10px] font-bold uppercase text-muted-foreground tracking-wide">Recent files ({files.length})</p>
        {files.slice(0, 3).map(f => (
          <a key={f.id} href={f.webViewLink} target="_blank" rel="noreferrer" className="block text-xs text-blue-600 hover:underline truncate">
            {f.iconLink && <img src={f.iconLink} alt="" className="w-3 h-3 inline mr-1 align-middle" />}
            {f.name}
          </a>
        ))}
      </div>
    );
  };

  return (
    <div className="p-6 bg-[#F8F9FA] min-h-full">
      {/* Header */}
      <div className="flex items-center justify-between mb-1">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Integrations</h1>
          <button
            type="button"
            onClick={() => setActiveTab("all")}
            className="text-sm text-blue-600 underline mt-0.5 hover:text-blue-700"
          >
            All Integrations
          </button>
        </div>
      </div>

      {/* Search */}
      <div className="flex items-center justify-end mb-4">
        <div className="flex items-center gap-2 border border-[#CED4DA] bg-white rounded-lg px-3 py-2 w-full sm:w-80 shadow-sm focus-within:ring-1 focus-within:ring-blue-500">
          <Search className="w-4 h-4 text-muted-foreground" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search Integrations"
            className="text-sm outline-none bg-transparent w-full placeholder:text-muted-foreground"
          />
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-border mb-6 overflow-x-auto">
        {TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={cn(
              "px-3.5 py-2 text-sm font-medium border-b-2 transition-colors whitespace-nowrap",
              activeTab === tab.id
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Private Apps empty state */}
      {activeTab === "private" ? (
        <div className="bg-white border border-border rounded-2xl p-12 text-center">
          <div className="w-12 h-12 mx-auto rounded-full bg-muted flex items-center justify-center mb-3">
            <Link2 className="w-6 h-6 text-muted-foreground" />
          </div>
          <p className="font-semibold text-foreground">No private apps yet</p>
          <p className="text-sm text-muted-foreground mt-1 max-w-md mx-auto">
            Register your own OAuth app to connect services that aren't available as shared integrations.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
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
                className="relative bg-white border border-border rounded-2xl p-5 flex flex-col shadow-sm hover:shadow-md transition-shadow"
              >
                {/* Three-dot menu */}
                <button
                  type="button"
                  onClick={() => setOpenMenu(openMenu === item.id ? null : item.id)}
                  className="absolute top-3 right-3 p-1 text-muted-foreground hover:text-foreground hover:bg-muted rounded-md"
                >
                  <MoreVertical className="w-4 h-4" />
                </button>
                {openMenu === item.id && (
                  <div className="absolute top-9 right-3 z-20 bg-white border border-border rounded-lg shadow-xl py-1 w-40">
                    <button
                      type="button"
                      onClick={() => handleDisconnect(item)}
                      disabled={!isConnected}
                      className={cn(
                        "w-full text-left px-3 py-1.5 text-xs hover:bg-muted",
                        !isConnected && "text-muted-foreground/40 cursor-not-allowed"
                      )}
                    >
                      Disconnect
                    </button>
                    <button
                      type="button"
                      onClick={() => { setOpenMenu(null); toast.message("Settings coming soon"); }}
                      className="w-full text-left px-3 py-1.5 text-xs hover:bg-muted"
                    >
                      Settings
                    </button>
                  </div>
                )}

                {/* Header */}
                <div className="flex items-center gap-3 mb-3 pr-6">
                  <div className="w-10 h-10 rounded-lg bg-muted flex items-center justify-center flex-shrink-0">
                    <Icon className="w-5 h-5 text-foreground" />
                  </div>
                  <div className="min-w-0">
                    <p className="font-bold text-foreground text-sm leading-tight truncate">{item.name}</p>
                    {isConnected && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-600 mt-0.5">
                        <Check className="w-3 h-3" /> Connected
                      </span>
                    )}
                  </div>
                </div>

                {/* Body */}
                <p className="text-xs text-muted-foreground leading-relaxed flex-1 mb-4 line-clamp-4">
                  {item.description}
                </p>

                {/* Footer button */}
                <button
                  type="button"
                  onClick={() => handleConnect(item)}
                  className={cn(
                    "w-full flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold border-2 transition-colors",
                    isConnected
                      ? "border-emerald-500 text-emerald-600 hover:bg-emerald-50"
                      : "border-blue-600 text-blue-600 hover:bg-blue-50"
                  )}
                >
                  {isConnected ? (
                    <><SlidersHorizontal className="w-3.5 h-3.5" /> Manage</>
                  ) : (
                    <><Link2 className="w-3.5 h-3.5" /> Connect</>
                  )}
                </button>
              </div>
            );
          })}

          {filtered.length === 0 && (
            <div className="col-span-full bg-white border border-border rounded-2xl p-12 text-center">
              <p className="font-semibold text-foreground">No integrations found</p>
              <p className="text-sm text-muted-foreground mt-1">Try a different search or category.</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}