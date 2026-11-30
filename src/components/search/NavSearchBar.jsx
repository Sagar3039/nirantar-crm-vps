import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { accountAppointments, asSnap } from "@/lib/appointmentsStore";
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
  Tag,
  ClipboardList,
  Link2,
  Camera,
  PuzzleIcon,
  Handshake,
  BookOpen,
  Shield,
  ShieldCheck,
  X,
  CornerDownLeft,
  Loader2,
  Compass
} from "lucide-react";
import { collection, query, where, getDocs, limit } from "firebase/firestore";
import { listScopedAsSnap } from "@/lib/tenantScope";
import { db, functions } from "@/lib/firebase";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";
import { scopedList } from "@/lib/accountDocs";
import { httpsCallable } from "@/lib/callable";
import { cn } from "@/lib/utils";
import { useContactPicker } from "@/hooks/useContactPicker";
import { SOURCE_MAX, dealSearchParts, digitsOf, isEmailLike, isPhoneLike, mergeById, rankItems } from "./searchUtils";
import { fetchDeals, formatMoney, isRestrictedUser } from "@/lib/pipelineOps";
import { defaultCurrency } from "@/lib/localeDefaults";

/** Rows -> a Firestore-snapshot-like { docs } (VPS reads keep the code below unchanged). */
const asDocsSnap = (rows) => ({ docs: rows.map(({ id, ...data }) => ({ id, data: () => data })) });


const DEBOUNCE_MS = 150;
// Loaded lists are reused while the dropdown is reopened, then re-read so new records show up.
const CACHE_TTL_MS = 60 * 1000;

/** One contact as a search result. Opens the contact in its sub-account (agency scope: the agency Contacts page). */
function contactItem(id, data, subAccountId, idPrefix = "c_") {
  const fullName = `${data.first_name || ""} ${data.last_name || ""}`.trim() || data.name || data.company || data.company_name || data.email || data.phone || "Unnamed Contact";
  return {
    id: `${idPrefix}${id}`,
    docId: id,
    title: fullName,
    subtitle: [data.email, data.phone, data.company || data.company_name].filter(Boolean).join(" • ") || "Contact",
    path: subAccountId ? `/account/${subAccountId}/contacts/${id}` : "/contacts",
    category: "Contacts",
    categoryKey: "contacts",
    type: "contact",
    icon: Users,
    digits: digitsOf(data.phone),
    keywords: [fullName, data.email, data.phone, data.company, data.company_name, ...(Array.isArray(data.tags) ? data.tags : [])].filter(Boolean)
  };
}

/** One team member as a search result. */
function teamItem(id, data, path) {
  const name = data.full_name || data.name || `${data.first_name || ""} ${data.last_name || ""}`.trim() || data.displayName || data.display_name || data.email?.split("@")[0] || "Team Member";
  const rawRole = data.role || data.sub_account_role || "";
  const role = rawRole ? String(rawRole).replace(/_/g, " ").toUpperCase() : "STAFF";
  const phone = data.phone_number || data.phone || "";
  return {
    id: `usr_${id}`,
    docId: id,
    title: name,
    subtitle: [role, data.email, phone].filter(Boolean).join(" • "),
    path,
    category: "Team Members",
    categoryKey: "team",
    type: "team",
    icon: ShieldCheck,
    digits: digitsOf(phone),
    keywords: [name, role, data.email, phone].filter(Boolean)
  };
}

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
    subtitle: "From address, reply-to, your own domain or AWS account",
    path: `/account/${accountId}/settings-account?tab=email-services`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Mail,
    keywords: ["settings", "email services", "email provider", "aws", "ses", "amazon", "smtp", "sendgrid", "domain", "dns", "dkim", "sending", "from address", "sender name", "reply-to", "test email"]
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
    id: "setting-data",
    title: "Settings: Export & Delete Data",
    subtitle: "Download everything as one file, or delete this workspace",
    path: `/account/${accountId}/settings-account?tab=data`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Users,
    keywords: ["settings", "export", "download", "backup", "gdpr", "delete workspace", "delete account", "data"]
  },
  {
    id: "contacts-recycle-bin",
    title: "Contacts: Recycle Bin",
    subtitle: "Restore deleted contacts (kept for 30 days)",
    path: `/account/${accountId}/contacts?tab=recycle-bin`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Users,
    keywords: ["recycle bin", "trash", "deleted contacts", "restore", "undo delete", "recover", "bin"]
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
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState("all");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");

  // Contacts: the whole list while there are few (filtered here), else a Firestore search of what is typed.
  const isSubAccount = scope === "subaccount";
  const contactPicker = useContactPicker(isSubAccount ? accountId : null, {
    query: debouncedQuery, enabled: isOpen, everywhere: scope === "agency", minChars: 2, max: 25, debounceMs: 0,
  });
  const contactItems = useMemo(() => {
    const docs = contactPicker.complete ? contactPicker.contacts : mergeById(contactPicker.options, contactPicker.contacts);
    return docs.map((c) => (isSubAccount ? contactItem(c.id, c, accountId) : contactItem(c.id, c, c.sub_account_id || null, "ac_")));
  }, [contactPicker.complete, contactPicker.contacts, contactPicker.options, isSubAccount, accountId]);

  // Dynamic Data
  const [subAccountOpportunities, setSubAccountOpportunities] = useState([]);
  const [subAccountAppointments, setSubAccountAppointments] = useState([]);
  const [subAccountTeam, setSubAccountTeam] = useState([]);
  // Contacts found by a live email / phone lookup while typing (e.g. created after the list was loaded).
  const [liveContacts, setLiveContacts] = useState([]);
  const [liveSearching, setLiveSearching] = useState(false);

  const [agencySubAccounts, setAgencySubAccounts] = useState([]);
  const [agencyTeam, setAgencyTeam] = useState([]);
  const [agencyPipelines, setAgencyPipelines] = useState([]);

  // Which scope the loaded lists belong to, and when they were loaded (they are refreshed after CACHE_TTL_MS).
  const cacheKeyRef = useRef("");
  const loadedAtRef = useRef(0);
  const inflightKeyRef = useRef("");
  const pendingEnterRef = useRef(false); // Enter pressed before the debounced results arrived

  const currentKey = scope === "subaccount" ? `sub_${accountId}` : `agency_${agencyId || user?.agency_id || "all"}`;
  const currentKeyRef = useRef(currentKey);
  currentKeyRef.current = currentKey;

  /* ── Detect OS for keyboard shortcut display ─────────────────── */
  const isMac = useMemo(() => {
    return typeof window !== "undefined" && /Mac|iPhone|iPod|iPad/.test(navigator.platform);
  }, []);

  /* ── Debounce typing: filtering and live lookups follow the debounced text ── */
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(queryText), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [queryText]);

  /* ── Switching sub-account / agency: drop the previous scope's results at once ── */
  useEffect(() => {
    setSubAccountOpportunities([]);
    setSubAccountAppointments([]);
    setSubAccountTeam([]);
    setLiveContacts([]);
    setAgencySubAccounts([]);
    setAgencyTeam([]);
    setAgencyPipelines([]);
    setLoadError("");
    cacheKeyRef.current = "";
    loadedAtRef.current = 0;
  }, [currentKey]);

  /* ── Load Dynamic Scope Data ─────────────────────────────────── */
  const loadData = useCallback(async () => {
    const key = currentKey;
    const fresh = cacheKeyRef.current === key && Date.now() - loadedAtRef.current < CACHE_TTL_MS;
    if (fresh || inflightKeyRef.current === key) return;

    inflightKeyRef.current = key;
    setLoading(true);
    setLoadError("");
    let failed = 0;
    // A failed source still lets the others show; the dropdown says some results could not be loaded.
    const soft = (p) => p.catch((err) => {
      failed += 1;
      console.warn("NavSearchBar: a search source failed:", err?.code || err?.message);
      return { docs: [] };
    });
    const stillCurrent = () => currentKeyRef.current === key;
    try {
      if (scope === "subaccount" && accountId) {
        const [oppsSnap, dealsSnap, apptsSnap, staffList, pipelinesSnap] = await Promise.all([
          // Staff limited to "only assigned data" may only read deals they own or follow (firestore.rules).
          isRestrictedUser(user, accountId)
            ? Promise.resolve({ docs: [] })
            : accountOnVps(accountId) ? Promise.resolve({ docs: [] }) // legacy Opportunity docs are deals on the VPS
            : soft(getDocs(query(collection(db, "Opportunity"), where("sub_account_id", "==", accountId), limit(SOURCE_MAX)))),
          soft(fetchDeals({ accountId, uid: user?.uid, restricted: isRestrictedUser(user, accountId), max: SOURCE_MAX })
            .then((rows) => ({ docs: rows.map(({ id, ...data }) => ({ id, data: () => data })) }))),
          soft(accountAppointments(accountId, () => getDocs(query(collection(db, "Appointment"), where("sub_account_id", "==", accountId), limit(SOURCE_MAX))), { limit: SOURCE_MAX }).then(asSnap)),
          // The team list is admin-only on the server, so staff / viewers skip the call and get no Team results.
          ["staff", "viewer"].includes(user?.subaccount_access?.[accountId]?.role || user?.role) && !user?.isPlatformAdmin
            ? Promise.resolve([])
            : httpsCallable(functions, "listSubAccountStaff")({ accountId }).then((r) => r.data?.staff || []).catch(() => []),
          // Only for pipeline names on deal results: not a search source, so a failure is not reported as one.
          scopedList("Pipeline", accountId).then(asDocsSnap).catch(() => ({ docs: [] }))
        ]);
        if (!stillCurrent()) return;
        // Deals store pipeline_id only: names for the result subtitles.
        const pipelineNames = Object.fromEntries((pipelinesSnap?.docs || []).map((p) => [p.id, p.data().name || ""]));

        const deals = [];
        const seenDealIds = new Set();
        (oppsSnap.docs || []).forEach((d) => {
          const data = d.data();
          seenDealIds.add(d.id);
          const name = data.name || data.title || "Unnamed Opportunity";
          const parts = dealSearchParts(data, pipelineNames);
          const val = parts.value ? formatMoney(parts.value, data.currency || defaultCurrency()) : "";
          const stage = parts.stage;
          deals.push({
            id: `opp_${d.id}`,
            docId: d.id,
            title: name,
            subtitle: [val, stage, parts.pipeline, data.contact_name].filter(Boolean).join(" • ") || "Opportunity",
            path: `/account/${accountId}/opportunities`,
            category: "Opportunities",
            categoryKey: "opportunities",
            type: "opportunity",
            icon: GitBranch,
            keywords: [name, val, stage, parts.pipeline, data.contact_name, data.contact_email].filter(Boolean)
          });
        });

        (dealsSnap.docs || []).forEach((d) => {
          if (seenDealIds.has(d.id)) return;
          const data = d.data();
          const name = data.name || data.title || "Unnamed Deal";
          const parts = dealSearchParts(data, pipelineNames);
          const val = parts.value ? formatMoney(parts.value, data.currency || defaultCurrency()) : "";
          const stage = parts.stage;
          deals.push({
            id: `deal_${d.id}`,
            docId: d.id,
            title: name,
            subtitle: [val, stage, parts.pipeline, data.contact_name].filter(Boolean).join(" • ") || "Deal",
            path: `/account/${accountId}/opportunities`,
            category: "Opportunities",
            categoryKey: "opportunities",
            type: "opportunity",
            icon: GitBranch,
            keywords: [name, val, stage, parts.pipeline, data.contact_name, data.contact_email].filter(Boolean)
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

        const team = (staffList || []).map((m) => teamItem(m.uid || m.id || m.email, m, `/account/${accountId}/settings-account?tab=my-staff`));

        setSubAccountOpportunities(deals);
        setSubAccountAppointments(appts);
        setSubAccountTeam(team);
      } else if (scope === "agency") {
        const targetAgencyId = agencyId || user?.agency_id;
        let subAccQ = collection(db, "SubAccount");
        if (targetAgencyId && !user?.isPlatformAdmin) {
          subAccQ = query(subAccQ, where("agency_id", "==", targetAgencyId));
        }

        // Team members live in "Users" (the legacy "User" collection is no longer written).
        let teamQ = collection(db, "Users");
        if (targetAgencyId && !user?.isPlatformAdmin) {
          teamQ = query(teamQ, where("agency_id", "==", targetAgencyId));
        }

        const [subAccSnap, teamSnap, pipelinesSnap] = await Promise.all([
          soft(getDocs(query(subAccQ, limit(SOURCE_MAX)))),
          soft(getDocs(query(teamQ, limit(SOURCE_MAX)))),
          soft(listScopedAsSnap("Pipeline"))
        ]);
        if (!stillCurrent()) return;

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

        const team = (teamSnap.docs || []).map((d) => teamItem(d.id, d.data(), "/settings?tab=team"));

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
        setAgencyPipelines(pipelines);
      }
      if (failed) setLoadError("Some results couldn't be loaded.");
      cacheKeyRef.current = key;
      loadedAtRef.current = Date.now();
    } catch (err) {
      console.warn("NavSearchBar loadData error:", err);
      if (stillCurrent()) setLoadError("Search couldn't load. Try again.");
    } finally {
      if (inflightKeyRef.current === key) inflightKeyRef.current = "";
      if (stillCurrent()) setLoading(false);
    }
  }, [currentKey, scope, accountId, agencyId, user]);

  // Load on open, and again when the scope changes while open (e.g. switching sub-account) or the cache is stale.
  useEffect(() => {
    if (isOpen) loadData();
  }, [isOpen, loadData]);

  /* ── Live contact lookup while typing (sub-account whose list is loaded): finds a contact created since, by exact email /
        phone, no composite index needed. A large sub-account's contacts are searched in Firestore anyway. ── */
  useEffect(() => {
    const q = debouncedQuery.trim();
    if (scope !== "subaccount" || !accountId || !isOpen || !contactPicker.complete || q.length < 3 || !(isEmailLike(q) || isPhoneLike(q))) {
      setLiveContacts([]);
      setLiveSearching(false);
      return undefined;
    }
    let cancelled = false;
    const values = isEmailLike(q)
      ? [...new Set([q.toLowerCase(), q])].map((v) => ["email", v])
      : [...new Set([q, `+${digitsOf(q)}`, digitsOf(q)])].map((v) => ["phone", v]);
    setLiveSearching(true);
    Promise.all(values.map(([field, value]) =>
      (accountOnVps(accountId)
        // VPS: the contacts search, then the same exact match on the field
        ? vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/contacts/search`, { query: { q: value } })
          .then((r) => asDocsSnap((r.contacts || []).filter((c) => c[field] === value).slice(0, 10)))
        : getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId), where(field, "==", value), limit(10))))
        .then((s) => s.docs)
        .catch(() => [])
    )).then((parts) => {
      if (cancelled) return;
      setLiveContacts(parts.flat().map((d) => contactItem(d.id, d.data(), accountId)));
    }).finally(() => {
      if (!cancelled) setLiveSearching(false);
    });
    return () => { cancelled = true; };
  }, [debouncedQuery, scope, accountId, isOpen, contactPicker.complete]);

  /* ── Keyboard Shortcut listener (Ctrl+K / Cmd+K) ─────────────── */
  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        inputRef.current?.focus();
        setIsOpen(true);
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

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
        ...mergeById(contactItems, liveContacts),
        ...subAccountOpportunities,
        ...subAccountTeam,
        ...subAccountAppointments,
        ...pages
      ];
    } else {
      return [
        ...agencySubAccounts,
        ...agencyTeam,
        ...contactItems,
        ...agencyPipelines,
        ...AGENCY_PAGES
      ];
    }
  }, [
    scope,
    accountId,
    contactItems,
    liveContacts,
    subAccountOpportunities,
    subAccountTeam,
    subAccountAppointments,
    agencySubAccounts,
    agencyTeam,
    agencyPipelines
  ]);

  /* ── Filter Categories ───────────────────────────────────────── */
  const filterCategories = useMemo(() => {
    if (scope === "subaccount") {
      return [
        { key: "all", label: "All" },
        { key: "contacts", label: "Contacts" },
        { key: "opportunities", label: "Deals" },
        { key: "team", label: "Team" },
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
    const q = debouncedQuery.trim();
    let items = allItems;

    if (activeCategory !== "all") {
      items = items.filter((i) => i.categoryKey === activeCategory);
    }

    if (!q) {
      if (activeCategory !== "all") return items.slice(0, 8);
      if (scope === "subaccount") {
        return items.filter((i) => i.type === "page").slice(0, 8);
      } else {
        return items.filter((i) => i.type === "page" || i.type === "subaccount").slice(0, 8);
      }
    }

    return rankItems(items, q, 25);
  }, [allItems, debouncedQuery, activeCategory, scope]);

  const typing = queryText.trim() !== debouncedQuery.trim();
  const busy = loading || liveSearching || typing || contactPicker.loading || contactPicker.searching;

  /* ── Group Results by Category ────────────────────────────────── */
  // Keyboard order must equal display order, so the flat list is rebuilt from the groups.
  const { groupedResults, orderedResults } = useMemo(() => {
    const groups = {};
    filteredResults.forEach((item) => {
      const cat = item.category || "General";
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(item);
    });
    return { groupedResults: groups, orderedResults: Object.values(groups).flat() };
  }, [filteredResults]);

  /* ── Action Handler ──────────────────────────────────────────── */
  const handleSelect = (item) => {
    if (!item) return;
    setIsOpen(false);
    inputRef.current?.blur();
    if (item.path) {
      navigate(item.path);
    }
  };

  /* ── Keydown inside input ─────────────────────────────────────── */
  const handleInputKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      if (isOpen) {
        setIsOpen(false);
      } else if (queryText) {
        setQueryText("");
      } else {
        inputRef.current?.blur();
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
      } else if (orderedResults.length) {
        setSelectedIndex((prev) => (prev < orderedResults.length - 1 ? prev + 1 : 0));
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : Math.max(0, orderedResults.length - 1)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!isOpen) return;
      if (typing || (contactPicker.searching && selectedIndex === 0)) {
        // Enter right after typing: search the text now and open the best match, never a stale one.
        pendingEnterRef.current = true;
        setDebouncedQuery(queryText);
      } else if (orderedResults[selectedIndex]) {
        handleSelect(orderedResults[selectedIndex]);
      }
    } else if (e.key === "Tab") {
      setIsOpen(false);
    }
  };

  // New results: highlight the best match again.
  useEffect(() => {
    setSelectedIndex(0);
  }, [debouncedQuery, activeCategory]);

  // Finish an Enter pressed while the debounce (or the contact search of what was typed) was pending.
  useEffect(() => {
    if (!pendingEnterRef.current || typing || contactPicker.searching) return;
    pendingEnterRef.current = false;
    if (orderedResults[0]) handleSelect(orderedResults[0]);
  }, [typing, contactPicker.searching, orderedResults]);

  // Keep selectedIndex valid
  useEffect(() => {
    if (selectedIndex >= orderedResults.length) {
      setSelectedIndex(Math.max(0, orderedResults.length - 1));
    }
  }, [orderedResults, selectedIndex]);

  // Scroll highlighted item into view
  useEffect(() => {
    if (dropdownRef.current) {
      const activeEl = dropdownRef.current.querySelector('[data-nav-selected="true"]');
      if (activeEl) {
        activeEl.scrollIntoView({ block: "nearest" });
      }
    }
  }, [selectedIndex]);

  const listboxId = `nav-search-results-${scope}`;
  const optionId = (idx) => `${listboxId}-opt-${idx}`;

  return (
    <div ref={containerRef} className="relative w-full min-w-0 max-w-[200px] sm:max-w-none sm:w-72 lg:w-[360px]">
      {/* Search Input on the Navigation Bar */}
      <div
        className={cn(
          "flex h-8 items-center gap-2 rounded-lg border px-2.5 transition-colors",
          isOpen
            ? "border-primary/60 bg-surface-2"
            : "border-line bg-surface-1 hover:border-line-2 hover:bg-surface-2"
        )}
      >
        <Search aria-hidden="true"
          className={cn(
            "w-3.5 h-3.5 flex-shrink-0 transition-colors",
            isOpen ? "text-ink-3" : "text-ink-4"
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
          onFocus={() => setIsOpen(true)}
          onKeyDown={handleInputKeyDown}
          placeholder={
            scope === "subaccount"
              ? "Search contacts, deals, team…"
              : "Search sub-accounts, team, pipelines…"
          }
          aria-label="Search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={isOpen}
          aria-controls={isOpen ? listboxId : undefined}
          aria-activedescendant={isOpen && orderedResults[selectedIndex] ? optionId(selectedIndex) : undefined}
          className="w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-4 [&::-webkit-search-cancel-button]:hidden"
        />

        {(loading || liveSearching) && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 animate-spin flex-shrink-0" />}

        {queryText ? (
          <button aria-label="Clear search"
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setQueryText("");
              setSelectedIndex(0);
              inputRef.current?.focus();
            }}
            className="p-0.5 text-ink-3 hover:text-ink-2 rounded cursor-pointer transition-colors"
            title="Clear search"
          >
            <X aria-hidden="true" className="w-3.5 h-3.5" />
          </button>
        ) : (
          <span className="pointer-events-none hidden rounded border border-line-2 px-1.5 font-mono text-[10.5px] leading-4 text-ink-3 sm:inline-block">
            {isMac ? "⌘K" : "Ctrl+K"}
          </span>
        )}
      </div>

      {/* Autocomplete Dropdown directly beneath the search input */}
      {isOpen && (
        <div
          ref={dropdownRef}
          className="absolute left-0 top-full z-50 mt-1.5 flex max-h-[70vh] w-[min(calc(100vw-2rem),520px)] flex-col overflow-hidden rounded-xl border border-line-2 bg-surface-1 shadow-[0_16px_48px_var(--shade-50)] animate-in fade-in-0 zoom-in-95 duration-100"
        >
          {/* Scope + filters */}
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-ink-3">
              {scope === "subaccount" ? (
                <Building2 aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" />
              ) : (
                <Shield aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" />
              )}
              <span className="max-w-[200px] truncate font-medium text-ink-2">
                {scope === "subaccount" ? (accountName || "This sub-account") : (agencyName || "Agency workspace")}
              </span>
            </span>
            <span className="ml-auto text-[12px] tabular-nums text-ink-3" aria-live="polite">
              {busy && orderedResults.length === 0 ? "Searching…" : `${orderedResults.length} ${orderedResults.length === 1 ? "result" : "results"}`}
            </span>
          </div>

          <div className="no-scrollbar flex items-center gap-0.5 overflow-x-auto border-b border-line px-2 py-1.5">
            {filterCategories.map((cat) => (
              <button
                key={cat.key}
                type="button"
                aria-pressed={activeCategory === cat.key}
                onMouseDown={(e) => {
                  e.preventDefault();
                  setActiveCategory(cat.key);
                  setSelectedIndex(0);
                }}
                className={cn(
                  "h-6 whitespace-nowrap rounded-md px-2 text-[12px] font-medium transition-colors",
                  activeCategory === cat.key
                    ? "bg-surface-4 text-ink"
                    : "text-ink-3 hover:bg-surface-3 hover:text-ink"
                )}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {(loadError || contactPicker.failed) && (
            <div role="alert" className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[12px] text-amber-300">
              <span className="min-w-0 flex-1 truncate">{loadError || "Some results couldn't be loaded."}</span>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  cacheKeyRef.current = "";
                  contactPicker.reload();
                  loadData();
                }}
                className="flex-shrink-0 rounded px-1.5 font-medium text-ink-2 hover:bg-surface-3 hover:text-ink"
              >
                Retry
              </button>
            </div>
          )}

          {/* Results List */}
          <div id={listboxId} role="listbox" aria-label="Search results" className="max-h-[50vh] flex-1 overflow-y-auto p-1">
            {orderedResults.length === 0 ? (
              busy ? (
                <div className="flex items-center justify-center gap-2 px-4 py-8 text-[13px] text-ink-3">
                  <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                  {loading ? "Loading results…" : "Searching…"}
                </div>
              ) : (
                <div className="px-4 py-8 text-center">
                  <p className="text-[13px] font-medium text-ink-2">
                    {queryText.trim() ? `No matches for "${queryText.trim()}"` : "Type to search…"}
                  </p>
                  <p className="mt-0.5 text-[12px] text-ink-3">
                    {scope === "subaccount"
                      ? "Search contacts by name, email or phone, deals, team, calendars or settings."
                      : "Search sub-accounts, team, contacts, pipelines or settings."}
                  </p>
                </div>
              )
            ) : (
              (() => {
                let runningIndex = 0;
                return Object.entries(groupedResults).map(([groupTitle, items]) => (
                  <div key={groupTitle} className="pt-2 first:pt-1">
                    <div className="flex items-center justify-between px-2 pb-1">
                      <span className="eyebrow">{groupTitle}</span>
                      <span className="text-[11px] tabular-nums text-ink-4">{items.length}</span>
                    </div>

                    <div className="space-y-px">
                      {items.map((item) => {
                        const itemIdx = runningIndex++;
                        const isSelected = itemIdx === selectedIndex;
                        const IconComp = item.icon || Compass;

                        return (
                          <div
                            key={item.id}
                            id={optionId(itemIdx)}
                            role="option"
                            aria-selected={isSelected}
                            data-nav-selected={isSelected}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              handleSelect(item);
                            }}
                            onMouseEnter={() => setSelectedIndex(itemIdx)}
                            className={cn(
                              "flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors",
                              isSelected ? "bg-surface-3" : "hover:bg-surface-2"
                            )}
                          >
                            <IconComp aria-hidden="true" className={cn("h-4 w-4 flex-shrink-0", isSelected ? "text-ink-2" : "text-ink-4")} />

                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-[13px] font-medium text-ink">{item.title}</span>
                                {item.type && (
                                  <span className="flex-shrink-0 text-[11px] capitalize text-ink-4">{item.type}</span>
                                )}
                              </div>
                              {item.subtitle && (
                                <p className="truncate text-[12px] text-ink-3">{item.subtitle}</p>
                              )}
                            </div>

                            {isSelected && (
                              <CornerDownLeft aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-3" />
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
          <div className="flex items-center gap-3 border-t border-line px-3 py-1.5 text-[11.5px] text-ink-3">
            {[["↑↓", "Navigate"], ["↵", "Open"], ["Esc", "Close"]].map(([k, l]) => (
              <span key={l} className="flex items-center gap-1.5">
                <kbd className="rounded border border-line-2 px-1 font-mono text-[10.5px] leading-4 text-ink-2">{k}</kbd>
                {l}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
