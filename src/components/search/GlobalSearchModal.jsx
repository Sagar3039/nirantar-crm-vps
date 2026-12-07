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
import { listScopedAsSnap } from "@/lib/tenantScope";
import { docsSnap, listSubAccountDocs, listUserDocs } from "@/lib/tenancyApi";
import { scopedList } from "@/lib/accountDocs";
import { cn } from "@/lib/utils";
import { fetchDeals, formatMoney, isRestrictedUser } from "@/lib/pipelineOps";
import { SOURCE_MAX, dealSearchParts, mergeById } from "./searchUtils";
import { defaultCurrency } from "@/lib/localeDefaults";
import { useContactPicker } from "@/hooks/useContactPicker";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";

/** Rows -> a Firestore-snapshot-like { docs } (VPS reads keep the code below unchanged). */
const asDocsSnap = (rows) => ({ docs: rows.map(({ id, ...data }) => ({ id, data: () => data })) });


/* ── Static Navigation Catalogs ───────────────────────────────────── */

const SUB_ACCOUNT_PAGES = (accountId) => [
  {
    id: "nav-launchpad",
    path: `/account/${accountId}/launchpad`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Rocket,
    keywords: ["onboarding", "setup", "start", "checklist", "guide"]
  },
  {
    id: "nav-dashboard",
    path: `/account/${accountId}/dashboard`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: LayoutDashboard,
    keywords: ["dashboard", "home", "analytics", "overview", "metrics", "stats"]
  },
  {
    id: "nav-conversations",
    path: `/account/${accountId}/conversations`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: MessageSquare,
    keywords: ["chat", "sms", "messages", "whatsapp", "inbox", "email", "threads"]
  },
  {
    id: "nav-calendars",
    path: `/account/${accountId}/calendars`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Calendar,
    keywords: ["calendar", "schedule", "booking", "meetings", "appointments", "events"]
  },
  {
    id: "nav-contacts",
    path: `/account/${accountId}/contacts`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Users,
    keywords: ["contacts", "leads", "people", "clients", "smart lists", "import", "export"]
  },
  {
    id: "nav-opportunities",
    path: `/account/${accountId}/opportunities`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: GitBranch,
    keywords: ["deals", "opportunities", "pipelines", "sales", "kanban", "stages", "revenue"]
  },
  {
    id: "nav-payments",
    path: `/account/${accountId}/payments`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: ShoppingCart,
    keywords: ["payments", "invoices", "orders", "transactions", "stripe", "billing", "subscriptions"]
  },
  {
    id: "nav-ai-agents",
    path: `/account/${accountId}/ai-agents`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Bot,
    keywords: ["ai", "agents", "bot", "assistant", "automation", "prompts"]
  },
  {
    id: "nav-marketing",
    path: `/account/${accountId}/marketing`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Megaphone,
    keywords: ["marketing", "campaigns", "email", "newsletters", "social", "templates"]
  },
  {
    id: "nav-automation",
    path: `/account/${accountId}/automation`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Zap,
    keywords: ["automation", "workflows", "triggers", "actions", "zaps", "rules"]
  },
  {
    id: "nav-sites",
    path: `/account/${accountId}/sites`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Globe,
    keywords: ["sites", "funnels", "landing pages", "websites", "forms", "surveys", "domains"]
  },
  {
    id: "nav-memberships",
    path: `/account/${accountId}/memberships`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: CreditCard,
    keywords: ["memberships", "courses", "products", "learning", "portal"]
  },
  {
    id: "nav-media-storage",
    path: `/account/${accountId}/media-storage`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: HardDrive,
    keywords: ["media", "storage", "files", "images", "assets", "uploads", "documents"]
  },
  {
    id: "nav-reputation",
    path: `/account/${accountId}/reputation`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Star,
    keywords: ["reputation", "reviews", "google reviews", "ratings", "feedback"]
  },
  {
    id: "nav-reporting",
    path: `/account/${accountId}/reporting`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: BarChart3,
    keywords: ["reporting", "attribution", "analytics", "ads", "roi", "performance"]
  },
  {
    id: "nav-app-marketplace",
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
    path: `/account/${accountId}/settings-account?tab=business-profile`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Settings,
    keywords: ["settings", "business profile", "company", "address", "timezone", "logo"]
  },
  {
    id: "setting-billing",
    path: `/account/${accountId}/settings-account?tab=billing`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: CreditCard,
    keywords: ["settings", "billing", "plan", "invoices", "subscription", "credits"]
  },
  {
    id: "setting-my-staff",
    path: `/account/${accountId}/settings-account?tab=my-staff`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Users,
    keywords: ["settings", "my staff", "team", "users", "employees", "permissions"]
  },
  {
    id: "setting-pipelines",
    path: `/account/${accountId}/settings-account?tab=opportunities-pipelines`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: GitBranch,
    keywords: ["settings", "pipeline settings", "deal stages", "sales stages"]
  },
  {
    id: "setting-calendars",
    path: `/account/${accountId}/settings-account?tab=calendars`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Calendar,
    keywords: ["settings", "calendar settings", "working hours", "availability", "google sync"]
  },
  {
    id: "setting-email",
    path: `/account/${accountId}/settings-account?tab=email-services`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Mail,
    keywords: ["settings", "email services", "email provider", "aws", "ses", "amazon", "smtp", "sendgrid", "domain", "dns", "dkim", "sending", "from address", "sender name", "reply-to", "test email"]
  },
  {
    id: "setting-phone",
    path: `/account/${accountId}/settings-account?tab=phone`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Phone,
    keywords: ["settings", "phone system", "twilio", "numbers", "voip", "caller id", "voicemail"]
  },
  {
    id: "setting-whatsapp",
    path: `/account/${accountId}/settings-account?tab=whatsapp`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: MessageCircle,
    keywords: ["settings", "whatsapp", "meta", "cloud api", "business messaging"]
  },
  {
    id: "setting-custom-fields",
    path: `/account/${accountId}/settings-account?tab=custom-fields`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Hash,
    keywords: ["settings", "custom fields", "data fields", "attributes"]
  },
  {
    id: "setting-custom-values",
    path: `/account/${accountId}/settings-account?tab=custom-values`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Hash,
    keywords: ["settings", "custom values", "merge tags", "variables"]
  },
  {
    id: "setting-import-data",
    path: `/account/${accountId}/settings-account?tab=import-data`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Users,
    keywords: ["settings", "import data", "csv", "migrate", "bulk upload"]
  },
  {
    id: "setting-data",
    path: `/account/${accountId}/settings-account?tab=data`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Users,
    keywords: ["settings", "export", "download", "backup", "gdpr", "delete workspace", "delete account", "data"]
  },
  {
    id: "contacts-recycle-bin",
    path: `/account/${accountId}/contacts?tab=recycle-bin`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Users,
    keywords: ["recycle bin", "trash", "deleted contacts", "restore", "undo delete", "recover", "bin"]
  },
  {
    id: "setting-scoring",
    path: `/account/${accountId}/settings-account?tab=manage-scoring`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Star,
    keywords: ["settings", "lead scoring", "rules", "points", "engagement"]
  },
  {
    id: "setting-domains",
    path: `/account/${accountId}/settings-account?tab=domains`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Globe,
    keywords: ["settings", "domains", "dns", "redirects", "ssl", "custom domain"]
  },
  {
    id: "setting-integrations",
    path: `/account/${accountId}/settings-account?tab=integrations`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Link2,
    keywords: ["settings", "integrations", "stripe", "google", "facebook", "zapier"]
  },
  {
    id: "setting-tags",
    path: `/account/${accountId}/settings-account?tab=tags`,
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Tag,
    keywords: ["settings", "tags", "labels", "segmentation", "filters"]
  },
  {
    id: "setting-audit-logs",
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
    path: "/dashboard",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: LayoutDashboard,
    keywords: ["agency dashboard", "revenue", "mrr", "home", "analytics", "stats"]
  },
  {
    id: "agency-subaccounts",
    path: "/sub-accounts",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Building2,
    keywords: ["sub-accounts", "accounts", "clients", "locations", "workspaces", "switch"]
  },
  {
    id: "agency-team",
    path: "/settings?tab=team",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Users,
    keywords: ["team", "users", "staff", "employees", "permissions", "roles", "invite"]
  },
  {
    id: "agency-pipelines",
    path: "/pipelines",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: GitBranch,
    keywords: ["pipelines", "agency deals", "sales", "stages"]
  },
  {
    id: "agency-contacts",
    path: "/contacts",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Users,
    keywords: ["contacts", "agency contacts", "clients", "partners"]
  },
  {
    id: "agency-snapshots",
    path: "/snapshots",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Camera,
    keywords: ["snapshots", "templates", "blueprints", "bundles", "deploy"]
  },
  {
    id: "agency-reselling",
    path: "/reselling",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: GitBranch,
    keywords: ["reselling", "saas", "rebilling", "plans", "stripe", "markup"]
  },
  {
    id: "agency-addons",
    path: "/add-ons",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: PuzzleIcon,
    keywords: ["add-ons", "credits", "tokens", "extensions"]
  },
  {
    id: "agency-affiliate",
    path: "/affiliate",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: Handshake,
    keywords: ["affiliate", "referrals", "commission", "payouts"]
  },
  {
    id: "agency-templates",
    path: "/templates",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "page",
    icon: BookOpen,
    keywords: ["templates", "funnels", "designs", "library"]
  },
  {
    id: "agency-settings",
    path: "/settings",
    category: "Pages & Settings",
    categoryKey: "navigation",
    type: "setting",
    icon: Settings,
    keywords: ["agency settings", "white label", "branding", "domain", "company info"]
  }
];

export default function GlobalSearchModal({
  isOpen,
  onClose,
  scope = "subaccount", // "subaccount" | "agency"
  accountId = null,
  accountName = "",
  agencyId = null,
  agencyName = "",
  user = null
}) {
  const { t } = useTranslation("search");
  const navigate = useNavigate();
  const inputRef = useRef(null);
  const resultsContainerRef = useRef(null);

  const [queryText, setQueryText] = useState("");
  const [activeCategory, setActiveCategory] = useState("all");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);

  // Contacts: the whole list while there are few (filtered here), else a Firestore search of what is typed.
  const isSubAccount = scope === "subaccount";
  const contactPicker = useContactPicker(isSubAccount ? accountId : null, {
    query: queryText, enabled: isOpen, everywhere: scope === "agency", minChars: 2, max: 25,
  });
  const contactItems = useMemo(() => {
    const docs = contactPicker.complete ? contactPicker.contacts : mergeById(contactPicker.options, contactPicker.contacts);
    return docs.map((data) => {
      const fullName = `${data.first_name || ""} ${data.last_name || ""}`.trim() || data.name || data.company || t("items.unnamed_contact");
      return {
        id: `${isSubAccount ? "c" : "ac"}_${data.id}`,
        docId: data.id,
        title: fullName,
        subtitle: [data.email, data.phone, data.company].filter(Boolean).join(" • ") || t("modal.no_contact_info"),
        path: isSubAccount ? `/account/${accountId}/contacts/${data.id}` : data.sub_account_id ? `/account/${data.sub_account_id}/contacts/${data.id}` : "/contacts",
        category: "Contacts",
        categoryKey: "contacts",
        type: "contact",
        icon: Users,
        keywords: [fullName, data.email, data.phone, data.company, ...(Array.isArray(data.tags) ? data.tags : [])].filter(Boolean)
      };
    });
  }, [contactPicker.complete, contactPicker.contacts, contactPicker.options, isSubAccount, accountId, t]);

  // Dynamic Data Store
  const [subAccountOpportunities, setSubAccountOpportunities] = useState([]);
  const [subAccountAppointments, setSubAccountAppointments] = useState([]);

  const [agencySubAccounts, setAgencySubAccounts] = useState([]);
  const [agencyTeam, setAgencyTeam] = useState([]);

  const [agencyPipelines, setAgencyPipelines] = useState([]);

  // Cache tracker
  const cacheKeyRef = useRef("");

  /* ── Load Scope Data when modal opens ────────────────────────── */

  const loadData = useCallback(async () => {
    const currentKey = scope === "subaccount" ? `sub_${accountId}` : `agency_${agencyId || user?.agency_id || "all"}`;
    if (cacheKeyRef.current === currentKey) {
      return; // already loaded for this scope
    }

    setLoading(true);
    try {
      if (scope === "subaccount" && accountId) {
        // Deals, Appointments
        const restricted = isRestrictedUser(user, accountId);
        const [dealsSnap, apptsSnap, pipelinesSnap] = await Promise.all([
          // Staff limited to "only assigned data" may only read deals they own or follow (firestore.rules).
          fetchDeals({ accountId, uid: user?.uid, restricted, max: SOURCE_MAX })
            .then((rows) => ({ docs: rows.map(({ id, ...data }) => ({ id, data: () => data })) }))
            .catch(() => ({ docs: [] })),
          accountAppointments(accountId, null, { limit: SOURCE_MAX }).then(asSnap).catch(() => ({ docs: [] })),
          scopedList("Pipeline", accountId).then(asDocsSnap).catch(() => ({ docs: [] }))
        ]);
        // Deals store pipeline_id only: names for the result subtitles.
        const pipelineNames = Object.fromEntries((pipelinesSnap.docs || []).map((p) => [p.id, p.data().name || ""]));

        const deals = [];
        (dealsSnap.docs || []).forEach((d) => {
          const data = d.data();
          const name = data.name || data.title || t("items.unnamed_deal");
          const parts = dealSearchParts(data, pipelineNames);
          const val = parts.value ? formatMoney(parts.value, data.currency || defaultCurrency()) : "";
          const stage = parts.stage;
          deals.push({
            id: `deal_${d.id}`,
            docId: d.id,
            title: name,
            subtitle: [val, stage, parts.pipeline, data.contact_name].filter(Boolean).join(" • ") || t("items.deal"),
            path: `/account/${accountId}/opportunities`,
            category: "Opportunities",
            categoryKey: "opportunities",
            type: "opportunity",
            icon: GitBranch,
            keywords: [name, val, stage, parts.pipeline, data.contact_name].filter(Boolean)
          });
        });

        const appts = (apptsSnap.docs || []).map((d) => {
          const data = d.data();
          const title = data.title || data.contact_name ? t("items.meeting_with", { name: data.contact_name || data.title }) : t("items.scheduled_appointment");
          const time = data.start_time ? formatDateTime(data.start_time, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : "";
          return {
            id: `appt_${d.id}`,
            docId: d.id,
            title: title,
            subtitle: [time, data.contact_name, data.location].filter(Boolean).join(" • ") || t("items.calendar_event"),
            path: `/account/${accountId}/calendars`,
            category: "Calendars",
            categoryKey: "calendars",
            type: "calendar",
            icon: Calendar,
            keywords: [title, time, data.contact_name, data.location].filter(Boolean)
          };
        });

        setSubAccountOpportunities(deals);
        setSubAccountAppointments(appts);
        cacheKeyRef.current = currentKey;
      } else if (scope === "agency") {
        // Query Sub-Accounts, Team, Agency Contacts, Pipelines
        const targetAgencyId = agencyId || user?.agency_id;
        // Sub-accounts and team members from the tenancy API (same read rules as before): the agency's, or every one
        // for a platform admin.
        const agencyFilter = targetAgencyId && !user?.isPlatformAdmin ? { agencyId: targetAgencyId } : {};

        const [subAccSnap, teamSnap, pipelinesSnap] = await Promise.all([
          listSubAccountDocs(agencyFilter).then((l) => docsSnap(l.slice(0, SOURCE_MAX))).catch(() => ({ docs: [] })),
          listUserDocs(agencyFilter).then((l) => docsSnap(l.slice(0, SOURCE_MAX))).catch(() => ({ docs: [] })),
          listScopedAsSnap("Pipeline")
        ]);

        const subAccounts = (subAccSnap.docs || []).map((d) => {
          const data = d.data();
          const name = data.name || t("items.unnamed_subaccount");
          const loc = [data.city, data.state].filter(Boolean).join(", ");
          return {
            id: `sub_${d.id}`,
            docId: d.id,
            title: name,
            subtitle: [loc, data.industry, data.email, data.phone].filter(Boolean).join(" • ") || t("items.subaccount_workspace"),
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
          const name = data.displayName || data.display_name || data.full_name || data.name || data.email?.split('@')[0] || t("items.team_member");
          const role = data.role ? data.role.replace(/_/g, " ").toUpperCase() : t("items.staff_role");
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

        const pipelines = (pipelinesSnap.docs || []).map((d) => {
          const data = d.data();
          const name = data.name || t("items.sales_pipeline");
          const stageCount = Array.isArray(data.stages) ? t("items.stage_count", { count: data.stages.length }) : "";
          return {
            id: `pipe_${d.id}`,
            docId: d.id,
            title: name,
            subtitle: [stageCount, t("items.pipeline_board")].filter(Boolean).join(" • "),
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
        cacheKeyRef.current = currentKey;
      }
    } catch (err) {
      console.warn("GlobalSearch error loading data:", err);
    } finally {
      setLoading(false);
    }
  }, [scope, accountId, agencyId, user, t]);

  useEffect(() => {
    if (isOpen) {
      setQueryText("");
      setActiveCategory("all");
      setSelectedIndex(0);
      loadData();
      // Auto-focus input after modal renders
      setTimeout(() => {
        inputRef.current?.focus();
      }, 50);
    }
  }, [isOpen, loadData]);

  /* ── Build All Available Items for Current Scope ─────────────── */

  // Page titles and subtitles in the person's language (the English keywords still match).
  const localizePage = (p) => {
    const k = p.id.replace(/-/g, "_");
    return { ...p, title: t(`pages.${k}.title`), subtitle: t(`pages.${k}.subtitle`) };
  };

  const allItems = useMemo(() => {
    if (scope === "subaccount") {
      const pages = SUB_ACCOUNT_PAGES(accountId || "default").map(localizePage);
      return [
        ...contactItems,
        ...subAccountOpportunities,
        ...subAccountAppointments,
        ...pages
      ];
    } else {
      return [
        ...agencySubAccounts,
        ...agencyTeam,
        ...contactItems,
        ...agencyPipelines,
        ...AGENCY_PAGES.map(localizePage)
      ];
    }
  }, [
    t,
    scope,
    accountId,
    contactItems,
    subAccountOpportunities,
    subAccountAppointments,
    agencySubAccounts,
    agencyTeam,
    agencyPipelines
  ]);

  /* ── Filter Categories Config ────────────────────────────────── */

  const filterCategories = useMemo(() => {
    if (scope === "subaccount") {
      return [
        { key: "all", label: t("modal.filters.all") },
        { key: "contacts", label: t("filters.contacts") },
        { key: "opportunities", label: t("filters.deals") },
        { key: "calendars", label: t("filters.calendars") },
        { key: "navigation", label: t("filters.navigation") }
      ];
    } else {
      return [
        { key: "all", label: t("modal.filters.all") },
        { key: "subaccounts", label: t("filters.subaccounts") },
        { key: "team", label: t("filters.team") },
        { key: "contacts", label: t("filters.contacts") },
        { key: "pipelines", label: t("filters.pipelines") },
        { key: "navigation", label: t("filters.navigation") }
      ];
    }
  }, [scope, t]);

  /* ── Filtered & Ranked Results ───────────────────────────────── */

  const filteredResults = useMemo(() => {
    const q = queryText.trim().toLowerCase();

    let items = allItems;

    // Filter by active category tab if selected
    if (activeCategory !== "all") {
      items = items.filter((item) => item.categoryKey === activeCategory);
    }

    if (!q) {
      // When query is empty: suggest top pages & high-priority modules
      if (scope === "subaccount") {
        return items.filter(i => i.type === "page").slice(0, 10);
      } else {
        return items.filter(i => i.type === "page" || i.type === "subaccount").slice(0, 10);
      }
    }

    const queryTerms = q.split(/\s+/).filter(Boolean);

    const scored = items.map((item) => {
      let score = 0;
      const titleLower = (item.title || "").toLowerCase();
      const subtitleLower = (item.subtitle || "").toLowerCase();
      const keywordsString = (item.keywords || []).join(" ").toLowerCase();

      // Check if all query terms match somewhere
      const matchesAllTerms = queryTerms.every(term =>
        titleLower.includes(term) ||
        subtitleLower.includes(term) ||
        keywordsString.includes(term)
      );

      if (!matchesAllTerms) return null;

      // Scoring boosts
      if (titleLower === q) score += 100;
      else if (titleLower.startsWith(q)) score += 60;
      else if (titleLower.includes(q)) score += 30;

      if (subtitleLower.includes(q)) score += 15;
      if (keywordsString.includes(q)) score += 10;

      // Entity type preference
      if (item.type === "subaccount") score += 10;
      if (item.type === "contact") score += 8;
      if (item.type === "opportunity") score += 7;

      return { item, score };
    }).filter(Boolean);

    scored.sort((a, b) => b.score - a.score);
    return scored.map((s) => s.item).slice(0, 30);
  }, [allItems, queryText, activeCategory, scope]);

  /* ── Group Results by Category ────────────────────────────────── */

  const groupedResults = useMemo(() => {
    const groups = {};
    filteredResults.forEach((item) => {
      const cat = item.categoryKey || "general";
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(item);
    });
    return groups;
  }, [filteredResults]);

  // Keep selected index within bounds
  useEffect(() => {
    if (selectedIndex >= filteredResults.length) {
      setSelectedIndex(Math.max(0, filteredResults.length - 1));
    }
  }, [filteredResults, selectedIndex]);

  /* ── Navigation Execution ─────────────────────────────────────── */

  const handleSelect = (item) => {
    if (!item) return;
    onClose();
    if (item.path) {
      navigate(item.path);
    }
  };

  /* ── Keyboard Navigation ──────────────────────────────────────── */

  const handleKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev < filteredResults.length - 1 ? prev + 1 : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : Math.max(0, filteredResults.length - 1)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (filteredResults[selectedIndex]) {
        handleSelect(filteredResults[selectedIndex]);
      }
    }
  };

  // Scroll active item into view
  useEffect(() => {
    if (resultsContainerRef.current) {
      const activeEl = resultsContainerRef.current.querySelector('[data-selected="true"]');
      if (activeEl) {
        activeEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    }
  }, [selectedIndex]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-4 pt-[10vh] animate-in fade-in-0 duration-150 sm:px-6"
      onClick={onClose}
      onKeyDown={handleKeyDown}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("common:actions.search")}
        className="relative flex max-h-[75vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-line-2 bg-surface-1 shadow-[0_16px_48px_var(--shade-50)] animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input */}
        <div className="flex items-center gap-3 border-b border-line px-4 py-3">
          <Search aria-hidden="true" className="h-4 w-4 flex-shrink-0 text-ink-4" />
          <input
            ref={inputRef}
            type="text"
            aria-label={t("common:actions.search")}
            value={queryText}
            onChange={(e) => {
              setQueryText(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder={
              scope === "subaccount"
                ? t("modal.placeholder_subaccount")
                : t("modal.placeholder_agency")
            }
            className="w-full bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-4"
          />
          {(loading || contactPicker.loading || contactPicker.searching) && <Loader2 aria-label={t("common:status.loading")} className="h-3.5 w-3.5 flex-shrink-0 animate-spin text-ink-3" />}
          {queryText && (
            <button
              aria-label={t("modal.clear_input")}
              type="button"
              onClick={() => {
                setQueryText("");
                setSelectedIndex(0);
                inputRef.current?.focus();
              }}
              className="grid h-6 w-6 place-items-center rounded text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink-2"
              title={t("modal.clear_input")}
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            aria-label={t("modal.close_esc")}
            type="button"
            onClick={onClose}
            className="grid h-6 w-6 place-items-center rounded text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink-2"
            title={t("modal.close_esc")}
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        {/* Scope + category filters */}
        <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
          <span className="flex min-w-0 flex-shrink-0 items-center gap-1.5 pr-2 text-[12px] text-ink-3">
            {scope === "subaccount" ? (
              <Building2 aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
            ) : (
              <Shield aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
            )}
            <span className="max-w-[180px] truncate font-medium text-ink-2">
              {scope === "subaccount" ? (accountName || t("scope.this_subaccount")) : (agencyName || t("scope.agency_workspace"))}
            </span>
          </span>
          <span aria-hidden="true" className="h-4 w-px flex-shrink-0 bg-line" />
          <div className="no-scrollbar flex items-center gap-0.5 overflow-x-auto">
            {filterCategories.map((cat) => (
              <button
                key={cat.key}
                type="button"
                aria-pressed={activeCategory === cat.key}
                onClick={() => {
                  setActiveCategory(cat.key);
                  setSelectedIndex(0);
                  inputRef.current?.focus();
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
        </div>

        {/* Results */}
        <div ref={resultsContainerRef} className="max-h-[50vh] flex-1 overflow-y-auto p-1.5">
          {filteredResults.length === 0 ? (
            <div className="px-4 py-12 text-center">
              <p className="text-[13.5px] font-medium text-ink-2">
                {queryText ? t("modal.no_results", { query: queryText }) : t("modal.nothing_yet")}
              </p>
              <p className="mx-auto mt-1 max-w-sm text-[12.5px] text-ink-3">
                {scope === "subaccount"
                  ? t("modal.hint_subaccount")
                  : t("modal.hint_agency")}
              </p>
            </div>
          ) : (
            (() => {
              let runningIndex = 0;
              return Object.entries(groupedResults).map(([groupTitle, items]) => (
                <div key={groupTitle} className="pt-2 first:pt-1">
                  <div className="flex items-center justify-between px-2.5 pb-1">
                    <span className="eyebrow">{t(`categories.${groupTitle}`)}</span>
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
                          role="option"
                          aria-selected={isSelected}
                          data-selected={isSelected}
                          onClick={() => handleSelect(item)}
                          onMouseEnter={() => setSelectedIndex(itemIdx)}
                          className={cn(
                            "flex cursor-pointer items-center gap-3 rounded-md px-2.5 py-2 text-left transition-colors",
                            isSelected ? "bg-surface-3" : "hover:bg-surface-2"
                          )}
                        >
                          <IconComp aria-hidden="true" className={cn("h-4 w-4 flex-shrink-0", isSelected ? "text-ink-2" : "text-ink-4")} />

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-[13.5px] font-medium text-ink">{item.title}</span>
                              {item.type && (
                                <span className="flex-shrink-0 text-[11px] capitalize text-ink-4">{t(`types.${item.type}`)}</span>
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

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-line px-4 py-2 text-[11.5px] text-ink-3">
          <div className="flex items-center gap-3">
            {[["↑↓", t("footer.navigate")], ["↵", t("footer.open")], ["Esc", t("footer.close")]].map(([k, l]) => (
              <span key={l} className="flex items-center gap-1.5">
                <kbd className="rounded border border-line-2 px-1 font-mono text-[10.5px] leading-4 text-ink-2">{k}</kbd>
                {l}
              </span>
            ))}
          </div>
          <span className="tabular-nums">
            {t("results_count", { count: filteredResults.length })}
          </span>
        </div>
      </div>
    </div>
  );
}
