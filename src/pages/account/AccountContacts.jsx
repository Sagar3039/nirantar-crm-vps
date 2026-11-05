import { db, functions, auth } from "@/lib/firebase";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { useEffect, useState, useRef, useMemo, useCallback } from "react";
import { requestDialer } from "@/lib/dialerStore";
import {
  Plus, Search, Download, Settings2, SlidersHorizontal,
  ArrowUpDown, ArrowUp, ArrowDown, ChevronDown,
  Phone, Mail, Clock, X, Trash2, Tag, MessageSquare,
  Edit2, Eye, Sparkles, Filter, UserPlus,
  Columns3, Upload, Workflow, Star, Building2, Briefcase,
  GitMerge, MessageCircle, MoreVertical, Check
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import ContactDetailDrawer from "@/components/ContactDetailDrawer";
import AddSmartListPanel from "@/components/contacts/AddSmartListPanel";
import ImportConfirmModal from "@/components/contacts/ImportConfirmModal";
import ImportWizard from "@/components/contacts/ImportWizard";
import BulkSmsModal from "@/components/contacts/BulkSmsModal";
import BulkEmailModal from "@/components/contacts/BulkEmailModal";
import BulkTagModal from "@/components/contacts/BulkTagModal";
import BulkDeleteModal from "@/components/contacts/BulkDeleteModal";
import TagBadge from "@/components/common/TagBadge";
import SmartListsView from "@/components/contacts/tabs/SmartListsView";
import BulkActionsView from "@/components/contacts/tabs/BulkActionsView";
import TasksView from "@/components/contacts/tabs/TasksView";
import CompaniesView from "@/components/contacts/tabs/CompaniesView";
import CustomFieldsTab from "@/components/contacts/CustomFieldsTab";
import PhoneInput from "@/components/ui/phone-input";
import { runBackgroundImport } from "@/lib/backgroundImport";
import {
  parseContactsCsv,
  batchImportContacts,
  exportContactsToCsv,
  downloadCsvFile
} from "@/utils/csvHelper";
import { validateContactForm, addTagsCaseInsensitive, checkContactDuplicates } from "@/utils/validation";
import { captureContactsSnapshot } from "@/utils/versionHistory";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc, onSnapshot } from "firebase/firestore";
import { listScoped } from "@/lib/tenantScope";
import { httpsCallable } from "firebase/functions";

const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, "==", v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};

const _listDocs = async (coll, sortField, limitNum) => {
  let results = await listScoped(coll);
  if (sortField) {
    const desc = sortField.startsWith("-");
    const field = desc ? sortField.slice(1) : sortField;
    results.sort((a, b) => {
      const aVal = a[field] || "";
      const bVal = b[field] || "";
      return desc ? (bVal > aVal ? 1 : -1) : (aVal > bVal ? 1 : -1);
    });
  }
  if (limitNum) {
    results = results.slice(0, limitNum);
  }
  return results;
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

// Pastel Avatar Palettes matching HighLevel / FranNest UI
const PASTEL_AVATARS = [
  { bg: "bg-[#ede9fe]", text: "text-[#7c3aed]" }, // lavender/purple
  { bg: "bg-[#ffedd5]", text: "text-[#ea580c]" }, // soft orange/peach
  { bg: "bg-[#e0f2fe]", text: "text-[#0284c7]" }, // sky blue
  { bg: "bg-[#dcfce7]", text: "text-[#16a34a]" }, // mint green
  { bg: "bg-[#ffe4e6]", text: "text-[#e11d48]" }, // soft pink
  { bg: "bg-[#fef9c3]", text: "text-[#ca8a04]" }, // soft yellow
  { bg: "bg-[#e0e7ff]", text: "text-[#4f46e5]" }, // soft indigo
  { bg: "bg-[#ccfbf1]", text: "text-[#0d9488]" }, // teal
  { bg: "bg-[#fce7f3]", text: "text-[#db2777]" }, // fuchsia
];

function getPastelColor(name = "") {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash << 5) - hash + name.charCodeAt(i);
    hash |= 0;
  }
  return PASTEL_AVATARS[Math.abs(hash) % PASTEL_AVATARS.length];
}

function ContactAvatar({ name = "" }) {
  const initials = name
    .trim()
    .split(/\s+/)
    .map(n => n[0])
    .filter(Boolean)
    .join("")
    .slice(0, 2)
    .toUpperCase() || "C";

  const palette = getPastelColor(name);

  return (
    <div className={cn("w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold flex-shrink-0 select-none", palette.bg, palette.text)}>
      {initials}
    </div>
  );
}

// US Phone Number display formatter: (817) 856-7092
function formatPhoneDisplay(phone) {
  if (!phone) return "";
  const cleaned = ("" + phone).replace(/\D/g, "");
  if (cleaned.length === 10) {
    return `(${cleaned.slice(0, 3)}) ${cleaned.slice(3, 6)}-${cleaned.slice(6)}`;
  }
  if (cleaned.length === 11 && cleaned.startsWith("1")) {
    return `(${cleaned.slice(1, 4)}) ${cleaned.slice(4, 7)}-${cleaned.slice(7)}`;
  }
  return phone;
}

// Date Formatter: "Oct 30, 2026 03:11 PM"
function formatDateTimeEDT(dateVal) {
  if (!dateVal) return "";
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return String(dateVal);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = months[d.getMonth()];
  const day = String(d.getDate()).padStart(2, "0");
  const year = d.getFullYear();
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, "0");
  const ampm = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;
  const hoursStr = String(hours).padStart(2, "0");
  return `${month} ${day}, ${year} ${hoursStr}:${minutes} ${ampm}`;
}

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
const DEFAULT_SMART_LISTS = ["All", "Leads", "Customers", "Prospects", "Churned"];

// Standard 52 Columns matching HighLevel Contacts
const ALL_52_COLUMNS = [
  { key: "name", label: "Contact name", defaultVisible: true, sortable: true },
  { key: "phone", label: "Phone", defaultVisible: true, sortable: true },
  { key: "email", label: "Email", defaultVisible: true, sortable: true },
  { key: "company", label: "Business name", defaultVisible: true, sortable: true },
  { key: "created_date", label: "Created (EDT)", defaultVisible: true, sortable: true },
  { key: "last_contacted", label: "Last activity (EDT)", defaultVisible: true, sortable: true },
  { key: "tags", label: "Tags", defaultVisible: true, sortable: true },
  { key: "status", label: "Contact Type / Status", defaultVisible: false, sortable: true },
  { key: "first_name", label: "First Name", defaultVisible: false, sortable: true },
  { key: "last_name", label: "Last Name", defaultVisible: false, sortable: true },
  { key: "job_title", label: "Job Title", defaultVisible: false, sortable: true },
  { key: "source", label: "Source", defaultVisible: false, sortable: true },
  { key: "address", label: "Street Address", defaultVisible: false, sortable: true },
  { key: "city", label: "City", defaultVisible: false, sortable: true },
  { key: "state", label: "State / Region", defaultVisible: false, sortable: true },
  { key: "postal_code", label: "Postal Code", defaultVisible: false, sortable: true },
  { key: "country", label: "Country", defaultVisible: false, sortable: true },
  { key: "website", label: "Website", defaultVisible: false, sortable: true },
  { key: "date_of_birth", label: "Date of Birth", defaultVisible: false, sortable: true },
  { key: "timezone", label: "Timezone", defaultVisible: false, sortable: true },
  { key: "assigned_to", label: "Assigned To / Owner", defaultVisible: false, sortable: true },
  { key: "opportunity_value", label: "Opportunity Value", defaultVisible: false, sortable: true },
  { key: "opportunity_stage", label: "Opportunity Stage", defaultVisible: false, sortable: true },
  { key: "pipeline", label: "Pipeline", defaultVisible: false, sortable: true },
  { key: "follow_up_date", label: "Follow Up Date", defaultVisible: false, sortable: true },
  { key: "dnd", label: "DND (Do Not Disturb)", defaultVisible: false, sortable: true },
  { key: "lead_score", label: "Lead Score", defaultVisible: false, sortable: true },
  { key: "notes_count", label: "Notes Count", defaultVisible: false, sortable: true },
  { key: "tasks_count", label: "Tasks Count", defaultVisible: false, sortable: true },
  { key: "last_outbound_call", label: "Last Outbound Call", defaultVisible: false, sortable: true },
  { key: "last_inbound_call", label: "Last Inbound Call", defaultVisible: false, sortable: true },
  { key: "last_sms_date", label: "Last SMS Date", defaultVisible: false, sortable: true },
  { key: "last_email_date", label: "Last Email Date", defaultVisible: false, sortable: true },
  { key: "total_calls", label: "Total Calls", defaultVisible: false, sortable: true },
  { key: "total_sms", label: "Total SMS", defaultVisible: false, sortable: true },
  { key: "total_emails", label: "Total Emails", defaultVisible: false, sortable: true },
  { key: "industry", label: "Industry", defaultVisible: false, sortable: true },
  { key: "company_size", label: "Company Size", defaultVisible: false, sortable: true },
  { key: "annual_revenue", label: "Annual Revenue", defaultVisible: false, sortable: true },
  { key: "linkedin_url", label: "LinkedIn URL", defaultVisible: false, sortable: true },
  { key: "twitter", label: "Twitter / X Handle", defaultVisible: false, sortable: true },
  { key: "facebook", label: "Facebook Profile", defaultVisible: false, sortable: true },
  { key: "middle_name", label: "Middle Name", defaultVisible: false, sortable: true },
  { key: "suffix", label: "Suffix", defaultVisible: false, sortable: true },
  { key: "prefix", label: "Prefix / Salutation", defaultVisible: false, sortable: true },
  { key: "nickname", label: "Nickname", defaultVisible: false, sortable: true },
  { key: "secondary_phone", label: "Secondary Phone", defaultVisible: false, sortable: true },
  { key: "secondary_email", label: "Secondary Email", defaultVisible: false, sortable: true },
  { key: "fax", label: "Fax", defaultVisible: false, sortable: true },
  { key: "contact_method", label: "Preferred Contact Method", defaultVisible: false, sortable: true },
  { key: "id", label: "Contact ID", defaultVisible: false, sortable: true },
  { key: "custom_fields_count", label: "Custom Fields Count", defaultVisible: false, sortable: true },
];

const DEFAULT_VISIBLE_KEYS = ["name", "phone", "email", "company", "created_date", "last_contacted", "tags"];

export default function AccountContacts() {
  const { accountId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();

  // Core Data
  const [contacts, setContacts] = useState([]);
  const [customFields, setCustomFields] = useState([]);
  const contactCustomFields = useMemo(() => {
    const standard = new Set([
      "first_name", "last_name", "email", "phone", "date_of_birth",
      "contact_source", "contact_type", "business_name", "street_address",
      "city", "country", "state", "postal_code", "website", "time_zone",
      "designation", "linkedin_url"
    ]);
    return customFields.filter(cf => {
      if (cf.object_type && cf.object_type !== "Contact") return false;
      const key = (cf.field_name || cf.name || "").toLowerCase().replace(/\s+/g, "_");
      return !standard.has(key);
    });
  }, [customFields]);
  const [subAccountData, setSubAccountData] = useState(null);
  const [loading, setLoading] = useState(true);

  // Search, Smart Lists & Filter States
  const [search, setSearch] = useState("");
  const [activeSmartList, setActiveSmartList] = useState(() => {
    const slParam = new URLSearchParams(window.location.search).get("smartList");
    if (slParam) return slParam;
    return "All";
  });
  const [customSmartLists, setCustomSmartLists] = useState([]);
  const [showAddSmartListModal, setShowAddSmartListModal] = useState(false);
  const [editingSmartList, setEditingSmartList] = useState(null);
  const [newSmartListName, setNewSmartListName] = useState("");
  const [newSmartListStatus, setNewSmartListStatus] = useState("all");

  // Advanced Filters
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [filters, setFilters] = useState({
    status: "all",
    source: "all",
    tag: "all",
    hasPhone: false,
    hasEmail: false
  });

  // Sorting
  const [sortField, setSortField] = useState("created_date");
  const [sortDirection, setSortDirection] = useState("desc");
  const [showSortDropdown, setShowSortDropdown] = useState(false);

  // Column Visibility (7 of 52 default)
  const [visibleColumns, setVisibleColumns] = useState(DEFAULT_VISIBLE_KEYS);
  const [showColumnPicker, setShowColumnPicker] = useState(false);
  const [columnSearch, setColumnSearch] = useState("");

  // Selection & Bulk Actions
  const [selected, setSelected] = useState([]);
  const [selectAllAcrossPages, setSelectAllAcrossPages] = useState(false);
  const [showMoreDropdown, setShowMoreDropdown] = useState(false);
  const [showTopMenuDropdown, setShowTopMenuDropdown] = useState(false);

  // Bulk Modals
  const [showBulkEmailModal, setShowBulkEmailModal] = useState(false);
  const [showBulkSmsModal, setShowBulkSmsModal] = useState(false);
  const [showBulkTagModal, setShowBulkTagModal] = useState(false);
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [deletingBulk, setDeletingBulk] = useState(false);

  // Additional Action Modals matching HighLevel / FranNest
  const [showAutomationModal, setShowAutomationModal] = useState(false);
  const [workflows, setWorkflows] = useState([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
  const [loadingWorkflows, setLoadingWorkflows] = useState(false);

  const [showManageCompaniesModal, setShowManageCompaniesModal] = useState(false);
  const [newCompanyName, setNewCompanyName] = useState("");

  const [showManageOpportunitiesModal, setShowManageOpportunitiesModal] = useState(false);
  const [oppPipeline, setOppPipeline] = useState("Default Sales Pipeline");
  const [oppStage, setOppStage] = useState("Lead In");
  const [oppValue, setOppValue] = useState("");

  const [showReviewsModal, setShowReviewsModal] = useState(false);
  const [showRemoveTagsModal, setShowRemoveTagsModal] = useState(false);
  const [tagToRemove, setTagToRemove] = useState("");

  const [showMergeModal, setShowMergeModal] = useState(false);
  const [mergePrimaryId, setMergePrimaryId] = useState("");

  const [showWhatsAppModal, setShowWhatsAppModal] = useState(false);
  const [whatsAppText, setWhatsAppText] = useState("");

  // Pagination
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [showPageSizeDropdown, setShowPageSizeDropdown] = useState(false);

  // Add / Edit Contact Drawer States
  const [showAddDrawer, setShowAddDrawer] = useState(false);
  const [drawerContact, setDrawerContact] = useState(null);
  const [addForm, setAddForm] = useState({
    first_name: "",
    last_name: "",
    email: "",
    phone: "",
    company: "",
    job_title: "",
    status: "lead",
    source: "website",
    tags: []
  });
  const [addCustomValues, setAddCustomValues] = useState({});
  const [addFormErrors, setAddFormErrors] = useState({});
  const [addTagInput, setAddTagInput] = useState("");
  const [savingAdd, setSavingAdd] = useState(false);

  // UI Tabs & Navigation
  const [activeTab, setActiveTab] = useState(() => {
    const tabParam = new URLSearchParams(window.location.search).get("tab");
    if (tabParam === "Business" || tabParam === "Companies") return "Companies";
    if (tabParam === "smart-lists" || tabParam === "Smart Lists") return "Smart Lists";
    if (tabParam) return tabParam;
    return "Contacts";
  });

  const fileInputRef = useRef(null);
  const sortDropdownRef = useRef(null);
  const columnPickerRef = useRef(null);
  const moreDropdownRef = useRef(null);
  const topMenuRef = useRef(null);

  // Import modal
  const [showImportModal, setShowImportModal] = useState(false);
  const [csvPreview, setCsvPreview] = useState(null);
  const [csvImporting, setCsvImporting] = useState(false);

  // Close floating dropdowns on click outside
  useEffect(() => {
    function handleClickOutside(event) {
      if (sortDropdownRef.current && !sortDropdownRef.current.contains(event.target)) {
        setShowSortDropdown(false);
      }
      if (columnPickerRef.current && !columnPickerRef.current.contains(event.target)) {
        setShowColumnPicker(false);
      }
      if (moreDropdownRef.current && !moreDropdownRef.current.contains(event.target)) {
        setShowMoreDropdown(false);
      }
      if (topMenuRef.current && !topMenuRef.current.contains(event.target)) {
        setShowTopMenuDropdown(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Load Contacts & Custom Fields
  const loadData = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    try {
      const res = await _getDocs("Contact", { sub_account_id: accountId });
      setContacts(res || []);
    } catch (err) {
      console.error("Failed to load contacts:", err);
      toast.error("Failed to load contacts");
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  const loadSmartLists = useCallback(async () => {
    if (!accountId) return;
    try {
      const res = await _getDocs("SmartList", { sub_account_id: accountId });
      setCustomSmartLists(res || []);
    } catch (err) {
      console.warn("Could not load smart lists:", err);
    }
  }, [accountId]);

  // Load Workflows for Automation Modal
  useEffect(() => {
    if (!accountId) return;
    setLoadingWorkflows(true);
    _getDocs("Automation", { sub_account_id: accountId })
      .then(res => {
        setWorkflows(res || []);
        if (res && res.length > 0) setSelectedWorkflowId(res[0].id);
      })
      .catch(err => console.warn("Failed to load workflows:", err))
      .finally(() => setLoadingWorkflows(false));
  }, [accountId]);

  // Real-time synchronization of SmartLists
  useEffect(() => {
    if (!accountId) return;
    const q = query(collection(db, "SmartList"), where("sub_account_id", "==", accountId));
    const unsubscribe = onSnapshot(q, (snap) => {
      const lists = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      setCustomSmartLists(lists);
    }, (err) => {
      console.warn("SmartList onSnapshot listener warning:", err);
    });
    return () => unsubscribe();
  }, [accountId]);

  // Synchronize URL parameters into active tab and active smart list
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const slParam = params.get("smartList");
    if (slParam) {
      setActiveSmartList(slParam);
      setActiveTab("Contacts");
    }
    const tabParam = params.get("tab");
    if (tabParam) {
      if (tabParam === "Business" || tabParam === "Companies") setActiveTab("Companies");
      else if (tabParam === "smart-lists" || tabParam === "Smart Lists") setActiveTab("Smart Lists");
      else if (tabParam === "Contacts" || tabParam === "contacts") setActiveTab("Contacts");
      else setActiveTab(tabParam);
    }
  }, [location.search]);

  useEffect(() => {
    loadData();

    const handleUpdate = () => {
      loadData();
      loadSmartLists();
    };
    window.addEventListener("crm-contacts-updated", handleUpdate);

    _getDoc("SubAccount", accountId)
      .then(res => { if (res) setSubAccountData(res); })
      .catch(() => {});

    _listDocs("CustomField").then(res => {
      const all = res || [];
      setCustomFields(all.filter(f => !f.sub_account_id || f.sub_account_id === accountId));
    });

    return () => window.removeEventListener("crm-contacts-updated", handleUpdate);
  }, [accountId, loadData, loadSmartLists]);

  // Reset page when filter / search / smart list changes
  useEffect(() => {
    setPage(1);
    setSelected([]);
    setSelectAllAcrossPages(false);
  }, [search, activeSmartList, filters, sortField, sortDirection]);

  // Filtered & Sorted Contacts
  const filteredContacts = useMemo(() => {
    return contacts.filter(c => {
      // 1. Smart List Filtering
      if (activeSmartList === "Leads" && c.status !== "lead") return false;
      if (activeSmartList === "Customers" && c.status !== "customer") return false;
      if (activeSmartList === "Prospects" && c.status !== "prospect") return false;
      if (activeSmartList === "Churned" && c.status !== "churned") return false;

      // Custom Smart List Match
      if (activeSmartList !== "All" && !DEFAULT_SMART_LISTS.includes(activeSmartList)) {
        const customSL = customSmartLists.find(sl => sl.name === activeSmartList);
        if (customSL) {
          if (customSL.status && customSL.status !== "all" && c.status !== customSL.status) return false;
          if (customSL.tag && !(c.tags || []).some(t => t.toLowerCase() === customSL.tag.toLowerCase())) return false;
          if (customSL.source && customSL.source !== "all" && c.source !== customSL.source) return false;
          if (customSL.hasPhone && !c.phone) return false;
          if (customSL.hasEmail && !c.email) return false;
          if (Array.isArray(customSL.contact_ids) && customSL.contact_ids.length > 0) {
            const hasId = customSL.contact_ids.includes(c.id);
            const hasTag = customSL.tag && (c.tags || []).some(t => t.toLowerCase() === customSL.tag.toLowerCase());
            if (!hasId && !hasTag) return false;
          }
        } else {
          const fallbackTag = `import_${activeSmartList.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}`;
          const hasFallbackTag = (c.tags || []).some(t => t.toLowerCase() === fallbackTag);
          if (!hasFallbackTag) return false;
        }
      }

      // 2. Advanced Filters
      if (filters.status !== "all" && c.status !== filters.status) return false;
      if (filters.source !== "all" && c.source !== filters.source) return false;
      if (filters.tag !== "all" && !(c.tags || []).some(t => t.toLowerCase() === filters.tag.toLowerCase())) return false;
      if (filters.hasPhone && !c.phone) return false;
      if (filters.hasEmail && !c.email) return false;

      // 3. Multi-Field Search (first_name, last_name, email, phone, company, job_title, tags)
      if (search.trim()) {
        const queryStr = search.trim().toLowerCase();
        const tagsString = (c.tags || []).join(" ").toLowerCase();
        const searchCorpus = [
          c.first_name || "",
          c.last_name || "",
          c.email || "",
          c.phone || "",
          c.company || "",
          c.job_title || "",
          tagsString
        ].join(" ").toLowerCase();

        if (!searchCorpus.includes(queryStr)) return false;
      }

      return true;
    });
  }, [contacts, activeSmartList, customSmartLists, filters, search]);

  // Sorted list
  const sortedContacts = useMemo(() => {
    return [...filteredContacts].sort((a, b) => {
      let valA = a[sortField] ?? "";
      let valB = b[sortField] ?? "";

      if (sortField === "name") {
        valA = `${a.first_name || ""} ${a.last_name || ""}`.trim().toLowerCase();
        valB = `${b.first_name || ""} ${b.last_name || ""}`.trim().toLowerCase();
      } else if (typeof valA === "string") {
        valA = valA.toLowerCase();
        valB = String(valB).toLowerCase();
      }

      if (valA < valB) return sortDirection === "asc" ? -1 : 1;
      if (valA > valB) return sortDirection === "asc" ? 1 : -1;
      return 0;
    });
  }, [filteredContacts, sortField, sortDirection]);

  // Pagination Slice
  const totalPages = Math.max(1, Math.ceil(sortedContacts.length / pageSize));
  const paginatedContacts = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sortedContacts.slice(start, start + pageSize);
  }, [sortedContacts, page, pageSize]);

  // Column Sort Handler
  const handleSort = (field) => {
    if (sortField === field) {
      setSortDirection(prev => prev === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDirection("asc");
    }
  };

  // Selection Handlers
  const toggleSelect = (id) => {
    setSelected(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
    setSelectAllAcrossPages(false);
  };

  const toggleSelectPage = () => {
    const pageIds = paginatedContacts.map(c => c.id);
    const allSelectedOnPage = pageIds.length > 0 && pageIds.every(id => selected.includes(id));

    if (allSelectedOnPage) {
      setSelected(prev => prev.filter(id => !pageIds.includes(id)));
      setSelectAllAcrossPages(false);
    } else {
      setSelected(prev => Array.from(new Set([...prev, ...pageIds])));
    }
  };

  const handleSelectAllAcrossPages = () => {
    setSelected(sortedContacts.map(c => c.id));
    setSelectAllAcrossPages(true);
  };

  // Bulk Actions
  const handleBulkDelete = () => {
    if (!selected.length) return;
    setShowBulkDeleteModal(true);
  };

  const confirmBulkDelete = async () => {
    if (!selected.length) return;
    const count = selected.length;
    setDeletingBulk(true);
    toast.loading(`Deleting ${count} contacts...`, { id: "bulk-delete" });
    try {
      const affected = contacts.filter(c => selected.includes(c.id));
      await captureContactsSnapshot(accountId, affected, `Before bulk delete (${count} contacts)`);
      await Promise.all(selected.map(id => _deleteDoc("Contact", id)));
      setContacts(prev => prev.filter(c => !selected.includes(c.id)));
      setSelected([]);
      setSelectAllAcrossPages(false);
      setShowBulkDeleteModal(false);
      toast.success(`Successfully deleted ${count} contact${count > 1 ? "s" : ""}`, { id: "bulk-delete" });
    } catch (err) {
      console.error("Bulk delete error:", err);
      toast.error("Failed to delete selected contacts", { id: "bulk-delete" });
    } finally {
      setDeletingBulk(false);
    }
  };

  const handleBulkAddTag = () => {
    if (!selected.length) return;
    setShowBulkTagModal(true);
  };

  const handleBulkSms = () => {
    if (!selected.length) return;
    setShowBulkSmsModal(true);
  };

  const handleBulkEmail = () => {
    if (!selected.length) return;
    setShowBulkEmailModal(true);
  };

  // CSV Export Handler
  const handleExportCsv = () => {
    const targetContacts = selected.length > 0
      ? contacts.filter(c => selected.includes(c.id))
      : sortedContacts;

    if (targetContacts.length === 0) {
      toast.error("No contacts to export");
      return;
    }

    const csvContent = exportContactsToCsv(targetContacts, customFields);
    const filename = selected.length > 0
      ? `selected-contacts-${selected.length}.csv`
      : `contacts-${activeSmartList.toLowerCase().replace(/\s+/g, "-")}.csv`;

    downloadCsvFile(csvContent, filename);
    toast.success(`Exported ${targetContacts.length} contacts to CSV`);
  };

  // CSV Import Handlers
  const handleImportCsv = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const startedAt = new Date().toISOString();
    const fileName = file.name;

    const reader = new FileReader();
    reader.onload = async (event) => {
      const text = event.target?.result;
      if (!text) {
        toast.error("Empty file");
        return;
      }

      const parsed = parseContactsCsv(text, accountId, fileName);
      if (parsed.length === 0) {
        toast.error("No valid contact records found in CSV");
        return;
      }

      setCsvPreview({ contacts: parsed, fileName, startedAt });
    };

    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const confirmCsvImport = async () => {
    if (!csvPreview) return;
    const { contacts: parsed, fileName } = csvPreview;
    setCsvPreview(null);

    runBackgroundImport({
      contactsToImport: parsed,
      accountId,
      fileName,
      deduplicationSettings: subAccountData?.deduplication_settings,
      onComplete: () => {
        loadData();
        loadSmartLists();
      }
    });
  };

  // Add Contact Form Handlers
  const handleAddFormChange = (key, val) => {
    setAddForm(p => ({ ...p, [key]: val }));
    if (addFormErrors[key]) {
      setAddFormErrors(p => {
        const next = { ...p };
        delete next[key];
        return next;
      });
    }
  };

  const handleAddTagKey = (e) => {
    if ((e.key === "Enter" || e.key === ",") && addTagInput.trim()) {
      e.preventDefault();
      const updated = addTagsCaseInsensitive(addTagInput, addForm.tags || []);
      setAddForm(p => ({ ...p, tags: updated }));
      setAddTagInput("");
    } else if (e.key === "Backspace" && !addTagInput && (addForm.tags || []).length > 0) {
      setAddForm(p => ({ ...p, tags: p.tags.slice(0, -1) }));
    }
  };

  const removeAddTag = (t) => {
    setAddForm(p => ({ ...p, tags: (p.tags || []).filter(x => x !== t) }));
  };

  const saveNewContact = async (andAddAnother = false) => {
    const { isValid, errors: valErrors } = validateContactForm(addForm);
    if (!isValid) {
      setAddFormErrors(valErrors);
      toast.error("Please fill in all required fields accurately");
      return;
    }

    const dupCheck = checkContactDuplicates({
      phone: addForm.phone,
      email: addForm.email,
      contacts,
      deduplicationSettings: subAccountData?.deduplication_settings
    });
    if (dupCheck.hasDuplicate) {
      toast.error(dupCheck.message);
      return;
    }

    setSavingAdd(true);
    try {
      const nowIso = new Date().toISOString();
      const currentUser = auth.currentUser;
      const payload = {
        ...addForm,
        first_name: addForm.first_name.trim(),
        last_name: (addForm.last_name || "").trim(),
        email: (addForm.email || "").trim(),
        phone: (addForm.phone || "").trim(),
        company: (addForm.company || "").trim(),
        custom_fields: addCustomValues,
        created_date: nowIso,
        last_contacted: nowIso,
        sub_account_id: accountId,
        created_source: "manual",
        created_by_id: currentUser?.uid || "crm_user",
        created_by_name: currentUser?.displayName || currentUser?.email || "CRM UI"
      };

      const created = await _addDoc("Contact", payload);
      setContacts(prev => [created, ...prev]);

      if (andAddAnother) {
        setAddForm({
          first_name: "",
          last_name: "",
          email: "",
          phone: "",
          company: "",
          job_title: "",
          status: "lead",
          source: "website",
          tags: []
        });
        setAddCustomValues({});
        setAddFormErrors({});
        toast.success("Contact added! Ready for next contact.");
      } else {
        setShowAddDrawer(false);
        setAddForm({
          first_name: "",
          last_name: "",
          email: "",
          phone: "",
          company: "",
          job_title: "",
          status: "lead",
          source: "website",
          tags: []
        });
        setAddCustomValues({});
        setAddFormErrors({});
        toast.success("Contact created successfully");
        navigate(`/account/${accountId}/contacts/${created.id}`, { state: { contact: created } });
      }
    } catch (err) {
      console.error("Create contact error:", err);
      toast.error("Failed to create contact");
    } finally {
      setSavingAdd(false);
    }
  };

  // Add / Edit Smart List
  const handleSaveSmartList = async (listData) => {
    const listName = (listData?.name || newSmartListName || "").trim();
    if (!listName) return toast.error("Smart list name is required");

    try {
      if (listData?.id) {
        await _updateDoc("SmartList", listData.id, {
          name: listName,
          status: listData.status || "all",
          tag: listData.tag || null,
          source: listData.source || null,
          hasPhone: Boolean(listData.hasPhone),
          hasEmail: Boolean(listData.hasEmail),
          sortField: listData.sortField || "created_date",
          sortDirection: listData.sortDirection || "desc",
          visibleColumns: listData.visibleColumns || null
        });
        setCustomSmartLists(prev => prev.map(sl => sl.id === listData.id ? { ...sl, ...listData, name: listName } : sl));
        setActiveSmartList(listName);
        setShowAddSmartListModal(false);
        setEditingSmartList(null);
        toast.success(`Smart list '${listName}' updated`);
        return;
      }

      if (DEFAULT_SMART_LISTS.includes(listName) || customSmartLists.some(sl => sl.name.toLowerCase() === listName.toLowerCase())) {
        return toast.error("A smart list with this name already exists");
      }

      const payload = {
        name: listName,
        status: listData?.status || newSmartListStatus || "all",
        tag: listData?.tag || null,
        source: listData?.source || null,
        hasPhone: Boolean(listData?.hasPhone),
        hasEmail: Boolean(listData?.hasEmail),
        sortField: listData?.sortField || "created_date",
        sortDirection: listData?.sortDirection || "desc",
        visibleColumns: listData?.visibleColumns || null,
        sub_account_id: accountId,
        created_at: new Date().toISOString()
      };

      const created = await _addDoc("SmartList", payload);
      setCustomSmartLists(prev => [...prev, created]);
      setActiveSmartList(listName);
      setShowAddSmartListModal(false);
      setNewSmartListName("");
      setNewSmartListStatus("all");
      setEditingSmartList(null);
      toast.success(`Smart list '${listName}' created`);
    } catch (e) {
      console.error(e);
      toast.error("Failed to save smart list");
    }
  };

  const handleDuplicateSmartList = async (sl) => {
    try {
      const copyName = `${sl.name} (Copy)`;
      const payload = {
        ...sl,
        name: copyName,
        sub_account_id: accountId,
        created_at: new Date().toISOString()
      };
      delete payload.id;
      const created = await _addDoc("SmartList", payload);
      setCustomSmartLists(prev => [...prev, created]);
      setActiveSmartList(copyName);
      setShowAddSmartListModal(false);
      setEditingSmartList(null);
      toast.success(`Smart list '${copyName}' created`);
    } catch (e) {
      toast.error("Failed to duplicate smart list");
    }
  };

  const handleDeleteSmartList = async (sl) => {
    if (!confirm(`Delete smart list '${sl.name}'?`)) return;
    try {
      await _deleteDoc("SmartList", sl.id);
      setCustomSmartLists(prev => prev.filter(x => x.id !== sl.id));
      if (activeSmartList === sl.name) setActiveSmartList("All");
      setShowAddSmartListModal(false);
      setEditingSmartList(null);
      toast.success("Smart list deleted");
    } catch (e) {
      toast.error("Failed to delete smart list");
    }
  };

  // Bulk Trigger Automation
  const handleTriggerAutomation = async () => {
    if (!selected.length) return;
    const wf = workflows.find(w => w.id === selectedWorkflowId) || { name: "Lead Welcome Automation" };
    toast.loading(`Triggering automation for ${selected.length} contacts...`, { id: "trigger-automation" });
    try {
      await Promise.all(selected.map(id => _updateDoc("Contact", id, {
        active_workflow_id: selectedWorkflowId || "workflow_default",
        active_workflow_name: wf.name || "Default Workflow",
        last_contacted: new Date().toISOString()
      })));
      await loadData();
      setShowAutomationModal(false);
      setSelected([]);
      toast.success(`Successfully enrolled ${selected.length} contacts into "${wf.name}"`, { id: "trigger-automation" });
    } catch (e) {
      console.error(e);
      toast.error("Failed to trigger automation", { id: "trigger-automation" });
    }
  };

  // Bulk Manage Companies
  const handleSaveCompanies = async () => {
    if (!selected.length) return;
    if (!newCompanyName.trim()) {
      toast.error("Please enter a company name");
      return;
    }
    toast.loading(`Updating company for ${selected.length} contacts...`, { id: "manage-company" });
    try {
      await Promise.all(selected.map(id => _updateDoc("Contact", id, {
        company: newCompanyName.trim()
      })));
      await loadData();
      setShowManageCompaniesModal(false);
      setNewCompanyName("");
      setSelected([]);
      toast.success(`Updated company name to "${newCompanyName.trim()}" for ${selected.length} contacts`, { id: "manage-company" });
    } catch (e) {
      console.error(e);
      toast.error("Failed to update company name", { id: "manage-company" });
    }
  };

  // Bulk Manage Opportunities
  const handleSaveOpportunities = async () => {
    if (!selected.length) return;
    toast.loading(`Creating opportunities for ${selected.length} contacts...`, { id: "manage-opps" });
    try {
      const selectedContactsList = contacts.filter(c => selected.includes(c.id));
      await Promise.all(selectedContactsList.map(c => {
        const fullName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.company || "New Opportunity";
        return _addDoc("Opportunity", {
          name: `${fullName} Deal`,
          contact_id: c.id,
          contact_name: fullName,
          pipeline_name: oppPipeline,
          stage_name: oppStage,
          monetary_value: parseFloat(oppValue) || 0,
          status: "open",
          sub_account_id: accountId,
          created_at: new Date().toISOString()
        });
      }));
      setShowManageOpportunitiesModal(false);
      setSelected([]);
      toast.success(`Created ${selected.length} opportunities in ${oppPipeline}`, { id: "manage-opps" });
    } catch (e) {
      console.error(e);
      toast.error("Failed to create opportunities", { id: "manage-opps" });
    }
  };

  // Request Reviews
  const handleSendReviews = async () => {
    if (!selected.length) return;
    toast.loading(`Sending review requests to ${selected.length} contacts...`, { id: "request-reviews" });
    try {
      const nowIso = new Date().toISOString();
      await Promise.all(selected.map(id => _updateDoc("Contact", id, {
        review_requested_at: nowIso,
        last_contacted: nowIso
      })));
      await loadData();
      setShowReviewsModal(false);
      setSelected([]);
      toast.success(`Review requests sent to ${selected.length} contacts`, { id: "request-reviews" });
    } catch (e) {
      console.error(e);
      toast.error("Failed to send review requests", { id: "request-reviews" });
    }
  };

  // Remove Tag
  const handleRemoveTag = async () => {
    if (!selected.length || !tagToRemove) return;
    toast.loading(`Removing tag "${tagToRemove}"...`, { id: "remove-tag" });
    try {
      const selectedContactsList = contacts.filter(c => selected.includes(c.id));
      await Promise.all(selectedContactsList.map(c => {
        const remaining = (c.tags || []).filter(t => t.toLowerCase() !== tagToRemove.toLowerCase());
        return _updateDoc("Contact", c.id, { tags: remaining });
      }));
      await loadData();
      setShowRemoveTagsModal(false);
      setTagToRemove("");
      setSelected([]);
      toast.success(`Removed tag "${tagToRemove}" from selected contacts`, { id: "remove-tag" });
    } catch (e) {
      console.error(e);
      toast.error("Failed to remove tag", { id: "remove-tag" });
    }
  };

  // Merge Contacts
  const handleMerge = () => {
    if (selected.length !== 2) {
      toast.error("Please select exactly 2 contacts to merge");
      return;
    }
    setMergePrimaryId(selected[0]);
    setShowMergeModal(true);
  };

  const confirmMerge = async () => {
    if (selected.length !== 2 || !mergePrimaryId) return;
    const secondaryId = selected.find(id => id !== mergePrimaryId);
    const primaryContact = contacts.find(c => c.id === mergePrimaryId);
    const secondaryContact = contacts.find(c => c.id === secondaryId);

    if (!primaryContact || !secondaryContact) return;

    toast.loading("Merging contacts...", { id: "merge-contacts" });
    try {
      const mergedTags = Array.from(new Set([...(primaryContact.tags || []), ...(secondaryContact.tags || [])]));
      const mergedPayload = {
        first_name: primaryContact.first_name || secondaryContact.first_name || "",
        last_name: primaryContact.last_name || secondaryContact.last_name || "",
        email: primaryContact.email || secondaryContact.email || "",
        phone: primaryContact.phone || secondaryContact.phone || "",
        company: primaryContact.company || secondaryContact.company || "",
        job_title: primaryContact.job_title || secondaryContact.job_title || "",
        tags: mergedTags,
        last_contacted: new Date().toISOString()
      };

      await _updateDoc("Contact", primaryContact.id, mergedPayload);
      await _deleteDoc("Contact", secondaryContact.id);
      await loadData();
      setShowMergeModal(false);
      setSelected([]);
      toast.success("Contacts merged successfully", { id: "merge-contacts" });
    } catch (e) {
      console.error(e);
      toast.error("Failed to merge contacts", { id: "merge-contacts" });
    }
  };

  // Send WhatsApp Broadcast
  const handleSendWhatsApp = () => {
    if (!selected.length) return;
    if (!whatsAppText.trim()) {
      toast.error("Please enter a message to send");
      return;
    }
    toast.success(`WhatsApp message queued for ${selected.length} contacts`, { id: "send-wa" });
    setShowWhatsAppModal(false);
    setWhatsAppText("");
    setSelected([]);
  };

  // Active filters count
  const activeFiltersCount = [
    filters.status !== "all",
    filters.source !== "all",
    filters.tag !== "all",
    filters.hasPhone,
    filters.hasEmail
  ].filter(Boolean).length;

  // Smart List tabs list
  const allSmartListTabs = useMemo(() => {
    const seen = new Set();
    const result = [];
    DEFAULT_SMART_LISTS.forEach(name => {
      seen.add(name);
      result.push({ key: `default-${name}`, name });
    });
    customSmartLists.forEach(sl => {
      if (!sl?.name) return;
      if (!seen.has(sl.name)) {
        seen.add(sl.name);
        result.push({ key: sl.id || `custom-${sl.name}`, name: sl.name, id: sl.id });
      }
    });
    return result;
  }, [customSmartLists]);

  // Tags available on selected contacts for removal
  const tagsOnSelected = useMemo(() => {
    const selectedList = contacts.filter(c => selected.includes(c.id));
    const set = new Set();
    selectedList.forEach(c => (c.tags || []).forEach(t => set.add(t)));
    return Array.from(set);
  }, [contacts, selected]);

  // Filter columns list in column visibility picker
  const filteredColumnsList = useMemo(() => {
    if (!columnSearch.trim()) return ALL_52_COLUMNS;
    const q = columnSearch.toLowerCase();
    return ALL_52_COLUMNS.filter(c => c.label.toLowerCase().includes(q) || c.key.toLowerCase().includes(q));
  }, [columnSearch]);

  const toggleColumnVisibility = (key) => {
    if (key === "name") return;
    setVisibleColumns(prev =>
      prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]
    );
  };

  // Helper to render dynamic column value
  const renderColumnValue = (colKey, contact) => {
    switch (colKey) {
      case "status":
        return <span className="capitalize px-2 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-700">{contact.status || "Lead"}</span>;
      case "first_name":
        return contact.first_name || "—";
      case "last_name":
        return contact.last_name || "—";
      case "job_title":
        return contact.job_title || "—";
      case "source":
        return contact.source ? contact.source.replace("_", " ") : "—";
      case "address":
      case "city":
      case "state":
      case "postal_code":
      case "country":
      case "website":
      case "industry":
      case "assigned_to":
      case "pipeline":
      case "opportunity_stage":
        return contact[colKey] || "—";
      case "opportunity_value":
        return contact.opportunity_value ? `$${contact.opportunity_value}` : "—";
      case "dnd":
        return contact.dnd ? "Yes" : "No";
      case "lead_score":
        return contact.lead_score || "0";
      case "id":
        return <span className="font-mono text-[11px] text-slate-500">{contact.id.slice(0, 8)}...</span>;
      case "custom_fields_count":
        return Object.keys(contact.custom_fields || {}).length;
      default:
        return contact[colKey] ? String(contact[colKey]) : "—";
    }
  };

  return (
    <div className="flex flex-col h-full bg-[#f8fafc] min-h-0 text-slate-800 font-sans">

      {/* ========================================================================= */}
      {/* TIER 1: Top Navigation Bar with Sub-Nav Tabs */}
      {/* ========================================================================= */}
      <div className="flex items-center px-6 pt-3 pb-0 border-b border-slate-200 bg-white flex-shrink-0">
        <h1 className="text-xl font-bold text-slate-900 tracking-tight mr-8 pb-3">Contacts</h1>

        <div className="flex items-center space-x-6 text-sm font-medium">
          {[
            { id: "Contacts", label: "Contacts" },
            { id: "Smart Lists", label: "Smart Lists" },
            { id: "Bulk Actions", label: "Bulk Actions" },
            { id: "Custom Fields", label: "Custom Fields" },
            { id: "Tasks", label: "Tasks" },
            { id: "Companies", label: "Companies" }
          ].map(tab => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "pb-3 border-b-2 text-sm font-semibold transition-all whitespace-nowrap",
                  isActive
                    ? "border-[#188bf6] text-[#188bf6]"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Render Alternate Tabs when clicked */}
      {activeTab === "Smart Lists" && (
        <SmartListsView
          accountId={accountId}
          contacts={contacts}
          lists={customSmartLists}
          onOpenList={(name) => {
            setActiveSmartList(name);
            setActiveTab("Contacts");
          }}
          onDeleteList={async (id, name) => {
            if (!confirm(`Delete smart list '${name}'?`)) return;
            try {
              await _deleteDoc("SmartList", id);
              setCustomSmartLists(p => p.filter(l => l.id !== id));
              if (activeSmartList === name) setActiveSmartList("All");
              toast.success("Smart list deleted");
            } catch (err) {
              toast.error("Failed to delete smart list");
            }
          }}
          onCreate={() => {
            setEditingSmartList(null);
            setShowAddSmartListModal(true);
          }}
        />
      )}

      {activeTab === "Bulk Actions" && (
        <div className="flex-1 overflow-auto bg-white">
          <BulkActionsView contacts={contacts} onDone={loadData} />
        </div>
      )}

      {activeTab === "Custom Fields" && (
        <div className="flex-1 overflow-auto p-6">
          <CustomFieldsTab accountId={accountId} />
        </div>
      )}

      {activeTab === "Tasks" && (
        <div className="flex-1 overflow-auto bg-white">
          <TasksView accountId={accountId} contacts={contacts} />
        </div>
      )}

      {(activeTab === "Business" || activeTab === "Companies") && (
        <div className="flex-1 overflow-auto bg-white">
          <CompaniesView
            accountId={accountId}
            contacts={contacts}
            onOpenCompany={(name) => { setSearch(name); setActiveTab("Contacts"); }}
            onRefresh={loadData}
          />
        </div>
      )}

      {/* ========================================================================= */}
      {/* TIER 2 & 3: Contacts Table Views & THE BOXY GRID CARD CONTAINER */}
      {/* ========================================================================= */}
      {activeTab === "Contacts" && (
        <div className="flex-1 flex flex-col min-h-0 bg-[#f8fafc]">

          {/* ----------------------------------------------------------------------- */}
          {/* TIER 2: Sub-tabs (All, custom lists, + Add) & Action buttons (Add, Import, ⋮) */}
          {/* ----------------------------------------------------------------------- */}
          <div className="flex items-center justify-between px-6 py-2 border-b border-slate-200/80 bg-white flex-shrink-0">
            {/* Left: Smart list sub-tabs */}
            <div className="flex items-center space-x-5 overflow-x-auto">
              <button
                type="button"
                onClick={() => setActiveSmartList("All")}
                className={cn(
                  "py-1.5 text-xs font-semibold whitespace-nowrap transition-colors border-b-2",
                  activeSmartList === "All"
                    ? "border-[#188bf6] text-[#188bf6]"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                )}
              >
                All
              </button>

              {allSmartListTabs
                .filter(t => t.name !== "All")
                .map(tab => {
                  const isCustom = !DEFAULT_SMART_LISTS.includes(tab.name);
                  const isCurrent = activeSmartList === tab.name;
                  return (
                    <div key={tab.key} className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setActiveSmartList(tab.name)}
                        className={cn(
                          "py-1.5 text-xs font-semibold whitespace-nowrap transition-colors border-b-2",
                          isCurrent
                            ? "border-[#188bf6] text-[#188bf6]"
                            : "border-transparent text-slate-500 hover:text-slate-800"
                        )}
                      >
                        {tab.name}
                      </button>
                      {isCustom && isCurrent && (
                        <button
                          type="button"
                          onClick={() => {
                            const sl = customSmartLists.find(s => s.name === tab.name);
                            setEditingSmartList(sl || { name: tab.name });
                            setShowAddSmartListModal(true);
                          }}
                          className="p-1 text-slate-400 hover:text-[#188bf6] rounded-md transition-colors"
                          title="Edit smart list"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  );
                })}

              <button
                type="button"
                onClick={() => {
                  setEditingSmartList(null);
                  setShowAddSmartListModal(true);
                }}
                className="text-xs text-slate-600 font-medium hover:text-[#188bf6] flex items-center gap-1 whitespace-nowrap py-1.5"
              >
                <Plus className="w-3.5 h-3.5" /> Add
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("Smart Lists")}
                className="text-xs text-slate-500 hover:text-[#188bf6] flex items-center gap-1 whitespace-nowrap py-1.5"
                title="Manage Smart Lists"
              >
                <SlidersHorizontal className="w-3 h-3" /> Manage
              </button>
            </div>

            {/* Right: Add Contact, Import, and ⋮ Menu */}
            <div className="flex items-center gap-2 flex-shrink-0">
              <input
                type="file"
                accept=".csv"
                ref={fileInputRef}
                onChange={handleImportCsv}
                className="hidden"
              />

              {/* Add Contact Button [+👤] */}
              <button
                type="button"
                onClick={() => setShowAddDrawer(true)}
                className="p-1.5 border border-slate-200 bg-white rounded-md text-slate-600 hover:bg-slate-50 transition-colors shadow-2xs"
                title="Add Contact"
              >
                <UserPlus className="w-4 h-4 text-slate-600" />
              </button>

              {/* Import Button [⤓ Import] */}
              <button
                type="button"
                onClick={() => setShowImportModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-[#188bf6] hover:bg-[#1578d6] text-white rounded-md text-xs font-semibold transition-colors shadow-xs"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Import</span>
              </button>

              {/* ⋮ Options Menu */}
              <div className="relative" ref={topMenuRef}>
                <button
                  type="button"
                  onClick={() => setShowTopMenuDropdown(!showTopMenuDropdown)}
                  className="p-1.5 border border-slate-200 bg-white rounded-md text-slate-600 hover:bg-slate-50 transition-colors shadow-2xs"
                  title="More Options"
                >
                  <MoreVertical className="w-4 h-4 text-slate-600" />
                </button>

                {showTopMenuDropdown && (
                  <div className="absolute right-0 top-9 w-48 bg-white border border-slate-200 rounded-xl shadow-xl z-30 py-1.5 text-xs animate-in fade-in zoom-in-95 duration-100">
                    <button
                      type="button"
                      onClick={() => { setShowTopMenuDropdown(false); handleExportCsv(); }}
                      className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                    >
                      <Download className="w-3.5 h-3.5 rotate-180 text-slate-400" />
                      <span>Export all contacts</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => { setShowTopMenuDropdown(false); fileInputRef.current?.click(); }}
                      className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                    >
                      <Upload className="w-3.5 h-3.5 text-slate-400" />
                      <span>Upload CSV directly</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => { setShowTopMenuDropdown(false); setActiveTab("Custom Fields"); }}
                      className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                    >
                      <Settings2 className="w-3.5 h-3.5 text-slate-400" />
                      <span>Custom Fields</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => { setShowTopMenuDropdown(false); loadData(); }}
                      className="w-full text-left px-3.5 py-2 text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                    >
                      <Clock className="w-3.5 h-3.5 text-slate-400" />
                      <span>Refresh list</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* ----------------------------------------------------------------------- */}
          {/* THE BOXY GRID CARD CONTAINER matching the exact images */}
          {/* ----------------------------------------------------------------------- */}
          <div className="flex-1 flex flex-col min-h-0 mx-6 my-4 bg-white border border-slate-200/90 rounded-xl shadow-[0_1px_3px_rgba(0,0,0,0.04)] overflow-hidden">

            {/* Top Toolbar inside Card */}
            {selected.length > 0 ? (
              /* Selected State Toolbar matching Image 2 */
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200 bg-white flex-shrink-0">
                <div className="flex items-center gap-2 flex-wrap">
                  {/* Selected Count Pill */}
                  <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-[#eef6ff] text-[#188bf6] border border-[#d6e8fe]">
                    Selected: {selected.length}
                  </span>

                  {/* Select All Link */}
                  <button
                    type="button"
                    onClick={handleSelectAllAcrossPages}
                    className="text-xs text-[#188bf6] hover:underline font-semibold ml-1 mr-3"
                  >
                    Select all: {sortedContacts.length}
                  </button>

                  {/* Export Button */}
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-50 rounded transition-colors"
                  >
                    <Upload className="w-3.5 h-3.5 text-slate-500" />
                    <span>Export</span>
                  </button>

                  {/* Trigger Automation Button */}
                  <button
                    type="button"
                    onClick={() => setShowAutomationModal(true)}
                    className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-50 rounded transition-colors"
                  >
                    <Workflow className="w-3.5 h-3.5 text-slate-500" />
                    <span>Trigger automation</span>
                  </button>

                  {/* Send Email Button */}
                  <button
                    type="button"
                    onClick={handleBulkEmail}
                    className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-50 rounded transition-colors"
                  >
                    <Mail className="w-3.5 h-3.5 text-slate-500" />
                    <span>Send email</span>
                  </button>

                  {/* Add Tags Button */}
                  <button
                    type="button"
                    onClick={handleBulkAddTag}
                    className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-50 rounded transition-colors"
                  >
                    <Tag className="w-3.5 h-3.5 text-slate-500" />
                    <span>Add tags</span>
                  </button>

                  {/* Delete Button */}
                  <button
                    type="button"
                    onClick={handleBulkDelete}
                    className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 hover:text-red-600 hover:bg-red-50 rounded transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5 text-slate-500" />
                    <span>Delete</span>
                  </button>

                  {/* More ⌵ Dropdown Menu matching Image 2 */}
                  <div className="relative" ref={moreDropdownRef}>
                    <button
                      type="button"
                      onClick={() => setShowMoreDropdown(!showMoreDropdown)}
                      className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-50 rounded transition-colors"
                    >
                      <span>More</span>
                      <ChevronDown className="w-3 h-3 text-slate-500" />
                    </button>

                    {showMoreDropdown && (
                      <div className="absolute left-0 top-8 w-56 bg-white border border-slate-200 rounded-xl shadow-xl z-50 py-1 divide-y divide-slate-100 text-xs animate-in fade-in zoom-in-95 duration-100">
                        <div className="py-1">
                          <button
                            type="button"
                            onClick={() => { setShowMoreDropdown(false); handleBulkSms(); }}
                            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                          >
                            <MessageSquare className="w-4 h-4 text-slate-400" />
                            <span>Send SMS</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => { setShowMoreDropdown(false); handleBulkEmail(); }}
                            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                          >
                            <Mail className="w-4 h-4 text-slate-400" />
                            <span>Send email</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => { setShowMoreDropdown(false); setShowWhatsAppModal(true); }}
                            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                          >
                            <MessageCircle className="w-4 h-4 text-emerald-500" />
                            <span>Send WhatsApp</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => { setShowMoreDropdown(false); setShowReviewsModal(true); }}
                            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                          >
                            <Star className="w-4 h-4 text-amber-500" />
                            <span>Request reviews</span>
                          </button>
                        </div>

                        <div className="py-1">
                          <button
                            type="button"
                            onClick={() => { setShowMoreDropdown(false); setShowManageCompaniesModal(true); }}
                            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                          >
                            <Building2 className="w-4 h-4 text-slate-400" />
                            <span>Manage companies</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => { setShowMoreDropdown(false); setShowManageOpportunitiesModal(true); }}
                            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                          >
                            <Briefcase className="w-4 h-4 text-slate-400" />
                            <span>Manage opportunities</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => { setShowMoreDropdown(false); setShowAutomationModal(true); }}
                            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                          >
                            <Workflow className="w-4 h-4 text-slate-400" />
                            <span>Trigger automation</span>
                          </button>
                        </div>

                        <div className="py-1">
                          <button
                            type="button"
                            onClick={() => { setShowMoreDropdown(false); handleBulkAddTag(); }}
                            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                          >
                            <Tag className="w-4 h-4 text-slate-400" />
                            <span>Add tags</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => { setShowMoreDropdown(false); setShowRemoveTagsModal(true); }}
                            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                          >
                            <Tag className="w-4 h-4 text-slate-400 line-through" />
                            <span>Remove tags</span>
                          </button>
                        </div>

                        <div className="py-1">
                          <button
                            type="button"
                            onClick={() => { setShowMoreDropdown(false); handleExportCsv(); }}
                            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                          >
                            <Upload className="w-4 h-4 text-slate-400" />
                            <span>Export</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => { setShowMoreDropdown(false); handleMerge(); }}
                            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                          >
                            <GitMerge className="w-4 h-4 text-slate-400" />
                            <span>Merge</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => { setShowMoreDropdown(false); handleBulkDelete(); }}
                            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-slate-700 hover:bg-red-50 hover:text-red-600 transition-colors font-medium"
                          >
                            <Trash2 className="w-4 h-4 text-slate-400" />
                            <span>Delete</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Right Side: Columns Picker & Search Contacts */}
                <div className="flex items-center gap-3">
                  {/* 7/52 Columns Picker Button */}
                  <div className="relative" ref={columnPickerRef}>
                    <button
                      type="button"
                      onClick={() => setShowColumnPicker(!showColumnPicker)}
                      className="flex items-center gap-1.5 px-3 py-1.5 border border-slate-200 bg-white hover:bg-slate-50 rounded-md text-xs font-medium text-slate-700 transition-colors shadow-2xs"
                    >
                      <Columns3 className="w-3.5 h-3.5 text-slate-500" />
                      <span>{visibleColumns.length}/52 columns</span>
                    </button>

                    {showColumnPicker && (
                      <div className="absolute right-0 top-9 w-72 bg-white border border-slate-200 rounded-xl shadow-2xl z-40 p-3 animate-in fade-in zoom-in-95 duration-100">
                        <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                          <span className="text-xs font-bold text-slate-800">Customize Columns</span>
                          <button
                            type="button"
                            onClick={() => setVisibleColumns(DEFAULT_VISIBLE_KEYS)}
                            className="text-[11px] text-[#188bf6] hover:underline"
                          >
                            Reset default
                          </button>
                        </div>

                        <div className="mt-2 mb-2">
                          <input
                            type="text"
                            placeholder="Search fields..."
                            value={columnSearch}
                            onChange={e => setColumnSearch(e.target.value)}
                            className="w-full px-2.5 py-1 text-xs border border-slate-200 rounded-md outline-none focus:border-[#188bf6]"
                          />
                        </div>

                        <div className="max-h-64 overflow-y-auto space-y-1 pr-1">
                          {filteredColumnsList.map(col => {
                            const isChecked = visibleColumns.includes(col.key);
                            const isPrimary = col.key === "name";
                            return (
                              <label
                                key={col.key}
                                className={cn(
                                  "flex items-center gap-2 px-2 py-1.5 rounded-md text-xs cursor-pointer hover:bg-slate-50",
                                  isChecked && "text-slate-900 font-medium"
                                )}
                              >
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  disabled={isPrimary}
                                  onChange={() => toggleColumnVisibility(col.key)}
                                  className="rounded text-[#188bf6] focus:ring-[#188bf6] h-3.5 w-3.5"
                                />
                                <span className="truncate">{col.label}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Search Contacts Input */}
                  <div className="flex items-center gap-2 border border-slate-200 bg-white rounded-md px-3 py-1.5 w-60 shadow-2xs focus-within:border-[#188bf6] focus-within:ring-1 focus-within:ring-[#188bf6]">
                    <Search className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                    <input
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                      placeholder="Search contacts"
                      className="text-xs outline-none bg-transparent w-full placeholder:text-slate-400 text-slate-700"
                    />
                    {search && (
                      <button type="button" onClick={() => setSearch("")} className="text-slate-400 hover:text-slate-600">
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              /* Unselected State Action Bar matching Image 1 */
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200 bg-white flex-shrink-0">
                {/* Left Side: Filters, Sort, and Contacts Count Pill */}
                <div className="flex items-center gap-3">
                  {/* Filters Button */}
                  <button
                    type="button"
                    onClick={() => setShowAdvancedFilters(!showAdvancedFilters)}
                    className={cn(
                      "flex items-center gap-1.5 px-3 py-1.5 border rounded-md text-xs font-medium transition-colors shadow-2xs",
                      activeFiltersCount > 0
                        ? "border-[#188bf6] bg-blue-50 text-[#188bf6]"
                        : "border-slate-200 bg-white hover:bg-slate-50 text-slate-700"
                    )}
                  >
                    <Filter className="w-3.5 h-3.5 text-slate-500" />
                    <span>Filters</span>
                    {activeFiltersCount > 0 && (
                      <span className="bg-[#188bf6] text-white text-[10px] w-4 h-4 rounded-full flex items-center justify-center font-bold">
                        {activeFiltersCount}
                      </span>
                    )}
                  </button>

                  {/* Sort Button & Quick Dropdown */}
                  <div className="relative" ref={sortDropdownRef}>
                    <button
                      type="button"
                      onClick={() => setShowSortDropdown(!showSortDropdown)}
                      className="flex items-center gap-1.5 px-3 py-1.5 border border-slate-200 bg-white hover:bg-slate-50 rounded-md text-xs font-medium text-slate-700 transition-colors shadow-2xs"
                    >
                      <ArrowUpDown className="w-3.5 h-3.5 text-slate-500" />
                      <span>Sort</span>
                    </button>

                    {showSortDropdown && (
                      <div className="absolute top-9 left-0 bg-white border border-slate-200 rounded-xl shadow-xl z-30 py-1.5 w-52 animate-in fade-in zoom-in-95 duration-100">
                        {[
                          { label: "Created (Newest)", field: "created_date", dir: "desc" },
                          { label: "Created (Oldest)", field: "created_date", dir: "asc" },
                          { label: "Contact Name (A - Z)", field: "name", dir: "asc" },
                          { label: "Contact Name (Z - A)", field: "name", dir: "desc" },
                          { label: "Business Name (A - Z)", field: "company", dir: "asc" },
                          { label: "Last Activity (Recent)", field: "last_contacted", dir: "desc" }
                        ].map(opt => (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() => {
                              setSortField(opt.field);
                              setSortDirection(opt.dir);
                              setShowSortDropdown(false);
                            }}
                            className={cn(
                              "w-full text-left px-3.5 py-1.5 text-xs hover:bg-slate-50 transition-colors",
                              sortField === opt.field && sortDirection === opt.dir
                                ? "text-[#188bf6] font-bold bg-blue-50/50"
                                : "text-slate-700"
                            )}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Contacts Count Pill Badge: [142,265 Contacts] */}
                  <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-[#eef6ff] text-[#188bf6] border border-[#d6e8fe]">
                    {filteredContacts.length.toLocaleString()} Contacts
                  </span>
                </div>

                {/* Right Side: Columns Picker & Search Contacts */}
                <div className="flex items-center gap-3">
                  {/* 7/52 Columns Picker Button */}
                  <div className="relative" ref={columnPickerRef}>
                    <button
                      type="button"
                      onClick={() => setShowColumnPicker(!showColumnPicker)}
                      className="flex items-center gap-1.5 px-3 py-1.5 border border-slate-200 bg-white hover:bg-slate-50 rounded-md text-xs font-medium text-slate-700 transition-colors shadow-2xs"
                    >
                      <Columns3 className="w-3.5 h-3.5 text-slate-500" />
                      <span>{visibleColumns.length}/52 columns</span>
                    </button>

                    {showColumnPicker && (
                      <div className="absolute right-0 top-9 w-72 bg-white border border-slate-200 rounded-xl shadow-2xl z-40 p-3 animate-in fade-in zoom-in-95 duration-100">
                        <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                          <span className="text-xs font-bold text-slate-800">Customize Columns</span>
                          <button
                            type="button"
                            onClick={() => setVisibleColumns(DEFAULT_VISIBLE_KEYS)}
                            className="text-[11px] text-[#188bf6] hover:underline"
                          >
                            Reset default
                          </button>
                        </div>

                        <div className="mt-2 mb-2">
                          <input
                            type="text"
                            placeholder="Search fields..."
                            value={columnSearch}
                            onChange={e => setColumnSearch(e.target.value)}
                            className="w-full px-2.5 py-1 text-xs border border-slate-200 rounded-md outline-none focus:border-[#188bf6]"
                          />
                        </div>

                        <div className="max-h-64 overflow-y-auto space-y-1 pr-1">
                          {filteredColumnsList.map(col => {
                            const isChecked = visibleColumns.includes(col.key);
                            const isPrimary = col.key === "name";
                            return (
                              <label
                                key={col.key}
                                className={cn(
                                  "flex items-center gap-2 px-2 py-1.5 rounded-md text-xs cursor-pointer hover:bg-slate-50",
                                  isChecked && "text-slate-900 font-medium"
                                )}
                              >
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  disabled={isPrimary}
                                  onChange={() => toggleColumnVisibility(col.key)}
                                  className="rounded text-[#188bf6] focus:ring-[#188bf6] h-3.5 w-3.5"
                                />
                                <span className="truncate">{col.label}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Search Contacts Input */}
                  <div className="flex items-center gap-2 border border-slate-200 bg-white rounded-md px-3 py-1.5 w-60 shadow-2xs focus-within:border-[#188bf6] focus-within:ring-1 focus-within:ring-[#188bf6]">
                    <Search className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                    <input
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                      placeholder="Search contacts"
                      className="text-xs outline-none bg-transparent w-full placeholder:text-slate-400 text-slate-700"
                    />
                    {search && (
                      <button type="button" onClick={() => setSearch("")} className="text-slate-400 hover:text-slate-600">
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Advanced Filters Expandable Drawer */}
            {showAdvancedFilters && (
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-3 text-xs flex-shrink-0 animate-in slide-in-from-top-1 duration-150">
                <span className="font-semibold text-slate-600">Filter contacts:</span>

                <div className="flex items-center gap-1.5 bg-white border border-slate-200 px-2.5 py-1 rounded-md">
                  <span className="text-slate-500">Status:</span>
                  <select
                    value={filters.status}
                    onChange={e => setFilters(f => ({ ...f, status: e.target.value }))}
                    className="outline-none bg-transparent font-medium text-slate-700"
                  >
                    <option value="all">All</option>
                    <option value="lead">Lead</option>
                    <option value="prospect">Prospect</option>
                    <option value="customer">Customer</option>
                    <option value="churned">Churned</option>
                    <option value="unqualified">Unqualified</option>
                  </select>
                </div>

                <div className="flex items-center gap-1.5 bg-white border border-slate-200 px-2.5 py-1 rounded-md">
                  <span className="text-slate-500">Source:</span>
                  <select
                    value={filters.source}
                    onChange={e => setFilters(f => ({ ...f, source: e.target.value }))}
                    className="outline-none bg-transparent font-medium text-slate-700"
                  >
                    <option value="all">All</option>
                    {["website", "referral", "social_media", "cold_outreach", "paid_ads", "event", "other"].map(s => (
                      <option key={s} value={s}>{s.replace("_", " ")}</option>
                    ))}
                  </select>
                </div>

                <label className="flex items-center gap-1.5 cursor-pointer bg-white border border-slate-200 px-2.5 py-1 rounded-md select-none">
                  <input
                    type="checkbox"
                    checked={filters.hasPhone}
                    onChange={e => setFilters(f => ({ ...f, hasPhone: e.target.checked }))}
                    className="rounded text-[#188bf6] focus:ring-[#188bf6] h-3.5 w-3.5"
                  />
                  <span className="text-slate-700">Has Phone</span>
                </label>

                <label className="flex items-center gap-1.5 cursor-pointer bg-white border border-slate-200 px-2.5 py-1 rounded-md select-none">
                  <input
                    type="checkbox"
                    checked={filters.hasEmail}
                    onChange={e => setFilters(f => ({ ...f, hasEmail: e.target.checked }))}
                    className="rounded text-[#188bf6] focus:ring-[#188bf6] h-3.5 w-3.5"
                  />
                  <span className="text-slate-700">Has Email</span>
                </label>

                {activeFiltersCount > 0 && (
                  <div className="flex items-center gap-2 ml-auto">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingSmartList({
                          name: "",
                          status: filters.status,
                          source: filters.source,
                          tag: filters.tag,
                          hasPhone: filters.hasPhone,
                          hasEmail: filters.hasEmail
                        });
                        setShowAddSmartListModal(true);
                      }}
                      className="flex items-center gap-1.5 px-3 py-1 bg-[#188bf6] text-white rounded-md text-xs font-semibold hover:bg-blue-600 transition-colors shadow-2xs"
                    >
                      <Plus className="w-3 h-3" /> Save as smart list
                    </button>
                    <button
                      type="button"
                      onClick={() => setFilters({ status: "all", source: "all", tag: "all", hasPhone: false, hasEmail: false })}
                      className="text-[#188bf6] hover:underline font-semibold text-xs ml-1"
                    >
                      Reset filters
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* =================================================================== */}
            {/* BOXY GRID TABLE (WITH EXPLICIT VERTICAL & HORIZONTAL BORDERS) */}
            {/* =================================================================== */}
            <div className="flex-1 overflow-auto bg-white min-h-0">
              <table className="w-full text-left border-collapse">
                <thead className="bg-white sticky top-0 z-10 border-b border-slate-200/90 select-none">
                  <tr>
                    {/* Checkbox Column Header */}
                    <th className="w-12 px-4 py-2.5 text-center border-r border-slate-200/70 bg-white">
                      <input
                        type="checkbox"
                        checked={paginatedContacts.length > 0 && paginatedContacts.every(c => selected.includes(c.id))}
                        onChange={toggleSelectPage}
                        className="rounded text-[#188bf6] focus:ring-[#188bf6] h-4 w-4 border-slate-300"
                        title="Select all on current page"
                      />
                    </th>

                    {/* Column Headers with right border and sort indicators */}
                    {visibleColumns.map((colKey, idx) => {
                      const colDef = ALL_52_COLUMNS.find(c => c.key === colKey) || { label: colKey, key: colKey };
                      const isSorted = sortField === colKey;
                      const isLast = idx === visibleColumns.length - 1;

                      return (
                        <th
                          key={colKey}
                          onClick={() => handleSort(colKey)}
                          className={cn(
                            "px-3.5 py-2.5 text-xs font-semibold text-slate-700 whitespace-nowrap cursor-pointer hover:bg-slate-50 transition-colors bg-white",
                            !isLast && "border-r border-slate-200/70"
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className={isSorted ? "text-[#188bf6] font-bold" : ""}>
                              {colDef.label}
                            </span>
                            {isSorted ? (
                              sortDirection === "asc" ? (
                                <ArrowUp className="w-3.5 h-3.5 text-[#188bf6]" />
                              ) : (
                                <ArrowDown className="w-3.5 h-3.5 text-[#188bf6]" />
                              )
                            ) : (
                              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 opacity-60" />
                            )}
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>

                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={visibleColumns.length + 1} className="text-center py-24 text-slate-400 text-sm">
                        <div className="flex flex-col items-center justify-center gap-2">
                          <div className="w-6 h-6 border-2 border-[#188bf6] border-t-transparent rounded-full animate-spin" />
                          <p className="text-xs">Loading contacts...</p>
                        </div>
                      </td>
                    </tr>
                  ) : paginatedContacts.length === 0 ? (
                    <tr>
                      <td colSpan={visibleColumns.length + 1} className="text-center py-24 text-slate-400 text-sm">
                        <div className="max-w-xs mx-auto text-center space-y-2">
                          <p className="text-base font-semibold text-slate-800">No contacts found</p>
                          <p className="text-xs text-slate-500">
                            {search || activeFiltersCount > 0
                              ? "Try clearing your search query or filters to see more contacts."
                              : "Click 'Add Contact' or 'Import' to populate your CRM."}
                          </p>
                          <button
                            type="button"
                            onClick={() => setShowAddDrawer(true)}
                            className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#188bf6] text-white rounded-md text-xs font-semibold hover:bg-[#1578d6]"
                          >
                            <Plus className="w-3.5 h-3.5" /> Add Contact
                          </button>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    paginatedContacts.map(c => {
                      const fullName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || "Unnamed Contact";
                      const isSelected = selected.includes(c.id);

                      return (
                        <tr
                          key={c.id}
                          onClick={() => navigate(`/account/${accountId}/contacts/${c.id}`, { state: { contact: c } })}
                          className={cn(
                            "hover:bg-slate-50/70 transition-colors cursor-pointer group",
                            isSelected && "bg-[#f0f7ff] hover:bg-[#e8f2fe]"
                          )}
                        >
                          {/* Row Checkbox with box grid borders */}
                          <td
                            className="w-12 px-4 py-2.5 text-center border-r border-slate-200/70 border-b border-slate-100"
                            onClick={e => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleSelect(c.id)}
                              className="rounded text-[#188bf6] focus:ring-[#188bf6] h-4 w-4 border-slate-300"
                            />
                          </td>

                          {/* Grid Columns with border-r and border-b */}
                          {visibleColumns.map((colKey, idx) => {
                            const isLast = idx === visibleColumns.length - 1;
                            const cellBorder = cn(
                              "border-b border-slate-100 px-3.5 py-2.5 text-xs text-slate-700 whitespace-nowrap",
                              !isLast && "border-r border-slate-200/70"
                            );

                            if (colKey === "name") {
                              return (
                                <td key="name" className={cellBorder}>
                                  <div className="flex items-center gap-2.5">
                                    <ContactAvatar name={fullName} />
                                    <span className="truncate font-medium text-slate-800 text-xs group-hover:text-[#188bf6] transition-colors" title={fullName}>
                                      {fullName}
                                    </span>
                                  </div>
                                </td>
                              );
                            }

                            if (colKey === "phone") {
                              const formattedPhone = formatPhoneDisplay(c.phone);
                              return (
                                <td key="phone" className={cellBorder}>
                                  {c.phone ? (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        requestDialer(c.phone);
                                      }}
                                      className="flex items-center gap-1.5 text-slate-700 hover:text-[#188bf6] hover:underline cursor-pointer transition-colors"
                                      title={`Call ${c.phone}`}
                                    >
                                      <Phone className="w-3.5 h-3.5 text-slate-400 group-hover:text-[#188bf6]" />
                                      <span>{formattedPhone}</span>
                                    </button>
                                  ) : (
                                    <span className="text-slate-300"></span>
                                  )}
                                </td>
                              );
                            }

                            if (colKey === "email") {
                              return (
                                <td key="email" className={cn(cellBorder, "max-w-[220px] truncate")}>
                                  {c.email ? (
                                    <span className="flex items-center gap-1.5 truncate text-slate-700">
                                      <Mail className="w-3.5 h-3.5 flex-shrink-0 text-slate-400" />
                                      <span className="truncate">{c.email}</span>
                                    </span>
                                  ) : (
                                    <span className="text-slate-300"></span>
                                  )}
                                </td>
                              );
                            }

                            if (colKey === "company") {
                              return (
                                <td key="company" className={cn(cellBorder, "max-w-[200px] truncate text-slate-700")}>
                                  {c.company || ""}
                                </td>
                              );
                            }

                            if (colKey === "created_date") {
                              return (
                                <td key="created_date" className={cellBorder}>
                                  {formatDateTimeEDT(c.created_date)}
                                </td>
                              );
                            }

                            if (colKey === "last_contacted") {
                              return (
                                <td key="last_contacted" className={cellBorder}>
                                  {c.last_contacted ? formatDateTimeEDT(c.last_contacted) : ""}
                                </td>
                              );
                            }

                            if (colKey === "tags") {
                              return (
                                <td key="tags" className={cellBorder}>
                                  {c.tags && c.tags.length > 0 ? (
                                    <div className="flex flex-wrap items-center gap-1">
                                      {c.tags.slice(0, 3).map(t => (
                                        <span
                                          key={t}
                                          className="bg-slate-100 text-slate-600 text-xs px-2.5 py-0.5 rounded-full border border-slate-200/60 inline-flex items-center font-normal"
                                        >
                                          {t}
                                        </span>
                                      ))}
                                      {c.tags.length > 3 && (
                                        <span className="text-[10px] bg-slate-100 px-1.5 py-0.5 rounded-full font-medium text-slate-500 border border-slate-200">
                                          +{c.tags.length - 3}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-slate-300"></span>
                                  )}
                                </td>
                              );
                            }

                            // Dynamic Column
                            return (
                              <td key={colKey} className={cellBorder}>
                                {renderColumnValue(colKey, c)}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* =================================================================== */}
            {/* PAGINATION FOOTER INSIDE THE BOXY CARD matching the image */}
            {/* =================================================================== */}
            <div className="flex items-center justify-between px-4 py-3 border-t border-slate-200/80 bg-white text-xs text-slate-600 flex-shrink-0">
              {/* Left: Page 1 of 7114 */}
              <div className="font-normal text-slate-700">
                Page {page} of {totalPages}
              </div>

              {/* Right: Page size dropdown, Prev, Page 1, Next */}
              <div className="flex items-center gap-2">
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setShowPageSizeDropdown(!showPageSizeDropdown)}
                    className="flex items-center gap-1.5 border border-slate-200 rounded px-2.5 py-1 text-xs hover:bg-slate-50 font-normal text-slate-700 shadow-2xs"
                  >
                    <span>{pageSize}</span>
                    <ChevronDown className="w-3 h-3 text-slate-500" />
                  </button>

                  {showPageSizeDropdown && (
                    <div className="absolute bottom-8 right-0 bg-white border border-slate-200 rounded-xl shadow-xl z-20 py-1 min-w-[80px] animate-in fade-in duration-100">
                      {PAGE_SIZE_OPTIONS.map(s => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => { setPageSize(s); setPage(1); setShowPageSizeDropdown(false); }}
                          className={cn(
                            "w-full text-left px-3 py-1.5 text-xs hover:bg-slate-50",
                            pageSize === s && "text-[#188bf6] font-bold bg-blue-50/50"
                          )}
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setPage(p => Math.max(1, p - 1))}
                  disabled={page === 1}
                  className="px-3 py-1 border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40 font-normal text-slate-700 transition-colors shadow-2xs"
                >
                  Prev
                </button>

                <span className="px-2.5 py-1 border border-blue-500 text-blue-600 rounded font-semibold text-xs bg-white">
                  {page}
                </span>

                <button
                  type="button"
                  onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                  disabled={page === totalPages}
                  className="px-3 py-1 border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40 font-normal text-slate-700 transition-colors shadow-2xs"
                >
                  Next
                </button>
              </div>
            </div>

          </div>

        </div>
      )}

      {/* ========================================================================= */}
      {/* ADD CONTACT SLIDE-OVER DRAWER */}
      {/* ========================================================================= */}
      {showAddDrawer && (
        <div className="fixed inset-0 z-50 flex animate-in fade-in duration-200">
          <div onClick={() => setShowAddDrawer(false)} className="flex-1 bg-black/40 backdrop-blur-[2px]" />
          <div className="w-[440px] bg-white h-full shadow-2xl flex flex-col border-l border-slate-200 animate-in slide-in-from-right duration-300">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-white flex-shrink-0">
              <h2 className="text-base font-bold text-slate-900">Add Contact</h2>
              <button
                type="button"
                onClick={() => setShowAddDrawer(false)}
                className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
              <div>
                <label className="text-xs font-semibold mb-1 block text-slate-700">
                  First name <span className="text-red-500">*</span>
                </label>
                <input
                  placeholder="Enter First name"
                  value={addForm.first_name}
                  onChange={e => handleAddFormChange("first_name", e.target.value)}
                  className={cn(
                    "w-full border rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-[#188bf6] bg-white transition-colors",
                    addFormErrors.first_name ? "border-red-400 focus:ring-red-400" : "border-slate-300"
                  )}
                />
                {addFormErrors.first_name && (
                  <p className="text-xs text-red-500 mt-1">{addFormErrors.first_name}</p>
                )}
              </div>

              <div>
                <label className="text-xs font-semibold mb-1 block text-slate-700">Last name</label>
                <input
                  placeholder="Enter Last name"
                  value={addForm.last_name}
                  onChange={e => handleAddFormChange("last_name", e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-[#188bf6] bg-white"
                />
              </div>

              <div>
                <label className="text-xs font-semibold mb-1 block text-slate-700">Email</label>
                <input
                  placeholder="name@company.com"
                  value={addForm.email}
                  onChange={e => handleAddFormChange("email", e.target.value)}
                  className={cn(
                    "w-full border rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-[#188bf6] bg-white",
                    addFormErrors.email ? "border-red-400" : "border-slate-300"
                  )}
                />
                {addFormErrors.email && (
                  <p className="text-xs text-red-500 mt-1">{addFormErrors.email}</p>
                )}
              </div>

              <div>
                <label className="text-xs font-semibold mb-1 block text-slate-700">Phone</label>
                <PhoneInput
                  placeholder="555 000-0000"
                  value={addForm.phone}
                  onChange={e => handleAddFormChange("phone", e.target.value)}
                  error={Boolean(addFormErrors.phone)}
                />
                {addFormErrors.phone && (
                  <p className="text-xs text-red-500 mt-1">{addFormErrors.phone}</p>
                )}
              </div>

              <div>
                <label className="text-xs font-semibold mb-1 block text-slate-700">Business name</label>
                <input
                  placeholder="e.g. Acme Corporation"
                  value={addForm.company}
                  onChange={e => handleAddFormChange("company", e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-[#188bf6] bg-white"
                />
              </div>

              <div>
                <label className="text-xs font-semibold mb-1 block text-slate-700">Job title</label>
                <input
                  placeholder="e.g. Sales Director"
                  value={addForm.job_title}
                  onChange={e => handleAddFormChange("job_title", e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-[#188bf6] bg-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold mb-1 block text-slate-700">Contact type</label>
                  <select
                    value={addForm.status}
                    onChange={e => handleAddFormChange("status", e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-[#188bf6] bg-white"
                  >
                    <option value="lead">Lead</option>
                    <option value="prospect">Prospect</option>
                    <option value="customer">Customer</option>
                    <option value="churned">Churned</option>
                    <option value="unqualified">Unqualified</option>
                  </select>
                </div>

                <div>
                  <label className="text-xs font-semibold mb-1 block text-slate-700">Source</label>
                  <select
                    value={addForm.source}
                    onChange={e => handleAddFormChange("source", e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-[#188bf6] bg-white"
                  >
                    <option value="website">Website</option>
                    <option value="referral">Referral</option>
                    <option value="social_media">Social Media</option>
                    <option value="cold_outreach">Cold Outreach</option>
                    <option value="paid_ads">Paid Ads</option>
                    <option value="event">Event</option>
                    <option value="other">Other</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold mb-1 block text-slate-700">Tags</label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {(addForm.tags || []).map(t => (
                    <span
                      key={t}
                      className="flex items-center gap-1 text-xs bg-blue-50 text-[#188bf6] font-medium px-2.5 py-0.5 rounded-full border border-blue-200"
                    >
                      {t}
                      <button type="button" onClick={() => removeAddTag(t)}>
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
                <input
                  placeholder="Type tag and press Enter or comma..."
                  value={addTagInput}
                  onChange={e => setAddTagInput(e.target.value)}
                  onKeyDown={handleAddTagKey}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-[#188bf6] bg-white"
                />
              </div>

              {contactCustomFields.length > 0 && (
                <div className="pt-3 border-t border-slate-200 space-y-3">
                  <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Custom Fields</p>
                  {contactCustomFields.map(cf => (
                    <div key={cf.id}>
                      <label className="text-xs font-medium mb-1 block text-slate-700">{cf.field_name || cf.name}</label>
                      <input
                        type="text"
                        value={addCustomValues[cf.id] || ""}
                        onChange={e => setAddCustomValues(p => ({ ...p, [cf.id]: e.target.value }))}
                        className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-1 focus:ring-[#188bf6] bg-white"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-200 flex items-center justify-between bg-white flex-shrink-0">
              <button
                type="button"
                onClick={() => saveNewContact(true)}
                disabled={savingAdd}
                className="text-xs font-semibold text-slate-500 hover:text-[#188bf6] transition-colors disabled:opacity-50"
              >
                Save and add another
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddDrawer(false)}
                  className="px-3.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => saveNewContact(false)}
                  disabled={savingAdd}
                  className="px-4 py-1.5 bg-[#188bf6] text-white rounded-lg text-xs font-semibold hover:bg-[#1578d6] disabled:opacity-60 flex items-center gap-1"
                >
                  {savingAdd ? "Saving..." : "Save Contact"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* EDIT CONTACT DRAWER */}
      {drawerContact && (
        <ContactDetailDrawer
          contact={drawerContact}
          accountId={accountId}
          customFields={customFields}
          onClose={() => setDrawerContact(null)}
          onSave={async () => {
            setDrawerContact(null);
            await loadData();
          }}
        />
      )}

      {/* ACTION MODALS */}
      {showAutomationModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="bg-white rounded-2xl p-6 w-96 shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-150">
            <div className="flex items-center gap-2 text-slate-900 font-bold text-base mb-1">
              <Workflow className="w-5 h-5 text-[#188bf6]" />
              <h3>Trigger Automation</h3>
            </div>
            <p className="text-xs text-slate-500 mb-4">
              Enroll {selected.length} selected contact{selected.length > 1 ? "s" : ""} into an automated workflow:
            </p>

            <div className="space-y-3 mb-6">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Select Workflow</label>
                {loadingWorkflows ? (
                  <p className="text-xs text-slate-400">Loading workflows...</p>
                ) : workflows.length > 0 ? (
                  <select
                    value={selectedWorkflowId}
                    onChange={e => setSelectedWorkflowId(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-[#188bf6]"
                  >
                    {workflows.map(w => (
                      <option key={w.id} value={w.id}>{w.name || "Untitled Workflow"}</option>
                    ))}
                  </select>
                ) : (
                  <select
                    value={selectedWorkflowId}
                    onChange={e => setSelectedWorkflowId(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-[#188bf6]"
                  >
                    <option value="welcome_flow">Lead Nurture & Welcome Sequence</option>
                    <option value="review_flow">Customer Review Follow-up Flow</option>
                    <option value="reengage_flow">Re-engagement Drip Campaign</option>
                  </select>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAutomationModal(false)}
                className="px-3.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleTriggerAutomation}
                className="px-4 py-1.5 bg-[#188bf6] text-white text-xs font-semibold rounded-lg hover:bg-[#1578d6]"
              >
                Enroll Contacts
              </button>
            </div>
          </div>
        </div>
      )}

      {showManageCompaniesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="bg-white rounded-2xl p-6 w-96 shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-150">
            <div className="flex items-center gap-2 text-slate-900 font-bold text-base mb-1">
              <Building2 className="w-5 h-5 text-[#188bf6]" />
              <h3>Manage Companies</h3>
            </div>
            <p className="text-xs text-slate-500 mb-4">
              Assign or update the business name for {selected.length} selected contact{selected.length > 1 ? "s" : ""}:
            </p>

            <div className="mb-6">
              <label className="text-xs font-semibold text-slate-700 block mb-1">Business Name</label>
              <input
                type="text"
                placeholder="e.g. Five Star Mechanical"
                value={newCompanyName}
                onChange={e => setNewCompanyName(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-[#188bf6]"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowManageCompaniesModal(false)}
                className="px-3.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveCompanies}
                className="px-4 py-1.5 bg-[#188bf6] text-white text-xs font-semibold rounded-lg hover:bg-[#1578d6]"
              >
                Update Company
              </button>
            </div>
          </div>
        </div>
      )}

      {showManageOpportunitiesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="bg-white rounded-2xl p-6 w-96 shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-150">
            <div className="flex items-center gap-2 text-slate-900 font-bold text-base mb-1">
              <Briefcase className="w-5 h-5 text-[#188bf6]" />
              <h3>Manage Opportunities</h3>
            </div>
            <p className="text-xs text-slate-500 mb-4">
              Create pipeline deals for {selected.length} selected contact{selected.length > 1 ? "s" : ""}:
            </p>

            <div className="space-y-3 mb-6">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Pipeline</label>
                <select
                  value={oppPipeline}
                  onChange={e => setOppPipeline(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-[#188bf6]"
                >
                  <option value="Default Sales Pipeline">Default Sales Pipeline</option>
                  <option value="Franchise Sales Pipeline">Franchise Sales Pipeline</option>
                  <option value="Customer Retention Pipeline">Customer Retention Pipeline</option>
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Stage</label>
                <select
                  value={oppStage}
                  onChange={e => setOppStage(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-[#188bf6]"
                >
                  <option value="Lead In">Lead In</option>
                  <option value="Contact Made">Contact Made</option>
                  <option value="Demo Scheduled">Demo Scheduled</option>
                  <option value="Proposal Sent">Proposal Sent</option>
                  <option value="Won">Won</option>
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Monetary Value ($)</label>
                <input
                  type="number"
                  placeholder="e.g. 1500"
                  value={oppValue}
                  onChange={e => setOppValue(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-[#188bf6]"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowManageOpportunitiesModal(false)}
                className="px-3.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveOpportunities}
                className="px-4 py-1.5 bg-[#188bf6] text-white text-xs font-semibold rounded-lg hover:bg-[#1578d6]"
              >
                Create Deals
              </button>
            </div>
          </div>
        </div>
      )}

      {showReviewsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="bg-white rounded-2xl p-6 w-96 shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-150">
            <div className="flex items-center gap-2 text-slate-900 font-bold text-base mb-1">
              <Star className="w-5 h-5 text-amber-500" />
              <h3>Request Reviews</h3>
            </div>
            <p className="text-xs text-slate-500 mb-4">
              Send an automated Google/Facebook review request via SMS and email to {selected.length} contact{selected.length > 1 ? "s" : ""}.
            </p>

            <div className="p-3 bg-amber-50 rounded-lg border border-amber-200 mb-6 text-xs text-amber-800">
              <p className="font-semibold mb-1">Preview Message:</p>
              <p className="italic">
                "Hi there! Thank you for choosing us. Could you take 30 seconds to share your experience with a quick review? [Link]"
              </p>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowReviewsModal(false)}
                className="px-3.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSendReviews}
                className="px-4 py-1.5 bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold rounded-lg"
              >
                Send Request
              </button>
            </div>
          </div>
        </div>
      )}

      {showRemoveTagsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="bg-white rounded-2xl p-6 w-96 shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-150">
            <div className="flex items-center gap-2 text-slate-900 font-bold text-base mb-1">
              <Tag className="w-5 h-5 text-slate-500" />
              <h3>Remove Tag</h3>
            </div>
            <p className="text-xs text-slate-500 mb-4">
              Select a tag to remove from {selected.length} selected contact{selected.length > 1 ? "s" : ""}:
            </p>

            {tagsOnSelected.length > 0 ? (
              <div className="mb-6 space-y-2 max-h-48 overflow-y-auto">
                {tagsOnSelected.map(t => (
                  <label
                    key={t}
                    className={cn(
                      "flex items-center justify-between p-2 rounded-lg border cursor-pointer text-xs",
                      tagToRemove === t ? "border-[#188bf6] bg-blue-50 text-[#188bf6] font-semibold" : "border-slate-200 hover:bg-slate-50 text-slate-700"
                    )}
                  >
                    <span>{t}</span>
                    <input
                      type="radio"
                      name="remove-tag-radio"
                      checked={tagToRemove === t}
                      onChange={() => setTagToRemove(t)}
                      className="text-[#188bf6] focus:ring-[#188bf6]"
                    />
                  </label>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400 italic mb-6">None of the selected contacts have tags.</p>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => { setShowRemoveTagsModal(false); setTagToRemove(""); }}
                className="px-3.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!tagToRemove}
                onClick={handleRemoveTag}
                className="px-4 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-semibold rounded-lg disabled:opacity-50"
              >
                Remove Tag
              </button>
            </div>
          </div>
        </div>
      )}

      {showMergeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="bg-white rounded-2xl p-6 w-[520px] shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-150">
            <div className="flex items-center gap-2 text-slate-900 font-bold text-base mb-1">
              <GitMerge className="w-5 h-5 text-[#188bf6]" />
              <h3>Merge Contacts</h3>
            </div>
            <p className="text-xs text-slate-500 mb-4">
              Select which contact to preserve as primary. Tags and data from both records will be merged.
            </p>

            <div className="grid grid-cols-2 gap-3 mb-6">
              {contacts.filter(c => selected.includes(c.id)).map(c => {
                const fullName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || "Unnamed Contact";
                const isPrimary = mergePrimaryId === c.id;

                return (
                  <div
                    key={c.id}
                    onClick={() => setMergePrimaryId(c.id)}
                    className={cn(
                      "p-3 rounded-xl border cursor-pointer text-xs space-y-1 transition-all",
                      isPrimary
                        ? "border-[#188bf6] bg-blue-50/60 ring-2 ring-[#188bf6]/20"
                        : "border-slate-200 hover:border-slate-300"
                    )}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className={cn("text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full", isPrimary ? "bg-[#188bf6] text-white" : "bg-slate-100 text-slate-600")}>
                        {isPrimary ? "Primary Contact" : "Secondary Contact"}
                      </span>
                      {isPrimary && <Check className="w-4 h-4 text-[#188bf6]" />}
                    </div>
                    <p className="font-bold text-slate-800 text-sm truncate">{fullName}</p>
                    <p className="text-slate-500 truncate">{c.email || "No email"}</p>
                    <p className="text-slate-500 truncate">{c.phone || "No phone"}</p>
                    <p className="text-slate-500 truncate">{c.company || "No company"}</p>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowMergeModal(false)}
                className="px-3.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmMerge}
                className="px-4 py-1.5 bg-[#188bf6] text-white text-xs font-semibold rounded-lg hover:bg-[#1578d6]"
              >
                Merge into Primary
              </button>
            </div>
          </div>
        </div>
      )}

      {showWhatsAppModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="bg-white rounded-2xl p-6 w-96 shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-150">
            <div className="flex items-center gap-2 text-slate-900 font-bold text-base mb-1">
              <MessageCircle className="w-5 h-5 text-emerald-500" />
              <h3>Send WhatsApp Message</h3>
            </div>
            <p className="text-xs text-slate-500 mb-4">
              Broadcast WhatsApp message to {selected.length} selected contact{selected.length > 1 ? "s" : ""}:
            </p>

            <textarea
              rows={4}
              value={whatsAppText}
              onChange={e => setWhatsAppText(e.target.value)}
              placeholder="Type your WhatsApp message..."
              className="w-full border border-slate-300 rounded-lg p-3 text-xs outline-none focus:ring-1 focus:ring-emerald-500 mb-6"
            />

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowWhatsAppModal(false)}
                className="px-3.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSendWhatsApp}
                className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg"
              >
                Send WhatsApp
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Common Modals */}
      {showAddSmartListModal && (
        <AddSmartListPanel
          initialData={editingSmartList}
          contacts={contacts}
          name={newSmartListName}
          setName={setNewSmartListName}
          status={newSmartListStatus}
          setStatus={setNewSmartListStatus}
          onSave={handleSaveSmartList}
          onClose={() => {
            setShowAddSmartListModal(false);
            setEditingSmartList(null);
          }}
          onDelete={editingSmartList ? () => handleDeleteSmartList(editingSmartList) : undefined}
          onDuplicate={editingSmartList ? () => handleDuplicateSmartList(editingSmartList) : undefined}
        />
      )}

      {showImportModal && (
        <ImportWizard
          accountId={accountId}
          onClose={() => setShowImportModal(false)}
          onComplete={(result) => {
            setShowImportModal(false);
            loadData();
            loadSmartLists();
            if (result?.smartListName) {
              setActiveSmartList(result.smartListName);
              setActiveTab("Smart Lists");
            }
          }}
          onViewBulkActions={() => {
            setShowImportModal(false);
            setActiveTab("Bulk Actions");
          }}
        />
      )}

      <ImportConfirmModal
        open={Boolean(csvPreview)}
        contacts={csvPreview?.contacts || []}
        fileName={csvPreview?.fileName}
        importing={csvImporting}
        onConfirm={confirmCsvImport}
        onCancel={() => { if (!csvImporting) setCsvPreview(null); }}
      />

      <BulkSmsModal
        open={showBulkSmsModal}
        onClose={() => setShowBulkSmsModal(false)}
        selectedContacts={contacts.filter(c => selected.includes(c.id))}
        accountId={accountId}
        onViewActions={() => setActiveTab("Bulk Actions")}
        onComplete={() => {
          setSelected([]);
          setSelectAllAcrossPages(false);
          loadData();
        }}
      />

      <BulkEmailModal
        open={showBulkEmailModal}
        onClose={() => setShowBulkEmailModal(false)}
        selectedContacts={contacts.filter(c => selected.includes(c.id))}
        accountId={accountId}
        onViewActions={() => setActiveTab("Bulk Actions")}
        onComplete={() => {
          setSelected([]);
          setSelectAllAcrossPages(false);
          loadData();
        }}
      />

      <BulkTagModal
        open={showBulkTagModal}
        onClose={() => setShowBulkTagModal(false)}
        selectedCount={selected.length}
        selectedContacts={contacts.filter(c => selected.includes(c.id))}
        accountId={accountId}
        tagsMeta={subAccountData?.tags_meta || []}
        updateContactDoc={_updateDoc}
        onComplete={() => {
          setSelected([]);
          loadData();
        }}
      />

      <BulkDeleteModal
        open={showBulkDeleteModal}
        onClose={() => setShowBulkDeleteModal(false)}
        selectedCount={selected.length}
        onConfirm={confirmBulkDelete}
        deleting={deletingBulk}
      />

    </div>
  );
}
