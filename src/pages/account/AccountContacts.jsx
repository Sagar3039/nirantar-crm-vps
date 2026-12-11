import { auth } from "@/lib/firebase";
import { createSmartList, deleteSmartList, listSmartLists, updateSmartList } from "@/lib/smartListsApi";
import { listSchemaRecords } from "@/lib/customSchema";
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
  GitMerge, MessageCircle, MoreHorizontal, MoreVertical, RotateCcw, CalendarPlus, Copy, GripVertical, Check, Pencil, RefreshCw,
  ChevronLeft, ChevronRight, Users, Lock, Bot
} from "lucide-react";
import NewSessionDialog from "@/components/powerDialer/NewSessionDialog";
import { Page, PageHeader, PageTabs, EmptyState, Section, Toolbar } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import LockedButton from "@/components/access/LockedButton";
import { cn } from "@/lib/utils";
import { friendlySendError, userErrorMessage } from "@/lib/errorMessage";
import useTextingSetup from "@/hooks/useTextingSetup";
import useTwilioNumbers from "@/hooks/useTwilioNumbers";
import ContactPhoto, { ContactPhotoPicker, uploadContactPhoto } from "@/components/contacts/ContactPhoto";
import { toast } from "sonner";
import { effectiveContactLocation, normalizeTimeZone } from "@/lib/contactLocation";
import ContactDetailDrawer from "@/components/ContactDetailDrawer";
import AddSmartListPanel from "@/components/contacts/AddSmartListPanel";
import ImportConfirmModal from "@/components/contacts/ImportConfirmModal";
import ImportWizard from "@/components/contacts/ImportWizard";
import AiCampaignWizard from "@/components/aiCampaigns/AiCampaignWizard";
import BulkSmsModal from "@/components/contacts/BulkSmsModal";
import BulkEmailModal from "@/components/contacts/BulkEmailModal";
import BulkWhatsAppModal from "@/components/whatsapp/BulkWhatsAppModal";
import BulkTagModal from "@/components/contacts/BulkTagModal";
import TagByFieldModal from "@/components/contacts/TagByFieldModal";
import BulkDeleteModal from "@/components/contacts/BulkDeleteModal";
import SmartListsView from "@/components/contacts/tabs/SmartListsView";
import { importConditions } from "@/lib/bulkStatsModel";
import BulkActionsView from "@/components/contacts/tabs/BulkActionsView";
import TasksView from "@/components/contacts/tabs/TasksView";
import CompaniesView from "@/components/contacts/tabs/CompaniesView";
import CustomFieldsTab from "@/components/contacts/CustomFieldsTab";
import PhoneInput from "@/components/ui/phone-input";
import { runBackgroundImport } from "@/lib/backgroundImport";
import {
  parseContactsCsvFile,
  saveBlob
} from "@/utils/csvHelper";
import { validateContactForm, addTagsCaseInsensitive, withPendingTag } from "@/utils/validation";
import TagSuggestInput from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import { followBulkAction, useSubAccountTimeZone } from "@/lib/bulkActions";
import { pgStartDealsJob, pgManageContactDeals } from "@/lib/opportunitiesApi";
import { dealsJobBody } from "@/lib/opportunitiesApiModel";
import * as contactsApi from "@/lib/contactsApi";
import { pgWriter } from "@/lib/contactsWriteModel";
import BulkScheduleFields from "@/components/bulk/BulkScheduleFields";
import { buildSchedulePayload, defaultScheduleForm, validateScheduleForm } from "@/lib/bulkScheduleModel";
import { vpsList, vpsRequest, vpsWatch } from "@/lib/vpsRecords";
import { confirmAction } from "@/components/app/confirm";
import { assigneeLabel } from "@/lib/assignees";
import { currencyFor, formatMoney } from "@/lib/pipelineOps";
import { buildFieldCatalog, canSeeSmartList, countConditions, filtersOf, needsServer, removeCondition } from "@/lib/smartListFilter";
import { forgetFilterLookups, useFilterLookups } from "@/components/contacts/useFilterLookups";
import FilterDrawer from "@/components/contacts/FilterDrawer";
import CustomFieldControl from "@/components/customFields/CustomFieldControl";
import { defaultCustomValues } from "@/lib/customFieldTypes";
import { customFieldObject } from "@/lib/customFieldValues";
import { addFormLayout, addFormRules, missingRequired } from "@/lib/addContactFormModel";
import { ADD_DND_CHANNELS, columnsStorageKey, contactDndChannels, defaultListStorageKey, dndSettingsFromForm, listColumnsKey, moveColumn, pickDefaultList, contactDndLabel, isTrackedContactColumn, restoreColumns, smartListChanges, smartListUpdate } from "@/lib/contactListModel";
import { findDuplicateGroups } from "@/lib/crmModel";
import MergeContactsDialog from "@/components/contacts/MergeContactsDialog";
import SmartListSettings from "@/components/contacts/SmartListSettings";
import { contactTabFromParam, ROW_HEIGHT_CLASS, lastListKey, listPrefsKey, normalizeListPrefs, sortByPosition } from "@/lib/contactListPrefs";
import { CONTACT_TIMEZONE_OPTIONS } from "@/lib/contactLocationOptions";
import DuplicatesView from "@/components/contacts/tabs/DuplicatesView";
import RecycleBinView from "@/components/contacts/tabs/RecycleBinView";
import LastActivityCell from "@/components/contacts/LastActivityCell";
import { stripServerContactFields } from "@/lib/lastActivity";
import { useTranslation, Trans } from "@/i18n/react";
import { formatDateTime, formatNumber } from "@/i18n/format";
import { useFilterLabels } from "@/components/contacts/filterLabels";
import { forgetContactCount } from "@/lib/contactsData";
import { filterContacts, sortContacts } from "@/lib/contactListLocal";
import { serverSpec } from "@/lib/contactListQuery";
import { queryContactIds } from "@/lib/contactsServer";
import { browserTimeZoneName, isApiSort } from "@/lib/contactsApiModel";
import { MAX_RECIPIENTS } from "@/lib/bulkMessagingModel";
import { useLargeContacts } from "@/components/contacts/useLargeContacts";
import { CONTACT_MATCHED, jobFiltersFor, pgAccountTags, pgCountContacts, pgDeleteContact, pgDownloadExport, pgListAssignees, pgStartContactsJob } from "@/lib/contactsApi";
import { useDialogKeys } from "@/hooks/useDialogKeys";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

// Every read and write of this page goes to the VPS API (Firebase is used for sign-in only): contacts through
// contactsApi (keyset pages, jobs), smart lists / workflows / pipelines / custom fields through vpsRecords with the
// page's sub-account, never Firestore.
const { createContact, startContactsJob } = pgWriter(contactsApi);
const enc = encodeURIComponent;

// Shared class strings for hand-rolled controls on this screen.
const FIELD = "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13.5px] text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] hover:border-line-3 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";
const LABEL = "mb-1.5 block text-[12.5px] font-medium text-ink-2";
const MENU = "absolute z-40 rounded-xl border border-line-2 bg-surface-2 p-1 shadow-[0_12px_32px_var(--shade-45)]";
const MENU_ITEM = "flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-ink-2 transition-colors hover:bg-surface-4 hover:text-ink focus-visible:outline-none focus-visible:bg-surface-4 [&>svg]:h-3.5 [&>svg]:w-3.5 [&>svg]:shrink-0 [&>svg]:text-ink-3";
const MENU_SEP = "my-1 h-px bg-line";
const CHECKBOX = "h-3.5 w-3.5 cursor-pointer rounded border-line-2 accent-[#2563eb]";

/** Centered dialog shell used by the bulk-action modals on this screen. */
function ContactsDialog({ title, description, children, footer, onClose, width = "max-w-md" }) {
  const { t } = useTranslation("contacts");
  // own close button in the header, so the built-in corner X (last child) is hidden
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent
        aria-label={title}
        {...(description ? {} : { "aria-describedby": undefined })}
        className={cn("block w-[calc(100%-2rem)] gap-0 rounded-xl sm:rounded-xl border-line-2 bg-surface-1 p-0 shadow-[0_24px_64px_var(--shade-50)] [&>button:last-child]:hidden", width)}
      >
        <div className="flex items-start justify-between gap-4 px-5 pt-5">
          <div className="min-w-0">
            <DialogTitle className="text-[15px] font-semibold leading-normal tracking-normal text-ink">{title}</DialogTitle>
            {description && <DialogDescription className="mt-1 text-[13px] text-ink-3">{description}</DialogDescription>}
          </div>
          <button type="button" aria-label={t("common:actions.close")} onClick={onClose} className="-mr-1.5 -mt-1 grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink">
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
        <div className="px-5 py-4">{children}</div>
        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * "Request Reviews" for the ticked contacts. With no phone connected a text can't go out, so email is picked and SMS is
 * off, with the way to connect one.
 */
function ReviewRequestsDialog({ accountId, count, busy, onClose, onSend }) {
  const { t } = useTranslation("contacts");
  const { smsOff } = useTextingSetup(accountId, useTwilioNumbers(accountId));
  const [picked, setPicked] = useState("");
  const channel = smsOff ? "email" : picked || "sms";
  return (
    <ContactsDialog
      title={t("list.reviews.title")}
      description={t("list.reviews.description", { count })}
      onClose={() => { if (!busy) onClose(); }}
      footer={
        <>
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>{t("common:actions.cancel")}</Button>
          <Button size="sm" onClick={() => onSend(channel)} disabled={busy}>{busy ? t("common:status.sending") : t("list.reviews.send")}</Button>
        </>
      }
    >
      <fieldset>
        <legend className={LABEL}>{t("list.reviews.send_by")}</legend>
        <div role="radiogroup" className="flex gap-2">
          {["sms", "email"].map((key) => {
            const off = key === "sms" && smsOff;
            return (
              <label
                key={key}
                className={cn(
                  "flex h-9 flex-1 items-center justify-center gap-2 rounded-lg border text-[13px] transition-colors",
                  off ? "cursor-not-allowed border-line text-ink-4" : "cursor-pointer",
                  !off && (channel === key ? "border-primary/40 bg-primary/10 text-ink" : "border-line text-ink-2 hover:bg-surface-2")
                )}
              >
                <input type="radio" name="review-channel" value={key} checked={channel === key} disabled={off} onChange={() => setPicked(key)} className="h-3.5 w-3.5 accent-[#2563eb]" />
                {t(`list.reviews.channels.${key}`)}
              </label>
            );
          })}
        </div>
        {smsOff && (
          <p className="mt-2 text-[12.5px] text-ink-3">
            <Trans t={t} i18nKey="list.reviews.no_phone" components={{ a: <Link to={`/account/${accountId}/settings-account?tab=phone`} className="font-medium text-ink-2 underline underline-offset-2 hover:text-ink" /> }} />
          </p>
        )}
      </fieldset>
    </ContactsDialog>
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

// Standard 52 Columns matching HighLevel Contacts. The labels are the English names (column search, saved lists);
// the table shows them through contacts:list.columns.<key> (colLabel).
const ALL_52_COLUMNS = [
  { key: "name", label: "Name", defaultVisible: true, sortable: true }, // i18n-ignore
  { key: "phone", label: "Phone", defaultVisible: true, sortable: true }, // i18n-ignore
  { key: "email", label: "Email", defaultVisible: true, sortable: true }, // i18n-ignore
  { key: "company", label: "Business", defaultVisible: true, sortable: true }, // i18n-ignore
  { key: "created_date", label: "Created", defaultVisible: true, sortable: true }, // i18n-ignore
  // Kept by the server (server/src/lib/lastActivityRule.cjs): messages and calls only, blank when there were none.
  { key: "last_activity_at", label: "Last Activity", defaultVisible: true, sortable: true }, // i18n-ignore
  { key: "tags", label: "Tags", defaultVisible: true, sortable: true }, // i18n-ignore
  { key: "status", label: "Contact Type / Status", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "first_name", label: "First Name", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "last_name", label: "Last Name", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "job_title", label: "Job Title", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "source", label: "Source", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "address", label: "Street Address", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "city", label: "City", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "state", label: "State / Region", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "postal_code", label: "Postal Code", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "country", label: "Country", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "website", label: "Website", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "date_of_birth", label: "Date of Birth", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "timezone", label: "Timezone", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "assigned_to", label: "Assigned To / Owner", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "opportunity_value", label: "Opportunity Value", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "opportunity_stage", label: "Opportunity Stage", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "pipeline", label: "Pipeline", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "follow_up_date", label: "Follow Up Date", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "dnd", label: "DND (Do Not Disturb)", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "lead_score", label: "Lead Score", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "notes_count", label: "Notes Count", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "tasks_count", label: "Tasks Count", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "last_outbound_call", label: "Last Outbound Call", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "last_inbound_call", label: "Last Inbound Call", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "last_sms_date", label: "Last SMS Date", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "last_email_date", label: "Last Email Date", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "total_calls", label: "Total Calls", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "total_sms", label: "Total SMS", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "total_emails", label: "Total Emails", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "industry", label: "Industry", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "company_size", label: "Company Size", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "annual_revenue", label: "Annual Revenue", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "linkedin_url", label: "LinkedIn URL", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "twitter", label: "Twitter / X Handle", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "facebook", label: "Facebook Profile", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "middle_name", label: "Middle Name", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "suffix", label: "Suffix", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "prefix", label: "Prefix / Salutation", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "nickname", label: "Nickname", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "secondary_phone", label: "Secondary Phone", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "secondary_email", label: "Secondary Email", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "fax", label: "Fax", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "contact_method", label: "Preferred Contact Method", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "id", label: "Contact ID", defaultVisible: false, sortable: true }, // i18n-ignore
  { key: "custom_fields_count", label: "Custom Fields Count", defaultVisible: false, sortable: true }, // i18n-ignore
];

// Columns no code path writes yet (per-channel call / SMS / email stats, note / task counts, profile fields with no
// input anywhere) showed "—" for every contact. They stay defined, but are hidden until a writer exists
// (contactListModel.UNTRACKED_CONTACT_COLUMNS; see docs/audit/FIELD_SWEEP_2026-11-22.md).
const CONTACT_COLUMNS = ALL_52_COLUMNS.filter((c) => isTrackedContactColumn(c.key));

const DEFAULT_VISIBLE_KEYS = ["name", "phone", "email", "company", "created_date", "last_activity_at", "tags"];

export default function AccountContacts() {
  const { t, i18n } = useTranslation("contacts");
  const { describe: describeCondition } = useFilterLabels();
  const colLabel = (col) => t(`list.columns.${col.key}`, { defaultValue: col.label });
  // Created column: "Oct 30, 2026 03:11 PM" in English as before; other languages through Intl (same local time).
  const lng = i18n.resolvedLanguage || i18n.language || "en";
  const formatCreated = (v) => (lng === "en" || !v || Number.isNaN(new Date(v).getTime()) ? formatDateTimeEDT(v) : formatDateTime(v, { locale: lng }));
  const dndText = (contact) => {
    const on = contactDndChannels(contact);
    if (lng === "en") return contactDndLabel(contact);
    if (!on.length) return t("common:actions.no");
    if (on[0] === "all") return t("list.dnd.all");
    return on.map((k) => t(`list.dnd.channels.${k}`, { defaultValue: k })).join(", ");
  };
  const { accountId } = useParams();
  // My Staff > Contacts checkboxes for THIS sub-account (the rules and functions enforce them too).
  const { user: authUser } = useAuth();
  const scopedUser = getScopedUser(authUser, accountId);
  const canImport = hasSubPermission(scopedUser, "contacts", "import_contacts");
  const canExport = hasSubPermission(scopedUser, "contacts", "export_contacts");
  const canBulk = hasSubPermission(scopedUser, "contacts", "bulk_actions");
  const canCall = hasSubPermission(scopedUser, "conversations", "make_calls");
  const [showPowerDialer, setShowPowerDialer] = useState(false);
  // Recycle Bin: whoever may delete contacts may see and restore them; only admins here delete them forever
  // (SubAccountLayout says who is an admin; functions/src/recycleBin checks both again).
  const isAccountAdmin = Boolean(useOutletContext()?.subAccountAccess?.isAdmin || authUser?.isPlatformAdmin || scopedUser?.isSubAccountAdmin);
  const canDeleteContacts = isAccountAdmin || hasSubPermission(scopedUser, "contacts", "delete_contacts");
  const denied = (what) => toast.error(t(`list.denied.${what}`));
  // Locked actions stay visible (with a lock) so people know they exist and can ask for them.
  const lockReason = scopedUser?.isViewer ? t("list.lock.viewer") : undefined;
  const lockedTitle = (label) => t("list.lock.title", { label });
  const lockedMenuItem = (key, Icon, text, label) => (
    <button key={key} role="menuitem" type="button" disabled aria-disabled="true" title={lockedTitle(label)} className={cn(MENU_ITEM, "cursor-not-allowed opacity-50 hover:bg-transparent hover:text-ink-2")}>
      <Icon aria-hidden="true" /> {text} <Lock aria-hidden="true" className="ml-auto" /><span className="sr-only">{t("list.lock.locked")}</span>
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
      "designation", "linkedin_url",
      // Lists of the primary Email / Phone, not custom fields (lib/contactAdditional.js)
      "additional_emails", "additional_email", "additional_phones", "additional_phone", "other_emails", "other_phones"
    ]);
    return customFields.filter(cf => {
      if (cf.object_type && cf.object_type !== "Contact") return false;
      const key = (cf.field_name || cf.name || "").toLowerCase().replace(/\s+/g, "_");
      return !standard.has(key);
    });
  }, [customFields]);
  const [subAccountData, setSubAccountData] = useState(null);
  // Settings > Contacts > "Customize the Add Contact form": which fields show, their order, which are required.
  const addLayout = useMemo(() => addFormLayout(subAccountData?.contact_settings?.add_form, contactCustomFields), [subAccountData, contactCustomFields]);
  const addRules = useMemo(() => addFormRules(addLayout), [addLayout]);
  const reqMark = (key) => (addRules.required(key) ? <span className="text-red-400" aria-hidden="true"> *</span> : null);
  const ord = (key) => ({ order: addRules.order(key) });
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
    pgListAssignees(accountId).then(list => { if (!cancelled) setTeamMembers(list || []); }).catch(() => {});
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
  // How a built-in list (All, Leads…) looked when opened: changing sort or columns shows "Unsaved changes" there too.
  const [defaultListView, setDefaultListView] = useState({ visibleColumns: DEFAULT_VISIBLE_KEYS, sortField: "created_date", sortDirection: "desc" });
  const viewNowRef = useRef(null);
  viewNowRef.current = { visibleColumns, sortField, sortDirection };
  useEffect(() => {
    if (DEFAULT_SMART_LISTS.includes(activeSmartList)) setDefaultListView(viewNowRef.current);
  }, [activeSmartList]);
  // Each built-in list remembers its own columns (and order); a saved smart list keeps them on the list.
  const viewColumnsKey = listColumnsKey(columnsKey, activeSmartList, DEFAULT_SMART_LISTS);
  useEffect(() => {
    if (!viewColumnsKey) { columnsLoadedRef.current = null; return; }
    let saved = null;
    try { saved = restoreColumns(window.localStorage.getItem(viewColumnsKey), CONTACT_COLUMNS.map((c) => c.key)); } catch { saved = null; }
    if (!saved && viewColumnsKey !== columnsKey) {
      try { saved = restoreColumns(window.localStorage.getItem(columnsKey), CONTACT_COLUMNS.map((c) => c.key)); } catch { saved = null; }
    }
    columnsLoadedRef.current = viewColumnsKey;
    const cols = saved || DEFAULT_VISIBLE_KEYS;
    setVisibleColumns(cols);
    setDefaultListView((v) => ({ ...v, visibleColumns: cols }));
  }, [viewColumnsKey, columnsKey]);
  useEffect(() => {
    if (!viewColumnsKey || columnsLoadedRef.current !== viewColumnsKey) return;
    try { window.localStorage.setItem(viewColumnsKey, JSON.stringify(visibleColumns)); } catch { /* private window: not remembered */ }
  }, [viewColumnsKey, visibleColumns]);
  const [dragColumn, setDragColumn] = useState(null);
  const [showColumnPicker, setShowColumnPicker] = useState(false);
  const [columnSearch, setColumnSearch] = useState("");

  // Selection & Bulk Actions
  const [selected, setSelected] = useState([]);
  const [selectAllAcrossPages, setSelectAllAcrossPages] = useState(false);
  const [showMoreDropdown, setShowMoreDropdown] = useState(false);
  const [showTopMenuDropdown, setShowTopMenuDropdown] = useState(false);

  // Bulk Modals
  const [showBulkEmailModal, setShowBulkEmailModal] = useState(false);
  const [showAiCampaign, setShowAiCampaign] = useState(false);
  const [showBulkSmsModal, setShowBulkSmsModal] = useState(false);
  const [showBulkTagModal, setShowBulkTagModal] = useState(false);
  const [showTagByFieldModal, setShowTagByFieldModal] = useState(false);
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
  // GoHighLevel "Manage opportunities": create new, update existing (stage / status), or both.
  const [oppMode, setOppMode] = useState("create");
  // Bulk "Set Company" (GoHighLevel "Manage companies"): replace the company, or remove it.
  const [companyMode, setCompanyMode] = useState("replace");
  const [oppStatus, setOppStatus] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);

  const [showReviewsModal, setShowReviewsModal] = useState(false);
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
  const addDrawerRef = useDialogKeys(() => setShowAddDrawer(false), { active: showAddDrawer });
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
  // A new contact starts with the custom fields' default values (Settings > Custom Fields > Set default value).
  useEffect(() => {
    if (showAddDrawer) setAddCustomValues(p => (Object.keys(p).length ? p : defaultCustomValues(contactCustomFields)));
  }, [showAddDrawer, contactCustomFields]);
  const [addFormErrors, setAddFormErrors] = useState({});
  const [addTagInput, setAddTagInput] = useState("");
  const [savingAdd, setSavingAdd] = useState(false);
  // The photo waits here until the contact is created (its file is stored under the contact's id).
  const [addPhoto, setAddPhoto] = useState(null); // { file, url }
  const pickAddPhoto = (file) => setAddPhoto((old) => {
    if (old) URL.revokeObjectURL(old.url);
    return file ? { file, url: URL.createObjectURL(file) } : null;
  });
  // Add Contact "Do not disturb" (GoHighLevel): all channels, or some.
  const [addDnd, setAddDnd] = useState({});

  // UI Tabs & Navigation
  const [activeTab, setActiveTab] = useState(() => contactTabFromParam(new URLSearchParams(window.location.search).get("tab")) || "Contacts");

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
    // pointerdown: the menus built on Radix cancel mousedown, which left "More" open under them.
    const onEscape = (e) => { if (e.key === "Escape") { setShowSortDropdown(false); setShowColumnPicker(false); setShowMoreDropdown(false); setShowTopMenuDropdown(false); } };
    document.addEventListener("keydown", onEscape);
    document.addEventListener("pointerdown", handleClickOutside);
    return () => { document.removeEventListener("pointerdown", handleClickOutside); document.removeEventListener("keydown", onEscape); };
  }, []);

  // Contacts live on the VPS: the list is always read page by page from the API (useLargeContacts), whatever the size
  // of the sub-account, with search, filters, smart lists and sorting worked out in SQL there. Only the total is read here.
  const loadData = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    try {
      const total = await pgCountContacts(accountId).catch(() => null);
      setLarge(true);
      setAccountTotal(total ?? 0);
      setContacts([]);
      setListVersion((v) => v + 1);
    } catch (err) {
      console.error("Failed to load contacts:", err);
      toast.error(t("list.toasts.load_failed"));
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  const loadSmartLists = useCallback(async () => {
    if (!accountId) return;
    try {
      const res = await listSmartLists(accountId);
      // Lists kept private or shared with others are shown to their creator and the people they're shared with.
      const uid = authUser?.uid || auth.currentUser?.uid || null;
      setCustomSmartLists(sortByPosition((res || []).filter(sl => canSeeSmartList(sl, uid, { admin: isAccountAdmin }))));
    } catch (err) {
      console.warn("Could not load smart lists:", err);
    }
  }, [accountId, authUser?.uid, isAccountAdmin]);

  // Load Workflows for Automation Modal
  useEffect(() => {
    if (!accountId) return;
    setLoadingWorkflows(true);
    vpsList(accountId, "Automation")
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

  // Live smart lists (VPS records API + the account's change stream), only the ones this person may see.
  useEffect(() => {
    if (!accountId) return undefined;
    const uid = authUser?.uid || auth.currentUser?.uid || null;
    return vpsWatch(accountId, "SmartList", {}, (lists) => setCustomSmartLists((lists || []).filter(sl => canSeeSmartList(sl, uid, { admin: isAccountAdmin }))), (err) => console.warn("Smart lists could not be loaded:", err?.message));
  }, [accountId, authUser?.uid, isAccountAdmin]);

  // Synchronize URL parameters into active tab and active smart list
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const slParam = params.get("smartList");
    if (slParam) {
      setActiveSmartList(slParam);
      setActiveTab("Contacts");
    }
    // "Show imported" (Bulk Actions): the contacts of one import
    const importJob = params.get("importJob");
    if (importJob) {
      forgetFilterLookups(accountId);
      setActiveSmartList("All");
      setAdvancedConditions(importConditions(importJob));
      setActiveTab("Contacts");
    }
    const tabParam = params.get("tab");
    if (tabParam) setActiveTab(contactTabFromParam(tabParam) || "Contacts");
  }, [location.search, accountId]);

  useEffect(() => {
    loadData();

    const handleUpdate = () => {
      forgetContactCount(accountId);
      loadData();
      loadSmartLists();
    };
    window.addEventListener("crm-contacts-updated", handleUpdate);

    vpsRequest("GET", `/v1/accounts/${enc(accountId)}`)
      .then(res => { if (res?.subAccount) setSubAccountData({ ...res.subAccount, id: accountId }); })
      .catch(() => {});

    // Custom fields: Settings > Custom Fields on the VPS (src/lib/customSchema.js).
    listSchemaRecords(accountId)
      .then(({ fields }) => setCustomFields((fields || []).filter(f => !f.sub_account_id || f.sub_account_id === accountId)))
      .catch(err => console.warn("Custom fields could not be loaded:", err?.message));

    return () => window.removeEventListener("crm-contacts-updated", handleUpdate);
  }, [accountId, loadData, loadSmartLists]);

  const companyFieldDefs = useMemo(() => customFields.filter(cf => customFieldObject(cf) === "Business"), [customFields]);
  const contactFieldDefs = useMemo(() => customFields.filter(cf => !cf.object_type || cf.object_type === "Contact"), [customFields]);
  // The team lets "Assigned To" smart-list conditions match uid, email and name owners alike.
  // Pipelines, workflows, offers and courses for the filters that pick one (loaded when filters are first used).
  const filterLookups = useFilterLookups(accountId, showAdvancedFilters || showAddSmartListModal || countConditions(advancedConditions) > 0);
  const fieldCatalog = useMemo(() => buildFieldCatalog(contactFieldDefs, { members: teamMembers, lookups: filterLookups }), [contactFieldDefs, teamMembers, filterLookups]);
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
    pgAccountTags(accountId)
      .then((tags) => { if (alive) setServerTags((tags || []).map((t) => t.name)); })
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

  // Filters on other records (opportunities, workflows, appointments, attribution ...) and sorts the browser can't do
  // are worked out on the server even for a small sub-account: the list then pages like a large one.
  const serverList = large || needsServer(advancedConditions) || needsServer(listSpec.list ? filtersOf(listSpec.list) : null);
  // Small sub-account: filtered and sorted here.
  const filteredContacts = useMemo(() => (serverList ? [] : filterContacts(contacts, listSpec, fieldCatalog)), [serverList, contacts, listSpec, fieldCatalog]);
  const sortedContacts = useMemo(() => (serverList ? [] : sortContacts(filteredContacts, { sortField, sortDirection }, teamMembers)), [serverList, filteredContacts, sortField, sortDirection, teamMembers]);
  // Large sub-account: one page at a time.
  const largeList = useLargeContacts({ accountId, enabled: serverList && activeTab === "Contacts", spec: listSpec, page, pageSize, version: listVersion });

  // Rows shown stay known, so a selection made over several pages can be used.
  useEffect(() => {
    if (!serverList || !largeList.rows.length) return;
    setContacts(prev => {
      const by = new Map(prev.map(c => [c.id, c]));
      largeList.rows.forEach(c => by.set(c.id, c));
      return Array.from(by.values()).slice(-5000);
    });
  }, [serverList, largeList.rows]);

  // Pagination Slice
  const listTotal = serverList ? (largeList.total ?? 0) : sortedContacts.length;
  const listLoading = loading || (serverList && largeList.loading && !largeList.quick);
  const totalPages = Math.max(1, Math.ceil(listTotal / pageSize));
  const paginatedContacts = useMemo(() => {
    if (serverList) return largeList.rows;
    const start = (page - 1) * pageSize;
    return sortedContacts.slice(start, start + pageSize);
  }, [serverList, largeList.rows, sortedContacts, page, pageSize]);

  // The list's filters and sort go to the contact page too: on the VPS its previous / next and "12 / 4,475" come from
  // the server for the whole list, across pages.
  const navSpec = listSpec;

  // The contact page's previous / next follow this list's order (a large list: the page on screen).
  const listIds = useMemo(() => {
    if (serverList) return paginatedContacts.map(c => c.id);
    const start = Math.max(0, (page - 1) * pageSize - 200);
    return sortedContacts.slice(start, start + 500).map(c => c.id);
  }, [serverList, paginatedContacts, sortedContacts, page, pageSize]);

  // Contacts were deleted and this page no longer exists.
  useEffect(() => {
    if (serverList && largeList.total !== null && !largeList.loading && page > totalPages) setPage(totalPages);
  }, [serverList, largeList.total, largeList.loading, page, totalPages]);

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
  // "Select All N": the list's filter spec (the one POST /contacts/query resolves: search, quick filters, smart list,
  // condition groups), kept with the exact id list it produced (any change of selection drops it), so bulk SMS / email /
  // WhatsApp send the spec and the server works the recipients out with the same filter engine.
  const [selectAllSpec, setSelectAllSpec] = useState(null);
  const bulkSelection = selected.length
    ? { contactIds: selected, spec: selectAllSpec && selectAllSpec.ids === selected ? selectAllSpec.spec : null, total: selected.length }
    : null;

  /** The selected contacts with the details a dialog needs (phone, email, Do Not Disturb); null when they can't be had. */
  const loadSelectedContacts = async () => {
    if (selectedContacts.length === selected.length) return selectedContacts;
    // The dialog asks the server who can receive it (bulkSelection); the rows on screen are enough for its preview.
    return selectedContacts;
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
    if (!serverList) {
      setSelected(sortedContacts.map(c => c.id));
      setSelectAllAcrossPages(true);
      return;
    }
    if (selectingAll) return;
    setSelectingAll(true);
    try {
      const fixed = largeList.plan?.kind === "ids";
      const spec = fixed ? null : { ...serverSpec(listSpec), tz: browserTimeZoneName() };
      const { ids = [], total = 0 } = fixed ? { ids: largeList.plan.ids, total: largeList.plan.ids.length } : await queryContactIds(accountId, spec);
      setSelected(ids);
      setSelectAllSpec(spec && ids.length === total ? { ids, spec } : null);
      setSelectAllAcrossPages(true);
      if (ids.length < total) toast.warning(t("list.toasts.first_selected", { selected: formatNumber(ids.length), total: formatNumber(total) }));
    } catch (err) {
      toast.error(err?.message || t("list.toasts.select_failed"));
    } finally {
      setSelectingAll(false);
    }
  };

  // Bulk Actions
  // Row "⋮" menu (GoHighLevel, on hover over the name): one contact's actions. Create opportunity and review request
  // reuse the bulk dialogs with just that contact selected.
  const [rowDelete, setRowDelete] = useState(null);
  const [rowDeleting, setRowDeleting] = useState(false);
  const rowAction = (action, c) => {
    if (action === "book") { navigate(`/account/${accountId}/calendars?book_for=${encodeURIComponent(c.id)}`); return; }
    if (action === "delete") { setRowDelete(c); return; }
    setSelected([c.id]);
    setSelectAllAcrossPages(false);
    if (action === "opportunity") { setOppMode("create"); setShowManageOpportunitiesModal(true); }
    if (action === "review") setShowReviewsModal(true);
  };
  const confirmRowDelete = async () => {
    const c = rowDelete;
    if (!c) return;
    setRowDeleting(true);
    try {
      await pgDeleteContact(accountId, c.id);
      setContacts(prev => prev.filter(x => x.id !== c.id));
      setSelected(prev => prev.filter(id => id !== c.id));
      forgetContactCount(accountId);
      if (serverList) setListVersion(v => v + 1);
      toast.success(t("list.row_menu.deleted"));
      setRowDelete(null);
    } catch (e) {
      console.error(e);
      toast.error(e?.message || t("list.row_menu.delete_failed"));
    } finally {
      setRowDeleting(false);
    }
  };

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
      await startBulkJob("delete", ids, null, { verb: "deleting" });
      const gone = new Set(ids);
      setContacts(prev => prev.filter(c => !gone.has(c.id)));
      forgetContactCount(accountId);
      if (serverList) setListVersion(v => v + 1);
      setSelected([]);
      setSelectAllAcrossPages(false);
      setShowBulkDeleteModal(false);
    } finally {
      setDeletingBulk(false);
    }
  };

  /** Starts a server bulk job for these contacts and says so. Resolves true when it started. */
  // verb: deleting | updating | adding_to_workflow ({ name }) | removing_tag ({ tag }) | verifying (contacts:list.bulk.verbs)
  const startBulkJob = async (op, ids, params, { verb = "updating", values = {}, schedule = null } = {}) => {
    try {
      const res = await startContactsJob({ accountId, op, contactIds: ids, params, schedule });
      const when = res.batches > 1 ? t("list.bulk.when.batches", { batches: res.batches }) : res.status === "scheduled" ? t("list.bulk.when.scheduled") : t("list.bulk.when.background");
      toast.success(t("list.bulk.started", { action: t(`list.bulk.verbs.${verb}`, { ...values, count: res.total }), when }), {
        duration: 6000,
        action: { label: t("list.actions.details"), onClick: () => setActiveTab("Bulk Actions") }
      });
      return true;
    } catch (err) {
      console.error(`Bulk ${op} could not start:`, err);
      toast.error(err?.message || t("list.toasts.bulk_failed"));
      return false;
    }
  };

  const handleBulkAddTag = () => {
    if (!selected.length) return;
    setShowBulkTagModal(true);
  };

  const handleBulkSms = () => {
    if (!selected.length) return;
    if (!canBulk) return denied("send_bulk");
    loadSelectedContacts(MAX_RECIPIENTS, "A bulk SMS").then((rows) => { if (rows) setShowBulkSmsModal(true); });
  };

  const handleBulkEmail = () => {
    if (!selected.length) return;
    if (!canBulk) return denied("send_bulk");
    loadSelectedContacts(MAX_RECIPIENTS, "A bulk email").then((rows) => { if (rows) setShowBulkEmailModal(true); });
  };

  // CSV Export Handler
  const handleExportCsv = () => {
    if (!canExport) return denied("export");
    return exportOnServer();
  };

  const exportFileName = (picked = selected) => (picked.length > 0
    ? `selected-contacts-${picked.length}.csv`
    : `contacts-${activeSmartList.toLowerCase().replace(/\s+/g, "-")}.csv`);

  // VPS sub-account: a server job builds the CSV (every contact custom field included) and the file is downloaded when
  // it is done; it keeps going if this tab is closed and can be downloaded again from Bulk Actions.
  // wholeList: "Export this list" (smart list tab menu) - every contact in the list, whatever is ticked.
  const exportOnServer = async ({ wholeList = false } = {}) => {
    if (exportingRef.current) return;
    const selected = wholeList ? [] : selectedRef.current;
    const filters = selected.length > 0 ? null : jobFiltersFor(listSpec);
    // A hand-picked list (saved contact ids) is exported by its ids.
    const listIds = selected.length === 0 && !filters ? (await queryContactIds(accountId, serverSpec(listSpec))).ids || [] : null;
    if (filters?.none) return toast.error(t("list.toasts.nothing_to_export"));
    exportingRef.current = true;
    const id = toast.loading(t("list.toasts.export_starting"));
    try {
      const res = await pgStartContactsJob(accountId, selected.length > 0 ? { op: "export", ids: selected } : listIds ? { op: "export", ids: listIds } : { op: "export", filters });
      if (!res.total) {
        toast.error(t("list.toasts.nothing_to_export"), { id });
        return;
      }
      toast.loading(t("list.toasts.exporting_server", { total: formatNumber(Number(res.total)) }), { id });
      const final = await followBulkAction(res.actionId, (a) => {
        const done = Number(a?.stats?.processed) || 0;
        if (done) toast.loading(t("list.toasts.exporting_progress", { done: formatNumber(done), total: formatNumber(Number(res.total)) }), { id });
      });
      if (!final || !["completed", "completed_with_errors"].includes(final.status)) {
        toast.error(final?.last_error || t("list.toasts.export_failed"), { id });
        return;
      }
      saveBlob(await pgDownloadExport(accountId, res.actionId), exportFileName(selected));
      toast.success(t("list.toasts.exported", { total: formatNumber(Number(final.stats?.exported ?? res.total)) }), { id });
    } catch (err) {
      console.error("Export failed:", err);
      toast.error(err?.message || t("list.toasts.export_failed"), { id });
    } finally {
      exportingRef.current = false;
    }
  };

  const exportingRef = useRef(false);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  // "Mark as default": the list this person opens Contacts on (unless a link names one).
  const defaultListKey = defaultListStorageKey(authUser?.uid, accountId);
  const [defaultList, setDefaultList] = useState(null);
  const defaultAppliedRef = useRef(null);
  const [listPrefs, setListPrefs] = useState(() => normalizeListPrefs(null)); // Smart Lists > Settings
  useEffect(() => {
    let stored = null;
    let prefs = normalizeListPrefs(null);
    try {
      stored = window.localStorage.getItem(defaultListKey);
      prefs = normalizeListPrefs(window.localStorage.getItem(listPrefsKey(authUser?.uid, accountId)));
    } catch { stored = null; }
    setDefaultList(stored);
    setListPrefs(prefs);
    if (prefs.open === "last") { try { stored = window.localStorage.getItem(lastListKey(authUser?.uid, accountId)); } catch { stored = null; } }
    if (defaultAppliedRef.current === defaultListKey || !authUser?.uid) return;
    if (["smartList", "importJob"].some((k) => new URLSearchParams(window.location.search).get(k))) { defaultAppliedRef.current = defaultListKey; return; }
    const name = pickDefaultList(stored, DEFAULT_SMART_LISTS, customSmartLists);
    if (name) { setActiveSmartList(name); defaultAppliedRef.current = defaultListKey; }
    else if (!stored || DEFAULT_SMART_LISTS.includes(stored) || customSmartLists.length) defaultAppliedRef.current = defaultListKey;
  }, [defaultListKey, authUser?.uid, customSmartLists]);
  // "Last opened list": remembered whenever the person changes list.
  const seenListRef = useRef({ key: null, name: null });
  useEffect(() => {
    if (!authUser?.uid) return;
    const key = lastListKey(authUser.uid, accountId);
    const seen = seenListRef.current;
    if (seen.key === key && seen.name !== activeSmartList) { try { window.localStorage.setItem(key, activeSmartList); } catch { /* private window */ } }
    seenListRef.current = { key, name: activeSmartList };
  }, [activeSmartList, authUser?.uid, accountId]);
  const applyListSettings = ({ defaultList: name, open, rowStyle, rowHeight }) => {
    const prefs = normalizeListPrefs({ open, rowStyle, rowHeight });
    const chosen = name && name !== "All" ? name : null;
    try {
      window.localStorage.setItem(listPrefsKey(authUser?.uid, accountId), JSON.stringify(prefs));
      if (chosen) window.localStorage.setItem(defaultListKey, chosen);
      else window.localStorage.removeItem(defaultListKey);
    } catch { /* private window: this visit only */ }
    setListPrefs(prefs);
    setDefaultList(chosen);
    toast.success(t("smartLists.settings.saved"));
  };
  const reorderLists = async (next) => {
    const before = customSmartLists;
    const placed = next.map((l, i) => ({ ...l, position: i }));
    setCustomSmartLists(placed);
    const old = new Map(before.map((l) => [l.id, l.position]));
    try {
      await Promise.all(placed.filter((l) => l.id && old.get(l.id) !== l.position).map((l) => updateSmartList(accountId, l.id, { position: l.position })));
    } catch (err) {
      setCustomSmartLists(before);
      toast.error(t("list.smart.save_failed"));
    }
  };
  const [smartListsView, setSmartListsView] = useState("lists"); // Smart Lists tab: lists | settings
  const toggleDefaultList = (name) => {
    const next = defaultList === name ? null : name;
    try {
      if (next) window.localStorage.setItem(defaultListKey, next);
      else window.localStorage.removeItem(defaultListKey);
    } catch { /* private window: not remembered */ }
    setDefaultList(next);
    toast.success(next ? t("list.views.default_set", { name: listLabel(name) }) : t("list.views.default_cleared"));
  };
  const listLabel = (name) => (DEFAULT_SMART_LISTS.includes(name) ? t(`list.views.${name.toLowerCase()}`) : name);

  // CSV Import Handlers
  const handleImportCsv = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!canImport) { if (fileInputRef.current) fileInputRef.current.value = ""; return denied("import"); }

    const startedAt = new Date().toISOString();
    const fileName = file.name;

    if (fileInputRef.current) fileInputRef.current.value = "";
    const id = toast.loading(t("list.toasts.reading", { file: fileName }));
    try {
      // Columns are matched like the import wizard: custom fields by name / key into custom_fields[<field id>].
      const read = await parseContactsCsvFile(file, accountId, {
        customFields: contactFieldDefs,
        onProgress: ({ percent }) => toast.loading(t("list.toasts.reading_progress", { file: fileName, percent: Math.round(percent || 0) }), { id })
      });
      if (!read?.contacts.length) {
        toast.error(t("list.toasts.csv_empty"), { id });
        return;
      }
      toast.dismiss(id);
      setCsvPreview({ contacts: read.contacts, rejected: read.rejected, fileName, startedAt });
    } catch (err) {
      console.error("CSV could not be read:", err);
      toast.error(t("list.toasts.file_unreadable"), { id });
    }
  };

  const confirmCsvImport = async () => {
    if (!csvPreview) return;
    if (!canImport) return denied("import");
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
    const { isValid: formValid, errors: formErrors } = validateContactForm(addForm);
    const missing = missingRequired(addLayout, { form: { ...addForm, photo: addPhoto?.file.name, tags: withPendingTag(addForm.tags, addTagInput, knownTags) }, custom: addCustomValues, dnd: addDnd });
    const valErrors = { ...formErrors };
    for (const k of Object.keys(missing)) if (!valErrors[k]) valErrors[k] = t("list.add.required_field");
    const isValid = formValid && !Object.keys(missing).length;
    if (!isValid) {
      setAddFormErrors(valErrors);
      toast.error(t("list.toasts.fill_required"));
      return;
    }

    // Duplicates are decided by the server (email first, then phone: server/src/lib/contactMatch.js); see below.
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
        timezone: addForm.timezone || undefined,
        custom_fields: addCustomValues,
        ...(dndSettingsFromForm(addDnd) ? { dnd_settings: dndSettingsFromForm(addDnd) } : {}),
        // No last activity: creating a contact is not an interaction (the server sets it on the first one).
        created_date: nowIso,
        sub_account_id: accountId,
        created_source: "manual",
        created_by_id: currentUser?.uid || "crm_user",
        created_by_name: currentUser?.displayName || currentUser?.email || "CRM UI"
      });

      const created = await createContact(accountId, payload);
      const matched = created?.[CONTACT_MATCHED] || null;
      // A phone match leaves the existing contact as it is, its photo too. A photo that fails never loses the contact.
      if (addPhoto && matched !== "phone") {
        try {
          created.photo_url = await uploadContactPhoto(accountId, created.id, addPhoto.file, (url) => contactsApi.pgUpdateContact(accountId, created.id, { photo_url: url }));
        } catch (photoErr) {
          console.error("Contact photo error:", photoErr);
          toast.error(t("list.photo.failed"));
        }
      }
      pickAddPhoto(null);
      setContacts(prev => [created, ...prev.filter(c => c.id !== created.id)]);
      forgetContactCount(accountId);
      if (!matched) setAccountTotal(n => n + 1);
      if (serverList) setListVersion(v => v + 1);
      setAddTagInput("");
      const savedMessage = matched === "email"
        ? t("list.toasts.matched_email")
        : matched === "phone"
          ? t("list.toasts.matched_phone")
          : null;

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
        setAddDnd({});
        setAddFormErrors({});
        if (savedMessage) toast.info(savedMessage, { duration: 8000 });
        else toast.success(t("list.toasts.added_next"));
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
        setAddDnd({});
        setAddFormErrors({});
        if (savedMessage) toast.info(savedMessage, { duration: 8000 });
        else toast.success(t("list.toasts.created"));
        navigate(`/account/${accountId}/contacts/${created.id}`, { state: { contact: created } });
      }
    } catch (err) {
      console.error("Create contact error:", err);
      toast.error(userErrorMessage(err, t("list.toasts.create_failed")));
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
  // A built-in list compares with how it looked when opened (sort, columns), with no extra filters.
  const listBaseline = activeCustomList || {
    name: activeSmartList,
    status: { Leads: "lead", Customers: "customer", Prospects: "prospect", Churned: "churned" }[activeSmartList] || "all",
    ...defaultListView, filters: null,
  };
  const unsavedChanges = smartListChanges(listBaseline, onScreen);
  /** "Discard changes": back to the list as saved (or as a built-in list opens). */
  const handleDiscardListChanges = () => {
    setSortField(listBaseline.sortField || "created_date");
    setSortDirection(listBaseline.sortDirection || "desc");
    if (Array.isArray(listBaseline.visibleColumns) && listBaseline.visibleColumns.length) setVisibleColumns(listBaseline.visibleColumns);
    setFilters({ status: "all", source: "all", tag: "all", hasPhone: false, hasEmail: false });
    setAdvancedConditions(null);
  };
  const [savingList, setSavingList] = useState(false);
  const handleSaveListChanges = async () => {
    if (!activeCustomList?.id) return;
    setSavingList(true);
    try {
      const patch = smartListUpdate(activeCustomList, onScreen);
      await updateSmartList(accountId, activeCustomList.id, patch);
      setCustomSmartLists((prev) => prev.map((sl) => (sl.id === activeCustomList.id ? { ...sl, ...patch } : sl)));
      setFilters({ status: "all", source: "all", tag: "all", hasPhone: false, hasEmail: false });
      setAdvancedConditions(null);
      toast.success(t("list.smart.saved", { name: activeCustomList.name }));
    } catch (e) {
      console.error(e);
      toast.error(t("list.smart.save_failed"));
    } finally {
      setSavingList(false);
    }
  };
  const handleSaveListAsNew = () => {
    const patch = smartListUpdate(listBaseline, onScreen);
    setEditingSmartList({ ...listBaseline, ...patch, id: undefined, name: `${listBaseline?.name || "Smart list"} (copy)` });
    setShowAddSmartListModal(true);
  };

  // Add / Edit Smart List
  /** "Tag everyone in this list": the saved list's own filter, worked out on the server (every match, any size). */
  const tagEveryoneIn = async (listId, tags) => {
    if (!listId || !tags?.length) return;
    try {
      const res = await startContactsJob({ accountId, op: "add_tags", spec: { listId }, params: { tags } });
      toast.success(res.total
        ? t("list.smart.tagging", { count: Number(res.total), formatted: formatNumber(Number(res.total)), tags: tags.join(", ") })
        : t("list.smart.tag_none"), { duration: 6000, action: res.total ? { label: t("list.actions.details"), onClick: () => setActiveTab("Bulk Actions") } : undefined });
    } catch (err) {
      toast.error(err?.message || t("list.smart.tag_failed"));
    }
  };

  const handleSaveSmartList = async (incoming) => {
    const { tag_everyone: tagEveryone = [], ...listData } = incoming || {};
    const listName = (listData?.name || newSmartListName || "").trim();
    if (!listName) return toast.error(t("list.smart.name_required"));

    try {
      if (listData?.id) {
        await updateSmartList(accountId, listData.id, {
          name: listName,
          filters: listData.filters || null,
          status: listData.status || "all",
          tag: listData.tag || null,
          source: listData.source || null,
          hasPhone: Boolean(listData.hasPhone),
          hasEmail: Boolean(listData.hasEmail),
          sortField: listData.sortField || "created_date",
          sortDirection: listData.sortDirection || "desc",
          visibleColumns: listData.visibleColumns || null,
          visibility: listData.visibility || "everyone",
          shared_with: Array.isArray(listData.shared_with) ? listData.shared_with : []
        });
        setCustomSmartLists(prev => prev.map(sl => sl.id === listData.id ? { ...sl, ...listData, name: listName } : sl));
        setActiveSmartList(listName);
        setShowAddSmartListModal(false);
        setEditingSmartList(null);
        toast.success(t("list.smart.updated", { name: listName }));
        await tagEveryoneIn(listData.id, tagEveryone);
        return;
      }

      if (DEFAULT_SMART_LISTS.includes(listName) || customSmartLists.some(sl => sl.name.toLowerCase() === listName.toLowerCase())) {
        return toast.error(t("list.smart.exists"));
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
        visibility: listData?.visibility || "everyone",
        shared_with: Array.isArray(listData?.shared_with) ? listData.shared_with : [],
        created_by: authUser?.uid || auth.currentUser?.uid || null,
        sub_account_id: accountId,
        agency_id: subAccountData?.agency_id || null,
        created_at: new Date().toISOString()
      };

      const created = await createSmartList(accountId, payload);
      setCustomSmartLists(prev => [...prev, created]);
      setActiveSmartList(listName);
      setShowAddSmartListModal(false);
      setNewSmartListName("");
      setNewSmartListStatus("all");
      setEditingSmartList(null);
      toast.success(t("list.smart.created", { name: listName }));
      await tagEveryoneIn(created?.id, tagEveryone);
    } catch (e) {
      console.error(e);
      toast.error(t("list.smart.save_failed"));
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
      const created = await createSmartList(accountId, payload);
      setCustomSmartLists(prev => [...prev, created]);
      setActiveSmartList(copyName);
      setShowAddSmartListModal(false);
      setEditingSmartList(null);
      toast.success(t("list.smart.created", { name: copyName }));
    } catch (e) {
      toast.error(t("list.smart.duplicate_failed"));
    }
  };

  const handleDeleteSmartList = async (sl) => {
    if (!(await confirmAction({ title: t("list.smart.delete_title", { name: sl.name }), description: t("list.smart.delete_body"), confirmText: t("list.smart.delete_confirm") }))) return;
    try {
      await deleteSmartList(accountId, sl.id);
      setCustomSmartLists(prev => prev.filter(x => x.id !== sl.id));
      if (activeSmartList === sl.name) setActiveSmartList("All");
      setShowAddSmartListModal(false);
      setEditingSmartList(null);
      toast.success(t("list.smart.deleted"));
    } catch (e) {
      toast.error(t("list.smart.delete_failed"));
    }
  };

  // Bulk "Add to Workflow": the server enrolls each contact (skips ones already in it)
  const handleTriggerAutomation = async () => {
    if (!selected.length) return;
    const wf = workflows.find(w => w.id === selectedWorkflowId);
    if (!wf) {
      toast.error(t("list.toasts.pick_workflow"));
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
      if (await startBulkJob("add_to_workflow", [...selected], { automationId: wf.id, source: "contacts" }, { verb: "adding_to_workflow", values: { name: wf.name || t("list.workflow.fallback_name") }, schedule: buildSchedulePayload(workflowSchedule, bulkTimeZone) })) {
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
    if (companyMode === "remove") {
      if (await startBulkJob("set_field", [...selected], { field: "company_remove" })) {
        setShowManageCompaniesModal(false);
        setSelected([]);
      }
      return;
    }
    if (!newCompanyName.trim()) {
      toast.error(t("list.toasts.company_required"));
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
    vpsList(accountId, "Pipeline")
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
      toast.error(t("list.toasts.pick_pipeline"));
      return;
    }
    setBulkBusy(true);
    try {
      const stageId = (oppPipeline.stages || []).find(st => st?.name === oppStage)?.id || null;
      const res = oppMode !== "create"
        ? await pgManageContactDeals(accountId, { mode: oppMode, contactIds: [...selected], params: { pipeline_id: oppPipeline.id, stage_id: stageId, stage: oppStage, status: oppStatus || null, value: Number(oppValue) || 0 } })
        : await pgStartDealsJob(accountId, dealsJobBody({
        op: "create_opportunities", ids: [...selected],
        params: {
          pipeline_id: oppPipeline.id, stage: oppStage,
          stage_id: (oppPipeline.stages || []).find(st => st?.name === oppStage)?.id || null, value: Number(oppValue) || 0
        }
      }));
      setShowManageOpportunitiesModal(false);
      setSelected([]);
      toast.success(t(oppMode === "create" ? "list.toasts.creating_opps" : "list.toasts.managing_opps", { count: oppMode === "create" ? res?.total ?? selected.length : selected.length, pipeline: oppPipeline.name }), {
        duration: 6000,
        action: { label: t("list.actions.details"), onClick: () => setActiveTab("Bulk Actions") }
      });
    } catch (e) {
      console.error(e);
      toast.error(/permission/i.test(String(e?.code || "")) || /permission/i.test(String(e?.message || "")) ? t("list.toasts.opps_denied") : e?.message || t("list.toasts.opps_failed"));
    } finally {
      setBulkBusy(false);
    }
  };

  // Request Reviews (callable `sendReviewRequest`, owned by the reputation module)
  const handleSendReviews = async (channel) => {
    if (!selected.length) return;
    setBulkBusy(true);
    toast.loading(t("list.reviews.sending", { count: selected.length }), { id: "request-reviews" });
    try {
      const res = (await vpsRequest("POST", "/v1/callables/sendReviewRequest", { body: { accountId, contactIds: selected, channel } })) || {};
      // Say what really happened: nobody reached is an error (the contacts stay ticked), a part of them keeps the rest ticked.
      const sent = res.sent || 0;
      const notSent = (res.results || []).filter((r) => !r.ok);
      const parts = sent ? [t("list.reviews.sent", { count: sent })] : [t("list.reviews.failed")];
      if (res.skipped) parts.push(t("list.reviews.skipped", { count: res.skipped }));
      if (res.failed) parts.push(t("list.reviews.not_sent", { count: res.failed }));
      const reason = notSent.find((r) => r.reason)?.reason;
      (sent ? toast.success : toast.error)(parts.join(" "), {
        id: "request-reviews",
        description: reason ? friendlySendError(reason, channel).message : undefined,
      });
      if (!sent) return;
      setShowReviewsModal(false);
      setSelected(notSent.map((r) => r.contactId).filter(Boolean));
      loadData();
    } catch (e) {
      console.error(e);
      toast.error(e?.message || t("list.reviews.failed"), { id: "request-reviews" });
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
    if (await startBulkJob("remove_tags", [...selected], { tags: [tagToRemove] }, { verb: "removing_tag", values: { tag: tagToRemove }, schedule: buildSchedulePayload(removeTagSchedule, bulkTimeZone) })) {
      setShowRemoveTagsModal(false);
      setTagToRemove("");
      setRemoveTagSchedule(defaultScheduleForm());
      setSelected([]);
    }
  };

  // Merge Contacts: side-by-side dialog (mergeContacts callable)
  const handleMerge = () => {
    if (selected.length < 2) {
      toast.error(t("list.toasts.merge_min"));
      return;
    }
    if (selected.length > 11) {
      toast.error(t("list.toasts.merge_max"));
      return;
    }
    const group = [...selectedContacts]
      .sort((a, b) => String(a.created_date || "").localeCompare(String(b.created_date || "")));
    setMergeGroup(group);
  };

  // Send WhatsApp Broadcast (runs as a bulk job on the server; BulkWhatsAppModal picks text or template by provider)
  const onWhatsAppStarted = (res) => {
    toast.success(t("list.toasts.whatsapp_sending", { count: res.eligible ?? selected.length, skipped: res.skipped ? t("list.reviews.skipped", { count: res.skipped }) : "" }), {
      duration: 8000,
      action: { label: t("list.actions.view"), onClick: () => setActiveTab("Bulk Actions") }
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
    selectedContacts.forEach(c => (c.tags || []).forEach(tag => set.add(tag)));
    // Not every selected contact is here (Select All in a large sub-account): offer every tag of the sub-account.
    if (selectedContacts.length < selected.length) (serverTags || []).forEach(tag => set.add(tag));
    return Array.from(set);
  }, [selectedContacts, selected.length, serverTags]);

  // Filter columns list in column visibility picker
  const filteredColumnsList = useMemo(() => {
    if (!columnSearch.trim()) return CONTACT_COLUMNS;
    const q = columnSearch.toLowerCase();
    return CONTACT_COLUMNS.filter(c => c.label.toLowerCase().includes(q) || colLabel(c).toLowerCase().includes(q) || c.key.toLowerCase().includes(q));
  }, [columnSearch, t]);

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
        return <span className="capitalize px-2 py-0.5 rounded-full text-xs font-medium bg-surface-3 text-ink-2">{contact.status ? t(`list.contact_types.${contact.status}`, { defaultValue: contact.status }) : t("list.contact_types.lead")}</span>;
      case "first_name":
        return contact.first_name || "—";
      case "last_name":
        return contact.last_name || "—";
      case "job_title":
        return contact.job_title || "—";
      case "source":
        return contact.source ? contact.source.replace("_", " ") : "—";
      // The contact's own country / time zone, else its effective one (its state, else the sub-account's; never the
      // viewer's locale: lib/contactLocation.js).
      case "country":
        return contact.country || effectiveContactLocation(contact, subAccountData).country || "—";
      case "timezone": {
        const own = contact.timezone ? normalizeTimeZone(contact.timezone) || contact.timezone : "";
        return own || effectiveContactLocation(contact, subAccountData).timezone || "—";
      }
      case "address":
      case "city":
      case "state":
      case "postal_code":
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
        return dndText(contact);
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

  // Tab keys are the page's state (and links: ?tab=); the labels are translated.
  const CONTACT_TABS = [
    { key: "Contacts", label: t("list.tabs.contacts"), count: large ? accountTotal : contacts.length },
    { key: "Smart Lists", label: t("list.tabs.smart_lists") },
    { key: "Duplicates", label: t("list.tabs.duplicates"), count: duplicateCount || null },
    { key: "Bulk Actions", label: t("list.tabs.bulk_actions") },
    { key: "Custom Fields", label: t("list.tabs.custom_fields") },
    { key: "Tasks", label: t("list.tabs.tasks") },
    { key: "Companies", label: t("list.tabs.companies") },
    ...(canDeleteContacts ? [{ key: "Recycle Bin", label: t("list.tabs.recycle_bin") }] : []),
  ];
  const currentTabKey = activeTab === "Business" ? "Companies" : activeTab;
  const SORT_OPTIONS = [
    { id: "newest", field: "created_date", dir: "desc" },
    { id: "oldest", field: "created_date", dir: "asc" },
    { id: "name_asc", field: "name", dir: "asc" },
    { id: "name_desc", field: "name", dir: "desc" },
    { id: "business_asc", field: "company", dir: "asc" },
    { id: "recent_activity", field: "last_activity_at", dir: "desc" },
    { id: "least_recent_activity", field: "last_activity_at", dir: "asc" }
  ].map((o) => ({ ...o, text: t(`list.sort.${o.id}`) }));
  // Every field the list can be sorted by: its columns and the contact custom fields (a large list: what the server sorts).
  const sortableFields = [
    ...ALL_52_COLUMNS.filter((c) => !serverList || c.key === "created_date" || isApiSort(c.key)).map((c) => ({ key: c.key, label: colLabel(c) })),
    ...contactFieldDefs.map((cf) => ({ key: `custom.${cf.id}`, label: cf.field_name || cf.name || cf.label || cf.id })),
  ].filter((f, i, all) => all.findIndex((x) => x.key === f.key) === i);
  const sortColumn = ALL_52_COLUMNS.find(c => c.key === sortField) || sortableFields.find((f) => f.key === sortField);
  const activeSortLabel = SORT_OPTIONS.find(o => o.field === sortField && o.dir === sortDirection)?.text
    || (sortColumn ? `${sortColumn.key.startsWith("custom.") ? sortColumn.label : colLabel(sortColumn)} ${sortDirection === "asc" ? "↑" : "↓"}` : t("list.sort.custom"));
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
        title={t("list.page.title")}
        description={t("list.page.description")}
        actions={tabBody ? undefined : (
          <>
            <div className="relative" ref={topMenuRef}>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("list.menu.more")}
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
                      <Upload aria-hidden="true" /> {t("list.menu.export_all")}
                    </button>
                  ) : lockedMenuItem("export-all", Upload, t("list.menu.export_all"), t("list.lock.export"))}
                  {canImport ? (
                    <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowTopMenuDropdown(false); fileInputRef.current?.click(); }}>
                      <Download aria-hidden="true" /> {t("list.menu.upload_csv")}
                    </button>
                  ) : lockedMenuItem("upload-csv", Download, t("list.menu.upload_csv"), t("list.lock.import"))}
                  <div className={MENU_SEP} />
                  {[
                    canDeleteContacts && ["restore", RotateCcw, () => setActiveTab("Recycle Bin")],
                    ["manage_lists", SlidersHorizontal, () => { setSmartListsView("lists"); setActiveTab("Smart Lists"); }],
                    ["manage_duplicates", Copy, () => setActiveTab("Duplicates")],
                    ["ai_campaigns", Bot, () => navigate(`/account/${accountId}/ai-agents?tab=campaigns`)],
                    ["list_settings", Columns3, () => { setSmartListsView("settings"); setActiveTab("Smart Lists"); }],
                    ["contact_settings", Users, () => navigate(`/account/${accountId}/settings-account?tab=contacts`)],
                  ].filter(Boolean).map(([key, Icon, go]) => (
                    <button key={key} role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowTopMenuDropdown(false); go(); }}>
                      <Icon aria-hidden="true" /> {t(`list.menu.${key}`)}
                    </button>
                  ))}
                  <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowTopMenuDropdown(false); setActiveTab("Custom Fields"); }}>
                    <Settings2 aria-hidden="true" /> {t("list.menu.manage_fields")}
                  </button>
                  <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowTopMenuDropdown(false); loadData(); }}>
                    <RefreshCw aria-hidden="true" /> {t("list.menu.refresh")}
                  </button>
                </div>
              )}
            </div>
            {canImport ? (
              <Button variant="outline" onClick={() => setShowImportModal(true)}>
                <Download aria-hidden="true" /> {t("common:actions.import")}
              </Button>
            ) : (
              <LockedButton icon={Download} label={t("list.lock.import")} requestKey="contacts:import_contacts" accountId={accountId} reason={lockReason}>
                {t("common:actions.import")}
              </LockedButton>
            )}
            <Button onClick={() => setShowAddDrawer(true)}>
              <UserPlus aria-hidden="true" /> {t("list.actions.add")}
            </Button>
          </>
        )}
      >
        <PageTabs items={CONTACT_TABS} value={currentTabKey} onChange={setActiveTab} />
      </PageHeader>

      {/* Alternate tabs */}
      {activeTab === "Smart Lists" && (
        <SmartListsView
          view={smartListsView}
          onView={setSmartListsView}
          onReorder={reorderLists}
          onChanged={loadSmartLists}
          settings={
            <SmartListSettings
              prefs={listPrefs}
              defaultList={defaultList}
              lists={allSmartListTabs.map((l) => ({ name: l.name, label: listLabel(l.name) }))}
              onApply={applyListSettings}
            />
          }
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
            if (!(await confirmAction({ title: t("list.smart.delete_title", { name }), description: t("list.smart.delete_body"), confirmText: t("list.smart.delete_confirm") }))) return;
            try {
              await deleteSmartList(accountId, id);
              setCustomSmartLists(p => p.filter(l => l.id !== id));
              if (activeSmartList === name) setActiveSmartList("All");
              toast.success(t("list.smart.deleted"));
            } catch (err) {
              toast.error(t("list.smart.delete_failed"));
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
        <BulkActionsView key={location.search} accountId={accountId} contacts={contacts} members={teamMembers} module="contacts" />
      )}

      {activeTab === "Recycle Bin" && canDeleteContacts && (
        <RecycleBinView
          accountId={accountId}
          canPurge={isAccountAdmin}
          bulkActionId={new URLSearchParams(location.search).get("bulk") || ""}
          onClearBulk={() => navigate(`/account/${accountId}/contacts?tab=recycle-bin`, { replace: true })}
          onRestored={() => { forgetContactCount(accountId); if (serverList) setListVersion((v) => v + 1); loadData(); }}
        />
      )}
      {activeTab === "Recycle Bin" && !canDeleteContacts && (
        <Section flush title={t("list.tabs.recycle_bin")}>
          <div className="border-t border-line">
            <EmptyState icon={Lock} title={t("list.recycle.ask_title")} body={t("list.recycle.ask_body")} />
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
          companyFields={companyFieldDefs}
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
          <div className="no-scrollbar flex shrink-0 items-center gap-1 overflow-x-auto" role="group" aria-label={t("list.views.label")}>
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
                    {isCustom ? tab.name : t(`list.views.${tab.name.toLowerCase()}`)}
                  </button>
                  {isCurrent && (() => {
                    const sl = isCustom ? customSmartLists.find(s => s.name === tab.name) : null;
                    return (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            aria-label={t("list.views.menu", { name: listLabel(tab.name) })}
                            type="button"
                            className="ml-0.5 grid h-7 w-7 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
                          >
                            <MoreVertical aria-hidden="true" className="h-3.5 w-3.5" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start">
                          {isCustom && (
                            <DropdownMenuItem onSelect={() => { setEditingSmartList(sl || { name: tab.name }); setShowAddSmartListModal(true); }}>
                              <Pencil aria-hidden="true" /> {t("list.views.edit_item")}
                            </DropdownMenuItem>
                          )}
                          {isCustom && sl && <DropdownMenuItem onSelect={() => handleDuplicateSmartList(sl)}><Copy aria-hidden="true" /> {t("list.views.clone")}</DropdownMenuItem>}
                          <DropdownMenuItem onSelect={() => toggleDefaultList(tab.name)}>
                            <Star aria-hidden="true" /> {defaultList === tab.name ? t("list.views.unmark_default") : t("list.views.mark_default")}
                          </DropdownMenuItem>
                          {canExport && <DropdownMenuItem onSelect={() => exportOnServer({ wholeList: true })}><Download aria-hidden="true" /> {t("list.views.export")}</DropdownMenuItem>}
                          {isCustom && sl && <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => handleDeleteSmartList(sl)} className="text-red-300 focus:text-red-300"><Trash2 aria-hidden="true" /> {t("list.views.delete")}</DropdownMenuItem>
                          </>}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    );
                  })()}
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
              <Plus aria-hidden="true" className="h-3.5 w-3.5" /> {t("list.views.new")}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("Smart Lists")}
              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[12.5px] font-medium text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
            >
              <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" /> {t("list.views.manage")}
            </button>
          </div>

          <section className="panel flex min-h-[420px] flex-1 flex-col overflow-hidden" aria-label={t("list.table.label")}>
            {/* Toolbar */}
            <Toolbar className="border-b border-line px-3 py-2.5">
              <div className="relative w-full sm:w-64">
                <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
                <input
                  type="search"
                  autoComplete="off"
                  aria-label={t("list.search.label")}
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  placeholder={t("list.search.placeholder")}
                  className={cn(FIELD, "h-8 pl-8 pr-8 text-[13px]")}
                />
                {search && (
                  <button aria-label={t("list.search.clear")} type="button" onClick={() => setSearch("")} className="absolute right-1.5 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink">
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
                {t("list.toolbar.filters")}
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
                  <span className="text-ink-3">{t("list.sort.label")}</span> {activeSortLabel}
                </Button>
                {showSortDropdown && (
                  <div role="menu" className={cn(MENU, "left-0 top-9 w-52")}>
                    {SORT_OPTIONS.map(opt => {
                      const on = sortField === opt.field && sortDirection === opt.dir;
                      return (
                        <button
                          key={opt.id}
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
                          {opt.text}
                          {on && <Check aria-hidden="true" className="!text-blue-400" />}
                        </button>
                      );
                    })}
                    {/* Any field + direction + Clear (GoHighLevel). A large list sorts on the server: only its sortable fields. */}
                    <div className={MENU_SEP} />
                    <div className="space-y-1.5 px-2.5 py-1.5" role="group" aria-label={t("list.sort.any_field")}>
                      <label htmlFor="sort-any-field" className="block text-[11.5px] font-medium text-ink-3">{t("list.sort.any_field")}</label>
                      <select
                        id="sort-any-field"
                        className={cn(FIELD, "h-8 text-[12.5px]")}
                        value={sortField}
                        onChange={(e) => { setSortField(e.target.value); setPage(1); }}
                      >
                        {sortableFields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                      </select>
                      <div className="flex items-center gap-1" role="radiogroup" aria-label={t("list.sort.direction")}>
                        {["asc", "desc"].map((d) => (
                          <button
                            key={d}
                            type="button"
                            role="radio"
                            aria-checked={sortDirection === d}
                            onClick={() => { setSortDirection(d); setPage(1); }}
                            className={cn("h-7 flex-1 rounded-md border text-[12px] transition-colors", sortDirection === d ? "border-primary/60 bg-primary/10 text-ink" : "border-line-2 text-ink-3 hover:text-ink")}
                          >
                            {d === "asc" ? t("list.sort.ascending") : t("list.sort.descending")}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="text-[12px] text-blue-300 hover:underline disabled:opacity-50 disabled:no-underline"
                        disabled={sortField === "created_date" && sortDirection === "desc"}
                        onClick={() => { setSortField("created_date"); setSortDirection("desc"); setPage(1); setShowSortDropdown(false); }}
                      >
                        {t("list.sort.clear")}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {unsavedChanges.length > 0 && (
                <div className="flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-0.5" role="status" aria-label={t("list.unsaved.label")}>
                  <span className="text-[12.5px] font-medium text-amber-300">{t("list.unsaved.text")}</span>
                  {activeCustomList && <Button variant="ghost" size="sm" disabled={savingList} onClick={handleSaveListChanges}>{savingList ? t("common:status.saving") : t("common:actions.save")}</Button>}
                  <Button variant="ghost" size="sm" onClick={handleSaveListAsNew}>{t("list.unsaved.save_new")}</Button>
                  <Button variant="ghost" size="sm" onClick={handleDiscardListChanges}>{t("list.unsaved.discard")}</Button>
                </div>
              )}

              <div className="ml-auto flex items-center gap-2">
                {serverList && (largeList.quick || largeList.slow) && (
                  <span className="text-[12.5px] text-ink-3" role="status">
                    {largeList.quick ? t("list.large.quick") : t("list.large.looking", { total: formatNumber(accountTotal) })}
                  </span>
                )}
                {serverList && largeList.error && largeList.rows.length > 0 && (
                  <span className="text-[12.5px] text-amber-300" role="status">{t("list.large.missing")}</span>
                )}
                <span className="hidden text-[12.5px] tabular-nums text-ink-3 sm:inline">
                  {serverList && largeList.total === null ? t("list.large.counting") : t("list.count", { count: listTotal, formatted: formatNumber(listTotal) })}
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
                    {t("list.columns_picker.button")}
                    <span className="tabular-nums text-ink-3">{visibleColumns.length}/{CONTACT_COLUMNS.length}</span>
                  </Button>
                  {showColumnPicker && (
                    <div className={cn(MENU, "right-0 top-9 w-72 p-0")}>
                      <div className="flex items-center justify-between border-b border-line px-3 py-2.5">
                        <span className="text-[13px] font-semibold text-ink">{t("list.columns_picker.title")}</span>
                        <button
                          type="button"
                          onClick={() => setVisibleColumns(DEFAULT_VISIBLE_KEYS)}
                          className="rounded-md px-1.5 py-0.5 text-[12px] font-medium text-blue-400 hover:bg-surface-3 hover:text-blue-300"
                        >
                          {t("list.columns_picker.reset")}
                        </button>
                      </div>
                      {/* Shown columns in table order: drag (or the arrows) to reorder. */}
                      <div className="border-b border-line px-1 py-1.5">
                        <p className="px-2.5 pb-1 text-[11.5px] font-medium text-ink-4">{t("list.columns_picker.order_hint")}</p>
                        <ul className="max-h-48 overflow-y-auto" aria-label={t("list.columns_picker.order_label")}>
                          {visibleColumns.map((key, i) => {
                            const col = ALL_52_COLUMNS.find((c) => c.key === key);
                            if (!col) return null;
                            const fixed = key === "name";
                            return (
                              <li
                                key={key}
                                draggable={!fixed}
                                onDragStart={(e) => { setDragColumn(key); e.dataTransfer.effectAllowed = "move"; }}
                                onDragOver={(e) => { if (dragColumn && !fixed) e.preventDefault(); }}
                                onDrop={(e) => { e.preventDefault(); if (dragColumn) setVisibleColumns((prev) => moveColumn(prev, dragColumn, key)); setDragColumn(null); }}
                                onDragEnd={() => setDragColumn(null)}
                                className={cn("flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-ink-2", !fixed && "cursor-grab hover:bg-surface-4", dragColumn === key && "opacity-50")}
                              >
                                <GripVertical aria-hidden="true" className={cn("h-3.5 w-3.5 shrink-0", fixed ? "text-transparent" : "text-ink-4")} />
                                <span className="flex-1 truncate">{colLabel(col)}</span>
                                {!fixed && (
                                  <>
                                    <button type="button" disabled={i <= 1} aria-label={t("list.columns_picker.move_up", { name: colLabel(col) })} onClick={() => setVisibleColumns((prev) => moveColumn(prev, key, prev[i - 1]))} className="grid h-5 w-5 place-items-center rounded text-ink-4 hover:text-ink disabled:opacity-30"><ArrowUp aria-hidden="true" className="h-3 w-3" /></button>
                                    <button type="button" disabled={i >= visibleColumns.length - 1} aria-label={t("list.columns_picker.move_down", { name: colLabel(col) })} onClick={() => setVisibleColumns((prev) => moveColumn(prev, key, prev[i + 1]))} className="grid h-5 w-5 place-items-center rounded text-ink-4 hover:text-ink disabled:opacity-30"><ArrowDown aria-hidden="true" className="h-3 w-3" /></button>
                                  </>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                      <div className="p-2">
                        <input
                          type="search"
                          autoComplete="off"
                          aria-label={t("list.columns_picker.search")}
                          placeholder={t("list.columns_picker.search_placeholder")}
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
                              <span className="truncate">{colLabel(col)}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </Toolbar>

            {/* Applied filters as chips (the Filters drawer edits them) */}
            {activeFiltersCount > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-line bg-surface-2/60 px-3 py-2" role="region" aria-label={t("list.chips.label")}>
                {[
                  filters.status !== "all" && { key: "status", text: t("list.chips.type", { value: lng === "en" ? filters.status : t(`list.contact_types.${filters.status}`, { defaultValue: filters.status }) }), clear: () => setFilters(f => ({ ...f, status: "all" })) },
                  filters.source !== "all" && { key: "source", text: t("list.chips.source", { value: filters.source }), clear: () => setFilters(f => ({ ...f, source: "all" })) },
                  filters.tag !== "all" && { key: "tag", text: t("list.chips.tag", { value: filters.tag }), clear: () => setFilters(f => ({ ...f, tag: "all" })) },
                  filters.hasPhone && { key: "phone", text: t("list.chips.has_phone"), clear: () => setFilters(f => ({ ...f, hasPhone: false })) },
                  filters.hasEmail && { key: "email", text: t("list.chips.has_email"), clear: () => setFilters(f => ({ ...f, hasEmail: false })) },
                  ...(advancedConditions?.groups || []).flatMap((g, gi) => (g.conditions || []).filter(c => c?.field).map((c, ci) => ({
                    key: `c-${gi}-${ci}`,
                    text: (advancedConditions.groups.length > 1 && gi > 0 && ci === 0)
                      ? t(advancedConditions.match === "all" ? "filters.chip.and" : "filters.chip.or", { text: describeCondition(c, fieldCatalog) })
                      : describeCondition(c, fieldCatalog),
                    clear: () => setAdvancedConditions(removeCondition(advancedConditions, gi, ci)),
                  }))),
                ].filter(Boolean).map(chip => (
                  <span key={chip.key} className="inline-flex h-7 max-w-[320px] items-center gap-1 rounded-full border border-line-2 bg-surface-1 pl-2.5 pr-1 text-[12.5px] text-ink-2">
                    <button type="button" className="truncate hover:text-ink" onClick={() => setShowAdvancedFilters(true)} title={chip.text}>{chip.text}</button>
                    <button type="button" aria-label={t("list.chips.remove", { text: chip.text })} onClick={chip.clear} className="grid h-5 w-5 place-items-center rounded-full text-ink-4 hover:bg-surface-3 hover:text-ink">
                      <X aria-hidden="true" className="h-3 w-3" />
                    </button>
                  </span>
                ))}
                <div className="ml-auto flex items-center gap-1.5">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setFilters({ status: "all", source: "all", tag: "all", hasPhone: false, hasEmail: false });
                      setAdvancedConditions(null);
                    }}
                  >
                    {t("list.chips.clear")}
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
                    <Plus aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("list.chips.save_list")}
                  </Button>
                </div>
              </div>
            )}
            <FilterDrawer
              open={showAdvancedFilters}
              onOpenChange={setShowAdvancedFilters}
              value={advancedConditions}
              onApply={setAdvancedConditions}
              catalog={fieldCatalog}
              tagsList={allAvailableTags}
            />

            {/* Selection bar */}
            {selected.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 border-b border-line bg-surface-3 px-3 py-1.5" role="region" aria-label={t("list.selection.label")}>
                <span className="mr-1 text-[13px] font-medium tabular-nums text-ink">{t("list.selection.count", { total: formatNumber(selected.length) })}</span>
                {!selectAllAcrossPages && selected.length < listTotal && (
                  <button
                    type="button"
                    onClick={handleSelectAllAcrossPages}
                    disabled={selectingAll}
                    className="rounded-md px-1.5 py-1 text-[12.5px] font-medium text-blue-400 hover:bg-surface-4 hover:text-blue-300"
                  >
                    {selectingAll ? t("list.selection.selecting") : t("list.selection.select_all", { total: formatNumber(listTotal) })}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => { setSelected([]); setSelectAllAcrossPages(false); }}
                  className="rounded-md px-1.5 py-1 text-[12.5px] font-medium text-ink-3 hover:bg-surface-4 hover:text-ink"
                >
                  {t("common:actions.clear")}
                </button>
                <span aria-hidden="true" className="mx-1.5 h-4 w-px bg-line-2" />
                {canBulk ? (
                  <Button variant="ghost" size="sm" onClick={handleBulkEmail}><Mail aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("list.bulk.menu.send_email")}</Button>
                ) : (
                  <LockedButton variant="ghost" size="sm" icon={Mail} label={t("list.lock.bulk")} requestKey="contacts:bulk_actions" accountId={accountId} reason={lockReason}>{t("list.bulk.menu.send_email")}</LockedButton>
                )}
                {canBulk ? (
                  <Button variant="ghost" size="sm" onClick={() => setShowAiCampaign(true)}><Bot aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("list.bulk.menu.start_ai_campaign")}</Button>
                ) : (
                  <LockedButton variant="ghost" size="sm" icon={Bot} label={t("list.lock.bulk")} requestKey="contacts:bulk_actions" accountId={accountId} reason={lockReason}>{t("list.bulk.menu.start_ai_campaign")}</LockedButton>
                )}
                {canCall && <Button variant="ghost" size="sm" onClick={() => setShowPowerDialer(true)}><Phone aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("list.bulk.menu.power_dialer")}</Button>}
                <Button variant="ghost" size="sm" onClick={handleBulkAddTag}><Tag aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("list.bulk.menu.add_tags")}</Button>
                <Button variant="ghost" size="sm" onClick={() => setShowAutomationModal(true)}><Workflow aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("list.bulk.menu.add_to_workflow")}</Button>
                {canExport ? (
                  <Button variant="ghost" size="sm" onClick={handleExportCsv}><Upload aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("common:actions.export")}</Button>
                ) : (
                  <LockedButton variant="ghost" size="sm" icon={Upload} label={t("list.lock.export")} requestKey="contacts:export_contacts" accountId={accountId} reason={lockReason}>{t("common:actions.export")}</LockedButton>
                )}
                <div className="relative" ref={moreDropdownRef}>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-haspopup="menu"
                    aria-expanded={showMoreDropdown}
                    onClick={() => setShowMoreDropdown(!showMoreDropdown)}
                  >
                    {t("common:actions.more")} <ChevronDown aria-hidden="true" className="!h-3.5 !w-3.5" />
                  </Button>
                  {showMoreDropdown && (
                    <div role="menu" className={cn(MENU, "left-0 top-9 w-56")}>
                      {canBulk ? <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); handleBulkSms(); }}><MessageSquare aria-hidden="true" /> {t("list.bulk.menu.send_sms")}</button> : lockedMenuItem("bulk-sms", MessageSquare, t("list.bulk.menu.send_sms"), t("list.lock.bulk"))}
                      {canBulk ? <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); handleBulkEmail(); }}><Mail aria-hidden="true" /> {t("list.bulk.menu.send_email")}</button> : lockedMenuItem("bulk-email", Mail, t("list.bulk.menu.send_email"), t("list.lock.bulk"))}
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); loadSelectedContacts(MAX_RECIPIENTS, "A bulk WhatsApp message").then((rows) => { if (rows) setShowWhatsAppModal(true); }); }}><MessageCircle aria-hidden="true" /> {t("list.bulk.menu.send_whatsapp")}</button>
                      {canBulk ? <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); setShowAiCampaign(true); }}><Bot aria-hidden="true" /> {t("list.bulk.menu.start_ai_campaign")}</button> : lockedMenuItem("ai-campaign", Bot, t("list.bulk.menu.start_ai_campaign"), t("list.lock.bulk"))}
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); setShowReviewsModal(true); }}><Star aria-hidden="true" /> {t("list.bulk.menu.request_reviews")}</button>
                      <div className={MENU_SEP} />
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); setShowManageCompaniesModal(true); }}><Building2 aria-hidden="true" /> {t("list.bulk.menu.set_company")}</button>
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); setShowManageOpportunitiesModal(true); }}><Briefcase aria-hidden="true" /> {t("list.bulk.menu.create_opportunities")}</button>
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); setShowAutomationModal(true); }}><Workflow aria-hidden="true" /> {t("list.bulk.menu.add_to_workflow")}</button>
                      <div className={MENU_SEP} />
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); handleBulkAddTag(); }}><Tag aria-hidden="true" /> {t("list.bulk.menu.add_tags")}</button>
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); setShowRemoveTagsModal(true); }}><X aria-hidden="true" /> {t("list.bulk.menu.remove_tags")}</button>
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); setShowTagByFieldModal(true); }}><Tag aria-hidden="true" /> {t("list.bulk.menu.tag_by_field")}</button>
                      <div className={MENU_SEP} />
                      {canExport ? <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); handleExportCsv(); }}><Upload aria-hidden="true" /> {t("common:actions.export")}</button> : lockedMenuItem("bulk-export", Upload, t("common:actions.export"), t("list.lock.export"))}
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); handleMerge(); }}><GitMerge aria-hidden="true" /> {t("list.bulk.menu.merge")}</button>
                      <button role="menuitem" type="button" className={MENU_ITEM} onClick={() => { setShowMoreDropdown(false); startBulkJob("verify_email", [...selected], null, { verb: "verifying" }); }}><Check aria-hidden="true" /> {t("list.bulk.menu.verify_emails")}</button>
                    </div>
                  )}
                </div>
                <Button variant="ghost" size="sm" onClick={handleBulkDelete} className="ml-auto text-red-300 hover:bg-red-500/10 hover:text-red-300">
                  <Trash2 aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("common:actions.delete")}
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
                        aria-label={t("list.table.select_page")}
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
                            {colLabel(colDef)}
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
                        {serverList && largeList.error ? (
                          <EmptyState
                            icon={Search}
                            title={t("list.empty.error_title")}
                            body={largeList.error}
                            action={<Button variant="outline" size="sm" onClick={() => setListVersion(v => v + 1)}>{t("list.empty.try_again")}</Button>}
                          />
                        ) : search || activeFiltersCount > 0 || activeSmartList !== "All" ? (
                          <EmptyState
                            icon={Search}
                            title={t("list.empty.no_match_title")}
                            body={t("list.empty.no_match_body")}
                            action={
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => { setSearch(""); setFilters({ status: "all", source: "all", tag: "all", hasPhone: false, hasEmail: false }); setAdvancedConditions(null); setActiveSmartList("All"); }}
                              >
                                {t("list.empty.clear_all")}
                              </Button>
                            }
                          />
                        ) : (
                          <EmptyState
                            icon={Users}
                            title={t("list.empty.none_title")}
                            body={t("list.empty.none_body")}
                            action={
                              <>
                                {canImport ? (
                                  <Button variant="outline" size="sm" onClick={() => setShowImportModal(true)}>{t("list.empty.import_csv")}</Button>
                                ) : (
                                  <LockedButton size="sm" label={t("list.lock.import")} requestKey="contacts:import_contacts" accountId={accountId} reason={lockReason}>{t("list.empty.import_csv")}</LockedButton>
                                )}
                                <Button size="sm" onClick={() => setShowAddDrawer(true)}><Plus aria-hidden="true" /> {t("list.actions.add")}</Button>
                              </>
                            }
                          />
                        )}
                      </td>
                    </tr>
                  ) : (
                    paginatedContacts.map(c => {
                      const fullName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || t("list.table.unnamed");
                      const isSelected = selectedSet.has(c.id);
                      const detailPath = `/account/${accountId}/contacts/${c.id}`;
                      const rowHeight = ROW_HEIGHT_CLASS[listPrefs.rowHeight];
                      const cell = cn(rowHeight, "whitespace-nowrap border-b border-line px-3 text-[13px] text-ink-2");

                      return (
                        <tr
                          key={c.id}
                          onClick={() => navigate(detailPath, { state: { contact: c, contactIds: listIds, listSpec: navSpec } })}
                          aria-selected={isSelected}
                          className={cn(
                            "group cursor-pointer transition-colors",
                            isSelected ? "bg-primary/[0.07] hover:bg-primary/10" : cn("hover:bg-surface-2", listPrefs.rowStyle === "striped" && "even:bg-surface-2/60")
                          )}
                        >
                          <td className={cn(rowHeight, "w-10 border-b border-line pl-4 pr-1")} onClick={e => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              aria-label={t("list.table.select", { name: fullName })}
                              checked={isSelected}
                              onChange={() => toggleSelect(c.id)}
                              className={CHECKBOX}
                            />
                          </td>

                          {visibleColumns.map((colKey) => {
                            if (colKey === "name") {
                              return (
                                <td key="name" className={cn(cell, "group/name max-w-[260px]")}>
                                  <div className="flex min-w-0 items-center gap-2.5">
                                    <ContactPhoto contact={c} name={fullName} className="h-6 w-6 text-[10.5px]" />
                                    <Link
                                      to={detailPath}
                                      state={{ contact: c, contactIds: listIds, listSpec: navSpec }}
                                      onClick={e => e.stopPropagation()}
                                      className="truncate rounded font-medium text-ink hover:underline hover:decoration-line-2 hover:underline-offset-4"
                                      title={fullName}
                                    >
                                      {fullName}
                                    </Link>
                                    <DropdownMenu>
                                      <DropdownMenuTrigger asChild>
                                        <button
                                          type="button"
                                          onClick={(e) => e.stopPropagation()}
                                          aria-label={t("list.row_menu.open", { name: fullName })}
                                          className="ml-auto inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ink-3 opacity-0 transition-opacity hover:bg-surface-3 hover:text-ink focus-visible:opacity-100 group-hover/name:opacity-100 data-[state=open]:opacity-100"
                                        >
                                          <MoreVertical aria-hidden="true" className="h-3.5 w-3.5" />
                                        </button>
                                      </DropdownMenuTrigger>
                                      <DropdownMenuContent align="start" onClick={(e) => e.stopPropagation()}>
                                        <DropdownMenuItem onSelect={() => rowAction("book", c)}><CalendarPlus aria-hidden="true" /> {t("list.row_menu.book")}</DropdownMenuItem>
                                        <DropdownMenuItem onSelect={() => rowAction("opportunity", c)}><Briefcase aria-hidden="true" /> {t("list.row_menu.opportunity")}</DropdownMenuItem>
                                        <DropdownMenuItem onSelect={() => rowAction("review", c)}><Star aria-hidden="true" /> {t("list.row_menu.review")}</DropdownMenuItem>
                                        {canDeleteContacts && <>
                                          <DropdownMenuSeparator />
                                          <DropdownMenuItem onSelect={() => rowAction("delete", c)} className="text-red-300 focus:text-red-300"><Trash2 aria-hidden="true" /> {t("list.row_menu.delete")}</DropdownMenuItem>
                                        </>}
                                      </DropdownMenuContent>
                                    </DropdownMenu>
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
                                      aria-label={t("list.table.call", { name: fullName, phone: c.phone })}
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
                                  {formatCreated(c.created_date)}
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
                                      {c.tags.slice(0, 2).map(tag => (
                                        <span key={tag} className="inline-flex h-5 items-center rounded-md border border-line-2 bg-surface-3 px-1.5 text-[11.5px] text-ink-2">
                                          {tag}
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
                {serverList && largeList.total === null && paginatedContacts.length > 0
                  ? <Trans t={t} i18nKey="list.pager.first_matches" values={{ count: paginatedContacts.length }} components={{ b: <span className="text-ink-2" /> }} />
                  : listTotal === 0
                  ? t("list.pager.none")
                  : <Trans t={t} i18nKey="list.pager.range" values={{ start: rangeStart, end: rangeEnd, total: formatNumber(listTotal) }} components={{ b: <span className="text-ink-2" /> }} />}
              </p>

              <div className="flex items-center gap-3">
                <div className="relative flex items-center gap-2">
                  <span>{t("list.pager.rows")}</span>
                  <button
                    type="button"
                    aria-haspopup="listbox"
                    aria-expanded={showPageSizeDropdown}
                    aria-label={t("list.pager.rows_label", { size: pageSize })}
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

                <span className="tabular-nums">{t("list.pager.page", { page: formatNumber(page), pages: formatNumber(totalPages) })}</span>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={t("list.pager.previous")}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                    disabled={page === 1}
                    className="grid h-7 w-7 place-items-center rounded-lg border border-line-2 bg-surface-1 text-ink-2 transition-colors hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40"
                  >
                    <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={t("list.pager.next")}
                    onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                    disabled={page >= totalPages || (serverList && largeList.loading)}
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
            ref={addDrawerRef}
            aria-modal="true"
            aria-labelledby="add-contact-title"
            className="flex h-full w-full max-w-[460px] flex-col border-l border-line-2 bg-surface-1 animate-in slide-in-from-right duration-200"
          >
            <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
              <div>
                <h2 id="add-contact-title" className="text-[15px] font-semibold text-ink">{t("list.add.title")}</h2>
                <p className="mt-0.5 text-[12.5px] text-ink-3">
                  {t("list.add.hint")}{" "}
                  <button type="button" onClick={() => navigate(`/account/${accountId}/settings-account?tab=contacts`)} className="font-medium text-ink-2 underline underline-offset-2 hover:text-ink">{t("list.add.customize")}</button>
                </p>
              </div>
              <button
                aria-label={t("common:actions.close")}
                type="button"
                onClick={() => setShowAddDrawer(false)}
                className="-mr-2 grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
              <fieldset className="space-y-3">
                <legend className="eyebrow mb-3">{t("list.add.sections.person")}</legend>
                {addRules.shown("photo") && (
                  <div className="flex items-center gap-3">
                    <ContactPhotoPicker
                      url={addPhoto?.url || ""}
                      name={`${addForm.first_name} ${addForm.last_name || ""}`}
                      className="h-14 w-14 text-[16px]"
                      onPick={pickAddPhoto}
                      onRemove={() => pickAddPhoto(null)}
                      onError={(key) => toast.error(t(`list.photo.${key}`))}
                    />
                    <div className="text-[12.5px]">
                      <p className="font-medium text-ink-2">{t("list.photo.label")}{reqMark("photo")}</p>
                      <p className={addFormErrors.photo ? "text-red-400" : "text-ink-4"}>{addFormErrors.photo || t("list.photo.hint")}</p>
                    </div>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div style={ord("first_name")}>
                    <label htmlFor="add-first-name" className={LABEL}>
                      {t("list.add.fields.first_name")} <span className="text-red-400" aria-hidden="true">*</span>
                    </label>
                    <input
                      id="add-first-name"
                      name="first_name"
                      autoComplete="given-name"
                      required
                      autoFocus
                      aria-invalid={Boolean(addFormErrors.first_name)}
                      aria-describedby={addFormErrors.first_name ? "add-first-name-err" : undefined}
                      placeholder={t("list.add.placeholders.first_name")}
                      value={addForm.first_name}
                      onChange={e => handleAddFormChange("first_name", e.target.value)}
                      className={cn(FIELD, addFormErrors.first_name && "border-red-500/60")}
                    />
                    {addFormErrors.first_name && (
                      <p id="add-first-name-err" className="mt-1 text-[12px] text-red-400">{addFormErrors.first_name}</p>
                    )}
                  </div>
                  {addRules.shown("last_name") && <div style={ord("last_name")}>
                    <label htmlFor="add-last-name" className={LABEL}>{t("list.add.fields.last_name")}{reqMark("last_name")}</label>
                    <input
                      id="add-last-name"
                      name="last_name"
                      autoComplete="family-name"
                      placeholder={t("list.add.placeholders.last_name")}
                      value={addForm.last_name}
                      onChange={e => handleAddFormChange("last_name", e.target.value)}
                      className={cn(FIELD, addFormErrors.last_name && "border-red-500/60")}
                    />
                    {addFormErrors.last_name && <p className="mt-1 text-[12px] text-red-400">{addFormErrors.last_name}</p>}
                  </div>}
                </div>
              </fieldset>

              {(addRules.shown("email") || addRules.shown("phone")) && <fieldset className="space-y-3">
                <legend className="eyebrow mb-3">{t("list.add.sections.reach")}</legend>
                <div className="flex flex-col gap-3">
                {addRules.shown("email") && <div style={ord("email")}>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="add-email" className={LABEL}>{t("list.add.fields.email")}{reqMark("email")}</label>
                    {addRules.shown("additional_emails") && <div className="flex items-center gap-1.5">
                      {(addForm.additional_emails || []).length > 0 && (
                        <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                          <Star aria-hidden="true" className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> {t("list.add.default")}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setAddForm(p => ({ ...p, additional_emails: [...(p.additional_emails || []), ""] }))}
                        title={t("list.add.add_email")}
                        aria-label={t("list.add.add_email")}
                        className="grid h-5 w-5 place-items-center rounded text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                      >
                        <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>}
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
                    placeholder={t("list.add.placeholders.email")}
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
                        placeholder={t("list.add.additional_email")}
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
                        title={t("list.add.default_email")}
                        aria-label={t("list.add.default_email")}
                        className="inline-flex items-center gap-1 rounded-lg border border-line-2 bg-surface-2 px-2 py-1.5 text-[11px] font-medium text-ink-3 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300 shrink-0"
                      >
                        <Star aria-hidden="true" className="h-3 w-3" />
                        <span>{t("list.add.default")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = (addForm.additional_emails || []).filter((_, i) => i !== idx);
                          setAddForm(p => ({ ...p, additional_emails: next }));
                        }}
                        title={t("list.add.remove_email")}
                        aria-label={t("list.add.remove_email")}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-4 transition-colors hover:bg-surface-3 hover:text-red-400"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>}
                {addRules.shown("phone") && <div style={ord("phone")}>
                  <div className="flex items-center justify-between mb-1">
                    <span className={LABEL} id="add-phone-label">{t("list.add.fields.phone")}{reqMark("phone")}</span>
                    {addRules.shown("additional_phones") && <div className="flex items-center gap-1.5">
                      {(addForm.additional_phones || []).length > 0 && (
                        <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                          <Star aria-hidden="true" className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> {t("list.add.default")}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setAddForm(p => ({ ...p, additional_phones: [...(p.additional_phones || []), ""] }))}
                        title={t("list.add.add_phone")}
                        aria-label={t("list.add.add_phone")}
                        className="grid h-5 w-5 place-items-center rounded text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                      >
                        <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>}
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
                          placeholder={t("list.add.additional_phone")}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSetDefaultAddPhone(idx)}
                        title={t("list.add.default_phone")}
                        aria-label={t("list.add.default_phone")}
                        className="inline-flex items-center gap-1 rounded-lg border border-line-2 bg-surface-2 px-2 py-1.5 text-[11px] font-medium text-ink-3 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300 shrink-0"
                      >
                        <Star aria-hidden="true" className="h-3 w-3" />
                        <span>{t("list.add.default")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = (addForm.additional_phones || []).filter((_, i) => i !== idx);
                          setAddForm(p => ({ ...p, additional_phones: next }));
                        }}
                        title={t("list.add.remove_phone")}
                        aria-label={t("list.add.remove_phone")}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-4 transition-colors hover:bg-surface-3 hover:text-red-400"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>}
                </div>
              </fieldset>}

              {addRules.shown("timezone") && <div>
                <label htmlFor="add-timezone" className={LABEL}>{t("list.add.fields.timezone")}{reqMark("timezone")}</label>
                <select id="add-timezone" value={addForm.timezone || ""} onChange={e => handleAddFormChange("timezone", e.target.value)} className={cn(FIELD, addFormErrors.timezone && "border-red-500/60")}>
                  <option value="">{t("list.add.timezone_none")}</option>
                  {CONTACT_TIMEZONE_OPTIONS.map((z) => <option key={z} value={z}>{z}</option>)}
                </select>
                {addFormErrors.timezone && <p className="mt-1 text-[12px] text-red-400">{addFormErrors.timezone}</p>}
              </div>}

              {(addRules.shown("company") || addRules.shown("job_title")) && <fieldset className="space-y-3">
                <legend className="eyebrow mb-3">{t("list.add.sections.work")}</legend>
                <div className="grid grid-cols-2 gap-3">
                  {addRules.shown("company") && <div style={ord("company")}>
                    <label htmlFor="add-company" className={LABEL}>{t("list.add.fields.company")}{reqMark("company")}</label>
                    <input
                      id="add-company"
                      name="company"
                      autoComplete="organization"
                      placeholder={t("list.add.placeholders.company")}
                      value={addForm.company}
                      onChange={e => handleAddFormChange("company", e.target.value)}
                      className={cn(FIELD, addFormErrors.company && "border-red-500/60")}
                    />
                    {addFormErrors.company && <p className="mt-1 text-[12px] text-red-400">{addFormErrors.company}</p>}
                  </div>}
                  {addRules.shown("job_title") && <div style={ord("job_title")}>
                    <label htmlFor="add-job-title" className={LABEL}>{t("list.add.fields.job_title")}{reqMark("job_title")}</label>
                    <input
                      id="add-job-title"
                      name="job_title"
                      autoComplete="organization-title"
                      placeholder={t("list.add.placeholders.job_title")}
                      value={addForm.job_title}
                      onChange={e => handleAddFormChange("job_title", e.target.value)}
                      className={cn(FIELD, addFormErrors.job_title && "border-red-500/60")}
                    />
                    {addFormErrors.job_title && <p className="mt-1 text-[12px] text-red-400">{addFormErrors.job_title}</p>}
                  </div>}
                </div>
              </fieldset>}

              {addRules.shown("dnd") && <fieldset className="space-y-2">
                <legend className="eyebrow mb-3">{t("list.add.dnd.title")}{reqMark("dnd")}</legend>
                {addFormErrors.dnd && <p className="text-[12px] text-red-400">{addFormErrors.dnd}</p>}
                <label className="flex items-center gap-2 text-[13px] text-ink-2">
                  <input type="checkbox" className={CHECKBOX} checked={!!addDnd.all} onChange={(e) => setAddDnd(e.target.checked ? { all: true } : {})} />
                  {t("list.add.dnd.all")}
                </label>
                <div className="grid grid-cols-2 gap-2 pl-6">
                  {ADD_DND_CHANNELS.map((ch) => (
                    <label key={ch} className={cn("flex items-center gap-2 text-[12.5px]", addDnd.all ? "text-ink-4" : "text-ink-2")}>
                      <input type="checkbox" className={CHECKBOX} disabled={!!addDnd.all} checked={!!addDnd.all || !!addDnd[ch]} onChange={(e) => setAddDnd((d) => ({ ...d, [ch]: e.target.checked }))} />
                      {t(`list.add.dnd.channels.${ch}`)}
                    </label>
                  ))}
                </div>
              </fieldset>}

              {(addRules.shown("status") || addRules.shown("source") || addRules.shown("tags")) && <fieldset className="space-y-3">
                <legend className="eyebrow mb-3">{t("list.add.sections.classification")}</legend>
                <div className="grid grid-cols-2 gap-3">
                  {addRules.shown("status") && <div style={ord("status")}>
                    <label htmlFor="add-status" className={LABEL}>{t("list.add.fields.status")}{reqMark("status")}</label>
                    <select
                      id="add-status"
                      value={addForm.status}
                      onChange={e => handleAddFormChange("status", e.target.value)}
                      className={FIELD}
                    >
                      <option value="lead">{t("list.contact_types.lead")}</option>
                      <option value="prospect">{t("list.contact_types.prospect")}</option>
                      <option value="customer">{t("list.contact_types.customer")}</option>
                      <option value="churned">{t("list.contact_types.churned")}</option>
                      <option value="unqualified">{t("list.contact_types.unqualified")}</option>
                    </select>
                  </div>}
                  {addRules.shown("source") && <div style={ord("source")}>
                    <label htmlFor="add-source" className={LABEL}>{t("list.add.fields.source")}{reqMark("source")}</label>
                    <select
                      id="add-source"
                      value={addForm.source}
                      onChange={e => handleAddFormChange("source", e.target.value)}
                      className={FIELD}
                    >
                      <option value="website">{t("list.sources.website")}</option>
                      <option value="referral">{t("list.sources.referral")}</option>
                      <option value="social_media">{t("list.sources.social_media")}</option>
                      <option value="cold_outreach">{t("list.sources.cold_outreach")}</option>
                      <option value="paid_ads">{t("list.sources.paid_ads")}</option>
                      <option value="event">{t("list.sources.event")}</option>
                      <option value="other">{t("list.sources.other")}</option>
                    </select>
                  </div>}
                </div>
                {addRules.shown("tags") && <div>
                  <label htmlFor="add-tags" className={LABEL}>{t("list.add.fields.tags")}{reqMark("tags")}</label>
                  {(addForm.tags || []).length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {(addForm.tags || []).map(tag => (
                        <span key={tag} className="inline-flex h-6 items-center gap-1 rounded-md border border-line-2 bg-surface-3 pl-2 pr-1 text-[12px] text-ink-2">
                          {tag}
                          <button aria-label={t("list.add.remove_tag", { tag })} type="button" onClick={() => removeAddTag(tag)} className="grid h-4 w-4 place-items-center rounded text-ink-3 hover:bg-surface-4 hover:text-ink">
                            <X aria-hidden="true" className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <TagSuggestInput
                    id="add-tags"
                    aria-describedby="add-tags-hint"
                    placeholder={t("list.add.placeholders.tags")}
                    value={addTagInput}
                    onChange={setAddTagInput}
                    onCommit={commitAddTag}
                    suggestions={knownTags}
                    exclude={addForm.tags || []}
                    onKeyDown={handleAddTagKey}
                    inputClassName={FIELD}
                  />
                  <p id="add-tags-hint" className="mt-1 text-[12px] text-ink-4">{t("list.add.tags_hint")}</p>
                  {addFormErrors.tags && <p className="mt-1 text-[12px] text-red-400">{addFormErrors.tags}</p>}
                </div>}
              </fieldset>}

              {contactCustomFields.some((cf) => addRules.shown(`custom.${cf.id}`)) && (
                <fieldset className="space-y-3">
                  <legend className="eyebrow mb-3">{t("list.add.sections.custom_fields")}</legend>
                  {contactCustomFields.filter((cf) => addRules.shown(`custom.${cf.id}`)).sort((a, b) => addRules.order(`custom.${a.id}`) - addRules.order(`custom.${b.id}`)).map(cf => (
                    <div key={cf.id}>
                      <label htmlFor={`add-cf-${cf.id}`} className={LABEL}>{cf.field_name || cf.name}{reqMark(`custom.${cf.id}`)}</label>
                      <CustomFieldControl
                        id={`add-cf-${cf.id}`}
                        cf={cf}
                        value={addCustomValues[cf.id] ?? ""}
                        members={teamMembers}
                        inputClassName={FIELD}
                        onDraft={v => setAddCustomValues(p => ({ ...p, [cf.id]: v }))}
                        onCommit={v => setAddCustomValues(p => ({ ...p, [cf.id]: v }))}
                      />
                      {cf.description && <p className="mt-1 text-[12px] text-ink-4">{cf.description}</p>}
                      {addFormErrors[`custom.${cf.id}`] && <p className="mt-1 text-[12px] text-red-400">{addFormErrors[`custom.${cf.id}`]}</p>}
                    </div>
                  ))}
                </fieldset>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-line px-6 py-3">
              <Button type="button" variant="ghost" size="sm" onClick={() => saveNewContact(true)} disabled={savingAdd}>
                {t("list.add.save_another")}
              </Button>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setShowAddDrawer(false)}>
                  {t("common:actions.cancel")}
                </Button>
                <Button type="button" size="sm" onClick={() => saveNewContact(false)} disabled={savingAdd}>
                  {savingAdd ? t("common:status.saving") : t("list.add.save")}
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
          subAccount={subAccountData}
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
          title={t("list.workflow.title")}
          description={t("list.workflow.description", { count: selected.length })}
          onClose={() => { if (!bulkBusy) setShowAutomationModal(false); }}
          footer={
            <>
              <Button variant="outline" size="sm" onClick={() => setShowAutomationModal(false)} disabled={bulkBusy}>{t("common:actions.cancel")}</Button>
              <Button size="sm" onClick={handleTriggerAutomation} disabled={bulkBusy || !workflows.length}>{bulkBusy ? t("list.workflow.adding") : t("list.workflow.enroll")}</Button>
            </>
          }
        >
          <label htmlFor="bulk-workflow" className={LABEL}>{t("list.workflow.label")}</label>
          {loadingWorkflows ? (
            <p className="text-[13px] text-ink-3">{t("list.workflow.loading")}</p>
          ) : workflows.length > 0 ? (
            <select id="bulk-workflow" value={selectedWorkflowId} onChange={e => setSelectedWorkflowId(e.target.value)} className={FIELD}>
              {workflows.map(w => (
                <option key={w.id} value={w.id}>{w.name || t("list.workflow.untitled")}</option>
              ))}
            </select>
          ) : (
            <p className="text-[13px] text-ink-3">
              <Trans t={t} i18nKey="list.workflow.none" components={{ link: <Link to={`/account/${accountId}/automation`} className="text-blue-400 hover:text-blue-300" /> }} />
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
          title={t("list.company.title")}
          description={t("list.company.description", { count: selected.length })}
          onClose={() => setShowManageCompaniesModal(false)}
          footer={
            <>
              <Button variant="outline" size="sm" onClick={() => setShowManageCompaniesModal(false)}>{t("common:actions.cancel")}</Button>
              <Button size="sm" onClick={handleSaveCompanies}>{companyMode === "remove" ? t("list.company.remove_action") : t("list.company.update")}</Button>
            </>
          }
        >
          <div className="mb-3 flex gap-1" role="radiogroup" aria-label={t("list.company.mode_label")}>
            {["replace", "remove"].map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={companyMode === m}
                onClick={() => setCompanyMode(m)}
                className={cn("h-8 flex-1 rounded-md border px-2 text-[12px] transition-colors", companyMode === m ? "border-primary/60 bg-primary/10 text-ink" : "border-line-2 text-ink-3 hover:text-ink")}
              >
                {t(`list.company.mode.${m}`)}
              </button>
            ))}
          </div>
          {companyMode === "remove" ? (
            <p className="text-[13px] text-ink-3">{t("list.company.remove_help", { count: selected.length })}</p>
          ) : (
            <>
              <label htmlFor="bulk-company" className={LABEL}>{t("list.add.fields.company")}</label>
              <input
                id="bulk-company"
                type="text"
                autoComplete="organization"
                placeholder={t("list.company.placeholder")}
                value={newCompanyName}
                onChange={e => setNewCompanyName(e.target.value)}
                className={FIELD}
              />
              <p className="mt-1 text-[12px] text-ink-4">{t("list.company.replace_help")}</p>
            </>
          )}
        </ContactsDialog>
      )}

      {showManageOpportunitiesModal && (
        <ContactsDialog
          title={t("list.opps.manage_title")}
          description={t(`list.opps.mode_help.${oppMode}`, { count: selected.length })}
          onClose={() => { if (!bulkBusy) setShowManageOpportunitiesModal(false); }}
          footer={
            <>
              <Button variant="outline" size="sm" onClick={() => setShowManageOpportunitiesModal(false)} disabled={bulkBusy}>{t("common:actions.cancel")}</Button>
              <Button size="sm" onClick={handleSaveOpportunities} disabled={bulkBusy || !oppPipeline || !oppStage}>{bulkBusy ? t("list.opps.creating") : oppMode === "create" ? t("list.opps.create") : t("list.opps.apply")}</Button>
            </>
          }
        >
          {oppPipelines.length === 0 ? (
            <p className="text-[13px] text-ink-3">
              <Trans t={t} i18nKey="list.opps.none" components={{ link: <Link to={`/account/${accountId}/opportunities`} className="text-blue-400 hover:text-blue-300" /> }} />
            </p>
          ) : (
            <div className="space-y-3">
              <div className="flex gap-1" role="radiogroup" aria-label={t("list.opps.mode_label")}>
                {["create", "update", "upsert"].map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={oppMode === m}
                    onClick={() => setOppMode(m)}
                    className={cn("h-8 flex-1 rounded-md border px-2 text-[12px] transition-colors", oppMode === m ? "border-primary/60 bg-primary/10 text-ink" : "border-line-2 text-ink-3 hover:text-ink")}
                  >
                    {t(`list.opps.mode.${m}`)}
                  </button>
                ))}
              </div>
              <div>
                <label htmlFor="bulk-pipeline" className={LABEL}>{t("list.opps.pipeline")}</label>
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
                <label htmlFor="bulk-stage" className={LABEL}>{t("list.opps.stage")}</label>
                <select id="bulk-stage" value={oppStage} onChange={e => setOppStage(e.target.value)} className={FIELD}>
                  {oppStages.map(st => <option key={st.name} value={st.name}>{st.name}</option>)}
                </select>
              </div>
              {oppMode !== "create" && (
                <div>
                  <label htmlFor="bulk-status" className={LABEL}>{t("list.opps.status")}</label>
                  <select id="bulk-status" value={oppStatus} onChange={e => setOppStatus(e.target.value)} className={FIELD}>
                    <option value="">{t("list.opps.status_keep")}</option>
                    {["open", "won", "lost", "abandoned"].map((st) => <option key={st} value={st}>{t(`list.opps.statuses.${st}`)}</option>)}
                  </select>
                </div>
              )}
              {oppMode !== "update" && <div>
                <label htmlFor="bulk-value" className={LABEL}>{t("list.opps.value", { currency: accountCurrency })}</label>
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
              </div>}
            </div>
          )}
        </ContactsDialog>
      )}

      {showReviewsModal && (
        <ReviewRequestsDialog accountId={accountId} count={selected.length} busy={bulkBusy} onClose={() => setShowReviewsModal(false)} onSend={handleSendReviews} />
      )}

      {showRemoveTagsModal && (
        <ContactsDialog
          title={t("list.remove_tag.title")}
          description={t("list.remove_tag.description", { count: selected.length })}
          onClose={() => { setShowRemoveTagsModal(false); setTagToRemove(""); }}
          footer={
            <>
              <Button variant="outline" size="sm" onClick={() => { setShowRemoveTagsModal(false); setTagToRemove(""); }}>{t("common:actions.cancel")}</Button>
              <Button variant="destructive" size="sm" disabled={!tagToRemove} onClick={handleRemoveTag}>{t("list.remove_tag.title")}</Button>
            </>
          }
        >
          {tagsOnSelected.length > 0 ? (
            <div role="radiogroup" aria-label={t("list.remove_tag.label")} className="max-h-56 space-y-1 overflow-y-auto">
              {tagsOnSelected.map(tag => (
                <label
                  key={tag}
                  className={cn(
                    "flex h-9 cursor-pointer items-center justify-between rounded-lg border px-3 text-[13px] transition-colors",
                    tagToRemove === tag ? "border-primary/40 bg-primary/10 text-ink" : "border-line text-ink-2 hover:bg-surface-2"
                  )}
                >
                  <span>{tag}</span>
                  <input
                    type="radio"
                    name="remove-tag-radio"
                    checked={tagToRemove === tag}
                    onChange={() => setTagToRemove(tag)}
                    className="h-3.5 w-3.5 accent-[#2563eb]"
                  />
                </label>
              ))}
            </div>
          ) : (
            <p className="text-[13px] text-ink-3">{t("list.remove_tag.none")}</p>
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

      {showPowerDialer && bulkSelection && (
        <NewSessionDialog accountId={accountId} open onOpenChange={setShowPowerDialer} selection={bulkSelection} onCreated={(s) => navigate(`/account/${accountId}/power-dialer?session=${s.id}`)} />
      )}

      {showWhatsAppModal && (
        <BulkWhatsAppModal accountId={accountId} contactIds={selected} contacts={bulkContacts} selection={bulkSelection} timeZone={bulkTimeZone} onClose={() => setShowWhatsAppModal(false)} onStarted={onWhatsAppStarted} />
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

      <AiCampaignWizard
        open={showAiCampaign}
        onOpenChange={setShowAiCampaign}
        accountId={accountId}
        selection={bulkSelection}
        onStarted={(c) => navigate(`/account/${accountId}/ai-agents?tab=campaigns&campaign=${c.id}`)}
      />

      <BulkSmsModal
        open={showBulkSmsModal}
        onClose={() => setShowBulkSmsModal(false)}
        selectedContacts={bulkContacts}
        selection={bulkSelection}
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
        selection={bulkSelection}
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
        selection={showBulkTagModal ? bulkSelection : null}
        onApplied={(ids, _tags, merge) => { const done = new Set(ids); setContacts(prev => prev.map(c => (done.has(c.id) ? { ...c, tags: merge(c.tags) } : c))); }}
        onComplete={() => setSelected([])}
      />

      <TagByFieldModal
        open={showTagByFieldModal}
        onClose={() => setShowTagByFieldModal(false)}
        accountId={accountId}
        contactIds={selected}
        selection={showTagByFieldModal ? bulkSelection : null}
        selectedCount={selected.length}
        customFields={customFields}
        onStarted={() => setSelected([])}
      />

      <BulkDeleteModal
        open={!!rowDelete}
        onClose={() => { if (!rowDeleting) setRowDelete(null); }}
        selectedCount={1}
        onConfirm={confirmRowDelete}
        deleting={rowDeleting}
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
