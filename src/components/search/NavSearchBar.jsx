import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import {
  Search,
  Building2,
  Users,
  GitBranch,
  Calendar,
  Settings,
  MessageSquare,
  Rocket,
  LayoutDashboard,
  ShoppingCart,
  Bot,
  Megaphone,
  Zap,
  Globe,
  Star,
  BarChart3,
  HardDrive,
  Store,
  CreditCard,
  Phone,
  Mail,
  MessageCircle,
  Hash,
  Lock,
  Tag,
  FlaskConical,
  ClipboardList,
  Palette,
  Activity,
  Link2,
  Camera,
  PuzzleIcon,
  Handshake,
  BookOpen,
  UserSearch,
  Shield,
  ShieldCheck,
  X,
  CornerDownLeft,
  Loader2,
  Compass
} from "lucide-react";
import { collection, query, where, getDocs } from "firebase/firestore";
import { listScopedAsSnap } from "@/lib/tenantScope";
import { db } from "@/lib/firebase";
import { cn } from "@/lib/utils";

/* ── Static Navigation Catalogs ───────────────────────────────────── */

const SUB_ACCOUNT_PAGES = (accountId) => [
  {
    id: "nav-launchpad",
    title: "Launchpad",
    subtitle: "Onboarding checklist & setup guides",
    path: `/account/${accountId}/launchpad`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Rocket,
    keywords: ["onboarding", "setup", "start", "checklist", "guide"]
  },
  {
    id: "nav-dashboard",
    title: "Account Dashboard",
    subtitle: "Overview metrics, funnel stats & tasks",
    path: `/account/${accountId}/dashboard`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: LayoutDashboard,
    keywords: ["dashboard", "home", "analytics", "overview", "metrics", "stats"]
  },
  {
    id: "nav-conversations",
    title: "Conversations Inbox",
    subtitle: "2-way SMS, WhatsApp, and Email inbox",
    path: `/account/${accountId}/conversations`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: MessageSquare,
    keywords: ["chat", "sms", "messages", "whatsapp", "inbox", "email", "threads"]
  },
  {
    id: "nav-calendars",
    title: "Calendars & Appointments",
    subtitle: "Booking schedule, calendar sync & events",
    path: `/account/${accountId}/calendars`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Calendar,
    keywords: ["calendar", "schedule", "booking", "meetings", "appointments", "events"]
  },
  {
    id: "nav-contacts",
    title: "Contacts & Leads",
    subtitle: "Customer database, smart lists & bulk actions",
    path: `/account/${accountId}/contacts`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Users,
    keywords: ["contacts", "leads", "people", "clients", "smart lists", "import", "export"]
  },
  {
    id: "nav-opportunities",
    title: "Opportunities & Pipelines",
    subtitle: "Sales pipelines, deal stages & revenue tracking",
    path: `/account/${accountId}/opportunities`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: GitBranch,
    keywords: ["deals", "opportunities", "pipelines", "sales", "kanban", "stages", "revenue"]
  },
  {
    id: "nav-payments",
    title: "Payments & Invoices",
    subtitle: "Invoicing, transactions, orders & Stripe",
    path: `/account/${accountId}/payments`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: ShoppingCart,
    keywords: ["payments", "invoices", "orders", "transactions", "stripe", "billing", "subscriptions"]
  },
  {
    id: "nav-ai-agents",
    title: "AI Agents",
    subtitle: "Autonomous conversational bots & AI workflows",
    path: `/account/${accountId}/ai-agents`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Bot,
    keywords: ["ai", "agents", "bot", "assistant", "automation", "prompts"]
  },
  {
    id: "nav-marketing",
    title: "Marketing & Campaigns",
    subtitle: "Email campaigns, templates & social planner",
    path: `/account/${accountId}/marketing`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Megaphone,
    keywords: ["marketing", "campaigns", "email", "newsletters", "social", "templates"]
  },
  {
    id: "nav-automation",
    title: "Automations & Workflows",
    subtitle: "Workflow builder, triggers and automated actions",
    path: `/account/${accountId}/automation`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Zap,
    keywords: ["automation", "workflows", "triggers", "actions", "zaps", "rules"]
  },
  {
    id: "nav-sites",
    title: "Sites & Funnels",
    subtitle: "Websites, landing pages, forms & surveys",
    path: `/account/${accountId}/sites`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Globe,
    keywords: ["sites", "funnels", "landing pages", "websites", "forms", "surveys", "domains"]
  },
  {
    id: "nav-memberships",
    title: "Memberships & Courses",
    subtitle: "Course builder, products & student portals",
    path: `/account/${accountId}/memberships`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: CreditCard,
    keywords: ["memberships", "courses", "products", "learning", "portal"]
  },
  {
    id: "nav-media-storage",
    title: "Media Storage",
    subtitle: "File manager, assets & document library",
    path: `/account/${accountId}/media-storage`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: HardDrive,
    keywords: ["media", "storage", "files", "images", "assets", "uploads", "documents"]
  },
  {
    id: "nav-reputation",
    title: "Reputation & Reviews",
    subtitle: "Google reviews, feedback requests & ratings",
    path: `/account/${accountId}/reputation`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Star,
    keywords: ["reputation", "reviews", "google reviews", "ratings", "feedback"]
  },
  {
    id: "nav-reporting",
    title: "Reporting & Attribution",
    subtitle: "Ad performance, conversion rates & analytics",
    path: `/account/${accountId}/reporting`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: BarChart3,
    keywords: ["reporting", "attribution", "analytics", "ads", "roi", "performance"]
  },
  {
    id: "nav-app-marketplace",
    title: "App Marketplace",
    subtitle: "Third-party integrations, extensions & plugins",
    path: `/account/${accountId}/app-marketplace`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Store,
    keywords: ["marketplace", "apps", "plugins", "integrations", "tools"]
  },

  /* ── Settings Sub-Tabs ── */
  {
    id: "setting-business-profile",
    title: "Settings: Business Profile",
    subtitle: "Account details, business address & general info",
    path: `/account/${accountId}/settings-account?tab=business-profile`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Settings,
    keywords: ["settings", "business profile", "company", "address", "timezone", "logo"]
  },
  {
    id: "setting-billing",
    title: "Settings: Billing & Plan",
    subtitle: "Manage subscription, invoices and payment method",
    path: `/account/${accountId}/settings-account?tab=billing`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: CreditCard,
    keywords: ["settings", "billing", "plan", "invoices", "subscription", "credits"]
  },
  {
    id: "setting-my-staff",
    title: "Settings: My Staff",
    subtitle: "Manage team members, permissions and assignments",
    path: `/account/${accountId}/settings-account?tab=my-staff`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Users,
    keywords: ["settings", "my staff", "team", "users", "employees", "permissions"]
  },
  {
    id: "setting-pipelines",
    title: "Settings: Opportunities & Pipelines",
    subtitle: "Customize pipeline stages, win probability & funnels",
    path: `/account/${accountId}/settings-account?tab=opportunities-pipelines`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: GitBranch,
    keywords: ["settings", "pipeline settings", "deal stages", "sales stages"]
  },
  {
    id: "setting-calendars",
    title: "Settings: Calendars",
    subtitle: "Configure appointment types, working hours & availability",
    path: `/account/${accountId}/settings-account?tab=calendars`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Calendar,
    keywords: ["settings", "calendar settings", "working hours", "availability", "google sync"]
  },
  {
    id: "setting-email",
    title: "Settings: Email Services",
    subtitle: "Configure SMTP, SendGrid, and custom sending domain",
    path: `/account/${accountId}/settings-account?tab=email-services`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Mail,
    keywords: ["settings", "email services", "smtp", "sendgrid", "domain", "sending"]
  },
  {
    id: "setting-phone",
    title: "Settings: Phone System",
    subtitle: "Twilio numbers, call forwarding, VoIP and voicemail",
    path: `/account/${accountId}/settings-account?tab=phone`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Phone,
    keywords: ["settings", "phone system", "twilio", "numbers", "voip", "caller id", "voicemail"]
  },
  {
    id: "setting-whatsapp",
    title: "Settings: WhatsApp Integration",
    subtitle: "Meta WhatsApp Business Cloud API configuration",
    path: `/account/${accountId}/settings-account?tab=whatsapp`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: MessageCircle,
    keywords: ["settings", "whatsapp", "meta", "cloud api", "business messaging"]
  },
  {
    id: "setting-custom-fields",
    title: "Settings: Custom Fields",
    subtitle: "Create and manage custom data fields for contacts & deals",
    path: `/account/${accountId}/settings-account?tab=custom-fields`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Hash,
    keywords: ["settings", "custom fields", "data fields", "attributes"]
  },
  {
    id: "setting-custom-values",
    title: "Settings: Custom Values",
    subtitle: "Manage dynamic merge tags and reusable values",
    path: `/account/${accountId}/settings-account?tab=custom-values`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Hash,
    keywords: ["settings", "custom values", "merge tags", "variables"]
  },
  {
    id: "setting-import-data",
    title: "Settings: Import Data",
    subtitle: "Bulk CSV contact and company import tools",
    path: `/account/${accountId}/settings-account?tab=import-data`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Users,
    keywords: ["settings", "import data", "csv", "migrate", "bulk upload"]
  },
  {
    id: "setting-scoring",
    title: "Settings: Lead Scoring",
    subtitle: "Define scoring rules for contact engagement",
    path: `/account/${accountId}/settings-account?tab=manage-scoring`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Star,
    keywords: ["settings", "lead scoring", "rules", "points", "engagement"]
  },
  {
    id: "setting-domains",
    title: "Settings: Domains & Redirects",
    subtitle: "Connect custom domains and manage URL redirects",
    path: `/account/${accountId}/settings-account?tab=domains`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Globe,
    keywords: ["settings", "domains", "dns", "redirects", "ssl", "custom domain"]
  },
  {
    id: "setting-integrations",
    title: "Settings: Integrations",
    subtitle: "Connect Google, Facebook, Stripe, QuickBooks & Zapier",
    path: `/account/${accountId}/settings-account?tab=integrations`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Link2,
    keywords: ["settings", "integrations", "stripe", "google", "facebook", "zapier"]
  },
  {
    id: "setting-tags",
    title: "Settings: Tags Management",
    subtitle: "Manage customer tags, labels and segmentation",
    path: `/account/${accountId}/settings-account?tab=tags`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Tag,
    keywords: ["settings", "tags", "labels", "segmentation", "filters"]
  },
  {
    id: "setting-audit-logs",
    title: "Settings: Audit Logs",
    subtitle: "Security activity trail and user action history",
    path: `/account/${accountId}/settings-account?tab=audit-logs`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: ClipboardList,
    keywords: ["settings", "audit logs", "history", "security", "activity"]
  }
];

const AGENCY_PAGES = [
  {
    id: "agency-dashboard",
    title: "Agency Dashboard",
    subtitle: "Agency revenue, active clients, and performance metrics",
    path: "/dashboard",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: LayoutDashboard,
    keywords: ["agency dashboard", "revenue", "mrr", "home", "analytics", "stats"]
  },
  {
    id: "agency-subaccounts",
    title: "Sub-Accounts Management",
    subtitle: "Manage client workspaces, switch accounts & provision locations",
    path: "/sub-accounts",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Building2,
    keywords: ["sub-accounts", "accounts", "clients", "locations", "workspaces", "switch"]
  },
  {
    id: "agency-team",
    title: "Team Management",
    subtitle: "Manage agency staff, sub-account admins & RBAC permissions",
    path: "/settings?tab=team",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Users,
    keywords: ["team", "users", "staff", "employees", "permissions", "roles", "invite"]
  },
  {
    id: "agency-prospecting",
    title: "Prospecting & Lead Gen",
    subtitle: "Local business audit, lead finder and client prospecting",
    path: "/prospecting",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: UserSearch,
    keywords: ["prospecting", "leads", "audit", "local businesses", "discovery"]
  },
  {
    id: "agency-pipelines",
    title: "Pipelines",
    subtitle: "Agency-wide sales pipelines and client acquisition deals",
    path: "/pipelines",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: GitBranch,
    keywords: ["pipelines", "agency deals", "sales", "stages"]
  },
  {
    id: "agency-contacts",
    title: "Agency Contacts",
    subtitle: "Agency-level contacts, client database & partners",
    path: "/contacts",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Users,
    keywords: ["contacts", "agency contacts", "clients", "partners"]
  },
  {
    id: "agency-snapshots",
    title: "Account Snapshots",
    subtitle: "Pre-built sub-account blueprints, templates and bundles",
    path: "/snapshots",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Camera,
    keywords: ["snapshots", "templates", "blueprints", "bundles", "deploy"]
  },
  {
    id: "agency-reselling",
    title: "Reselling & SaaS Mode",
    subtitle: "Manage SaaS subscription plans, rebilling & markup",
    path: "/reselling",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: GitBranch,
    keywords: ["reselling", "saas", "rebilling", "plans", "stripe", "markup"]
  },
  {
    id: "agency-addons",
    title: "Add-Ons & Marketplace",
    subtitle: "Phone credits, AI tokens, email sending credits",
    path: "/add-ons",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: PuzzleIcon,
    keywords: ["add-ons", "credits", "tokens", "extensions"]
  },
  {
    id: "agency-affiliate",
    title: "Affiliate Portal",
    subtitle: "Referral links, commission tracking and payouts",
    path: "/affiliate",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Handshake,
    keywords: ["affiliate", "referrals", "commission", "payouts"]
  },
  {
    id: "agency-templates",
    title: "Template Library",
    subtitle: "Funnels, websites, email templates and automations",
    path: "/templates",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: BookOpen,
    keywords: ["templates", "funnels", "designs", "library"]
  },
  {
    id: "agency-marketplace",
    title: "App Marketplace",
    subtitle: "Browse agency apps and third-party tools",
    path: "/marketplace",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Store,
    keywords: ["marketplace", "apps", "integrations", "tools"]
  },
  {
    id: "agency-settings",
    title: "Agency Settings",
    subtitle: "Agency branding, company profile, white-label & custom domains",
    path: "/settings",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Settings,
    keywords: ["agency settings", "white label", "branding", "domain", "company info"]
  }
];

export default function NavSearchBar({
  scope = "subaccount", // "subaccount" | "agency"
  accountId = null,
  accountName = "",
  agencyId = null,
  agencyName = "",
  user = null
}) {
  const navigate = useNavigate();
  const containerRef = useRef(null);
  const inputRef = useRef(null);
  const dropdownRef = useRef(null);

  const [queryText, setQueryText] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState("all");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);

  // Dynamic Data
  const [subAccountContacts, setSubAccountContacts] = useState([]);
  const [subAccountOpportunities, setSubAccountOpportunities] = useState([]);
  const [subAccountAppointments, setSubAccountAppointments] = useState([]);

  const [agencySubAccounts, setAgencySubAccounts] = useState([]);
  const [agencyTeam, setAgencyTeam] = useState([]);
  const [agencyContacts, setAgencyContacts] = useState([]);
  const [agencyPipelines, setAgencyPipelines] = useState([]);

  const cacheKeyRef = useRef("");

  /* ── Detect OS for keyboard shortcut display ─────────────────── */
  const isMac = useMemo(() => {
    return typeof window !== "undefined" && /Mac|iPhone|iPod|iPad/.test(navigator.platform);
  }, []);

  /* ── Load Dynamic Scope Data ─────────────────────────────────── */
  const loadData = useCallback(async () => {
    const currentKey = scope === "subaccount" ? `sub_${accountId}` : `agency_${agencyId || user?.agency_id || "all"}`;
    if (cacheKeyRef.current === currentKey) return;

    setLoading(true);
    try {
      if (scope === "subaccount" && accountId) {
        const [contactsSnap, oppsSnap, dealsSnap, apptsSnap] = await Promise.all([
          getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId))).catch(() => ({ docs: [] })),
          getDocs(query(collection(db, "Opportunity"), where("sub_account_id", "==", accountId))).catch(() => ({ docs: [] })),
          getDocs(query(collection(db, "Deal"), where("sub_account_id", "==", accountId))).catch(() => ({ docs: [] })),
          getDocs(query(collection(db, "Appointment"), where("sub_account_id", "==", accountId))).catch(() => ({ docs: [] }))
        ]);

        const contacts = (contactsSnap.docs || []).map((d) => {
          const data = d.data();
          const fullName = `${data.first_name || ""} ${data.last_name || ""}`.trim() || data.name || data.company || "Unnamed Contact";
          return {
            id: `c_${d.id}`,
            docId: d.id,
            title: fullName,
            subtitle: [data.email, data.phone, data.company].filter(Boolean).join(" • ") || "Contact",
            path: `/account/${accountId}/contacts/${d.id}`,
            category: "Contacts",
            categoryKey: "contacts",
            type: "contact",
            icon: Users,
            keywords: [fullName, data.email, data.phone, data.company, ...(Array.isArray(data.tags) ? data.tags : [])].filter(Boolean)
          };
        });

        const deals = [];
        const seenDealIds = new Set();
        (oppsSnap.docs || []).forEach((d) => {
          const data = d.data();
          seenDealIds.add(d.id);
          const name = data.name || data.title || "Unnamed Opportunity";
          const val = data.monetary_value ? `$${Number(data.monetary_value).toLocaleString()}` : "";
          const stage = data.stage_name || data.status || "";
          deals.push({
            id: `opp_${d.id}`,
            docId: d.id,
            title: name,
            subtitle: [val, stage, data.pipeline_name, data.contact_name].filter(Boolean).join(" • ") || "Opportunity",
            path: `/account/${accountId}/opportunities`,
            category: "Opportunities",
            categoryKey: "opportunities",
            type: "opportunity",
            icon: GitBranch,
            keywords: [name, val, stage, data.pipeline_name, data.contact_name].filter(Boolean)
          });
        });

        (dealsSnap.docs || []).forEach((d) => {
          if (seenDealIds.has(d.id)) return;
          const data = d.data();
          const name = data.name || data.title || "Unnamed Deal";
          const val = data.monetary_value ? `$${Number(data.monetary_value).toLocaleString()}` : "";
          const stage = data.stage_name || data.status || "";
          deals.push({
            id: `deal_${d.id}`,
            docId: d.id,
            title: name,
            subtitle: [val, stage, data.pipeline_name, data.contact_name].filter(Boolean).join(" • ") || "Deal",
            path: `/account/${accountId}/opportunities`,
            category: "Opportunities",
            categoryKey: "opportunities",
            type: "opportunity",
            icon: GitBranch,
            keywords: [name, val, stage, data.pipeline_name, data.contact_name].filter(Boolean)
          });
        });

        const appts = (apptsSnap.docs || []).map((d) => {
          const data = d.data();
          const title = data.title || (data.contact_name ? `Meeting: ${data.contact_name}` : "Scheduled Appointment");
          const time = data.start_time ? new Date(data.start_time).toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
          return {
            id: `appt_${d.id}`,
            docId: d.id,
            title,
            subtitle: [time, data.contact_name, data.location].filter(Boolean).join(" • ") || "Calendar Event",
            path: `/account/${accountId}/calendars`,
            category: "Calendars",
            categoryKey: "calendars",
            type: "calendar",
            icon: Calendar,
            keywords: [title, time, data.contact_name, data.location].filter(Boolean)
          };
        });

        setSubAccountContacts(contacts);
        setSubAccountOpportunities(deals);
        setSubAccountAppointments(appts);
        cacheKeyRef.current = currentKey;
      } else if (scope === "agency") {
        const targetAgencyId = agencyId || user?.agency_id;
        let subAccQ = collection(db, "SubAccount");
        if (targetAgencyId && !user?.isPlatformAdmin) {
          subAccQ = query(subAccQ, where("agency_id", "==", targetAgencyId));
        }

        let teamQ = collection(db, "User");
        if (targetAgencyId && !user?.isPlatformAdmin) {
          teamQ = query(teamQ, where("agency_id", "==", targetAgencyId));
        }

        const [subAccSnap, teamSnap, agencyContactsSnap, pipelinesSnap] = await Promise.all([
          getDocs(subAccQ).catch(() => ({ docs: [] })),
          getDocs(teamQ).catch(() => ({ docs: [] })),
          listScopedAsSnap("Contact"),
          listScopedAsSnap("Pipeline")
        ]);

        const subAccounts = (subAccSnap.docs || []).map((d) => {
          const data = d.data();
          const name = data.name || "Unnamed Sub-Account";
          const loc = [data.city, data.state].filter(Boolean).join(", ");
          return {
            id: `sub_${d.id}`,
            docId: d.id,
            title: name,
            subtitle: [loc, data.industry, data.email, data.phone].filter(Boolean).join(" • ") || "Sub-Account Workspace",
            path: `/account/${d.id}/dashboard`,
            category: "Sub-Accounts",
            categoryKey: "subaccounts",
            type: "subaccount",
            icon: Building2,
            keywords: [name, loc, data.industry, data.email, data.phone, data.city].filter(Boolean)
          };
        });

        const team = (teamSnap.docs || []).map((d) => {
          const data = d.data();
          const name = data.displayName || data.display_name || data.full_name || data.name || data.email?.split("@")[0] || "Team Member";
          const role = data.role ? data.role.replace(/_/g, " ").toUpperCase() : "STAFF";
          return {
            id: `usr_${d.id}`,
            docId: d.id,
            title: name,
            subtitle: [role, data.email, data.phone_number].filter(Boolean).join(" • "),
            path: "/settings?tab=team",
            category: "Team Members",
            categoryKey: "team",
            type: "team",
            icon: ShieldCheck,
            keywords: [name, role, data.email, data.phone_number].filter(Boolean)
          };
        });

        const contacts = (agencyContactsSnap.docs || []).slice(0, 150).map((d) => {
          const data = d.data();
          const fullName = `${data.first_name || ""} ${data.last_name || ""}`.trim() || data.name || data.company || "Agency Contact";
          return {
            id: `ac_${d.id}`,
            docId: d.id,
            title: fullName,
            subtitle: [data.company, data.email, data.phone].filter(Boolean).join(" • ") || "Contact",
            path: "/contacts",
            category: "Contacts",
            categoryKey: "contacts",
            type: "contact",
            icon: Users,
            keywords: [fullName, data.company, data.email, data.phone].filter(Boolean)
          };
        });

        const pipelines = (pipelinesSnap.docs || []).map((d) => {
          const data = d.data();
          const name = data.name || "Sales Pipeline";
          const stageCount = Array.isArray(data.stages) ? `${data.stages.length} stages` : "";
          return {
            id: `pipe_${d.id}`,
            docId: d.id,
            title: name,
            subtitle: [stageCount, "Pipeline Board"].filter(Boolean).join(" • "),
            path: "/pipelines",
            category: "Pipelines",
            categoryKey: "pipelines",
            type: "pipeline",
            icon: GitBranch,
            keywords: [name, "pipeline", "sales process"].filter(Boolean)
          };
        });

        setAgencySubAccounts(subAccounts);
        setAgencyTeam(team);
        setAgencyContacts(contacts);
        setAgencyPipelines(pipelines);
        cacheKeyRef.current = currentKey;
      }
    } catch (err) {
      console.warn("NavSearchBar loadData error:", err);
    } finally {
      setLoading(false);
    }
  }, [scope, accountId, agencyId, user]);

  /* ── Keyboard Shortcut listener (Ctrl+K / Cmd+K) ─────────────── */
  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        inputRef.current?.focus();
        setIsOpen(true);
        loadData();
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [loadData]);

  /* ── Click Outside Listener ──────────────────────────────────── */
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  /* ── Build All Items for Current Scope ───────────────────────── */
  const allItems = useMemo(() => {
    if (scope === "subaccount") {
      const pages = SUB_ACCOUNT_PAGES(accountId || "default");
      return [
        ...subAccountContacts,
        ...subAccountOpportunities,
        ...subAccountAppointments,
        ...pages
      ];
    } else {
      return [
        ...agencySubAccounts,
        ...agencyTeam,
        ...agencyContacts,
        ...agencyPipelines,
        ...AGENCY_PAGES
      ];
    }
  }, [
    scope,
    accountId,
    subAccountContacts,
    subAccountOpportunities,
    subAccountAppointments,
    agencySubAccounts,
    agencyTeam,
    agencyContacts,
    agencyPipelines
  ]);

  /* ── Filter Categories ───────────────────────────────────────── */
  const filterCategories = useMemo(() => {
    if (scope === "subaccount") {
      return [
        { key: "all", label: "All" },
        { key: "contacts", label: "Contacts" },
        { key: "opportunities", label: "Deals" },
        { key: "calendars", label: "Calendars" },
        { key: "navigation", label: "Pages & Settings" }
      ];
    } else {
      return [
        { key: "all", label: "All" },
        { key: "subaccounts", label: "Sub-Accounts" },
        { key: "team", label: "Team" },
        { key: "contacts", label: "Contacts" },
        { key: "pipelines", label: "Pipelines" },
        { key: "navigation", label: "Pages & Settings" }
      ];
    }
  }, [scope]);

  /* ── Filtered and Ranked Results ─────────────────────────────── */
  const filteredResults = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    let items = allItems;

    if (activeCategory !== "all") {
      items = items.filter((i) => i.categoryKey === activeCategory);
    }

    if (!q) {
      if (scope === "subaccount") {
        return items.filter((i) => i.type === "page").slice(0, 8);
      } else {
        return items.filter((i) => i.type === "page" || i.type === "subaccount").slice(0, 8);
      }
    }

    const queryTerms = q.split(/\s+/).filter(Boolean);

    const scored = items.map((item) => {
      let score = 0;
      const titleLower = (item.title || "").toLowerCase();
      const subtitleLower = (item.subtitle || "").toLowerCase();
      const keywordsString = (item.keywords || []).join(" ").toLowerCase();

      const matches = queryTerms.every(
        (term) =>
          titleLower.includes(term) ||
          subtitleLower.includes(term) ||
          keywordsString.includes(term)
      );

      if (!matches) return null;

      if (titleLower === q) score += 100;
      else if (titleLower.startsWith(q)) score += 60;
      else if (titleLower.includes(q)) score += 30;

      if (subtitleLower.includes(q)) score += 15;
      if (keywordsString.includes(q)) score += 10;

      if (item.type === "subaccount") score += 10;
      if (item.type === "contact") score += 8;
      if (item.type === "opportunity") score += 7;

      return { item, score };
    }).filter(Boolean);

    scored.sort((a, b) => b.score - a.score);
    return scored.map((s) => s.item).slice(0, 25);
  }, [allItems, queryText, activeCategory, scope]);

  /* ── Group Results by Category ────────────────────────────────── */
  const groupedResults = useMemo(() => {
    const groups = {};
    filteredResults.forEach((item) => {
      const cat = item.category || "General";
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(item);
    });
    return groups;
  }, [filteredResults]);

  /* ── Action Handler ──────────────────────────────────────────── */
  const handleSelect = (item) => {
    if (!item) return;
    setIsOpen(false);
    if (item.path) {
      navigate(item.path);
    }
  };

  /* ── Keydown inside input ─────────────────────────────────────── */
  const handleInputKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setIsOpen(false);
      inputRef.current?.blur();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        loadData();
      } else {
        setSelectedIndex((prev) => (prev < filteredResults.length - 1 ? prev + 1 : 0));
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : Math.max(0, filteredResults.length - 1)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (isOpen && filteredResults[selectedIndex]) {
        handleSelect(filteredResults[selectedIndex]);
      }
    }
  };

  // Keep selectedIndex valid
  useEffect(() => {
    if (selectedIndex >= filteredResults.length) {
      setSelectedIndex(Math.max(0, filteredResults.length - 1));
    }
  }, [filteredResults, selectedIndex]);

  // Scroll highlighted item into view
  useEffect(() => {
    if (dropdownRef.current) {
      const activeEl = dropdownRef.current.querySelector('[data-nav-selected="true"]');
      if (activeEl) {
        activeEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    }
  }, [selectedIndex]);

  return (
    <div ref={containerRef} className="relative w-64 sm:w-72 md:w-80 lg:w-96">
      {/* Search Input on the Navigation Bar */}
      <div
        className={cn(
          "flex items-center gap-2 rounded-2xl px-3.5 py-2 border transition-all shadow-2xs",
          isOpen
            ? "bg-white border-blue-500 ring-2 ring-blue-500/20 shadow-sm"
            : "bg-slate-50 hover:bg-slate-100/80 border-slate-200/80"
        )}
      >
        <Search
          className={cn(
            "w-3.5 h-3.5 flex-shrink-0 transition-colors",
            isOpen ? "text-blue-600" : "text-slate-400"
          )}
        />
        <input
          ref={inputRef}
          type="search"
          name="global_nav_search"
          id="global_nav_search"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          data-lpignore="true"
          data-1p-ignore="true"
          data-form-type="other"
          value={queryText}
          onChange={(e) => {
            setQueryText(e.target.value);
            setIsOpen(true);
            setSelectedIndex(0);
          }}
          onFocus={() => {
            setIsOpen(true);
            loadData();
          }}
          onKeyDown={handleInputKeyDown}
          placeholder={
            scope === "subaccount"
              ? "Search contacts, deals, pages..."
              : "Search sub-accounts, team, pipelines..."
          }
          className="bg-transparent text-xs text-slate-800 outline-none w-full placeholder:text-slate-400 font-medium"
        />

        {loading && <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin flex-shrink-0" />}

        {queryText ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setQueryText("");
              setSelectedIndex(0);
              inputRef.current?.focus();
            }}
            className="p-0.5 text-slate-400 hover:text-slate-600 rounded cursor-pointer transition-colors"
            title="Clear search"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        ) : (
          <span className="text-[10px] bg-white text-slate-400 border border-slate-200 px-1.5 py-0.5 rounded-md font-mono font-medium shadow-2xs pointer-events-none hidden sm:inline-block">
            {isMac ? "⌘K" : "Ctrl+K"}
          </span>
        )}
      </div>

      {/* Autocomplete Dropdown directly beneath the search input */}
      {isOpen && (
        <div
          ref={dropdownRef}
          className="absolute top-full left-0 mt-2 w-[min(calc(100vw-2rem),520px)] bg-white rounded-2xl shadow-2xl border border-slate-200/90 overflow-hidden z-50 animate-in fade-in-0 zoom-in-95 duration-100 flex flex-col max-h-[70vh]"
        >
          {/* Dropdown Scope Banner */}
          <div className="flex items-center justify-between px-3.5 py-2 bg-slate-50/90 border-b border-slate-200/70">
            <div className="flex items-center gap-1.5">
              {scope === "subaccount" ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 text-[11px] font-bold border border-blue-200/70">
                  <Building2 className="w-3 h-3 text-blue-600" />
                  <span className="truncate max-w-[180px] sm:max-w-[240px]">
                    {accountName || "This Sub-Account"}
                  </span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 text-[11px] font-bold border border-indigo-200/70">
                  <Shield className="w-3 h-3 text-indigo-600" />
                  <span className="truncate max-w-[180px] sm:max-w-[240px]">
                    {agencyName || "Agency Workspace"}
                  </span>
                </span>
              )}
              <span className="text-[10px] text-slate-400 font-medium hidden sm:inline">
                {scope === "subaccount" ? "Results for this location" : "Agency-wide search"}
              </span>
            </div>

            <span className="text-[10px] text-slate-400 font-mono font-semibold">
              {filteredResults.length} {filteredResults.length === 1 ? "result" : "results"}
            </span>
          </div>

          {/* Filter Pills */}
          <div className="flex items-center gap-1 px-3 py-1.5 bg-white border-b border-slate-200/60 overflow-x-auto no-scrollbar">
            {filterCategories.map((cat) => (
              <button
                key={cat.key}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setActiveCategory(cat.key);
                  setSelectedIndex(0);
                }}
                className={cn(
                  "px-2 py-0.5 rounded-lg text-[11px] font-semibold whitespace-nowrap transition-all cursor-pointer",
                  activeCategory === cat.key
                    ? "bg-slate-900 text-white shadow-2xs"
                    : "text-slate-500 hover:text-slate-800 hover:bg-slate-100"
                )}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {/* Results List */}
          <div className="flex-1 overflow-y-auto p-1.5 sm:p-2 divide-y divide-slate-100 max-h-[50vh]">
            {filteredResults.length === 0 ? (
              <div className="py-8 px-4 text-center">
                <div className="w-10 h-10 mx-auto mb-2 rounded-xl bg-slate-100 flex items-center justify-center text-slate-400">
                  <Search className="w-5 h-5" />
                </div>
                <p className="text-xs font-semibold text-slate-700">
                  {queryText ? `No matches for "${queryText}"` : "Type to search..."}
                </p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {scope === "subaccount"
                    ? "Search contacts, deals, calendars, or settings tabs"
                    : "Search sub-accounts, staff members, pipelines, or settings"}
                </p>
              </div>
            ) : (
              (() => {
                let runningIndex = 0;
                return Object.entries(groupedResults).map(([groupTitle, items]) => (
                  <div key={groupTitle} className="pt-1.5 first:pt-0">
                    <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center justify-between">
                      <span>{groupTitle}</span>
                      <span className="text-[9px] bg-slate-100 px-1 py-0.2 rounded text-slate-500 font-mono">
                        {items.length}
                      </span>
                    </div>

                    <div className="mt-0.5 space-y-0.5">
                      {items.map((item) => {
                        const itemIdx = runningIndex++;
                        const isSelected = itemIdx === selectedIndex;
                        const IconComp = item.icon || Compass;

                        return (
                          <div
                            key={item.id}
                            data-nav-selected={isSelected}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              handleSelect(item);
                            }}
                            onMouseEnter={() => setSelectedIndex(itemIdx)}
                            className={cn(
                              "group flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-left cursor-pointer transition-all",
                              isSelected
                                ? "bg-blue-50/90 text-blue-900 border border-blue-200/80 shadow-2xs"
                                : "hover:bg-slate-100/80 text-slate-700 border border-transparent"
                            )}
                          >
                            <div
                              className={cn(
                                "w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors",
                                isSelected
                                  ? "bg-blue-600 text-white shadow-2xs"
                                  : "bg-slate-100 text-slate-500 group-hover:bg-slate-200 group-hover:text-slate-700"
                              )}
                            >
                              <IconComp className="w-3.5 h-3.5" />
                            </div>

                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={cn(
                                    "text-xs font-bold truncate",
                                    isSelected ? "text-blue-950" : "text-slate-900"
                                  )}
                                >
                                  {item.title}
                                </span>
                                {item.type && (
                                  <span
                                    className={cn(
                                      "text-[8px] uppercase font-bold tracking-wider px-1 py-0.2 rounded leading-none",
                                      item.type === "contact"
                                        ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                        : item.type === "subaccount"
                                        ? "bg-indigo-50 text-indigo-700 border border-indigo-200"
                                        : item.type === "opportunity"
                                        ? "bg-purple-50 text-purple-700 border border-purple-200"
                                        : item.type === "setting"
                                        ? "bg-amber-50 text-amber-700 border border-amber-200"
                                        : "bg-slate-100 text-slate-600"
                                    )}
                                  >
                                    {item.type}
                                  </span>
                                )}
                              </div>
                              {item.subtitle && (
                                <p
                                  className={cn(
                                    "text-[10px] truncate mt-0.5",
                                    isSelected ? "text-blue-700/80" : "text-slate-400"
                                  )}
                                >
                                  {item.subtitle}
                                </p>
                              )}
                            </div>

                            {isSelected && (
                              <CornerDownLeft className="w-3 h-3 text-blue-600 flex-shrink-0" />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ));
              })()
            )}
          </div>

          {/* Footer Shortcuts */}
          <div className="flex items-center justify-between px-3 py-1.5 bg-slate-50 border-t border-slate-200/80 text-[10px] text-slate-500 font-medium">
            <span className="flex items-center gap-2">
              <span className="flex items-center gap-1">
                <kbd className="px-1 bg-white border border-slate-200 rounded font-mono shadow-2xs">↑↓</kbd>
                <span>Navigate</span>
              </span>
              <span className="flex items-center gap-1">
                <kbd className="px-1 bg-white border border-slate-200 rounded font-mono shadow-2xs">↵</kbd>
                <span>Select</span>
              </span>
              <span className="flex items-center gap-1">
                <kbd className="px-1 bg-white border border-slate-200 rounded font-mono shadow-2xs">ESC</kbd>
                <span>Close</span>
              </span>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
