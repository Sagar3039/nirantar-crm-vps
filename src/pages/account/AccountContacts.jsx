import { db, auth } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser, hasSubPermission } from "@/lib/permissions";
import { useParams, useNavigate, useLocation, useOutletContext, Link } from "react-router-dom";
import { useEffect, useState, useRef, useMemo, useCallback } from "react";
import { requestDialer } from "@/lib/dialerStore";
import {
  Plus, Search, Download, Settings2, SlidersHorizontal,
  ArrowUpDown, ArrowUp, ArrowDown, ChevronDown,
  Phone, Mail, X, Trash2, Tag, MessageSquare, Filter, UserPlus,
  Columns3, Upload, Workflow, Star, Building2, Briefcase,
  GitMerge, MessageCircle, MoreHorizontal, Check, Pencil, RefreshCw,
  ChevronLeft, ChevronRight, Users, Lock
} from "lucide-react";
import { Page, PageHeader, PageTabs, EmptyState, Section, Toolbar } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import ContactDetailDrawer from "@/components/ContactDetailDrawer";
import AddSmartListPanel from "@/components/contacts/AddSmartListPanel";
import ImportConfirmModal from "@/components/contacts/ImportConfirmModal";
import ImportWizard from "@/components/contacts/ImportWizard";
import BulkSmsModal from "@/components/contacts/BulkSmsModal";
import BulkEmailModal from "@/components/contacts/BulkEmailModal";
import BulkWhatsAppModal from "@/components/whatsapp/BulkWhatsAppModal";
import BulkTagModal from "@/components/contacts/BulkTagModal";
import BulkDeleteModal from "@/components/contacts/BulkDeleteModal";
import SmartListsView from "@/components/contacts/tabs/SmartListsView";
import BulkActionsView from "@/components/contacts/tabs/BulkActionsView";
import TasksView from "@/components/contacts/tabs/TasksView";
import CompaniesView from "@/components/contacts/tabs/CompaniesView";
import CustomFieldsTab from "@/components/contacts/CustomFieldsTab";
import PhoneInput from "@/components/ui/phone-input";
import { runBackgroundImport } from "@/lib/backgroundImport";
import {
  parseContactsCsvFile,
  exportContactsToCsv,
  downloadCsvFile,
  saveBlob
} from "@/utils/csvHelper";
import { validateContactForm, addTagsCaseInsensitive, checkContactDuplicates, withPendingTag } from "@/utils/validation";
import TagSuggestInput from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import { followBulkAction, startDealsJob, useSubAccountTimeZone } from "@/lib/bulkActions";
import { createContact, startContactsJob } from "@/lib/contactsWrite";
import BulkScheduleFields from "@/components/bulk/BulkScheduleFields";
import { buildSchedulePayload, defaultScheduleForm, validateScheduleForm } from "@/lib/bulkScheduleModel";
import { collection, query, where, onSnapshot } from "firebase/firestore";
import { _getDocs, _listDocs, _addDoc, _updateDoc, _deleteDoc, _getDoc } from "@/lib/firestoreCrud";
import { accountOnVps, vpsWatch } from "@/lib/vpsRecords";
import { confirmAction } from "@/components/app/confirm";
import { sendReviewRequest, listAssignees } from "@/lib/crmApi";
import { assigneeLabel } from "@/lib/assignees";
import { currencyFor, formatMoney } from "@/lib/pipelineOps";
import { buildFieldCatalog, countConditions } from "@/lib/smartListFilter";
import SmartListConditions from "@/components/contacts/SmartListConditions";
import { columnsStorageKey, contactDndLabel, isTrackedContactColumn, restoreColumns, smartListChanges, smartListUpdate } from "@/lib/contactListModel";
import { findDuplicateGroups } from "@/lib/crmModel";
import MergeContactsDialog from "@/components/contacts/MergeContactsDialog";
import DuplicatesView from "@/components/contacts/tabs/DuplicatesView";
import RecycleBinView from "@/components/contacts/tabs/RecycleBinView";
import LastActivityCell from "@/components/contacts/LastActivityCell";
import { stripServerContactFields, toMillis } from "@/lib/lastActivity";
import { SMALL_ACCOUNT_MAX, countContacts, findContactsByKeys, forgetContactCount, latestActivities, loadAccountContacts } from "@/lib/contactsData";
import { filterContacts, sortContacts } from "@/lib/contactListLocal";
import { serverSpec } from "@/lib/contactListQuery";
import { fetchCompactContacts, fetchFullContacts, queryContactFacets, queryContactIds, warmContacts } from "@/lib/contactsServer";
import { MAX_RECIPIENTS } from "@/lib/bulkMessagingModel";
import { useLargeContacts } from "@/components/contacts/useLargeContacts";
import { jobFiltersFor, pgDownloadExport, pgStartContactsJob, usesPostgres } from "@/lib/contactsApi";

// _getDocs / _addDoc / ... from src/lib/firestoreCrud.js: Firestore as before (with the audit stamp), and the VPS API for
// the collections it serves when the sub-account is on the VPS (smart lists, workflows, pipelines, custom fields, ...).

// Neutral initials avatar: one surface, one ink. No per-name colours.
function ContactAvatar({ name = "", size = "sm" }) {
  const initials = name
    .trim()
    .split(/\s+/)
    .map(n => n[0])
    .filter(Boolean)
    .join("")
    .slice(0, 2)
    .toUpperCase() || "C";

  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center rounded-full border border-line bg-surface-3 font-medium text-ink-2",
        size === "sm" ? "h-6 w-6 text-[10.5px]" : "h-8 w-8 text-[12px]"
      )}
    >
      {initials}
    </span>
  );
}

// Shared class strings for hand-rolled controls on this screen.
const FIELD = "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13.5px] text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] hover:border-line-3 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";
const LABEL = "mb-1.5 block text-[12.5px] font-medium text-ink-2";
const MENU = "absolute z-40 rounded-xl border border-line-2 bg-surface-2 p-1 shadow-[0_12px_32px_var(--shade-45)]";
const MENU_ITEM = "flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-ink-2 transition-colors hover:bg-surface-4 hover:text-ink focus-visible:outline-none focus-visible:bg-surface-4 [&>svg]:h-3.5 [&>svg]:w-3.5 [&>svg]:shrink-0 [&>svg]:text-ink-3";
const MENU_SEP = "my-1 h-px bg-line";
const CHECKBOX = "h-3.5 w-3.5 cursor-pointer rounded border-line-2 accent-[#2563eb]";

/** Centered dialog shell used by the bulk-action modals on this screen. */
function ContactsDialog({ title, description, children, footer, onClose, width = "max-w-md" }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div aria-hidden="true" onClick={onClose} className="absolute inset-0 bg-black/60" />
      <div role="dialog" aria-modal="true" aria-label={title} className={cn("relative w-full rounded-xl border border-line-2 bg-surface-1 shadow-[0_24px_64px_var(--shade-50)] animate-in fade-in zoom-in-95 duration-150", width)}>
        <div className="flex items-start justify-between gap-4 px-5 pt-5">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
            {description && <p className="mt-1 text-[13px] text-ink-3">{description}</p>}
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="-mr-1.5 -mt-1 grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink">
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
        <div className="px-5 py-4">{children}</div>
        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>
      </div>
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
  { key: "name", label: "Name", defaultVisible: true, sortable: true },
  { key: "phone", label: "Phone", defaultVisible: true, sortable: true },
  { key: "email", label: "Email", defaultVisible: true, sortable: true },
  { key: "company", label: "Business", defaultVisible: true, sortable: true },
  { key: "created_date", label: "Created", defaultVisible: true, sortable: true },
  // Kept by the server (functions/src/lib/lastActivity.js); older contacts fall back to their legacy fields.
  { key: "last_activity_at", label: "Last Activity", defaultVisible: true, sortable: true },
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

// Columns no code path writes yet (per-channel call / SMS / email stats, note / task counts, profile fields with no
// input anywhere) showed "—" for every contact. They stay defined, but are hidden until a writer exists
// (contactListModel.UNTRACKED_CONTACT_COLUMNS; see docs/audit/FIELD_SWEEP_2026-11-22.md).
const CONTACT_COLUMNS = ALL_52_COLUMNS.filter((c) => isTrackedContactColumn(c.key));

const DEFAULT_VISIBLE_KEYS = ["name", "phone", "email", "company", "created_date", "last_activity_at", "tags"];

export default function AccountContacts() {
  const { accountId } = useParams();
  // My Staff > Contacts checkboxes for THIS sub-account (the rules and functions enforce them too).
  const { user: authUser } = useAuth();
  const scopedUser = getScopedUser(authUser, accountId);
  const canImport = hasSubPermission(scopedUser, "contacts", "import_contacts");
  const canExport = hasSubPermission(scopedUser, "contacts", "export_contacts");
  const canBulk = hasSubPermission(scopedUser, "contacts", "bulk_actions");
  // Recycle Bin: whoever may delete contacts may see and restore them; only admins here delete them forever
  // (SubAccountLayout says who is an admin; functions/src/recycleBin checks both again).
  const isAccountAdmin = Boolean(useOutletContext()?.subAccountAccess?.isAdmin || authUser?.isPlatformAdmin || scopedUser?.isSubAccountAdmin);
  const canDeleteContacts = isAccountAdmin || hasSubPermission(scopedUser, "contacts", "delete_contacts");
  const denied =(what) => toast.error(`You don't have permission to ${what}. Ask an admin to change your role.`);
  // Locked actions stay visible (with a lock) so people know they exist and can ask for them.
  const lockReason = scopedUser?.isViewer ? "Viewers can look but not change anything." : undefined;
  const lockedTitle = (label) => `Locked - ask an admin for '${label}'`;
  const lockedMenuItem = (key, Icon, text, label) => (
    <button key={key} role="menuitem" type="button" disabled aria-disabled="true" title={lockedTitle(label)} className={cn(MENU_ITEM, "cursor-not-allowed opacity-50 hover:bg-transparent hover:text-ink-2")}>
      <Icon aria-hidden="true" /> {text} <Lock aria-hidden="true" className="ml-auto" /><span className="sr-only">(locked)</span>
    </button>
  );
  const navigate = useNavigate();
  const location = useLocation();

  // Core Data
  // A small sub-account: every contact. A large one (over SMALL_ACCOUNT_MAX): only the contacts seen on screen so far,
  // and the list itself comes page by page from useLargeContacts.
  const [contacts, setContacts] = useState([]);
  const [large, setLarge] = useState(false);
  const [accountTotal, setAccountTotal] = useState(0);
  const [listVersion, setListVersion] = useState(0);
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
  // Opportunity values are in the sub-account's currency (its saved currency, else its country's, else the viewer's).
  const accountCurrency = currencyFor(subAccountData);
  // Bulk sends and scheduled / drip bulk actions run in the sub-account's time zone (IST for Indian accounts).
  const bulkTimeZone = useSubAccountTimeZone(accountId, subAccountData?.timezone || null);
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
  const [advancedConditions, setAdvancedConditions] = useState(null);

  // Team members, to show / sort the owner (`assigned_to` is a uid; older contacts hold an email or name)
  const [teamMembers, setTeamMembers] = useState([]);
  useEffect(() => {
    let cancelled = false;
    listAssignees(accountId).then(list => { if (!cancelled) setTeamMembers(list || []); }).catch(() => {});
    return () => { cancelled = true; };
  }, [accountId]);

  // Sorting
  const [sortField, setSortField] = useState("created_date");
  const [sortDirection, setSortDirection] = useState("desc");
  const [showSortDropdown, setShowSortDropdown] = useState(false);

  // Column Visibility (7 of 52 default)
  const [visibleColumns, setVisibleColumns] = useState(DEFAULT_VISIBLE_KEYS);
  // The column chooser is remembered per person and sub-account (HighLevel keeps it too); a smart list's own columns win.
  const columnsKey = columnsStorageKey(authUser?.uid, accountId);
  const columnsLoadedRef = useRef(null);
  useEffect(() => {
    let saved = null;
    try { saved = restoreColumns(window.localStorage.getItem(columnsKey), CONTACT_COLUMNS.map((c) => c.key)); } catch { saved = null; }
    columnsLoadedRef.current = columnsKey;
    if (saved) setVisibleColumns(saved);
  }, [columnsKey]);
  useEffect(() => {
    if (columnsLoadedRef.current !== columnsKey) return;
    try { window.localStorage.setItem(columnsKey, JSON.stringify(visibleColumns)); } catch { /* private window: not remembered */ }
  }, [columnsKey, visibleColumns]);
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
  const [oppPipelines, setOppPipelines] = useState([]);
  const [oppPipelineId, setOppPipelineId] = useState("");
  const [oppStage, setOppStage] = useState("");
  const [oppValue, setOppValue] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);

  const [showReviewsModal, setShowReviewsModal] = useState(false);
  const [reviewChannel, setReviewChannel] = useState("sms");
  const [showRemoveTagsModal, setShowRemoveTagsModal] = useState(false);
  const [tagToRemove, setTagToRemove] = useState("");
  // Add to workflow / remove tag can run at once, at a time or in drip mode (as in HighLevel), in the sub-account's zone.
  const [workflowSchedule, setWorkflowSchedule] = useState(defaultScheduleForm);
  const [removeTagSchedule, setRemoveTagSchedule] = useState(defaultScheduleForm);

  // Contacts being merged (2+); null when the merge dialog is closed
  const [mergeGroup, setMergeGroup] = useState(null);

  const [showWhatsAppModal, setShowWhatsAppModal] = useState(false);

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
    additional_emails: [],
    additional_phones: [],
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
    if (tabParam === "bulk-actions") return "Bulk Actions";
    if (tabParam === "recycle-bin") return "Recycle Bin";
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

  // Load Contacts & Custom Fields. Never every contact (or every activity) of a large sub-account: 78,000 contacts
  // froze the tab. Over SMALL_ACCOUNT_MAX the list is read page by page (useLargeContacts).
  const loadData = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    try {
      const total = await countContacts(accountId, { fresh: true });
      // On PostgreSQL (contactsApiModel.js flag) every list is read page by page from the API, whatever its size.
      if ((total !== null && total > SMALL_ACCOUNT_MAX) || usesPostgres(accountId)) {
        setLarge(true);
        setAccountTotal(total);
        setContacts([]);
        setListVersion((v) => v + 1);
        return;
      }
      const [{ contacts: res, complete, total: counted }, acts] = await Promise.all([
        loadAccountContacts(accountId),
        latestActivities(accountId, { max: SMALL_ACCOUNT_MAX }).catch(() => [])
      ]);
      if (!complete) {
        // More contacts than the count said (an import is running): show them page by page.
        setLarge(true);
        setAccountTotal(counted);
        setContacts([]);
        setListVersion((v) => v + 1);
        return;
      }
      const actMap = {};
      for (const a of (acts || [])) {
        if (!a.contact_id) continue;
        const at = a.created_date || a.created_at || a.timestamp || a.date;
        const t = toMillis(at);
        if (!t) continue;
        const cur = actMap[a.contact_id];
        if (!cur || t > cur.ms) {
          actMap[a.contact_id] = { at, type: a.type || "note", ms: t };
        }
      }
      const enriched = (res || []).map(c => {
        const act = actMap[c.id];
        if (act && (!c.last_activity_at || act.ms > (toMillis(c.last_activity_at) || 0))) {
          return { ...c, last_activity_at: act.at, last_activity_type: act.type };
        }
        return c;
      });
      setLarge(false);
      setAccountTotal(enriched.length);
      setContacts(enriched);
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
        const live = (res || [])
          .filter(w => w.status === "active" && !w.deleted_at)
          .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
        setWorkflows(live);
        if (live.length > 0) setSelectedWorkflowId(live[0].id);
      })
      .catch(err => console.warn("Failed to load workflows:", err))
      .finally(() => setLoadingWorkflows(false));
  }, [accountId]);

  // Real-time synchronization of SmartLists
  useEffect(() => {
    if (!accountId) return;
    if (accountOnVps(accountId)) return vpsWatch(accountId, "SmartList", {}, (lists) => setCustomSmartLists(lists), (err) => console.warn("Smart lists could not be loaded:", err?.message));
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
      else if (tabParam === "bulk-actions") setActiveTab("Bulk Actions");
      else if (tabParam === "recycle-bin") setActiveTab("Recycle Bin");
      else if (tabParam === "Contacts" || tabParam === "contacts") setActiveTab("Contacts");
      else setActiveTab(tabParam);
    }
  }, [location.search]);

  useEffect(() => {
    loadData();

    const handleUpdate = () => {
      forgetContactCount(accountId);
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

  const contactFieldDefs = useMemo(() => customFields.filter(cf => !cf.object_type || cf.object_type === "Contact"), [customFields]);
  // The team lets "Assigned To" smart-list conditions match uid, email and name owners alike.
  const fieldCatalog = useMemo(() => buildFieldCatalog(contactFieldDefs, { members: teamMembers }), [contactFieldDefs, teamMembers]);
  const duplicateCount = useMemo(() => (large ? 0 : findDuplicateGroups(contacts).length), [contacts, large]);
  // Tags to filter by: from the contacts themselves, or (large sub-account) counted on the server when filters open.
  const [serverTags, setServerTags] = useState(null);
  const allAvailableTags = useMemo(() => {
    const seen = new Set(contacts.flatMap((c) => c.tags || []).filter(Boolean));
    (large ? serverTags || [] : []).forEach((t) => seen.add(t));
    return [...seen].sort();
  }, [contacts, large, serverTags]);
  // Suggestions in the tag boxes: the saved tag list plus the tags found above.
  const { tags: knownTags } = useAccountTags(accountId, allAvailableTags);
  useEffect(() => { setServerTags(null); }, [accountId]);
  useEffect(() => {
    if (!large || !accountId || serverTags || !(showAdvancedFilters || showAddSmartListModal)) return undefined;
    let alive = true;
    queryContactFacets(accountId)
      .then((r) => { if (alive) setServerTags((r.tags || []).map((t) => t.name)); })
      .catch((err) => console.warn("Contact tags could not be listed:", err?.message));
    return () => { alive = false; };
  }, [large, accountId, serverTags, showAdvancedFilters, showAddSmartListModal]);

  // Apply saved sort and columns when a custom smart list is selected
  useEffect(() => {
    if (activeSmartList && !DEFAULT_SMART_LISTS.includes(activeSmartList)) {
      const customSL = customSmartLists.find((sl) => sl.name === activeSmartList);
      if (customSL) {
        if (customSL.sortField) setSortField(customSL.sortField);
        if (customSL.sortDirection) setSortDirection(customSL.sortDirection);
        if (Array.isArray(customSL.visibleColumns) && customSL.visibleColumns.length > 0) {
          setVisibleColumns(customSL.visibleColumns);
        }
      }
    }
  }, [activeSmartList, customSmartLists]);

  // Reset page when filter / search / smart list changes
  useEffect(() => {
    setPage(1);
    setSelected([]);
    setSelectAllAcrossPages(false);
  }, [search, activeSmartList, filters, sortField, sortDirection]);

  // What the list shows: the chosen saved view, the quick filters, the conditions and the search.
  const listSpec = useMemo(() => {
    const isDefault = DEFAULT_SMART_LISTS.includes(activeSmartList);
    const saved = isDefault ? null : customSmartLists.find(sl => sl.name === activeSmartList) || null;
    return {
      search,
      status: filters.status,
      listStatus: { Leads: "lead", Customers: "customer", Prospects: "prospect", Churned: "churned" }[activeSmartList] || null,
      source: filters.source,
      tag: filters.tag,
      hasPhone: filters.hasPhone,
      hasEmail: filters.hasEmail,
      conditions: advancedConditions,
      list: saved,
      // A list made by an older import that is not in the saved lists is known by the tag those imports added.
      listTag: !isDefault && activeSmartList !== "All" && !saved ? `import_${activeSmartList.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}` : null,
      sortField,
      sortDirection
    };
  }, [search, activeSmartList, customSmartLists, filters, advancedConditions, sortField, sortDirection]);

  // Small sub-account: filtered and sorted here.
  const filteredContacts = useMemo(() => (large ? [] : filterContacts(contacts, listSpec, fieldCatalog)), [large, contacts, listSpec, fieldCatalog]);
  const sortedContacts = useMemo(() => (large ? [] : sortContacts(filteredContacts, { sortField, sortDirection }, teamMembers)), [large, filteredContacts, sortField, sortDirection, teamMembers]);
  // Large sub-account: one page at a time.
  const largeList = useLargeContacts({ accountId, enabled: large && activeTab === "Contacts", spec: listSpec, page, pageSize, version: listVersion });

  // Rows shown stay known, so a selection made over several pages can be used.
  useEffect(() => {
    if (!large || !largeList.rows.length) return;
    setContacts(prev => {
      const by = new Map(prev.map(c => [c.id, c]));
      largeList.rows.forEach(c => by.set(c.id, c));
      return Array.from(by.values()).slice(-5000);
    });
  }, [large, largeList.rows]);

  // Pagination Slice
  const listTotal = large ? (largeList.total ?? 0) : sortedContacts.length;
  const listLoading = loading || (large && largeList.loading && !largeList.quick);
  const totalPages = Math.max(1, Math.ceil(listTotal / pageSize));
  const paginatedContacts = useMemo(() => {
    if (large) return largeList.rows;
    const start = (page - 1) * pageSize;
    return sortedContacts.slice(start, start + pageSize);
  }, [large, largeList.rows, sortedContacts, page, pageSize]);

  // The list's filters and sort go to the contact page too: on the VPS its previous / next and "12 / 4,475" come from
  // the server for the whole list, across pages.
  const navSpec = listSpec;

  // The contact page's previous / next follow this list's order (a large list: the page on screen).
  const listIds = useMemo(() => {
    if (large) return paginatedContacts.map(c => c.id);
    const start = Math.max(0, (page - 1) * pageSize - 200);
    return sortedContacts.slice(start, start + 500).map(c => c.id);
  }, [large, paginatedContacts, sortedContacts, page, pageSize]);

  // Contacts were deleted and this page no longer exists.
  useEffect(() => {
    if (large && largeList.total !== null && !largeList.loading && page > totalPages) setPage(totalPages);
  }, [large, largeList.total, largeList.loading, page, totalPages]);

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
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const selectedContacts = useMemo(() => contacts.filter(c => selectedSet.has(c.id)), [contacts, selectedSet]);
  const [selectingAll, setSelectingAll] = useState(false);
  // Selected contacts that are not on this device (Select All in a large sub-account), for the dialogs that need them.
  const [fetchedSelection, setFetchedSelection] = useState(null);
  useEffect(() => { setFetchedSelection(null); }, [selected]);
  const bulkContacts = fetchedSelection || selectedContacts;

  /** The selected contacts with the details a dialog needs (phone, email, Do Not Disturb); null when they can't be had. */
  const loadSelectedContacts = async (max, what) => {
    if (selectedContacts.length === selected.length) return selectedContacts;
    if (fetchedSelection && fetchedSelection.length) return fetchedSelection;
    if (selected.length > max) {
      toast.error(`${what} can include at most ${max.toLocaleString()} contacts at a time (${selected.length.toLocaleString()} are selected). Filter the list or select fewer.`);
      return null;
    }
    const id = toast.loading(`Getting ${selected.length.toLocaleString()} selected contacts…`);
    try {
      const rows = await fetchCompactContacts(accountId, { ids: selected });
      toast.dismiss(id);
      setFetchedSelection(rows);
      return rows;
    } catch (err) {
      toast.error(err?.message || "The selected contacts could not be loaded.", { id });
      return null;
    }
  };

  const toggleSelect = (id) => {
    setSelected(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
    setSelectAllAcrossPages(false);
  };

  const toggleSelectPage = () => {
    const pageIds = paginatedContacts.map(c => c.id);
    const allSelectedOnPage = pageIds.length > 0 && pageIds.every(id => selectedSet.has(id));

    if (allSelectedOnPage) {
      setSelected(prev => prev.filter(id => !pageIds.includes(id)));
      setSelectAllAcrossPages(false);
    } else {
      setSelected(prev => Array.from(new Set([...prev, ...pageIds])));
    }
  };

  const handleSelectAllAcrossPages = async () => {
    if (!large) {
      setSelected(sortedContacts.map(c => c.id));
      setSelectAllAcrossPages(true);
      return;
    }
    if (selectingAll) return;
    setSelectingAll(true);
    try {
      const { ids = [], total = 0 } = largeList.plan?.kind === "ids" ? { ids: largeList.plan.ids, total: largeList.plan.ids.length } : await queryContactIds(accountId, serverSpec(listSpec));
      setSelected(ids);
      setSelectAllAcrossPages(true);
      if (ids.length < total) toast.warning(`The first ${ids.length.toLocaleString()} of ${total.toLocaleString()} contacts are selected.`);
    } catch (err) {
      toast.error(err?.message || "The contacts could not be selected. Please try again.");
    } finally {
      setSelectingAll(false);
    }
  };

  // Bulk Actions
  const handleBulkDelete = () => {
    if (!selected.length) return;
    setShowBulkDeleteModal(true);
  };

  // Bulk delete runs on the server (functions/src/bulkJobs.js): it checks the delete permission, saves a version-history
  // snapshot of every contact before deleting it, keeps going if this tab is closed, and can be cancelled. Progress
  // shows in the floating Bulk Actions tray and the Bulk Actions tab from the moment it starts.
  const confirmBulkDelete = async () => {
    if (!selected.length) return;
    const ids = [...selected];
    setDeletingBulk(true);
    try {
      await startBulkJob("delete", ids, null, { verb: "Deleting" });
      const gone = new Set(ids);
      setContacts(prev => prev.filter(c => !gone.has(c.id)));
      forgetContactCount(accountId);
      if (large) setListVersion(v => v + 1);
      setSelected([]);
      setSelectAllAcrossPages(false);
      setShowBulkDeleteModal(false);
    } finally {
      setDeletingBulk(false);
    }
  };

  /** Starts a server bulk job for these contacts and says so. Resolves true when it started. */
  const startBulkJob = async (op, ids, params, { verb = "Updating", schedule = null } = {}) => {
    try {
      const res = await startContactsJob({ accountId, op, contactIds: ids, params, schedule });
      const when = res.batches > 1 ? ` in ${res.batches} batches` : res.status === "scheduled" ? " at the scheduled time" : " in the background";
      toast.success(`${verb} ${res.total} contact${res.total === 1 ? "" : "s"}${when}. Follow it under Bulk Actions.`, {
        duration: 6000,
        action: { label: "Details", onClick: () => setActiveTab("Bulk Actions") }
      });
      return true;
    } catch (err) {
      console.error(`Bulk ${op} could not start:`, err);
      toast.error(err?.message || "The bulk action could not be started.");
      return false;
    }
  };

  const handleBulkAddTag = () => {
    if (!selected.length) return;
    setShowBulkTagModal(true);
  };

  const handleBulkSms = () => {
    if (!selected.length) return;
    if (!canBulk) return denied("send bulk messages");
    loadSelectedContacts(MAX_RECIPIENTS, "A bulk SMS").then((rows) => { if (rows) setShowBulkSmsModal(true); });
  };

  const handleBulkEmail = () => {
    if (!selected.length) return;
    if (!canBulk) return denied("send bulk messages");
    loadSelectedContacts(MAX_RECIPIENTS, "A bulk email").then((rows) => { if (rows) setShowBulkEmailModal(true); });
  };

  // CSV Export Handler
  const handleExportCsv = () => {
    if (!canExport) return denied("export contacts");
    if (usesPostgres(accountId)) return exportOnServer();
    if (large) return exportLarge();
    const targetContacts = selected.length > 0 ? selectedContacts : sortedContacts;

    if (targetContacts.length === 0) {
      toast.error("No contacts to export");
      return;
    }

    // Contact custom fields only (never the Opportunity / Business ones), one column each; imports back as it is.
    const csvContent = exportContactsToCsv(targetContacts, contactFieldDefs);
    downloadCsvFile(csvContent, exportFileName());
    toast.success(`Exported ${targetContacts.length} contacts to CSV`);
  };

  const exportFileName = () => (selected.length > 0
    ? `selected-contacts-${selected.length}.csv`
    : `contacts-${activeSmartList.toLowerCase().replace(/\s+/g, "-")}.csv`);

  // VPS sub-account: a server job builds the CSV (every contact custom field included) and the file is downloaded when
  // it is done; it keeps going if this tab is closed and can be downloaded again from Bulk Actions.
  const exportOnServer = async () => {
    if (exportingRef.current) return;
    const filters = selected.length > 0 ? null : jobFiltersFor(listSpec);
    if (selected.length === 0 && !filters) return large ? exportLarge() : handleLocalExport();
    if (filters?.none) return toast.error("No contacts to export");
    exportingRef.current = true;
    const id = toast.loading("Starting the export…");
    try {
      const res = await pgStartContactsJob(accountId, selected.length > 0 ? { op: "export", ids: selected } : { op: "export", filters });
      if (!res.total) {
        toast.error("No contacts to export", { id });
        return;
      }
      toast.loading(`Exporting ${Number(res.total).toLocaleString()} contacts on the server…`, { id });
      const final = await followBulkAction(res.actionId, (a) => {
        const done = Number(a?.stats?.processed) || 0;
        if (done) toast.loading(`Exporting ${done.toLocaleString()} of ${Number(res.total).toLocaleString()} contacts…`, { id });
      });
      if (!final || !["completed", "completed_with_errors"].includes(final.status)) {
        toast.error(final?.last_error || "The export could not be finished.", { id });
        return;
      }
      saveBlob(await pgDownloadExport(accountId, res.actionId), exportFileName());
      toast.success(`Exported ${Number(final.stats?.exported ?? res.total).toLocaleString()} contacts to CSV`, { id });
    } catch (err) {
      console.error("Export failed:", err);
      toast.error(err?.message || "The export could not be finished.", { id });
    } finally {
      exportingRef.current = false;
    }
  };
  const handleLocalExport = () => {
    const targetContacts = selected.length > 0 ? selectedContacts : sortedContacts;
    if (targetContacts.length === 0) return toast.error("No contacts to export");
    downloadCsvFile(exportContactsToCsv(targetContacts, contactFieldDefs), exportFileName());
    toast.success(`Exported ${targetContacts.length} contacts to CSV`);
  };

  // Large sub-account: the rows come from the server a few hundred at a time and are written to the file as they arrive.
  const exportingRef = useRef(false);
  const exportLarge = async () => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    const id = toast.loading("Preparing the export…");
    const parts = [];
    const onChunk = (rows) => {
      if (!rows.length) return;
      const csv = exportContactsToCsv(rows, contactFieldDefs);
      parts.push(parts.length ? csv.slice(csv.indexOf("\n") + 1) : csv); // the header once
    };
    const onProgress = (done, total) => toast.loading(`Exporting ${done.toLocaleString()} of ${total.toLocaleString()} contacts…`, { id });
    try {
      const source = selected.length > 0 ? { ids: selected } : { spec: serverSpec(listSpec) };
      const done = await fetchFullContacts(accountId, { ...source, onChunk, onProgress });
      if (!done) {
        toast.error("No contacts to export", { id });
        return;
      }
      downloadCsvFile(parts.join("\n"), exportFileName());
      toast.success(`Exported ${done.toLocaleString()} contacts to CSV`, { id });
    } catch (err) {
      console.error("Export failed:", err);
      toast.error(err?.message || "The export could not be finished.", { id });
    } finally {
      exportingRef.current = false;
    }
  };

  // CSV Import Handlers
  const handleImportCsv = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!canImport) { if (fileInputRef.current) fileInputRef.current.value = ""; return denied("import contacts"); }

    const startedAt = new Date().toISOString();
    const fileName = file.name;

    if (fileInputRef.current) fileInputRef.current.value = "";
    const id = toast.loading(`Reading ${fileName}…`);
    try {
      // Columns are matched like the import wizard: custom fields by name / key into custom_fields[<field id>].
      const read = await parseContactsCsvFile(file, accountId, {
        customFields: contactFieldDefs,
        onProgress: ({ percent }) => toast.loading(`Reading ${fileName}… ${Math.round(percent || 0)}%`, { id })
      });
      if (!read?.contacts.length) {
        toast.error("No valid contact records found in CSV", { id });
        return;
      }
      toast.dismiss(id);
      setCsvPreview({ contacts: read.contacts, rejected: read.rejected, fileName, startedAt });
    } catch (err) {
      console.error("CSV could not be read:", err);
      toast.error("The file could not be read.", { id });
    }
  };

  const confirmCsvImport = async () => {
    if (!csvPreview) return;
    if (!canImport) return denied("import contacts");
    const { contacts: parsed, rejected = [], fileName } = csvPreview;
    setCsvPreview(null);

    runBackgroundImport({
      contactsToImport: parsed,
      invalidRows: rejected,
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

  const handleSetDefaultAddEmail = (index) => {
    const targetEmail = addForm.additional_emails?.[index];
    if (!targetEmail) return;
    const currentPrimary = addForm.email || "";
    const nextAdditionals = [...(addForm.additional_emails || [])];
    if (currentPrimary) {
      nextAdditionals[index] = currentPrimary;
    } else {
      nextAdditionals.splice(index, 1);
    }
    setAddForm(p => ({
      ...p,
      email: targetEmail,
      additional_emails: nextAdditionals
    }));
  };

  const handleSetDefaultAddPhone = (index) => {
    const targetPhone = addForm.additional_phones?.[index];
    if (!targetPhone) return;
    const currentPrimary = addForm.phone || "";
    const nextAdditionals = [...(addForm.additional_phones || [])];
    if (currentPrimary) {
      nextAdditionals[index] = currentPrimary;
    } else {
      nextAdditionals.splice(index, 1);
    }
    setAddForm(p => ({
      ...p,
      phone: targetPhone,
      additional_phones: nextAdditionals
    }));
  };

  // Enter / comma / a picked suggestion (TagSuggestInput): the tag as the sub-account spells it.
  const commitAddTag = (text) => {
    setAddForm(p => ({ ...p, tags: addTagsCaseInsensitive(text, p.tags || []) }));
    setAddTagInput("");
  };
  const handleAddTagKey = (e) => {
    if (e.key === "Backspace" && !addTagInput && (addForm.tags || []).length > 0) {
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

    // A large sub-account's contacts are not all here: look up the ones with this email or phone.
    const candidates = large ? await findContactsByKeys(accountId, { emails: [addForm.email], phones: [addForm.phone] }).catch(() => []) : contacts;
    const dupCheck = checkContactDuplicates({
      phone: addForm.phone,
      email: addForm.email,
      contacts: candidates,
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
      // A tag typed but not yet confirmed with Enter is still a tag the person meant to add.
      const tags = withPendingTag(addForm.tags, addTagInput, knownTags);
      const payload = stripServerContactFields({
        ...addForm,
        tags,
        first_name: addForm.first_name.trim(),
        last_name: (addForm.last_name || "").trim(),
        email: (addForm.email || "").trim(),
        phone: (addForm.phone || "").trim(),
        additional_emails: Array.isArray(addForm.additional_emails)
          ? addForm.additional_emails.map(e => (typeof e === "string" ? e.trim() : "")).filter(Boolean)
          : [],
        additional_phones: Array.isArray(addForm.additional_phones)
          ? addForm.additional_phones.map(p => (typeof p === "string" ? p.trim() : "")).filter(Boolean)
          : [],
        secondary_email: addForm.additional_emails?.[0] || "",
        secondary_phone: addForm.additional_phones?.[0] || "",
        company: (addForm.company || "").trim(),
        custom_fields: addCustomValues,
        // No last activity: creating a contact is not an interaction (the server sets it on the first one).
        created_date: nowIso,
        sub_account_id: accountId,
        created_source: "manual",
        created_by_id: currentUser?.uid || "crm_user",
        created_by_name: currentUser?.displayName || currentUser?.email || "CRM UI"
      });

      const created = await createContact(accountId, payload);
      setContacts(prev => [created, ...prev]);
      forgetContactCount(accountId);
      setAccountTotal(t => t + 1);
      if (large) setListVersion(v => v + 1);
      setAddTagInput("");

      if (andAddAnother) {
        setAddForm({
          first_name: "",
          last_name: "",
          email: "",
          phone: "",
          additional_emails: [],
          additional_phones: [],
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
          additional_emails: [],
          additional_phones: [],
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

  // A saved smart list with changes on screen: "Unsaved changes" with Save / Save as new (as HighLevel).
  const activeCustomList = useMemo(
    () => (DEFAULT_SMART_LISTS.includes(activeSmartList) ? null : customSmartLists.find((sl) => sl.name === activeSmartList) || null),
    [activeSmartList, customSmartLists],
  );
  const onScreen = { sortField, sortDirection, visibleColumns, defaultColumns: DEFAULT_VISIBLE_KEYS, filters, conditions: advancedConditions };
  const unsavedChanges = activeCustomList ? smartListChanges(activeCustomList, onScreen) : [];
  const [savingList, setSavingList] = useState(false);
  const handleSaveListChanges = async () => {
    if (!activeCustomList?.id) return;
    setSavingList(true);
    try {
      const patch = smartListUpdate(activeCustomList, onScreen);
      await _updateDoc("SmartList", activeCustomList.id, patch);
      setCustomSmartLists((prev) => prev.map((sl) => (sl.id === activeCustomList.id ? { ...sl, ...patch } : sl)));
      setFilters({ status: "all", source: "all", tag: "all", hasPhone: false, hasEmail: false });
      setAdvancedConditions(null);
      toast.success(`Smart list '${activeCustomList.name}' saved`);
    } catch (e) {
      console.error(e);
      toast.error("Failed to save smart list");
    } finally {
      setSavingList(false);
    }
  };
  const handleSaveListAsNew = () => {
    const patch = smartListUpdate(activeCustomList, onScreen);
    setEditingSmartList({ ...activeCustomList, ...patch, id: undefined, name: `${activeCustomList?.name || "Smart list"} (copy)` });
    setShowAddSmartListModal(true);
  };

  // Add / Edit Smart List
  const handleSaveSmartList = async (listData) => {
    const listName = (listData?.name || newSmartListName || "").trim();
    if (!listName) return toast.error("Smart list name is required");

    try {
      if (listData?.id) {
        await _updateDoc("SmartList", listData.id, {
          name: listName,
          filters: listData.filters || null,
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
        filters: listData?.filters || null,
        status: listData?.status || newSmartListStatus || "all",
        tag: listData?.tag || null,
        source: listData?.source || null,
        hasPhone: Boolean(listData?.hasPhone),
        hasEmail: Boolean(listData?.hasEmail),
        sortField: listData?.sortField || "created_date",
        sortDirection: listData?.sortDirection || "desc",
        visibleColumns: listData?.visibleColumns || null,
        sub_account_id: accountId,
        agency_id: subAccountData?.agency_id || null,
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
    if (!(await confirmAction({ title: `Delete smart list "${sl.name}"?`, description: "Only the saved list is removed. The contacts in it are not deleted.", confirmText: "Delete List" }))) return;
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

  // Bulk "Add to Workflow": the server enrolls each contact (skips ones already in it)
  const handleTriggerAutomation = async () => {
    if (!selected.length) return;
    const wf = workflows.find(w => w.id === selectedWorkflowId);
    if (!wf) {
      toast.error("Pick a published workflow first.");
      return;
    }
    const scheduleProblem = validateScheduleForm(workflowSchedule, { tz: bulkTimeZone })[0];
    if (scheduleProblem) {
      toast.error(scheduleProblem);
      return;
    }
    setBulkBusy(true);
    try {
      // A server bulk job: tracked from the start, no 500-contact limit, keeps going if this tab is closed.
      if (await startBulkJob("add_to_workflow", [...selected], { automationId: wf.id, source: "contacts" }, { verb: `Adding to "${wf.name || "workflow"}":`, schedule: buildSchedulePayload(workflowSchedule, bulkTimeZone) })) {
        setShowAutomationModal(false);
        setWorkflowSchedule(defaultScheduleForm());
        setSelected([]);
      }
    } finally {
      setBulkBusy(false);
    }
  };

  // Bulk Manage Companies
  const handleSaveCompanies = async () => {
    if (!selected.length) return;
    if (!newCompanyName.trim()) {
      toast.error("Please enter a company name");
      return;
    }
    if (await startBulkJob("set_field", [...selected], { field: "company", value: newCompanyName.trim() })) {
      setShowManageCompaniesModal(false);
      setNewCompanyName("");
      setSelected([]);
    }
  };

  // Bulk "Create Opportunities": one Deal per contact in the chosen pipeline / stage
  const oppPipeline = oppPipelines.find(p => p.id === oppPipelineId) || null;
  const oppStages = (oppPipeline?.stages || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));

  useEffect(() => {
    if (!showManageOpportunitiesModal || !accountId) return;
    _getDocs("Pipeline", { sub_account_id: accountId })
      .then(list => {
        const sorted = (list || []).sort((a, b) => (b.is_default ? 1 : 0) - (a.is_default ? 1 : 0));
        setOppPipelines(sorted);
        const first = sorted[0];
        setOppPipelineId(prev => (sorted.some(p => p.id === prev) ? prev : first?.id || ""));
        setOppStage(prev => prev || first?.stages?.[0]?.name || "");
      })
      .catch(() => setOppPipelines([]));
  }, [showManageOpportunitiesModal, accountId]);

  // Runs on the server (functions/src/opportunities/dealJobs.js, op create_opportunities): closing the tab never stops
  // it; Bulk Actions lists one result per contact, failures with the reason.
  const handleSaveOpportunities = async () => {
    if (!selected.length) return;
    if (!oppPipeline || !oppStage) {
      toast.error("Pick a pipeline and a stage.");
      return;
    }
    setBulkBusy(true);
    try {
      const res = await startDealsJob({
        accountId, op: "create_opportunities", ids: [...selected],
        params: {
          pipeline_id: oppPipeline.id, stage: oppStage,
          stage_id: (oppPipeline.stages || []).find(st => st?.name === oppStage)?.id || null, value: Number(oppValue) || 0
        }
      });
      setShowManageOpportunitiesModal(false);
      setSelected([]);
      toast.success(`Creating opportunities for ${res?.total ?? selected.length} contacts in ${oppPipeline.name} in the background. Follow it under Bulk Actions.`, {
        duration: 6000,
        action: { label: "Details", onClick: () => setActiveTab("Bulk Actions") }
      });
    } catch (e) {
      console.error(e);
      toast.error(/permission/i.test(String(e?.code || "")) || /permission/i.test(String(e?.message || "")) ? "You do not have permission to create opportunities." : e?.message || "Could not create the opportunities.");
    } finally {
      setBulkBusy(false);
    }
  };

  // Request Reviews (callable `sendReviewRequest`, owned by the reputation module)
  const handleSendReviews = async () => {
    if (!selected.length) return;
    setBulkBusy(true);
    toast.loading(`Sending review requests to ${selected.length} contacts…`, { id: "request-reviews" });
    try {
      const res = await sendReviewRequest({ accountId, contactIds: selected, channel: reviewChannel });
      if (!res.ok && res.unavailable) {
        toast.error("Review requests are not available yet. Set up Reputation > Review Requests first.", { id: "request-reviews" });
        return;
      }
      const sent = res.sent ?? res.queued ?? res.count ?? selected.length;
      const skipped = res.skipped ? ` (${res.skipped} skipped)` : "";
      toast.success(`Review request sent to ${sent} contact${sent === 1 ? "" : "s"}${skipped}`, { id: "request-reviews" });
      setShowReviewsModal(false);
      setSelected([]);
      loadData();
    } catch (e) {
      console.error(e);
      toast.error(e?.message || "Could not send the review requests.", { id: "request-reviews" });
    } finally {
      setBulkBusy(false);
    }
  };

  // Remove Tag
  const handleRemoveTag = async () => {
    if (!selected.length || !tagToRemove) return;
    const scheduleProblem = validateScheduleForm(removeTagSchedule, { tz: bulkTimeZone })[0];
    if (scheduleProblem) {
      toast.error(scheduleProblem);
      return;
    }
    if (await startBulkJob("remove_tags", [...selected], { tags: [tagToRemove] }, { verb: `Removing "${tagToRemove}" from`, schedule: buildSchedulePayload(removeTagSchedule, bulkTimeZone) })) {
      setShowRemoveTagsModal(false);
      setTagToRemove("");
      setRemoveTagSchedule(defaultScheduleForm());
      setSelected([]);
    }
  };

  // Merge Contacts: side-by-side dialog (mergeContacts callable)
  const handleMerge = () => {
    if (selected.length < 2) {
      toast.error("Select at least 2 contacts to merge");
      return;
    }
    if (selected.length > 11) {
      toast.error("Merge at most 11 contacts at a time");
      return;
    }
    const group = [...selectedContacts]
      .sort((a, b) => String(a.created_date || "").localeCompare(String(b.created_date || "")));
    setMergeGroup(group);
  };

  // Send WhatsApp Broadcast (runs as a bulk job on the server; BulkWhatsAppModal picks text or template by provider)
  const onWhatsAppStarted = (res) => {
    toast.success(`Sending WhatsApp to ${res.eligible ?? selected.length} contact${(res.eligible ?? selected.length) === 1 ? "" : "s"}${res.skipped ? ` (${res.skipped} skipped)` : ""}. Follow progress under Bulk Actions.`, {
      duration: 8000,
      action: { label: "View", onClick: () => setActiveTab("Bulk Actions") }
    });
    setShowWhatsAppModal(false);
    setSelected([]);
  };

  // Active filters count
  const activeFiltersCount = [
    filters.status !== "all",
    filters.source !== "all",
    filters.tag !== "all",
    filters.hasPhone,
    filters.hasEmail
  ].filter(Boolean).length + countConditions(advancedConditions);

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
    const set = new Set();
    selectedContacts.forEach(c => (c.tags || []).forEach(t => set.add(t)));
    // Not every selected contact is here (Select All in a large sub-account): offer every tag of the sub-account.
    if (selectedContacts.length < selected.length) (serverTags || []).forEach(t => set.add(t));
    return Array.from(set);
  }, [selectedContacts, selected.length, serverTags]);

  // Filter columns list in column visibility picker
  const filteredColumnsList = useMemo(() => {
    if (!columnSearch.trim()) return CONTACT_COLUMNS;
    const q = columnSearch.toLowerCase();
    return CONTACT_COLUMNS.filter(c => c.label.toLowerCase().includes(q) || c.key.toLowerCase().includes(q));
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
        return <span className="capitalize px-2 py-0.5 rounded-full text-xs font-medium bg-surface-3 text-ink-2">{contact.status || "Lead"}</span>;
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
      case "pipeline":
      case "opportunity_stage":
        return contact[colKey] || "—";
      case "assigned_to":
        return assigneeLabel(contact.assigned_to, teamMembers, "—");
      case "opportunity_value":
        return contact.opportunity_value ? formatMoney(contact.opportunity_value, accountCurrency) : "—";
      case "dnd":
        // DND lives in dnd_settings (per channel); `dnd` is the legacy copy the inbox wrote (also an object).
        return contactDndLabel(contact);
      case "linkedin_url":
        // Every writer (contact form, drawer, CSV import) stores `linkedin`; `linkedin_url` was never written.
        return contact.linkedin_url || contact.linkedin || "—";
      case "lead_score":
        return String(contact.lead_score ?? contact.score ?? 0);
      case "id":
        return <span className="font-mono text-[11px] text-ink-3">{contact.id.slice(0, 8)}...</span>;
      case "custom_fields_count":
        return Object.keys(contact.custom_fields || {}).length;
      default:
        return contact[colKey] ? String(contact[colKey]) : "—";
    }
  };

  const CONTACT_TABS = [
    { key: "Contacts", label: "Contacts", count: large ? accountTotal : contacts.length },
    { key: "Smart Lists", label: "Smart Lists" },
    { key: "Duplicates", label: "Duplicates", count: duplicateCount || null },
    { key: "Bulk Actions", label: "Bulk Actions" },
    { key: "Custom Fields", label: "Custom Fields" },
    { key: "Tasks", label: "Tasks" },
    { key: "Companies", label: "Companies" },
    ...(canDeleteContacts ? [{ key: "Recycle Bin", label: "Recycle Bin" }] : []),
  ];
  const currentTabKey = activeTab === "Business" ? "Companies" : activeTab;
  const SORT_OPTIONS = [
    { label: "Newest First", field: "created_date", dir: "desc" },
    { label: "Oldest First", field: "created_date", dir: "asc" },
    { label: "Name A–Z", field: "name", dir: "asc" },
    { label: "Name Z–A", field: "name", dir: "desc" },
    { label: "Business A–Z", field: "company", dir: "asc" },
    { label: "Recent Activity", field: "last_activity_at", dir: "desc" },
    { label: "Least Recent Activity", field: "last_activity_at", dir: "asc" }
  ];
  const activeSortLabel = SORT_OPTIONS.find(o => o.field === sortField && o.dir === sortDirection)?.label
    || (ALL_52_COLUMNS.find(c => c.key === sortField)?.label ?? "Custom");
  const rangeStart = listTotal === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = Math.min(page * pageSize, listTotal);
  const pageAllSelected = paginatedContacts.length > 0 && paginatedContacts.every(c => selectedSet.has(c.id));
  const pageSomeSelected = !pageAllSelected && paginatedContacts.some(c => selectedSet.has(c.id));
  const tabBody = activeTab !== "Contacts";

  return (
    <Page width="full" className={cn("min-h-0", !tabBody && "h-full")}>
      <input
        type="file"
        accept=".csv"
        ref={fileInputRef}
        onChange={handleImportCsv}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />

      <PageHeader
        title="Contacts"
        description="Leads, patients and customers, each with their full history."
        actions={tabBody ? undefined : (
          <>
            <div className="relative" ref={topMenuRef}>
              <Button
                variant="ghost"
                size="icon"
                aria-label="More contact actions"
                aria-haspopup="menu"
                aria-expanded={showTopMenuDropdown}
                onClick={() => setShowTopMenuDropdown(!showTopMenuDropdown)}
              >
                <MoreHorizontal aria-hidden="true" />
              </Button>
              {showTopMenuDropdown && (
                <div role="menu" className={cn(MENU, "right-0 top-10 w-52")}>
                  {canExport ? (
                    <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowTopMenuDropdown(false); handleExportCsv(); }}>
                      <Upload aria-hidden="true" /> Export All Contacts
                    </button>
                  ) : lockedMenuItem("export-all", Upload, "Export All Contacts", "Export contacts")}
                  {canImport ? (
                    <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowTopMenuDropdown(false); fileInputRef.current?.click(); }}>
                      <Download aria-hidden="true" /> Upload CSV Directly
                    </button>
                  ) : lockedMenuItem("upload-csv", Download, "Upload CSV Directly", "Import contacts")}
                  <div className={MENU_SEP} />
                  <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowTopMenuDropdown(false); setActiveTab("Custom Fields"); }}>
                    <Settings2 aria-hidden="true" /> Manage Custom Fields
                  </button>
                  <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowTopMenuDropdown(false); loadData(); }}>
                    <RefreshCw aria-hidden="true" /> Refresh List
                  </button>
                </div>
              )}
            </div>
            {canImport ? (
              <Button variant="outline" onClick={() => setShowImportModal(true)}>
                <Download aria-hidden="true" /> Import
              </Button>
            ) : (
              <LockedButton icon={Download} label="Import contacts" requestKey="contacts:import_contacts" accountId={accountId} reason={lockReason}>
                Import
              </LockedButton>
            )}
            <Button onClick={() => setShowAddDrawer(true)}>
              <UserPlus aria-hidden="true" /> Add Contact
            </Button>
          </>
        )}
      >
        <PageTabs items={CONTACT_TABS} value={currentTabKey} onChange={setActiveTab} />
      </PageHeader>

      {/* Alternate tabs */}
      {activeTab === "Smart Lists" && (
        <SmartListsView
          accountId={accountId}
          contacts={large ? [] : contacts}
          large={large}
          accountTotal={accountTotal}
          customFields={contactFieldDefs}
          teamMembers={teamMembers}
          lists={customSmartLists}
          onOpenList={(name) => {
            setActiveSmartList(name);
            setActiveTab("Contacts");
          }}
          onDeleteList={async (id, name) => {
            if (!(await confirmAction({ title: `Delete smart list "${name}"?`, description: "Only the saved list is removed. The contacts in it are not deleted.", confirmText: "Delete List" }))) return;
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

      {activeTab === "Duplicates" && (
        <DuplicatesView
          accountId={accountId}
          contacts={large ? [] : contacts}
          large={large}
          version={listVersion}
          onReview={(group) => setMergeGroup(group)}
          onMerged={loadData}
        />
      )}

      {activeTab === "Bulk Actions" && (
        <BulkActionsView key={location.search} accountId={accountId} contacts={contacts} module="contacts" />
      )}

      {activeTab === "Recycle Bin" && canDeleteContacts && (
        <RecycleBinView
          accountId={accountId}
          canPurge={isAccountAdmin}
          bulkActionId={new URLSearchParams(location.search).get("bulk") || ""}
          onClearBulk={() => navigate(`/account/${accountId}/contacts?tab=recycle-bin`, { replace: true })}
          onRestored={() => { forgetContactCount(accountId); if (large) setListVersion((v) => v + 1); loadData(); }}
        />
      )}
      {activeTab === "Recycle Bin" && !canDeleteContacts && (
        <Section flush title="Recycle Bin">
          <div className="border-t border-line">
            <EmptyState icon={Lock} title="Ask an Admin for Access" body="The Recycle Bin is for people who may delete contacts. Ask an admin of this account for 'Delete contacts' under My Staff." />
          </div>
        </Section>
      )}

      {activeTab === "Custom Fields" && (
        <CustomFieldsTab accountId={accountId} />
      )}

      {activeTab === "Tasks" && (
        <TasksView accountId={accountId} contacts={large ? undefined : contacts} />
      )}

      {(activeTab === "Business" || activeTab === "Companies") && (
        <CompaniesView
          accountId={accountId}
          contacts={large ? [] : contacts}
          large={large}
          version={listVersion}
          onOpenCompany={(name) => { setSearch(name); setActiveTab("Contacts"); }}
          onRefresh={loadData}
        />
      )}

      {activeTab === "Contacts" && (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          {/* Saved views */}
          <div className="flex items-center gap-1 overflow-x-auto" role="group" aria-label="Saved views">
            {allSmartListTabs.map(tab => {
              const isCustom = !DEFAULT_SMART_LISTS.includes(tab.name);
              const isCurrent = activeSmartList === tab.name;
              return (
                <div key={tab.key} className="flex shrink-0 items-center">
                  <button
                    type="button"
                    aria-pressed={isCurrent}
                    onClick={() => setActiveSmartList(tab.name)}
                    className={cn(
                      "inline-flex h-7 items-center whitespace-nowrap rounded-lg border px-2.5 text-[12.5px] font-medium transition-colors",
                      isCurrent
                        ? "border-line-2 bg-surface-4 text-ink"
                        : "border-transparent text-ink-3 hover:bg-surface-2 hover:text-ink-2"
                    )}
                  >
                    {tab.name === "All" ? "All Contacts" : tab.name}
                  </button>
                  {isCustom && isCurrent && (
                    <button
                      aria-label={`Edit smart list ${tab.name}`}
                      type="button"
                      onClick={() => {
                        const sl = customSmartLists.find(s => s.name === tab.name);
                        setEditingSmartList(sl || { name: tab.name });
                        setShowAddSmartListModal(true);
                      }}
                      className="ml-0.5 grid h-7 w-7 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
                    >
                      <Pencil aria-hidden="true" className="h-3 w-3" />
                    </button>
                  )}
                </div>
              );
            })}
            <span aria-hidden="true" className="mx-1.5 h-4 w-px shrink-0 bg-line" />
            <button
              type="button"
              onClick={() => {
                setEditingSmartList(null);
                setShowAddSmartListModal(true);
              }}
              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[12.5px] font-medium text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" /> New List
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("Smart Lists")}
              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[12.5px] font-medium text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
            >
              <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" /> Manage Lists
            </button>
          </div>

          <section className="panel flex min-h-[420px] flex-1 flex-col overflow-hidden" aria-label="Contacts table">
            {/* Toolbar */}
            <Toolbar className="border-b border-line px-3 py-2.5">
              <div className="relative w-full sm:w-64">
                <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
                <input
                  type="search"
                  autoComplete="off"
                  aria-label="Search contacts"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  onFocus={() => { if (large) warmContacts(accountId); }}
                  placeholder="Search contacts…"
                  className={cn(FIELD, "h-8 pl-8 pr-8 text-[13px]")}
                />
                {search && (
                  <button aria-label="Clear search" type="button" onClick={() => setSearch("")} className="absolute right-1.5 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink">
                    <X aria-hidden="true" className="h-3 w-3" />
                  </button>
                )}
              </div>

              <Button
                variant="outline"
                size="sm"
                aria-expanded={showAdvancedFilters}
                onClick={() => setShowAdvancedFilters(!showAdvancedFilters)}
                className={cn(activeFiltersCount > 0 && "border-primary/40 text-blue-300")}
              >
                <Filter aria-hidden="true" className="!h-3.5 !w-3.5" />
                Filters
                {activeFiltersCount > 0 && (
                  <span className="rounded-full bg-primary/20 px-1.5 text-[11px] leading-4 tabular-nums text-blue-300">{activeFiltersCount}</span>
                )}
              </Button>

              <div className="relative" ref={sortDropdownRef}>
                <Button
                  variant="outline"
                  size="sm"
                  aria-haspopup="menu"
                  aria-expanded={showSortDropdown}
                  onClick={() => setShowSortDropdown(!showSortDropdown)}
                >
                  <ArrowUpDown aria-hidden="true" className="!h-3.5 !w-3.5" />
                  <span className="text-ink-3">Sort:</span> {activeSortLabel}
                </Button>
                {showSortDropdown && (
                  <div role="menu" className={cn(MENU, "left-0 top-9 w-52")}>
                    {SORT_OPTIONS.map(opt => {
                      const on = sortField === opt.field && sortDirection === opt.dir;
                      return (
                        <button
                          key={opt.label}
                          role="menuitemradio"
                          aria-checked={on}
                          type="button"
                          onClick={() => {
                            setSortField(opt.field);
                            setSortDirection(opt.dir);
                            setShowSortDropdown(false);
                          }}
                          className={cn(MENU_ITEM, "justify-between", on && "text-ink")}
                        >
                          {opt.label}
                          {on && <Check aria-hidden="true" className="!text-blue-400" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {unsavedChanges.length > 0 && (
                <div className="flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-0.5" role="status" aria-label="Unsaved changes to this smart list">
                  <span className="text-[12.5px] font-medium text-amber-300">Unsaved changes</span>
                  <Button variant="ghost" size="sm" disabled={savingList} onClick={handleSaveListChanges}>{savingList ? "Saving…" : "Save"}</Button>
                  <Button variant="ghost" size="sm" onClick={handleSaveListAsNew}>Save as new</Button>
                </div>
              )}

              <div className="ml-auto flex items-center gap-2">
                {large && (largeList.quick || largeList.slow) && (
                  <span className="text-[12.5px] text-ink-3" role="status">
                    {largeList.quick ? "Quick matches shown, checking every contact…" : `Looking through ${accountTotal.toLocaleString()} contacts…`}
                  </span>
                )}
                {large && largeList.error && largeList.rows.length > 0 && (
                  <span className="text-[12.5px] text-amber-300" role="status">Some matches may be missing.</span>
                )}
                <span className="hidden text-[12.5px] tabular-nums text-ink-3 sm:inline">
                  {large && largeList.total === null ? "Counting…" : <>{listTotal.toLocaleString()} {listTotal === 1 ? "contact" : "contacts"}</>}
                </span>
                <div className="relative" ref={columnPickerRef}>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-haspopup="dialog"
                    aria-expanded={showColumnPicker}
                    onClick={() => setShowColumnPicker(!showColumnPicker)}
                  >
                    <Columns3 aria-hidden="true" className="!h-3.5 !w-3.5" />
                    Columns
                    <span className="tabular-nums text-ink-3">{visibleColumns.length}/{CONTACT_COLUMNS.length}</span>
                  </Button>
                  {showColumnPicker && (
                    <div className={cn(MENU, "right-0 top-9 w-72 p-0")}>
                      <div className="flex items-center justify-between border-b border-line px-3 py-2.5">
                        <span className="text-[13px] font-semibold text-ink">Visible Columns</span>
                        <button
                          type="button"
                          onClick={() => setVisibleColumns(DEFAULT_VISIBLE_KEYS)}
                          className="rounded-md px-1.5 py-0.5 text-[12px] font-medium text-blue-400 hover:bg-surface-3 hover:text-blue-300"
                        >
                          Reset to Default
                        </button>
                      </div>
                      <div className="p-2">
                        <input
                          type="search"
                          autoComplete="off"
                          aria-label="Search columns"
                          placeholder="Search columns…"
                          value={columnSearch}
                          onChange={e => setColumnSearch(e.target.value)}
                          className={cn(FIELD, "h-8 text-[13px]")}
                        />
                      </div>
                      <div className="max-h-72 overflow-y-auto px-1 pb-1">
                        {filteredColumnsList.map(col => {
                          const isChecked = visibleColumns.includes(col.key);
                          const isPrimary = col.key === "name";
                          return (
                            <label
                              key={col.key}
                              className={cn(
                                "flex h-8 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors hover:bg-surface-4",
                                isChecked ? "text-ink" : "text-ink-3",
                                isPrimary && "cursor-not-allowed opacity-70"
                              )}
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                disabled={isPrimary}
                                onChange={() => toggleColumnVisibility(col.key)}
                                className={CHECKBOX}
                              />
                              <span className="truncate">{col.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </Toolbar>

            {/* Filters row */}
            {showAdvancedFilters && (
              <>
                <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2/60 px-3 py-2.5">
                <label className="inline-flex h-8 items-center gap-2 rounded-lg border border-line-2 bg-surface-1 pl-2.5 pr-1 text-[12.5px]">
                  <span className="text-ink-3">Status</span>
                  <select
                    value={filters.status}
                    onChange={e => setFilters(f => ({ ...f, status: e.target.value }))}
                    className="h-7 rounded-md bg-transparent pr-1 font-medium text-ink focus-visible:outline-none"
                  >
                    <option value="all">Any</option>
                    <option value="lead">Lead</option>
                    <option value="prospect">Prospect</option>
                    <option value="customer">Customer</option>
                    <option value="churned">Churned</option>
                    <option value="unqualified">Unqualified</option>
                  </select>
                </label>

                <label className="inline-flex h-8 items-center gap-2 rounded-lg border border-line-2 bg-surface-1 pl-2.5 pr-1 text-[12.5px]">
                  <span className="text-ink-3">Source</span>
                  <select
                    value={filters.source}
                    onChange={e => setFilters(f => ({ ...f, source: e.target.value }))}
                    className="h-7 rounded-md bg-transparent pr-1 font-medium capitalize text-ink focus-visible:outline-none"
                  >
                    <option value="all">Any</option>
                    {["website", "referral", "social_media", "cold_outreach", "paid_ads", "event", "other"].map(s => (
                      <option key={s} value={s}>{s.replace("_", " ")}</option>
                    ))}
                  </select>
                </label>

                {allAvailableTags.length > 0 && (
                  <label className="inline-flex h-8 items-center gap-2 rounded-lg border border-line-2 bg-surface-1 pl-2.5 pr-1 text-[12.5px]">
                    <span className="text-ink-3">Tag</span>
                    <select
                      value={filters.tag}
                      onChange={e => setFilters(f => ({ ...f, tag: e.target.value }))}
                      className="h-7 max-w-[130px] truncate rounded-md bg-transparent pr-1 font-medium text-ink focus-visible:outline-none"
                    >
                      <option value="all">Any</option>
                      {allAvailableTags.map(t => (
                        <option key={t} value={t}>{t}</option>
                      ))}
                    </select>
                  </label>
                )}

                <label className="inline-flex h-8 cursor-pointer select-none items-center gap-2 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[12.5px] text-ink-2">
                  <input
                    type="checkbox"
                    checked={filters.hasPhone}
                    onChange={e => setFilters(f => ({ ...f, hasPhone: e.target.checked }))}
                    className={CHECKBOX}
                  />
                  Has Phone
                </label>

                <label className="inline-flex h-8 cursor-pointer select-none items-center gap-2 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[12.5px] text-ink-2">
                  <input
                    type="checkbox"
                    checked={filters.hasEmail}
                    onChange={e => setFilters(f => ({ ...f, hasEmail: e.target.checked }))}
                    className={CHECKBOX}
                  />
                  Has Email
                </label>

                {activeFiltersCount > 0 && (
                  <div className="ml-auto flex items-center gap-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setFilters({ status: "all", source: "all", tag: "all", hasPhone: false, hasEmail: false });
                        setAdvancedConditions(null);
                      }}
                    >
                      Clear Filters
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditingSmartList({
                          name: "",
                          status: filters.status,
                          source: filters.source,
                          tag: filters.tag,
                          hasPhone: filters.hasPhone,
                          hasEmail: filters.hasEmail,
                          filters: advancedConditions
                        });
                        setShowAddSmartListModal(true);
                      }}
                    >
                      <Plus aria-hidden="true" className="!h-3.5 !w-3.5" /> Save as Smart List
                    </Button>
                  </div>
                )}
              </div>
              <div className="border-b border-line bg-surface-2/40 px-3 py-2.5">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[12px] font-medium text-ink-3">Advanced Filter Rules (Fields, Operators & Nested Groups)</span>
                  {!advancedConditions ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs text-blue-400 hover:text-blue-300"
                      onClick={() => setAdvancedConditions({ match: "all", groups: [{ match: "all", conditions: [] }] })}
                    >
                      <Plus aria-hidden="true" className="w-3.5 h-3.5 mr-1" /> Add Rule Group
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs text-red-400 hover:text-red-300"
                      onClick={() => setAdvancedConditions(null)}
                    >
                      Remove Rule Groups
                    </Button>
                  )}
                </div>
                {advancedConditions && (
                  <div className="rounded-lg border border-line bg-surface-1 p-3">
                    <SmartListConditions
                      value={advancedConditions}
                      onChange={setAdvancedConditions}
                      catalog={fieldCatalog}
                      tagsList={allAvailableTags}
                      idPrefix="contacts-main-filter"
                    />
                  </div>
                )}
              </div>
              </>
            )}

            {/* Selection bar */}
            {selected.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 border-b border-line bg-surface-3 px-3 py-1.5" role="region" aria-label="Bulk actions for selected contacts">
                <span className="mr-1 text-[13px] font-medium tabular-nums text-ink">{selected.length.toLocaleString()} selected</span>
                {!selectAllAcrossPages && selected.length < listTotal && (
                  <button
                    type="button"
                    onClick={handleSelectAllAcrossPages}
                    disabled={selectingAll}
                    className="rounded-md px-1.5 py-1 text-[12.5px] font-medium text-blue-400 hover:bg-surface-4 hover:text-blue-300"
                  >
                    {selectingAll ? "Selecting…" : `Select All ${listTotal.toLocaleString()}`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => { setSelected([]); setSelectAllAcrossPages(false); }}
                  className="rounded-md px-1.5 py-1 text-[12.5px] font-medium text-ink-3 hover:bg-surface-4 hover:text-ink"
                >
                  Clear
                </button>
                <span aria-hidden="true" className="mx-1.5 h-4 w-px bg-line-2" />
                {canBulk ? (
                  <Button variant="ghost" size="sm" onClick={handleBulkEmail}><Mail aria-hidden="true" className="!h-3.5 !w-3.5" /> Send Email</Button>
                ) : (
                  <LockedButton variant="ghost" size="sm" icon={Mail} label="Bulk messaging" requestKey="contacts:bulk_actions" accountId={accountId} reason={lockReason}>Send Email</LockedButton>
                )}
                <Button variant="ghost" size="sm" onClick={handleBulkAddTag}><Tag aria-hidden="true" className="!h-3.5 !w-3.5" /> Add Tags</Button>
                <Button variant="ghost" size="sm" onClick={() => setShowAutomationModal(true)}><Workflow aria-hidden="true" className="!h-3.5 !w-3.5" /> Add to Workflow</Button>
                {canExport ? (
                  <Button variant="ghost" size="sm" onClick={handleExportCsv}><Upload aria-hidden="true" className="!h-3.5 !w-3.5" /> Export</Button>
                ) : (
                  <LockedButton variant="ghost" size="sm" icon={Upload} label="Export contacts" requestKey="contacts:export_contacts" accountId={accountId} reason={lockReason}>Export</LockedButton>
                )}
                <div className="relative" ref={moreDropdownRef}>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-haspopup="menu"
                    aria-expanded={showMoreDropdown}
                    onClick={() => setShowMoreDropdown(!showMoreDropdown)}
                  >
                    More <ChevronDown aria-hidden="true" className="!h-3.5 !w-3.5" />
                  </Button>
                  {showMoreDropdown && (
                    <div role="menu" className={cn(MENU, "left-0 top-9 w-56")}>
                      {canBulk ? <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); handleBulkSms(); }}><MessageSquare aria-hidden="true" /> Send SMS</button> : lockedMenuItem("bulk-sms", MessageSquare, "Send SMS", "Bulk messaging")}
                      {canBulk ? <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); handleBulkEmail(); }}><Mail aria-hidden="true" /> Send Email</button> : lockedMenuItem("bulk-email", Mail, "Send Email", "Bulk messaging")}
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); loadSelectedContacts(MAX_RECIPIENTS, "A bulk WhatsApp message").then((rows) => { if (rows) setShowWhatsAppModal(true); }); }}><MessageCircle aria-hidden="true" /> Send WhatsApp</button>
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); setShowReviewsModal(true); }}><Star aria-hidden="true" /> Request Reviews</button>
                      <div className={MENU_SEP} />
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); setShowManageCompaniesModal(true); }}><Building2 aria-hidden="true" /> Set Company</button>
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); setShowManageOpportunitiesModal(true); }}><Briefcase aria-hidden="true" /> Create Opportunities</button>
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); setShowAutomationModal(true); }}><Workflow aria-hidden="true" /> Add to Workflow</button>
                      <div className={MENU_SEP} />
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); handleBulkAddTag(); }}><Tag aria-hidden="true" /> Add Tags</button>
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); setShowRemoveTagsModal(true); }}><X aria-hidden="true" /> Remove Tags</button>
                      <div className={MENU_SEP} />
                      {canExport ? <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); handleExportCsv(); }}><Upload aria-hidden="true" /> Export</button> : lockedMenuItem("bulk-export", Upload, "Export", "Export contacts")}
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); handleMerge(); }}><GitMerge aria-hidden="true" /> Merge Contacts</button>
                      {usesPostgres(accountId) && (
                        <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); startBulkJob("verify_email", [...selected], null, { verb: "Verifying the email addresses of" }); }}><Check aria-hidden="true" /> Verify Email Addresses</button>
                      )}
                    </div>
                  )}
                </div>
                <Button variant="ghost" size="sm" onClick={handleBulkDelete} className="ml-auto text-red-300 hover:bg-red-500/10 hover:text-red-300">
                  <Trash2 aria-hidden="true" className="!h-3.5 !w-3.5" /> Delete
                </Button>
              </div>
            )}

            {/* Table */}
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full border-separate border-spacing-0 text-left">
                <thead className="sticky top-0 z-10 select-none">
                  <tr>
                    <th scope="col" className="sticky left-0 z-10 h-9 w-10 border-b border-line bg-surface-1 pl-4 pr-1">
                      <input
                        type="checkbox"
                        aria-label="Select all contacts on this page"
                        checked={pageAllSelected}
                        ref={el => { if (el) el.indeterminate = pageSomeSelected; }}
                        onChange={toggleSelectPage}
                        className={CHECKBOX}
                      />
                    </th>
                    {visibleColumns.map((colKey) => {
                      const colDef = ALL_52_COLUMNS.find(c => c.key === colKey) || { label: colKey, key: colKey };
                      const isSorted = sortField === colKey;
                      return (
                        <th
                          key={colKey}
                          scope="col"
                          aria-sort={isSorted ? (sortDirection === "asc" ? "ascending" : "descending") : "none"}
                          className="h-9 whitespace-nowrap border-b border-line bg-surface-1 px-3 text-[12px] font-medium text-ink-3"
                        >
                          <button
                            type="button"
                            onClick={() => handleSort(colKey)}
                            className={cn(
                              "group/sort -mx-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-surface-3 hover:text-ink-2",
                              isSorted && "text-ink"
                            )}
                          >
                            {colDef.label}
                            {isSorted ? (
                              sortDirection === "asc"
                                ? <ArrowUp aria-hidden="true" className="h-3 w-3 text-ink-2" />
                                : <ArrowDown aria-hidden="true" className="h-3 w-3 text-ink-2" />
                            ) : (
                              <ArrowUpDown aria-hidden="true" className="h-3 w-3 text-ink-4 opacity-0 transition-opacity group-hover/sort:opacity-100" />
                            )}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>

                <tbody aria-busy={listLoading}>
                  {listLoading ? (
                    Array.from({ length: 8 }).map((_, i) => (
                      <tr key={`sk-${i}`} aria-hidden="true">
                        <td className="h-11 border-b border-line pl-4 pr-1"><span className="block h-3.5 w-3.5 rounded bg-surface-3" /></td>
                        {visibleColumns.map((colKey, j) => (
                          <td key={colKey} className="h-11 border-b border-line px-3">
                            <span className={cn("block h-2.5 animate-pulse rounded bg-surface-3", j === 0 ? "w-32" : "w-20")} />
                          </td>
                        ))}
                      </tr>
                    ))
                  ) : paginatedContacts.length === 0 ? (
                    <tr>
                      <td colSpan={visibleColumns.length + 1}>
                        {large && largeList.error ? (
                          <EmptyState
                            icon={Search}
                            title="The contacts could not be loaded"
                            body={largeList.error}
                            action={<Button variant="outline" size="sm" onClick={() => setListVersion(v => v + 1)}>Try Again</Button>}
                          />
                        ) : search || activeFiltersCount > 0 || activeSmartList !== "All" ? (
                          <EmptyState
                            icon={Search}
                            title="No contacts match this view"
                            body="Try a different search term, or clear the filters to see every contact."
                            action={
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => { setSearch(""); setFilters({ status: "all", source: "all", tag: "all", hasPhone: false, hasEmail: false }); setAdvancedConditions(null); setActiveSmartList("All"); }}
                              >
                                Clear Search and Filters
                              </Button>
                            }
                          />
                        ) : (
                          <EmptyState
                            icon={Users}
                            title="No contacts yet"
                            body="Add your first contact by hand, or import a CSV from your old system."
                            action={
                              <>
                                {canImport ? (
                                  <Button variant="outline" size="sm" onClick={() => setShowImportModal(true)}>Import CSV</Button>
                                ) : (
                                  <LockedButton size="sm" label="Import contacts" requestKey="contacts:import_contacts" accountId={accountId} reason={lockReason}>Import CSV</LockedButton>
                                )}
                                <Button size="sm" onClick={() => setShowAddDrawer(true)}><Plus aria-hidden="true" /> Add Contact</Button>
                              </>
                            }
                          />
                        )}
                      </td>
                    </tr>
                  ) : (
                    paginatedContacts.map(c => {
                      const fullName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || "Unnamed Contact";
                      const isSelected = selectedSet.has(c.id);
                      const detailPath = `/account/${accountId}/contacts/${c.id}`;
                      const cell = "h-11 whitespace-nowrap border-b border-line px-3 text-[13px] text-ink-2";

                      return (
                        <tr
                          key={c.id}
                          onClick={() => navigate(detailPath, { state: { contact: c, contactIds: listIds, listSpec: navSpec } })}
                          aria-selected={isSelected}
                          className={cn(
                            "group cursor-pointer transition-colors",
                            isSelected ? "bg-primary/[0.07] hover:bg-primary/10" : "hover:bg-surface-2"
                          )}
                        >
                          <td className="h-11 w-10 border-b border-line pl-4 pr-1" onClick={e => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              aria-label={`Select ${fullName}`}
                              checked={isSelected}
                              onChange={() => toggleSelect(c.id)}
                              className={CHECKBOX}
                            />
                          </td>

                          {visibleColumns.map((colKey) => {
                            if (colKey === "name") {
                              return (
                                <td key="name" className={cn(cell, "max-w-[260px]")}>
                                  <div className="flex min-w-0 items-center gap-2.5">
                                    <ContactAvatar name={fullName} />
                                    <Link
                                      to={detailPath}
                                      state={{ contact: c, contactIds: listIds, listSpec: navSpec }}
                                      state={{ contact: c }}
                                      onClick={e => e.stopPropagation()}
                                      className="truncate rounded font-medium text-ink hover:underline hover:decoration-line-2 hover:underline-offset-4"
                                      title={fullName}
                                    >
                                      {fullName}
                                    </Link>
                                  </div>
                                </td>
                              );
                            }

                            if (colKey === "phone") {
                              return (
                                <td key="phone" className={cell}>
                                  {c.phone ? (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        requestDialer(c.phone);
                                      }}
                                      className="-mx-1.5 inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 tabular-nums text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
                                      aria-label={`Call ${fullName} at ${c.phone}`}
                                    >
                                      <Phone aria-hidden="true" className="h-3 w-3 text-ink-4" />
                                      {formatPhoneDisplay(c.phone)}
                                    </button>
                                  ) : (
                                    <span className="text-ink-4">—</span>
                                  )}
                                </td>
                              );
                            }

                            if (colKey === "email") {
                              return (
                                <td key="email" className={cn(cell, "max-w-[240px] truncate")}>
                                  {c.email ? <span className="truncate" title={c.email}>{c.email}</span> : <span className="text-ink-4">—</span>}
                                </td>
                              );
                            }

                            if (colKey === "company") {
                              return (
                                <td key="company" className={cn(cell, "max-w-[200px] truncate")}>
                                  {c.company || <span className="text-ink-4">—</span>}
                                </td>
                              );
                            }

                            if (colKey === "created_date") {
                              return (
                                <td key="created_date" className={cn(cell, "tabular-nums text-ink-3")}>
                                  {formatDateTimeEDT(c.created_date)}
                                </td>
                              );
                            }

                            if (colKey === "last_activity_at") {
                              return (
                                <td key="last_activity_at" className={cn(cell, "tabular-nums text-ink-3")}>
                                  <LastActivityCell contact={c} />
                                </td>
                              );
                            }

                            if (colKey === "tags") {
                              return (
                                <td key="tags" className={cell}>
                                  {c.tags && c.tags.length > 0 ? (
                                    <div className="flex items-center gap-1">
                                      {c.tags.slice(0, 2).map(t => (
                                        <span key={t} className="inline-flex h-5 items-center rounded-md border border-line-2 bg-surface-3 px-1.5 text-[11.5px] text-ink-2">
                                          {t}
                                        </span>
                                      ))}
                                      {c.tags.length > 2 && (
                                        <span className="text-[11.5px] tabular-nums text-ink-3" title={c.tags.slice(2).join(", ")}>
                                          +{c.tags.length - 2}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-ink-4">—</span>
                                  )}
                                </td>
                              );
                            }

                            return (
                              <td key={colKey} className={cn(cell, "max-w-[220px] truncate")}>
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

            {/* Pagination */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[12.5px] text-ink-3">
              <p className="tabular-nums">
                {large && largeList.total === null && paginatedContacts.length > 0
                  ? <>Showing the first <span className="text-ink-2">{paginatedContacts.length}</span> matches</>
                  : listTotal === 0
                  ? "No contacts"
                  : <>Showing <span className="text-ink-2">{rangeStart}–{rangeEnd}</span> of <span className="text-ink-2">{listTotal.toLocaleString()}</span></>}
              </p>

              <div className="flex items-center gap-3">
                <div className="relative flex items-center gap-2">
                  <span>Rows per page</span>
                  <button
                    type="button"
                    aria-haspopup="listbox"
                    aria-expanded={showPageSizeDropdown}
                    aria-label={`Rows per page: ${pageSize}`}
                    onClick={() => setShowPageSizeDropdown(!showPageSizeDropdown)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-line-2 bg-surface-1 px-2 tabular-nums text-ink-2 transition-colors hover:bg-surface-3"
                  >
                    {pageSize}
                    <ChevronDown aria-hidden="true" className="h-3 w-3 text-ink-3" />
                  </button>
                  {showPageSizeDropdown && (
                    <div role="listbox" className={cn(MENU, "bottom-9 right-0 w-24")}>
                      {PAGE_SIZE_OPTIONS.map(s => (
                        <button
                          key={s}
                          role="option"
                          aria-selected={pageSize === s}
                          type="button"
                          onClick={() => { setPageSize(s); setPage(1); setShowPageSizeDropdown(false); }}
                          className={cn(MENU_ITEM, "justify-between tabular-nums", pageSize === s && "text-ink")}
                        >
                          {s}
                          {pageSize === s && <Check aria-hidden="true" className="!text-blue-400" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <span className="tabular-nums">Page {page.toLocaleString()} of {totalPages.toLocaleString()}</span>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="Previous page"
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                    disabled={page === 1}
                    className="grid h-7 w-7 place-items-center rounded-lg border border-line-2 bg-surface-1 text-ink-2 transition-colors hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40"
                  >
                    <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Next page"
                    onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                    disabled={page >= totalPages || (large && largeList.loading)}
                    className="grid h-7 w-7 place-items-center rounded-lg border border-line-2 bg-surface-1 text-ink-2 transition-colors hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40"
                  >
                    <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* Add contact drawer */}
      {showAddDrawer && (
        <div className="fixed inset-0 z-50 flex animate-in fade-in duration-150">
          <div aria-hidden="true" onClick={() => setShowAddDrawer(false)} className="flex-1 bg-black/60" />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-contact-title"
            className="flex h-full w-full max-w-[460px] flex-col border-l border-line-2 bg-surface-1 animate-in slide-in-from-right duration-200"
          >
            <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
              <div>
                <h2 id="add-contact-title" className="text-[15px] font-semibold text-ink">Add Contact</h2>
                <p className="mt-0.5 text-[12.5px] text-ink-3">Only first name is required. You can fill in the rest later.</p>
              </div>
              <button
                aria-label="Close"
                type="button"
                onClick={() => setShowAddDrawer(false)}
                className="-mr-2 grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
              <fieldset className="space-y-3">
                <legend className="eyebrow mb-3">Person</legend>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="add-first-name" className={LABEL}>
                      First Name <span className="text-red-400" aria-hidden="true">*</span>
                    </label>
                    <input
                      id="add-first-name"
                      name="first_name"
                      autoComplete="given-name"
                      required
                      autoFocus
                      aria-invalid={Boolean(addFormErrors.first_name)}
                      aria-describedby={addFormErrors.first_name ? "add-first-name-err" : undefined}
                      placeholder="Jordan"
                      value={addForm.first_name}
                      onChange={e => handleAddFormChange("first_name", e.target.value)}
                      className={cn(FIELD, addFormErrors.first_name && "border-red-500/60")}
                    />
                    {addFormErrors.first_name && (
                      <p id="add-first-name-err" className="mt-1 text-[12px] text-red-400">{addFormErrors.first_name}</p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="add-last-name" className={LABEL}>Last Name</label>
                    <input
                      id="add-last-name"
                      name="last_name"
                      autoComplete="family-name"
                      placeholder="Lee"
                      value={addForm.last_name}
                      onChange={e => handleAddFormChange("last_name", e.target.value)}
                      className={FIELD}
                    />
                  </div>
                </div>
              </fieldset>

              <fieldset className="space-y-3">
                <legend className="eyebrow mb-3">Reach</legend>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="add-email" className={LABEL}>Email</label>
                    <div className="flex items-center gap-1.5">
                      {(addForm.additional_emails || []).length > 0 && (
                        <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                          <Star aria-hidden="true" className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> Default
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setAddForm(p => ({ ...p, additional_emails: [...(p.additional_emails || []), ""] }))}
                        title="Add additional email"
                        aria-label="Add additional email"
                        className="grid h-5 w-5 place-items-center rounded text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                      >
                        <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <input
                    id="add-email"
                    name="email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    spellCheck={false}
                    aria-invalid={Boolean(addFormErrors.email)}
                    aria-describedby={addFormErrors.email ? "add-email-err" : undefined}
                    placeholder="jordan@company.com"
                    value={addForm.email}
                    onChange={e => handleAddFormChange("email", e.target.value)}
                    className={cn(FIELD, addFormErrors.email && "border-red-500/60")}
                  />
                  {addFormErrors.email && (
                    <p id="add-email-err" className="mt-1 text-[12px] text-red-400">{addFormErrors.email}</p>
                  )}

                  {(addForm.additional_emails || []).map((item, idx) => (
                    <div key={idx} className="mt-2 flex items-center gap-1.5">
                      <input
                        type="email"
                        inputMode="email"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="Additional email"
                        value={item}
                        onChange={e => {
                          const next = [...(addForm.additional_emails || [])];
                          next[idx] = e.target.value;
                          setAddForm(p => ({ ...p, additional_emails: next }));
                        }}
                        className={cn(FIELD, "flex-1")}
                      />
                      <button
                        type="button"
                        onClick={() => handleSetDefaultAddEmail(idx)}
                        title="Make default email"
                        aria-label="Make default email"
                        className="inline-flex items-center gap-1 rounded-lg border border-line-2 bg-surface-2 px-2 py-1.5 text-[11px] font-medium text-ink-3 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300 shrink-0"
                      >
                        <Star aria-hidden="true" className="h-3 w-3" />
                        <span>Default</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = (addForm.additional_emails || []).filter((_, i) => i !== idx);
                          setAddForm(p => ({ ...p, additional_emails: next }));
                        }}
                        title="Remove additional email"
                        aria-label="Remove additional email"
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-4 transition-colors hover:bg-surface-3 hover:text-red-400"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className={LABEL} id="add-phone-label">Phone</span>
                    <div className="flex items-center gap-1.5">
                      {(addForm.additional_phones || []).length > 0 && (
                        <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                          <Star aria-hidden="true" className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> Default
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setAddForm(p => ({ ...p, additional_phones: [...(p.additional_phones || []), ""] }))}
                        title="Add additional phone"
                        aria-label="Add additional phone"
                        className="grid h-5 w-5 place-items-center rounded text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                      >
                        <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div aria-labelledby="add-phone-label" role="group">
                    <PhoneInput
                      value={addForm.phone}
                      onChange={e => handleAddFormChange("phone", e.target.value)}
                      error={Boolean(addFormErrors.phone)}
                    />
                  </div>
                  {addFormErrors.phone && (
                    <p className="mt-1 text-[12px] text-red-400">{addFormErrors.phone}</p>
                  )}

                  {(addForm.additional_phones || []).map((item, idx) => (
                    <div key={idx} className="mt-2 flex items-center gap-1.5">
                      <div className="flex-1">
                        <PhoneInput
                          value={item}
                          onChange={e => {
                            const val = e?.target ? e.target.value : e;
                            const next = [...(addForm.additional_phones || [])];
                            next[idx] = val;
                            setAddForm(p => ({ ...p, additional_phones: next }));
                          }}
                          placeholder="Additional phone"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSetDefaultAddPhone(idx)}
                        title="Make default phone"
                        aria-label="Make default phone"
                        className="inline-flex items-center gap-1 rounded-lg border border-line-2 bg-surface-2 px-2 py-1.5 text-[11px] font-medium text-ink-3 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300 shrink-0"
                      >
                        <Star aria-hidden="true" className="h-3 w-3" />
                        <span>Default</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = (addForm.additional_phones || []).filter((_, i) => i !== idx);
                          setAddForm(p => ({ ...p, additional_phones: next }));
                        }}
                        title="Remove additional phone"
                        aria-label="Remove additional phone"
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-4 transition-colors hover:bg-surface-3 hover:text-red-400"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </fieldset>

              <fieldset className="space-y-3">
                <legend className="eyebrow mb-3">Work</legend>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="add-company" className={LABEL}>Business Name</label>
                    <input
                      id="add-company"
                      name="company"
                      autoComplete="organization"
                      placeholder="Acme Corporation"
                      value={addForm.company}
                      onChange={e => handleAddFormChange("company", e.target.value)}
                      className={FIELD}
                    />
                  </div>
                  <div>
                    <label htmlFor="add-job-title" className={LABEL}>Job Title</label>
                    <input
                      id="add-job-title"
                      name="job_title"
                      autoComplete="organization-title"
                      placeholder="Sales Director"
                      value={addForm.job_title}
                      onChange={e => handleAddFormChange("job_title", e.target.value)}
                      className={FIELD}
                    />
                  </div>
                </div>
              </fieldset>

              <fieldset className="space-y-3">
                <legend className="eyebrow mb-3">Classification</legend>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="add-status" className={LABEL}>Contact Type</label>
                    <select
                      id="add-status"
                      value={addForm.status}
                      onChange={e => handleAddFormChange("status", e.target.value)}
                      className={FIELD}
                    >
                      <option value="lead">Lead</option>
                      <option value="prospect">Prospect</option>
                      <option value="customer">Customer</option>
                      <option value="churned">Churned</option>
                      <option value="unqualified">Unqualified</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="add-source" className={LABEL}>Source</label>
                    <select
                      id="add-source"
                      value={addForm.source}
                      onChange={e => handleAddFormChange("source", e.target.value)}
                      className={FIELD}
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
                  <label htmlFor="add-tags" className={LABEL}>Tags</label>
                  {(addForm.tags || []).length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {(addForm.tags || []).map(t => (
                        <span key={t} className="inline-flex h-6 items-center gap-1 rounded-md border border-line-2 bg-surface-3 pl-2 pr-1 text-[12px] text-ink-2">
                          {t}
                          <button aria-label={`Remove tag ${t}`} type="button" onClick={() => removeAddTag(t)} className="grid h-4 w-4 place-items-center rounded text-ink-3 hover:bg-surface-4 hover:text-ink">
                            <X aria-hidden="true" className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <TagSuggestInput
                    id="add-tags"
                    aria-describedby="add-tags-hint"
                    placeholder="new lead, vip…"
                    value={addTagInput}
                    onChange={setAddTagInput}
                    onCommit={commitAddTag}
                    suggestions={knownTags}
                    exclude={addForm.tags || []}
                    onKeyDown={handleAddTagKey}
                    inputClassName={FIELD}
                  />
                  <p id="add-tags-hint" className="mt-1 text-[12px] text-ink-4">Press Enter or comma to add a tag, or pick an existing one.</p>
                </div>
              </fieldset>

              {contactCustomFields.length > 0 && (
                <fieldset className="space-y-3">
                  <legend className="eyebrow mb-3">Custom Fields</legend>
                  {contactCustomFields.map(cf => (
                    <div key={cf.id}>
                      <label htmlFor={`add-cf-${cf.id}`} className={LABEL}>{cf.field_name || cf.name}</label>
                      <input
                        id={`add-cf-${cf.id}`}
                        type="text"
                        autoComplete="off"
                        value={addCustomValues[cf.id] || ""}
                        onChange={e => setAddCustomValues(p => ({ ...p, [cf.id]: e.target.value }))}
                        className={FIELD}
                      />
                    </div>
                  ))}
                </fieldset>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-line px-6 py-3">
              <Button type="button" variant="ghost" size="sm" onClick={() => saveNewContact(true)} disabled={savingAdd}>
                Save and Add Another
              </Button>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setShowAddDrawer(false)}>
                  Cancel
                </Button>
                <Button type="button" size="sm" onClick={() => saveNewContact(false)} disabled={savingAdd}>
                  {savingAdd ? "Saving…" : "Save Contact"}
                </Button>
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
        <ContactsDialog
          title="Add to Workflow"
          description={`Enroll ${selected.length} selected contact${selected.length === 1 ? "" : "s"} in a published workflow. Contacts already in it are skipped.`}
          onClose={() => { if (!bulkBusy) setShowAutomationModal(false); }}
          footer={
            <>
              <Button variant="outline" size="sm" onClick={() => setShowAutomationModal(false)} disabled={bulkBusy}>Cancel</Button>
              <Button size="sm" onClick={handleTriggerAutomation} disabled={bulkBusy || !workflows.length}>{bulkBusy ? "Adding…" : "Enroll Contacts"}</Button>
            </>
          }
        >
          <label htmlFor="bulk-workflow" className={LABEL}>Workflow</label>
          {loadingWorkflows ? (
            <p className="text-[13px] text-ink-3">Loading workflows…</p>
          ) : workflows.length > 0 ? (
            <select id="bulk-workflow" value={selectedWorkflowId} onChange={e => setSelectedWorkflowId(e.target.value)} className={FIELD}>
              {workflows.map(w => (
                <option key={w.id} value={w.id}>{w.name || "Untitled Workflow"}</option>
              ))}
            </select>
          ) : (
            <p className="text-[13px] text-ink-3">
              No published workflows yet. <Link to={`/account/${accountId}/automation`} className="text-blue-400 hover:text-blue-300">Create and publish one</Link>, then come back.
            </p>
          )}
          {workflows.length > 0 && (
            <div className="mt-4 border-t border-line pt-4">
              <BulkScheduleFields value={workflowSchedule} onChange={setWorkflowSchedule} timeZone={bulkTimeZone} recipientCount={selected.length} disabled={bulkBusy} idPrefix="bulk-workflow" />
            </div>
          )}
        </ContactsDialog>
      )}

      {showManageCompaniesModal && (
        <ContactsDialog
          title="Set Company"
          description={`Set the business name on ${selected.length} selected contact${selected.length === 1 ? "" : "s"}.`}
          onClose={() => setShowManageCompaniesModal(false)}
          footer={
            <>
              <Button variant="outline" size="sm" onClick={() => setShowManageCompaniesModal(false)}>Cancel</Button>
              <Button size="sm" onClick={handleSaveCompanies}>Update Company</Button>
            </>
          }
        >
          <label htmlFor="bulk-company" className={LABEL}>Business Name</label>
          <input
            id="bulk-company"
            type="text"
            autoComplete="organization"
            placeholder="Five Star Mechanical"
            value={newCompanyName}
            onChange={e => setNewCompanyName(e.target.value)}
            className={FIELD}
          />
        </ContactsDialog>
      )}

      {showManageOpportunitiesModal && (
        <ContactsDialog
          title="Create Opportunities"
          description={`Open a pipeline deal for each of the ${selected.length} selected contact${selected.length === 1 ? "" : "s"}.`}
          onClose={() => { if (!bulkBusy) setShowManageOpportunitiesModal(false); }}
          footer={
            <>
              <Button variant="outline" size="sm" onClick={() => setShowManageOpportunitiesModal(false)} disabled={bulkBusy}>Cancel</Button>
              <Button size="sm" onClick={handleSaveOpportunities} disabled={bulkBusy || !oppPipeline || !oppStage}>{bulkBusy ? "Creating…" : "Create Deals"}</Button>
            </>
          }
        >
          {oppPipelines.length === 0 ? (
            <p className="text-[13px] text-ink-3">
              This sub-account has no pipelines yet. <Link to={`/account/${accountId}/opportunities`} className="text-blue-400 hover:text-blue-300">Open Opportunities</Link> to set one up.
            </p>
          ) : (
            <div className="space-y-3">
              <div>
                <label htmlFor="bulk-pipeline" className={LABEL}>Pipeline</label>
                <select
                  id="bulk-pipeline"
                  value={oppPipelineId}
                  onChange={e => {
                    setOppPipelineId(e.target.value);
                    const p = oppPipelines.find(x => x.id === e.target.value);
                    setOppStage(p?.stages?.[0]?.name || "");
                  }}
                  className={FIELD}
                >
                  {oppPipelines.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="bulk-stage" className={LABEL}>Stage</label>
                <select id="bulk-stage" value={oppStage} onChange={e => setOppStage(e.target.value)} className={FIELD}>
                  {oppStages.map(st => <option key={st.name} value={st.name}>{st.name}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="bulk-value" className={LABEL}>Value ({accountCurrency})</label>
                <input
                  id="bulk-value"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  placeholder="1500"
                  value={oppValue}
                  onChange={e => setOppValue(e.target.value)}
                  className={cn(FIELD, "tabular-nums")}
                />
              </div>
            </div>
          )}
        </ContactsDialog>
      )}

      {showReviewsModal && (
        <ContactsDialog
          title="Request Reviews"
          description={`Send a review request to ${selected.length} contact${selected.length === 1 ? "" : "s"}. The message and review link come from your Reputation settings.`}
          onClose={() => { if (!bulkBusy) setShowReviewsModal(false); }}
          footer={
            <>
              <Button variant="outline" size="sm" onClick={() => setShowReviewsModal(false)} disabled={bulkBusy}>Cancel</Button>
              <Button size="sm" onClick={handleSendReviews} disabled={bulkBusy}>{bulkBusy ? "Sending…" : "Send Request"}</Button>
            </>
          }
        >
          <fieldset>
            <legend className={LABEL}>Send By</legend>
            <div role="radiogroup" className="flex gap-2">
              {[["sms", "SMS"], ["email", "Email"]].map(([key, label]) => (
                <label
                  key={key}
                  className={cn(
                    "flex h-9 flex-1 cursor-pointer items-center justify-center gap-2 rounded-lg border text-[13px] transition-colors",
                    reviewChannel === key ? "border-primary/40 bg-primary/10 text-ink" : "border-line text-ink-2 hover:bg-surface-2"
                  )}
                >
                  <input type="radio" name="review-channel" value={key} checked={reviewChannel === key} onChange={() => setReviewChannel(key)} className="h-3.5 w-3.5 accent-[#2563eb]" />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        </ContactsDialog>
      )}

      {showRemoveTagsModal && (
        <ContactsDialog
          title="Remove Tag"
          description={`Pick a tag to remove from ${selected.length} selected contact${selected.length === 1 ? "" : "s"}.`}
          onClose={() => { setShowRemoveTagsModal(false); setTagToRemove(""); }}
          footer={
            <>
              <Button variant="outline" size="sm" onClick={() => { setShowRemoveTagsModal(false); setTagToRemove(""); }}>Cancel</Button>
              <Button variant="destructive" size="sm" disabled={!tagToRemove} onClick={handleRemoveTag}>Remove Tag</Button>
            </>
          }
        >
          {tagsOnSelected.length > 0 ? (
            <div role="radiogroup" aria-label="Tag to remove" className="max-h-56 space-y-1 overflow-y-auto">
              {tagsOnSelected.map(t => (
                <label
                  key={t}
                  className={cn(
                    "flex h-9 cursor-pointer items-center justify-between rounded-lg border px-3 text-[13px] transition-colors",
                    tagToRemove === t ? "border-primary/40 bg-primary/10 text-ink" : "border-line text-ink-2 hover:bg-surface-2"
                  )}
                >
                  <span>{t}</span>
                  <input
                    type="radio"
                    name="remove-tag-radio"
                    checked={tagToRemove === t}
                    onChange={() => setTagToRemove(t)}
                    className="h-3.5 w-3.5 accent-[#2563eb]"
                  />
                </label>
              ))}
            </div>
          ) : (
            <p className="text-[13px] text-ink-3">None of the selected contacts have tags.</p>
          )}
          {tagsOnSelected.length > 0 && (
            <div className="mt-4 border-t border-line pt-4">
              <BulkScheduleFields value={removeTagSchedule} onChange={setRemoveTagSchedule} timeZone={bulkTimeZone} recipientCount={selected.length} idPrefix="bulk-remove-tag" />
            </div>
          )}
        </ContactsDialog>
      )}

      <MergeContactsDialog
        open={Boolean(mergeGroup)}
        onOpenChange={(v) => { if (!v) setMergeGroup(null); }}
        accountId={accountId}
        contacts={mergeGroup || []}
        customFields={contactFieldDefs}
        onMerged={() => {
          setMergeGroup(null);
          setSelected([]);
          setSelectAllAcrossPages(false);
          loadData();
        }}
      />

      {showWhatsAppModal && (
        <BulkWhatsAppModal accountId={accountId} contactIds={selected} contacts={bulkContacts} timeZone={bulkTimeZone} onClose={() => setShowWhatsAppModal(false)} onStarted={onWhatsAppStarted} />
      )}

      {/* Common Modals */}
      {showAddSmartListModal && (
        <AddSmartListPanel
          initialData={editingSmartList}
          contacts={large ? [] : contacts}
          large={large}
          accountTotal={accountTotal}
          availableTags={allAvailableTags}
          customFields={contactFieldDefs}
          teamMembers={teamMembers}
          accountId={accountId}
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
        selectedContacts={bulkContacts}
        accountId={accountId}
        onViewActions={() => setActiveTab("Bulk Actions")}
        timeZone={bulkTimeZone}
        onComplete={() => {
          setSelected([]);
          setSelectAllAcrossPages(false);
          loadData();
        }}
      />

      <BulkEmailModal
        open={showBulkEmailModal}
        onClose={() => setShowBulkEmailModal(false)}
        selectedContacts={bulkContacts}
        accountId={accountId}
        onViewActions={() => setActiveTab("Bulk Actions")}
        timeZone={bulkTimeZone}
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
        selectedContacts={showBulkTagModal ? (selectedContacts.length === selected.length ? selectedContacts : selected.map(id => ({ id }))) : []}
        accountId={accountId}
        tagsMeta={subAccountData?.tags_meta}
        timeZone={bulkTimeZone}
        onApplied={(ids, _tags, merge) => { const done = new Set(ids); setContacts(prev => prev.map(c => (done.has(c.id) ? { ...c, tags: merge(c.tags) } : c))); }}
        onComplete={() => setSelected([])}
      />

      <BulkDeleteModal
        open={showBulkDeleteModal}
        onClose={() => setShowBulkDeleteModal(false)}
        selectedCount={selected.length}
        onConfirm={confirmBulkDelete}
        deleting={deletingBulk}
      />

    </Page>
  );
}
