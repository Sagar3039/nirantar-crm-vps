import { db, functions, auth } from "@/lib/firebase";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { useEffect, useState, useRef, useMemo, useCallback } from "react";
import { requestDialer } from "@/lib/dialerStore";
import {
  Plus, Search, Download, Settings2, SlidersHorizontal,
  ArrowUpDown, ArrowUp, ArrowDown, LayoutGrid, ChevronDown,
  Phone, Mail, Clock, X, Trash2, Tag, MessageSquare,
  Edit2, Eye, Sparkles, Filter, UserPlus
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
import PhoneInput from "@/components/ui/phone-input";
import CompaniesView from "@/components/contacts/tabs/CompaniesView";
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
      if (v !== undefined) q = query(q, where(k, '==', v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};
const _listDocs = async (coll, sortField, limitNum) => {
  let results = await listScoped(coll);
  if (sortField) {
    const desc = sortField.startsWith('-');
    const field = desc ? sortField.slice(1) : sortField;
    results.sort((a, b) => {
      const aVal = a[field] || '';
      const bVal = b[field] || '';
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

const AVATAR_COLORS = [
  "bg-blue-500", "bg-emerald-500", "bg-purple-500", "bg-amber-500",
  "bg-pink-500", "bg-teal-500", "bg-rose-500", "bg-indigo-500", "bg-cyan-500"
];

function getColor(name = "") {
  let h = 0;
  for (let i = 0; i < name.length; i++) h += name.charCodeAt(i);
  return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
}

function Avatar({ name = "" }) {
  const initials = name
    .trim()
    .split(/\s+/)
    .map(n => n[0])
    .filter(Boolean)
    .join("")
    .slice(0, 2)
    .toUpperCase() || "C";

  return (
    <div className={cn("w-7 h-7 rounded-full flex items-center justify-center text-white text-xs font-bold flex-shrink-0 shadow-sm", getColor(name))}>
      {initials}
    </div>
  );
}

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
const DEFAULT_SMART_LISTS = ["All", "Leads", "Customers", "Prospects", "Churned"];

const STATUS_CONFIG = {
  lead: { label: "Lead", className: "bg-amber-50 text-amber-700 border-amber-200" },
  prospect: { label: "Prospect", className: "bg-blue-50 text-blue-700 border-blue-200" },
  customer: { label: "Customer", className: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  churned: { label: "Churned", className: "bg-rose-50 text-rose-700 border-rose-200" },
  unqualified: { label: "Unqualified", className: "bg-slate-100 text-slate-600 border-slate-200" },
};

export default function AccountContacts() {
  const { accountId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();

  // Core Data
  const [contacts, setContacts] = useState([]);
  const [customFields, setCustomFields] = useState([]);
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
  const [sortDirection, setSortDirection] = useState("desc"); // 'asc' | 'desc'
  const [showSortDropdown, setShowSortDropdown] = useState(false);

  // Selection & Bulk Actions
  const [selected, setSelected] = useState([]);
  const [selectAllAcrossPages, setSelectAllAcrossPages] = useState(false);
  const [showBulkStatusModal, setShowBulkStatusModal] = useState(false);
  const [bulkNewStatus, setBulkNewStatus] = useState("lead");
  const [showBulkEmailModal, setShowBulkEmailModal] = useState(false);
  const [showBulkSmsModal, setShowBulkSmsModal] = useState(false);
  const [showBulkTagModal, setShowBulkTagModal] = useState(false);
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [deletingBulk, setDeletingBulk] = useState(false);

  // Pagination
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [showPageSizeDropdown, setShowPageSizeDropdown] = useState(false);

  // Add / Edit Contact Drawer States
  const [showAddDrawer, setShowAddDrawer] = useState(false);
  const [drawerContact, setDrawerContact] = useState(null); // Contact currently in edit drawer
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

  // UI Tabs & Refs
  const [activeTab, setActiveTab] = useState(() => {
    const tabParam = new URLSearchParams(window.location.search).get("tab");
    if (tabParam === "Business" || tabParam === "Companies") return "Companies";
    if (tabParam) return tabParam;
    return "Contacts";
  });
  const fileInputRef = useRef(null);

  // Import modal & history (session-tracked)
  const [showImportModal, setShowImportModal] = useState(false);
  const [importHistory, setImportHistory] = useState([]);

  // CSV import confirmation preview
  const [csvPreview, setCsvPreview] = useState(null); // { contacts, fileName, startedAt }
  const [csvImporting, setCsvImporting] = useState(false);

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
      else setActiveTab(tabParam);
    }
  }, [location.search]);

  useEffect(() => {
    loadData();

    _getDoc("SubAccount", accountId)
      .then(res => { if (res) setSubAccountData(res); })
      .catch(() => {});

    _listDocs("CustomField", ).then(res => {
      const all = res || [];
      setCustomFields(all.filter(f => !f.sub_account_id || f.sub_account_id === accountId));
    });
  }, [accountId, loadData]);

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
          if (Array.isArray(customSL.contact_ids) && customSL.contact_ids.length > 0) {
            const hasId = customSL.contact_ids.includes(c.id);
            const hasTag = customSL.tag && (c.tags || []).some(t => t.toLowerCase() === customSL.tag.toLowerCase());
            if (!hasId && !hasTag) return false;
          } else if (customSL.tag) {
            if (!(c.tags || []).some(t => t.toLowerCase() === customSL.tag.toLowerCase())) return false;
          }
        } else {
          // Fallback if smart list metadata is still syncing: match by import tag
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
        const query = search.trim().toLowerCase();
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

        if (!searchCorpus.includes(query)) return false;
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

  const handleBulkStatusChange = async () => {
    if (!selected.length) return;
    toast.loading(`Updating status for ${selected.length} contacts...`, { id: "bulk-status" });
    try {
      const affected = contacts.filter(c => selected.includes(c.id));
      await captureContactsSnapshot(accountId, affected, `Before bulk status change (${selected.length} contacts)`);
      await Promise.all(
        selected.map(id => _updateDoc("Contact", id, { status: bulkNewStatus }))
      );
      await loadData();
      setShowBulkStatusModal(false);
      setSelected([]);
      toast.success(`Status updated to '${bulkNewStatus}' for ${selected.length} contacts`, { id: "bulk-status" });
    } catch (err) {
      console.error("Bulk status change error:", err);
      toast.error("Failed to update status", { id: "bulk-status" });
    }
  };

  const handleBulkSms = () => {
    if (!selected.length) return;
    setShowBulkSmsModal(true);
  };

  const handleBulkEmail = () => {
    if (!selected.length) return;
    setShowBulkEmailModal(true);
  };

  // HubSpot import (private-app token) handler
  const handleHubSpotImport = async (token, callbacks = {}) => {
    const startedAt = new Date().toISOString();
    callbacks.onStart?.();
    toast.loading("Importing contacts from HubSpot...", { id: "import-hubspot" });
    try {
      const res = await httpsCallable(functions, "importHubSpotContacts")({
        accountId,
        accessToken: token,
        limit: 500
      }).then(r => r.data);
      const data = res?.data || {};
      if (data.error) throw new Error(data.error);

      let userName = "You";
      try {
        const u = await auth.currentUser;
        if (u?.full_name) userName = u.full_name;
      } catch (err) { /* ignore */ }

      setImportHistory(prev => [{
        id: Date.now(),
        source: "HubSpot",
        importedBy: userName,
        status: data.imported > 0 ? "completed" : "failed",
        objects: "Contacts",
        records: data.imported || 0,
        errors: data.errors || 0,
        startedAt,
        completedAt: new Date().toISOString()
      }, ...prev]);

      await loadData();
      toast.success(`Imported ${data.imported || 0} contacts from HubSpot${data.errors ? ` (${data.errors} errors)` : ""}`, { id: "import-hubspot" });
    } catch (err) {
      console.error("HubSpot import error:", err);
      setImportHistory(prev => [{
        id: Date.now(),
        source: "HubSpot",
        importedBy: "You",
        status: "failed",
        objects: "Contacts",
        records: 0,
        errors: 0,
        startedAt,
        completedAt: new Date().toISOString()
      }, ...prev]);
      toast.error(err.message || "HubSpot import failed", { id: "import-hubspot" });
    } finally {
      callbacks.onDone?.();
    }
  };

  // CSV Export & Import Handlers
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

      const parsed = parseContactsCsv(text, accountId);
      if (parsed.length === 0) {
        toast.error("No valid contact records found in CSV");
        setImportHistory(prev => [{
          id: Date.now(),
          source: "File",
          importedBy: "You",
          status: "failed",
          objects: "Contacts",
          records: 0,
          errors: 0,
          startedAt,
          completedAt: new Date().toISOString()
        }, ...prev]);
        return;
      }

      // Open preview confirmation modal instead of importing immediately
      setCsvPreview({ contacts: parsed, fileName, startedAt });
    };

    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // Runs after the user confirms in the preview modal
  const confirmCsvImport = async () => {
    if (!csvPreview) return;
    const { contacts: parsed, fileName, startedAt } = csvPreview;

    setCsvImporting(true);
    toast.loading(`Importing ${parsed.length} contacts...`, { id: "import-csv" });

    try {
      const { imported, errors, skippedDuplicates, createdIds } = await batchImportContacts(
        parsed,
        (done, total) => {
          toast.loading(`Importing ${done} of ${total} contacts...`, { id: "import-csv" });
        },
        contacts,
        subAccountData?.deduplication_settings
      );

      await loadData();

      let userName = "You";
      try {
        const u = await auth.currentUser;
        if (u?.full_name) userName = u.full_name;
      } catch (err) { /* ignore */ }

      setImportHistory(prev => [{
        id: Date.now(),
        source: "File",
        importedBy: userName,
        status: "completed",
        objects: "Contacts",
        records: imported,
        errors,
        startedAt,
        completedAt: new Date().toISOString()
      }, ...prev]);

      const undoImport = async () => {
        toast.loading("Removing imported contacts...", { id: "undo-import" });
        try {
          await Promise.all((createdIds || []).map(id => _deleteDoc("Contact", id)));
          await loadData();
          toast.success(`Import undone — removed ${createdIds.length} contacts`, { id: "undo-import" });
        } catch (e) {
          console.error("Undo import failed:", e);
          toast.error("Undo failed — you can still remove contacts manually or via Version History", { id: "undo-import" });
        }
      };

      let msg = `Successfully imported ${imported} contacts!`;
      if (errors > 0 || (skippedDuplicates && skippedDuplicates > 0)) {
        const details = [];
        if (errors > 0) details.push(`${errors} failed`);
        if (skippedDuplicates > 0) details.push(`${skippedDuplicates} skipped as duplicates`);
        msg = `Imported ${imported} contacts (${details.join(", ")})`;
      }

      toast.success(msg, {
        id: "import-csv",
        duration: 10000,
        action: { label: "Undo", onClick: undoImport }
      });
    } catch (err) {
      console.error("CSV import error:", err);
      toast.error("Failed to import contacts", { id: "import-csv" });
    } finally {
      setCsvImporting(false);
      setCsvPreview(null);
    }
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
      const payload = {
        ...addForm,
        first_name: addForm.first_name.trim(),
        last_name: (addForm.last_name || "").trim(),
        email: (addForm.email || "").trim(),
        phone: (addForm.phone || "").trim(),
        company: (addForm.company || "").trim(),
        custom_fields: addCustomValues,
        sub_account_id: accountId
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

  // Add Smart List Modal
  const handleSaveSmartList = async () => {
    if (!newSmartListName.trim()) return toast.error("Smart list name is required");
    const name = newSmartListName.trim();
    if (DEFAULT_SMART_LISTS.includes(name) || customSmartLists.some(sl => sl.name === name)) {
      return toast.error("A smart list with this name already exists");
    }

    const created = await _addDoc("SmartList", { name, status: newSmartListStatus, sub_account_id: accountId });
    setCustomSmartLists(prev => [...prev, created]);
    setActiveSmartList(name);
    setShowAddSmartListModal(false);
    setNewSmartListName("");
    setNewSmartListStatus("all");
    toast.success(`Smart list '${name}' created`);
  };

  const formatDate = (str) => {
    if (!str) return "";
    const d = new Date(str);
    if (isNaN(d.getTime())) return str;
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  };

  // Active filters count
  const activeFiltersCount = [
    filters.status !== "all",
    filters.source !== "all",
    filters.tag !== "all",
    filters.hasPhone,
    filters.hasEmail
  ].filter(Boolean).length;

  const handleDeleteSmartList = async (id, name) => {
    if (!confirm(`Delete smart list '${name}'?`)) return;
    try {
      await _deleteDoc("SmartList", id);
      setCustomSmartLists(prev => prev.filter(l => l.id !== id));
      if (activeSmartList === name) {
        setActiveSmartList("All");
      }
      toast.success("Smart list deleted");
    } catch (err) {
      console.error("Failed to delete smart list:", err);
      toast.error("Failed to delete smart list");
    }
  };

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

  return (
    <div className="flex flex-col h-full bg-background min-h-0">

      {/* Top Nav Tabs */}
      <div className="flex items-center gap-1 px-6 pt-3 border-b border-border bg-white flex-shrink-0">
        {["Contacts", "Smart Lists", "Bulk Actions", "Tasks", "Companies"].map(tab => (
          <button
            key={tab}
            type="button"
            onClick={() => setActiveTab(tab)}
            className={cn(
              "px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors",
              activeTab === tab ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {tab}
          </button>
        ))}
        <button
          type="button"
          onClick={() => navigate(`/account/${accountId}/settings-account?tab=business-profile`)}
          className="ml-auto p-1.5 text-muted-foreground hover:text-foreground rounded hover:bg-muted"
          title="Custom Fields & Settings"
        >
          <Settings2 className="w-4 h-4" />
        </button>
      </div>

      {activeTab === "Smart Lists" && (
        <SmartListsView
          accountId={accountId}
          contacts={contacts}
          lists={customSmartLists}
          onDeleteList={handleDeleteSmartList}
          onCreate={() => setShowAddSmartListModal(true)}
          onOpenList={(name) => { setActiveSmartList(name); setActiveTab("Contacts"); }}
        />
      )}

      {activeTab === "Bulk Actions" && (
        <BulkActionsView contacts={contacts} onDone={loadData} />
      )}

      {activeTab === "Tasks" && (
        <TasksView accountId={accountId} contacts={contacts} />
      )}

      {(activeTab === "Business" || activeTab === "Companies") && (
        <CompaniesView
          accountId={accountId}
          contacts={contacts}
          onOpenCompany={(name) => { setSearch(name); setActiveTab("Contacts"); }}
          onRefresh={loadData}
        />
      )}

      {activeTab === "Contacts" && (<>
      {/* Main Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between px-6 py-3 bg-white border-b border-border gap-3 flex-shrink-0">
        <div className="flex items-center gap-3">
          <h1 className="text-lg font-bold text-foreground tracking-tight">Contacts</h1>
          <span className="text-xs text-primary font-semibold bg-primary/10 px-2.5 py-0.5 rounded-full border border-primary/20">
            {filteredContacts.length} Contacts
          </span>
        </div>

        <div className="flex items-center flex-wrap gap-2">
          <input
            type="file"
            accept=".csv"
            ref={fileInputRef}
            onChange={handleImportCsv}
            className="hidden"
          />

          <button
            type="button"
            onClick={() => setShowImportModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 border border-border rounded-lg text-xs font-medium text-foreground hover:bg-muted transition-colors shadow-sm"
          >
            <Download className="w-3.5 h-3.5" /> Import
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            className="flex items-center gap-1.5 px-3 py-1.5 border border-border rounded-lg text-xs font-medium text-foreground hover:bg-muted transition-colors shadow-sm"
          >
            <Download className="w-3.5 h-3.5 rotate-180" /> Export
          </button>

          <button
            type="button"
            onClick={() => setShowAddDrawer(true)}
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 transition-all shadow-sm"
          >
            <UserPlus className="w-3.5 h-3.5" /> Add Contact
          </button>
        </div>
      </div>

      {/* Smart List Tabs */}
      <div className="flex items-center gap-1 px-6 py-2 bg-white border-b border-border overflow-x-auto flex-shrink-0">
        {allSmartListTabs.map(tab => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveSmartList(tab.name)}
            className={cn(
              "flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold whitespace-nowrap transition-colors",
              activeSmartList === tab.name
                ? "bg-primary/10 text-primary border border-primary/30"
                : "text-muted-foreground hover:bg-muted border border-transparent"
            )}
          >
            <LayoutGrid className="w-3 h-3 flex-shrink-0" />
            <span className="truncate max-w-[140px]" title={tab.name}>{tab.name}</span>
          </button>
        ))}

        <button
          type="button"
          onClick={() => setShowAddSmartListModal(true)}
          className="ml-2 flex items-center gap-1 text-xs text-primary font-medium hover:underline whitespace-nowrap"
        >
          <Plus className="w-3 h-3" /> Add smart list
        </button>
      </div>

      {/* Filter / Sort Bar OR Multi-Select Bulk Actions Toolbar */}
      {selected.length > 0 ? (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between px-6 py-2.5 bg-blue-50/90 border-b border-blue-200 flex-shrink-0 animate-in fade-in duration-150">
          <div className="flex items-center flex-wrap gap-2.5">
            <span className="text-xs font-bold text-blue-900 bg-blue-100/80 px-2.5 py-1 rounded-md border border-blue-300">
              {selected.length} Selected
            </span>

            <div className="h-4 w-px bg-blue-300 hidden sm:block" />

            <div className="flex items-center flex-wrap gap-1">
              <button
                type="button"
                onClick={handleBulkAddTag}
                className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 rounded-md transition-colors"
                title="Add Tag to Selected"
              >
                <Tag className="w-3.5 h-3.5" /> Add Tag
              </button>

              <button
                type="button"
                onClick={() => setShowBulkStatusModal(true)}
                className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 rounded-md transition-colors"
                title="Update Status"
              >
                <Sparkles className="w-3.5 h-3.5" /> Change Status
              </button>

              <button
                type="button"
                onClick={handleBulkSms}
                className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 rounded-md transition-colors"
                title="Send Bulk SMS"
              >
                <MessageSquare className="w-3.5 h-3.5" /> Send SMS
              </button>

              <button
                type="button"
                onClick={() => setShowBulkEmailModal(true)}
                className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 rounded-md transition-colors"
                title="Send Bulk Email"
              >
                <Mail className="w-3.5 h-3.5" /> Send Email
              </button>

              <button
                type="button"
                onClick={handleExportCsv}
                className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 rounded-md transition-colors"
                title="Export Selected to CSV"
              >
                <Download className="w-3.5 h-3.5 rotate-180" /> Export ({selected.length})
              </button>

              <div className="h-4 w-px bg-blue-300 mx-1 hidden sm:block" />

              <button
                type="button"
                onClick={handleBulkDelete}
                className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-100 rounded-md transition-colors"
                title="Delete Selected"
              >
                <Trash2 className="w-3.5 h-3.5" /> Delete
              </button>
            </div>
          </div>

          <div className="flex items-center gap-3 mt-2 sm:mt-0">
            {paginatedContacts.length > 0 && selected.length === paginatedContacts.length && !selectAllAcrossPages && sortedContacts.length > paginatedContacts.length && (
              <button
                type="button"
                onClick={handleSelectAllAcrossPages}
                className="text-xs text-blue-800 font-medium underline hover:text-blue-950"
              >
                Select all {sortedContacts.length} contacts across all pages
              </button>
            )}
            <button
              type="button"
              onClick={() => { setSelected([]); setSelectAllAcrossPages(false); }}
              className="text-xs text-blue-800 hover:underline font-semibold"
            >
              Clear selection
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between px-6 py-2 bg-white border-b border-border gap-2 flex-shrink-0">
          {/* Left toolbar filters & sort */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAdvancedFilters(!showAdvancedFilters)}
              className={cn(
                "flex items-center gap-1.5 px-3 py-1.5 border rounded-lg text-xs font-medium transition-colors shadow-sm",
                activeFiltersCount > 0
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border text-foreground hover:bg-muted"
              )}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Advanced filters
              {activeFiltersCount > 0 && (
                <span className="ml-1 bg-primary text-white text-[10px] w-4 h-4 rounded-full flex items-center justify-center font-bold">
                  {activeFiltersCount}
                </span>
              )}
            </button>

            {/* Quick Sort Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowSortDropdown(!showSortDropdown)}
                className="flex items-center gap-1.5 px-3 py-1.5 border border-border rounded-lg text-xs font-medium text-foreground hover:bg-muted transition-colors shadow-sm"
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
                Sort: {sortField.replace("_", " ")} ({sortDirection})
              </button>

              {showSortDropdown && (
                <div className="absolute top-9 left-0 bg-white border border-border rounded-xl shadow-xl z-30 py-1.5 w-48 animate-in fade-in zoom-in-95 duration-150">
                  {[
                    { label: "Name (A - Z)", field: "name", dir: "asc" },
                    { label: "Name (Z - A)", field: "name", dir: "desc" },
                    { label: "Newest Created", field: "created_date", dir: "desc" },
                    { label: "Oldest Created", field: "created_date", dir: "asc" },
                    { label: "Company (A - Z)", field: "company", dir: "asc" },
                    { label: "Status (A - Z)", field: "status", dir: "asc" }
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
                        "w-full text-left px-3.5 py-1.5 text-xs hover:bg-muted transition-colors",
                        sortField === opt.field && sortDirection === opt.dir ? "text-primary font-bold bg-primary/5" : "text-foreground"
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right: Search and manage fields */}
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-2 border border-border rounded-lg px-3 py-1.5 bg-white shadow-sm focus-within:ring-1 focus-within:ring-primary">
              <Search className="w-3.5 h-3.5 text-muted-foreground" />
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search name, phone, email, tags..."
                className="text-xs outline-none bg-transparent w-56 placeholder:text-muted-foreground"
              />
              {search && (
                <button type="button" onClick={() => setSearch("")} className="text-muted-foreground hover:text-foreground">
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => navigate(`/account/${accountId}/settings-account?tab=custom-fields`)}
              className="flex items-center gap-1.5 px-3 py-1.5 border border-border rounded-lg text-xs font-medium text-foreground hover:bg-muted transition-colors shadow-sm"
              title="Manage Fields in Settings"
            >
              <Settings2 className="w-3.5 h-3.5" /> Manage fields
            </button>
          </div>
        </div>
      )}

      {/* Advanced Filters Drawer / Popover Banner */}
      {showAdvancedFilters && (
        <div className="px-6 py-3 bg-muted/40 border-b border-border flex flex-wrap items-center gap-3 text-xs animate-in slide-in-from-top-2 duration-150 flex-shrink-0">
          <div className="flex items-center gap-1.5 font-medium text-muted-foreground">
            <Filter className="w-3.5 h-3.5" /> Filters:
          </div>

          {/* Status filter */}
          <div className="flex items-center gap-1 bg-white border border-border px-2 py-1 rounded-md">
            <span className="text-muted-foreground">Status:</span>
            <select
              value={filters.status}
              onChange={e => setFilters(f => ({ ...f, status: e.target.value }))}
              className="outline-none bg-transparent font-medium"
            >
              <option value="all">All</option>
              <option value="lead">Lead</option>
              <option value="prospect">Prospect</option>
              <option value="customer">Customer</option>
              <option value="churned">Churned</option>
              <option value="unqualified">Unqualified</option>
            </select>
          </div>

          {/* Source filter */}
          <div className="flex items-center gap-1 bg-white border border-border px-2 py-1 rounded-md">
            <span className="text-muted-foreground">Source:</span>
            <select
              value={filters.source}
              onChange={e => setFilters(f => ({ ...f, source: e.target.value }))}
              className="outline-none bg-transparent font-medium"
            >
              <option value="all">All</option>
              {["website", "referral", "social_media", "cold_outreach", "paid_ads", "event", "other"].map(s => (
                <option key={s} value={s}>{s.replace("_", " ")}</option>
              ))}
            </select>
          </div>

          {/* Has Phone / Has Email */}
          <label className="flex items-center gap-1.5 cursor-pointer select-none bg-white border border-border px-2.5 py-1 rounded-md">
            <input
              type="checkbox"
              checked={filters.hasPhone}
              onChange={e => setFilters(f => ({ ...f, hasPhone: e.target.checked }))}
              className="rounded text-primary focus:ring-primary h-3.5 w-3.5"
            />
            Has Phone
          </label>

          <label className="flex items-center gap-1.5 cursor-pointer select-none bg-white border border-border px-2.5 py-1 rounded-md">
            <input
              type="checkbox"
              checked={filters.hasEmail}
              onChange={e => setFilters(f => ({ ...f, hasEmail: e.target.checked }))}
              className="rounded text-primary focus:ring-primary h-3.5 w-3.5"
            />
            Has Email
          </label>

          {activeFiltersCount > 0 && (
            <button
              type="button"
              onClick={() => setFilters({ status: "all", source: "all", tag: "all", hasPhone: false, hasEmail: false })}
              className="text-primary hover:underline font-semibold ml-auto"
            >
              Reset filters
            </button>
          )}
        </div>
      )}

      {/* Master Contacts Table */}
      <div className="flex-1 overflow-auto bg-white min-h-0">
        <table className="w-full text-sm border-collapse">
          <thead className="bg-muted/30 sticky top-0 z-10 border-b border-border backdrop-blur-sm">
            <tr>
              <th className="w-10 px-4 py-2.5 text-center">
                <input
                  type="checkbox"
                  checked={paginatedContacts.length > 0 && paginatedContacts.every(c => selected.includes(c.id))}
                  onChange={toggleSelectPage}
                  className="rounded text-primary focus:ring-primary h-4 w-4"
                  title="Select all on current page"
                />
              </th>

              {/* Sortable Header Columns */}
              {[
                { label: "Contact name", key: "name" },
                { label: "Phone", key: "phone" },
                { label: "Email", key: "email" },
                { label: "Business name", key: "company" },
                { label: "Status", key: "status" },
                { label: "Created (MDT)", key: "created_date" },
                { label: "Last activity", key: "last_contacted" },
                { label: "Tags", key: "tags" }
              ].map(col => (
                <th
                  key={col.key}
                  onClick={() => handleSort(col.key)}
                  className="text-left px-3 py-2.5 text-xs font-bold text-muted-foreground whitespace-nowrap cursor-pointer hover:bg-muted/60 transition-colors select-none"
                >
                  <div className="flex items-center gap-1.5">
                    <span className={sortField === col.key ? "text-primary font-bold" : ""}>{col.label}</span>
                    {sortField === col.key ? (
                      sortDirection === "asc" ? (
                        <ArrowUp className="w-3 h-3 text-primary" />
                      ) : (
                        <ArrowDown className="w-3 h-3 text-primary" />
                      )
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30" />
                    )}
                  </div>
                </th>
              ))}

              <th className="text-right px-4 py-2.5 text-xs font-bold text-muted-foreground whitespace-nowrap">
                Actions
              </th>
            </tr>
          </thead>

          <tbody className="divide-y divide-border/50">
            {loading ? (
              <tr>
                <td colSpan={10} className="text-center py-20 text-muted-foreground text-sm">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                    <p className="text-xs">Loading contacts...</p>
                  </div>
                </td>
              </tr>
            ) : paginatedContacts.length === 0 ? (
              <tr>
                <td colSpan={10} className="text-center py-20 text-muted-foreground text-sm">
                  <div className="max-w-xs mx-auto text-center space-y-2">
                    <p className="text-base font-semibold text-foreground">No contacts found</p>
                    <p className="text-xs text-muted-foreground">
                      {search || activeFiltersCount > 0
                        ? "Try clearing your search query or filters to see more contacts."
                        : "Click 'Add Contact' or 'Import' to populate your CRM."}
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowAddDrawer(true)}
                      className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Contact
                    </button>
                  </div>
                </td>
              </tr>
            ) : (
              paginatedContacts.map(c => {
                const fullName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || "Unnamed Contact";
                const isSelected = selected.includes(c.id);
                const statusConf = STATUS_CONFIG[c.status] || STATUS_CONFIG.lead;

                return (
                  <tr
                    key={c.id}
                    onClick={() => navigate(`/account/${accountId}/contacts/${c.id}`, { state: { contact: c } })}
                    className={cn(
                      "hover:bg-blue-50/50 transition-colors cursor-pointer group",
                      isSelected && "bg-blue-50/80"
                    )}
                  >
                    <td className="w-10 px-4 py-2.5 text-center" onClick={e => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelect(c.id)}
                        className="rounded text-primary focus:ring-primary h-4 w-4"
                      />
                    </td>

                    {/* Contact Name & Avatar */}
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={fullName} />
                        <div className="min-w-0 max-w-[220px]">
                          <span className="block truncate font-semibold text-foreground text-sm group-hover:text-primary transition-colors" title={fullName}>
                            {fullName}
                          </span>
                          {c.job_title && (
                            <p className="text-[11px] text-muted-foreground truncate" title={c.job_title}>{c.job_title}</p>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* Phone */}
                    <td className="px-3 py-2.5 text-xs text-muted-foreground whitespace-nowrap">
                      {c.phone ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            requestDialer(c.phone);
                          }}
                          className="flex items-center gap-1 text-foreground hover:text-primary hover:underline cursor-pointer transition-colors"
                          title={`Call ${c.phone}`}
                        >
                          <Phone className="w-3 h-3 text-muted-foreground group-hover:text-primary" />
                          {c.phone}
                        </button>
                      ) : (
                        <span className="text-muted-foreground/40">—</span>
                      )}
                    </td>

                    {/* Email */}
                    <td className="px-3 py-2.5 text-xs text-primary max-w-[200px] truncate">
                      {c.email ? (
                        <span className="flex items-center gap-1.5 truncate">
                          <Mail className="w-3 h-3 flex-shrink-0 text-muted-foreground" />
                          <span className="truncate">{c.email}</span>
                        </span>
                      ) : (
                        <span className="text-muted-foreground/40">—</span>
                      )}
                    </td>

                    {/* Company */}
                    <td className="px-3 py-2.5 text-xs text-foreground font-medium whitespace-nowrap">
                      {c.company || <span className="text-muted-foreground/40">—</span>}
                    </td>

                    {/* Status Pill Badge */}
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span className={cn("text-[11px] px-2.5 py-0.5 rounded-full font-semibold border capitalize", statusConf.className)}>
                        {statusConf.label}
                      </span>
                    </td>

                    {/* Created Date */}
                    <td className="px-3 py-2.5 text-xs text-muted-foreground whitespace-nowrap">
                      {formatDate(c.created_date)}
                    </td>

                    {/* Last Contacted */}
                    <td className="px-3 py-2.5 text-xs text-muted-foreground whitespace-nowrap">
                      {c.last_contacted ? (
                        <span className="flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {formatDate(c.last_contacted)}
                        </span>
                      ) : (
                        <span className="text-muted-foreground/40">—</span>
                      )}
                    </td>

                    {/* Tags */}
                    <td className="px-3 py-2.5 max-w-[220px]">
                      {c.tags && c.tags.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1">
                          {c.tags.slice(0, 3).map(t => (
                            <TagBadge
                              key={t}
                              tag={t}
                              tagsMeta={subAccountData?.tags_meta || []}
                              showParent={true}
                              size="xs"
                            />
                          ))}
                          {c.tags.length > 3 && (
                            <span className="text-[10px] bg-slate-100 px-1.5 py-0.5 rounded-full font-medium text-slate-500 border border-slate-200">
                              +{c.tags.length - 3}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-muted-foreground/40 text-xs">—</span>
                      )}
                    </td>

                    {/* Row Quick Actions */}
                    <td className="px-4 py-2.5 text-right whitespace-nowrap" onClick={e => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => setDrawerContact(c)}
                          className="p-1 text-muted-foreground hover:text-foreground hover:bg-muted rounded"
                          title="Quick Edit in Drawer"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => navigate(`/account/${accountId}/contacts/${c.id}`, { state: { contact: c } })}
                          className="p-1 text-muted-foreground hover:text-foreground hover:bg-muted rounded"
                          title="View Full Profile"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between px-6 py-2.5 border-t border-border bg-white text-xs gap-2 flex-shrink-0">
        <span className="text-muted-foreground font-medium">
          {sortedContacts.length === 0
            ? "0 contacts"
            : `Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, sortedContacts.length)} of ${sortedContacts.length} contacts`}
        </span>

        <div className="flex items-center gap-2">
          {/* Page size dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowPageSizeDropdown(!showPageSizeDropdown)}
              className="flex items-center gap-1 border border-border rounded-lg px-2.5 py-1 text-xs hover:bg-muted font-medium"
            >
              {pageSize} / page <ChevronDown className="w-3 h-3" />
            </button>
            {showPageSizeDropdown && (
              <div className="absolute bottom-8 right-0 bg-white border border-border rounded-xl shadow-xl z-20 py-1 min-w-[100px] animate-in fade-in duration-100">
                {PAGE_SIZE_OPTIONS.map(s => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => { setPageSize(s); setPage(1); setShowPageSizeDropdown(false); }}
                    className={cn("w-full text-left px-3.5 py-1.5 text-xs hover:bg-muted", pageSize === s && "text-primary font-bold bg-primary/5")}
                  >
                    {s} per page
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setPage(p => Math.max(1, p - 1))}
            disabled={page === 1}
            className="px-3 py-1 border border-border rounded-lg hover:bg-muted disabled:opacity-40 font-medium transition-colors"
          >
            Prev
          </button>

          <span className="px-3 py-1 border border-primary/40 bg-primary/10 text-primary rounded-lg font-bold">
            {page} / {totalPages}
          </span>

          <button
            type="button"
            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            disabled={page === totalPages}
            className="px-3 py-1 border border-border rounded-lg hover:bg-muted disabled:opacity-40 font-medium transition-colors"
          >
            Next
          </button>
        </div>
      </div>
      </>)}

      {/* Add Contact Slide-over Drawer */}
      {showAddDrawer && (
        <div className="fixed inset-0 z-50 flex animate-in fade-in duration-200">
          <div onClick={() => setShowAddDrawer(false)} className="flex-1 bg-black/40 backdrop-blur-[2px]" />
          <div className="w-[420px] bg-white h-full shadow-2xl flex flex-col border-l border-border animate-in slide-in-from-right duration-300">

            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-border bg-white flex-shrink-0">
              <h2 className="text-base font-bold text-foreground">Add Contact</h2>
              <button
                type="button"
                onClick={() => setShowAddDrawer(false)}
                className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Scrollable Inputs */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">

              <div>
                <label className="text-xs font-semibold mb-1 block text-foreground">
                  First name <span className="text-red-500">*</span>
                </label>
                <input
                  placeholder="Enter First name"
                  value={addForm.first_name}
                  onChange={e => handleAddFormChange("first_name", e.target.value)}
                  className={cn(
                    "w-full border rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white transition-colors",
                    addFormErrors.first_name ? "border-red-400 focus:ring-red-400" : "border-input"
                  )}
                />
                {addFormErrors.first_name && (
                  <p className="text-xs text-red-500 mt-1">{addFormErrors.first_name}</p>
                )}
              </div>

              <div>
                <label className="text-xs font-semibold mb-1 block text-foreground">Last name</label>
                <input
                  placeholder="Enter Last name"
                  value={addForm.last_name}
                  onChange={e => handleAddFormChange("last_name", e.target.value)}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white"
                />
              </div>

              <div>
                <label className="text-xs font-semibold mb-1 block text-foreground">Email</label>
                <input
                  placeholder="name@company.com"
                  value={addForm.email}
                  onChange={e => handleAddFormChange("email", e.target.value)}
                  className={cn(
                    "w-full border rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white",
                    addFormErrors.email ? "border-red-400" : "border-input"
                  )}
                />
                {addFormErrors.email && (
                  <p className="text-xs text-red-500 mt-1">{addFormErrors.email}</p>
                )}
              </div>

              <div>
                <label className="text-xs font-semibold mb-1 block text-foreground">Phone</label>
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
                <label className="text-xs font-semibold mb-1 block text-foreground">Business name</label>
                <input
                  list="account-business-names"
                  placeholder="e.g. Acme Corporation"
                  value={addForm.company}
                  onChange={e => handleAddFormChange("company", e.target.value)}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white"
                />
                <datalist id="account-business-names">
                  {Array.from(new Set(contacts.map(c => (c.company || c.business_name || "").trim()).filter(Boolean))).map(name => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="text-xs font-semibold mb-1 block text-foreground">Job title</label>
                <input
                  placeholder="e.g. Sales Director"
                  value={addForm.job_title}
                  onChange={e => handleAddFormChange("job_title", e.target.value)}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold mb-1 block text-foreground">Contact type</label>
                  <select
                    value={addForm.status}
                    onChange={e => handleAddFormChange("status", e.target.value)}
                    className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white"
                  >
                    <option value="lead">Lead</option>
                    <option value="prospect">Prospect</option>
                    <option value="customer">Customer</option>
                    <option value="churned">Churned</option>
                    <option value="unqualified">Unqualified</option>
                  </select>
                </div>

                <div>
                  <label className="text-xs font-semibold mb-1 block text-foreground">Source</label>
                  <select
                    value={addForm.source}
                    onChange={e => handleAddFormChange("source", e.target.value)}
                    className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white"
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

              {/* Tags Input */}
              <div>
                <label className="text-xs font-semibold mb-1 block text-foreground">Tags</label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {(addForm.tags || []).map(t => (
                    <span
                      key={t}
                      className="flex items-center gap-1 text-xs bg-primary/10 text-primary font-medium px-2 py-0.5 rounded-full border border-primary/20"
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
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white"
                />
              </div>

              {/* Dynamic Custom Fields in Add Drawer */}
              {customFields.length > 0 && (
                <div className="pt-3 border-t border-border space-y-3">
                  <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Custom Fields</p>
                  {customFields.map(cf => (
                    <div key={cf.id}>
                      <label className="text-xs font-medium mb-1 block text-foreground">{cf.field_name}</label>
                      {cf.field_type === "textarea" ? (
                        <textarea
                          value={addCustomValues[cf.id] || ""}
                          onChange={e => setAddCustomValues(p => ({ ...p, [cf.id]: e.target.value }))}
                          rows={2}
                          className="w-full border border-input rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-1 focus:ring-primary bg-white"
                        />
                      ) : cf.field_type === "checkbox" ? (
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(addCustomValues[cf.id])}
                            onChange={e => setAddCustomValues(p => ({ ...p, [cf.id]: e.target.checked }))}
                            className="rounded text-primary focus:ring-primary h-4 w-4"
                          />
                          <span className="text-xs">{cf.field_name}</span>
                        </label>
                      ) : cf.field_type === "dropdown" ? (
                        <select
                          value={addCustomValues[cf.id] || ""}
                          onChange={e => setAddCustomValues(p => ({ ...p, [cf.id]: e.target.value }))}
                          className="w-full border border-input rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-1 focus:ring-primary bg-white"
                        >
                          <option value="">Select option</option>
                          {(cf.options || []).map(opt => (
                            <option key={opt} value={opt}>{opt}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type={cf.field_type === "number" ? "number" : cf.field_type === "date" ? "date" : "text"}
                          value={addCustomValues[cf.id] || ""}
                          onChange={e => setAddCustomValues(p => ({ ...p, [cf.id]: e.target.value }))}
                          className="w-full border border-input rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-1 focus:ring-primary bg-white"
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}

            </div>

            {/* Footer */}
            <div className="px-5 py-3 border-t border-border flex items-center justify-between bg-white flex-shrink-0">
              <button
                type="button"
                onClick={() => saveNewContact(true)}
                disabled={savingAdd}
                className="text-xs font-semibold text-muted-foreground hover:text-primary transition-colors disabled:opacity-50"
              >
                Save and add another
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddDrawer(false)}
                  className="px-3.5 py-1.5 text-xs font-medium border border-border rounded-lg hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => saveNewContact(false)}
                  disabled={savingAdd}
                  className="px-4 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 disabled:opacity-60 flex items-center gap-1"
                >
                  {savingAdd ? "Saving..." : "Save Contact"}
                </button>
              </div>
            </div>

          </div>
        </div>
      )}

      {/* Edit Contact Drawer Component */}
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

      {/* Bulk Status Update Modal */}
      {showBulkStatusModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="bg-white rounded-2xl p-6 w-96 shadow-2xl border border-border animate-in zoom-in-95 duration-150">
            <h3 className="text-base font-bold text-foreground mb-2">Change Contact Status</h3>
            <p className="text-xs text-muted-foreground mb-4">
              Update the lifecycle stage for {selected.length} selected contact{selected.length > 1 ? "s" : ""}:
            </p>
            <select
              value={bulkNewStatus}
              onChange={e => setBulkNewStatus(e.target.value)}
              className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white mb-6"
            >
              <option value="lead">Lead</option>
              <option value="prospect">Prospect</option>
              <option value="customer">Customer</option>
              <option value="churned">Churned</option>
              <option value="unqualified">Unqualified</option>
            </select>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBulkStatusModal(false)}
                className="px-3.5 py-1.5 text-xs font-medium border border-border rounded-lg hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleBulkStatusChange}
                className="px-4 py-1.5 bg-primary text-white text-xs font-semibold rounded-lg hover:bg-primary/90"
              >
                Update Status
              </button>
            </div>
          </div>
        </div>
      )}



      {/* Add Smart List Panel */}
      {showAddSmartListModal && (
        <AddSmartListPanel
          name={newSmartListName}
          setName={setNewSmartListName}
          status={newSmartListStatus}
          setStatus={setNewSmartListStatus}
          onSave={handleSaveSmartList}
          onClose={() => setShowAddSmartListModal(false)}
        />
      )}

      {/* Full GoHighLevel 4-Step Import Wizard */}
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
              setActiveTab("Contacts");
            }
          }}
          onViewBulkActions={() => {
            setShowImportModal(false);
            setActiveTab("Bulk Actions");
          }}
        />
      )}

      {/* CSV Import Confirmation Preview */}
      <ImportConfirmModal
        open={Boolean(csvPreview)}
        contacts={csvPreview?.contacts || []}
        fileName={csvPreview?.fileName}
        importing={csvImporting}
        onConfirm={confirmCsvImport}
        onCancel={() => { if (!csvImporting) setCsvPreview(null); }}
      />

      {/* Bulk SMS Broadcast Modal */}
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

      {/* Bulk Email Broadcast Modal */}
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

      {/* Bulk Add Tag Modal */}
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

      {/* Bulk Delete Confirmation Modal */}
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