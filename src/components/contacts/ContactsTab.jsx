import { useState, useEffect, useMemo, useRef } from "react";
import { useParams } from "react-router-dom";
import { Search, Mail, Phone, MoreHorizontal,
  Trash2, Edit, Download, ArrowUpDown, ArrowUp,
  ArrowDown, X, Plus, Filter, Settings, LayoutGrid, MessageSquare
} from "lucide-react";
import BulkSmsModal from "@/components/contacts/BulkSmsModal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import PhoneInput from "@/components/ui/phone-input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  parseContactsCsv,
  batchImportContacts,
  exportContactsToCsv,
  downloadCsvFile
} from "@/utils/csvHelper";
import { validateContactForm, addTagsCaseInsensitive } from "@/utils/validation";
import TagBadge from "@/components/common/TagBadge";
import ImportWizard from "@/components/contacts/ImportWizard";
import AddSmartListPanel from "@/components/contacts/AddSmartListPanel";
import { auth } from "@/lib/firebase";
import { _listDocs, _addDoc, _updateDoc, _deleteDoc } from "@/lib/firestoreCrud";
import { listScoped } from "@/lib/tenantScope";
import { NativeSelect } from "@/components/app/kit";
import { confirmAction, promptText } from "@/components/app/confirm";

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

const emptyForm = {
  first_name: "",
  last_name: "",
  email: "",
  phone: "",
  company: "",
  job_title: "",
  status: "lead",
  source: "website",
  tags: []
};

// Generate avatar colors based on initials deterministically
const getAvatarColor = (name) => {
  const colors = [
    "bg-emerald-500/25 text-emerald-300",
    "bg-yellow-500/25 text-yellow-300",
    "bg-blue-500/25 text-blue-300",
    "bg-blue-500/25 text-blue-300",
    "bg-orange-500/25 text-orange-300",
    "bg-blue-500/25 text-blue-300",
    "bg-red-500/25 text-red-300",
    "bg-cyan-500/25 text-cyan-300"
  ];
  if (!name) return colors[0];
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return colors[Math.abs(hash) % colors.length];
};

export default function ContactsTab() {
  const { accountId } = useParams();
  const [contacts, setContacts] = useState([]);
  const [smartLists, setSmartLists] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [activeSmartList, setActiveSmartList] = useState("All");
  const [showImportWizard, setShowImportWizard] = useState(false);
  const [showAddSmartListModal, setShowAddSmartListModal] = useState(false);
  const [editingSmartList, setEditingSmartList] = useState(null);

  // Sorting
  const [sortField, setSortField] = useState("created_date");
  const [sortDirection, setSortDirection] = useState("desc");

  // Selection & Bulk
  const [selected, setSelected] = useState([]);
  const [showBulkStatusModal, setShowBulkStatusModal] = useState(false);
  const [showBulkSmsModal, setShowBulkSmsModal] = useState(false);
  const [bulkNewStatus, setBulkNewStatus] = useState("lead");

  // Pagination
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // Modal Form
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [formErrors, setFormErrors] = useState({});
  const [tagInput, setTagInput] = useState("");
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);

  const fileInputRef = useRef(null);

  // Agency view: new contacts, imports and smart lists must belong to one sub-account the user picks.
  const [subAccounts, setSubAccounts] = useState([]);
  const [targetAccountId, setTargetAccountId] = useState(accountId || "");
  useEffect(() => {
    if (accountId) return;
    listScoped("SubAccount")
      .then((list) => {
        const sorted = (list || []).sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
        setSubAccounts(sorted);
        if (sorted.length === 1) setTargetAccountId(sorted[0].id);
      })
      .catch(() => setSubAccounts([]));
  }, [accountId]);
  const targetSubAccount = subAccounts.find((sa) => sa.id === targetAccountId) || null;
  const subAccountName = (id) => subAccounts.find((sa) => sa.id === id)?.name || "";

  const load = async () => {
    setLoading(true);
    try {
      const [data, slData] = await Promise.all([
        _listDocs("Contact", "-created_date", 500),
        _listDocs("SmartList", "-created_at", 50)
      ]);
      setContacts(data || []);
      setSmartLists(slData || []);
    } catch (err) {
      console.error("Error loading agency contacts:", err);
      toast.error("Failed to load contacts");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    const handleUpdate = () => load();
    window.addEventListener("crm-contacts-updated", handleUpdate);
    return () => window.removeEventListener("crm-contacts-updated", handleUpdate);
  }, []);

  // Filter contacts
  const filtered = useMemo(() => {
    return contacts.filter(c => {
      // Smart list filter
      if (activeSmartList === "Leads" && c.status !== "lead") return false;
      if (activeSmartList === "Customers" && c.status !== "customer") return false;
      if (activeSmartList === "Prospects" && c.status !== "prospect") return false;
      if (activeSmartList === "Churned" && c.status !== "churned") return false;

      // Custom SmartList
      if (activeSmartList !== "All" && !["Leads", "Customers", "Prospects", "Churned"].includes(activeSmartList)) {
        const customSL = smartLists.find(s => s.name === activeSmartList);
        if (customSL) {
          if (customSL.status && customSL.status !== "all" && c.status !== customSL.status) return false;
          if (customSL.tag && !(c.tags || []).some(t => t.toLowerCase() === customSL.tag.toLowerCase())) return false;
          if (customSL.source && customSL.source !== "all" && c.source !== customSL.source) return false;
          if (customSL.hasPhone && !c.phone) return false;
          if (customSL.hasEmail && !c.email) return false;
          if (customSL.contact_ids && Array.isArray(customSL.contact_ids) && customSL.contact_ids.length > 0) {
            if (!customSL.contact_ids.includes(c.id)) return false;
          }
        }
      }

      // Multi-field search
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const tagsStr = (c.tags || []).join(" ").toLowerCase();
        const searchCorpus = [
          c.first_name || "",
          c.last_name || "",
          c.email || "",
          c.phone || "",
          c.company || "",
          c.job_title || "",
          tagsStr
        ].join(" ").toLowerCase();
        if (!searchCorpus.includes(q)) return false;
      }
      return true;
    });
  }, [contacts, search, activeSmartList, smartLists]);

  // Sort contacts
  const sorted = useMemo(() => {
    return [...filtered].sort((a, b) => {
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
  }, [filtered, sortField, sortDirection]);

  // Paginated contacts
  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const paginated = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sorted.slice(start, start + pageSize);
  }, [sorted, page, pageSize]);

  const handleSort = (field) => {
    if (sortField === field) {
      setSortDirection(p => p === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDirection("asc");
    }
  };

  const SortIcon = ({ field }) => {
    if (sortField !== field) return <ArrowUpDown aria-hidden="true" className="w-3 h-3 text-ink-3 ml-1 inline-block" />;
    return sortDirection === "asc" ? <ArrowUp aria-hidden="true" className="w-3 h-3 text-ink-3 ml-1 inline-block" /> : <ArrowDown aria-hidden="true" className="w-3 h-3 text-ink-3 ml-1 inline-block" />;
  };

  // Selection
  const toggleSelect = (id) => {
    setSelected(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const toggleSelectAll = () => {
    const pageIds = paginated.map(c => c.id);
    const allOnPage = pageIds.length > 0 && pageIds.every(id => selected.includes(id));
    if (allOnPage) {
      setSelected(prev => prev.filter(id => !pageIds.includes(id)));
    } else {
      setSelected(prev => Array.from(new Set([...prev, ...pageIds])));
    }
  };

  // Bulk Actions
  const handleBulkDelete = async () => {
    if (!selected.length) return;
    const count = selected.length;
    if (await confirmAction({ title: `Delete ${count} contacts?`, description: "These contacts are permanently deleted. This cannot be undone.", confirmText: "Delete Contacts" })) {
      toast.loading("Deleting contacts…", { id: "bulk-del" });
      try {
        await Promise.all(selected.map(id => _deleteDoc("Contact", id)));
        setContacts(prev => prev.filter(c => !selected.includes(c.id)));
        setSelected([]);


        toast.success("Contacts deleted successfully", { id: "bulk-del" });
      } catch (err) {
        toast.error("Failed to delete contacts", { id: "bulk-del" });
      }
    }
  };

  const handleBulkAddTag = async () => {
    if (!selected.length) return;
    const tag = await promptText({ title: `Add tags to ${selected.length} contact${selected.length === 1 ? "" : "s"}`, label: "Tags", description: "Separate several tags with commas.", placeholder: "e.g. vip, follow-up", confirmText: "Add Tags" });
    if (!tag || !tag.trim()) return;

    const count = selected.length;
    toast.loading("Adding tags…", { id: "bulk-tag" });
    try {
      await Promise.all(selected.map(async id => {
        const c = contacts.find(x => x.id === id);
        if (c) {
          const newTags = addTagsCaseInsensitive(tag, c.tags || []);
          await _updateDoc("Contact", id, { tags: newTags });
        }
      }));
      await load();
      setSelected([]);


      toast.success("Tags added to selected contacts", { id: "bulk-tag" });
    } catch (err) {
      toast.error("Failed to update tags", { id: "bulk-tag" });
    }
  };

  const handleExportCsv = () => {
    const target = selected.length > 0 ? contacts.filter(c => selected.includes(c.id)) : sorted;
    if (target.length === 0) return toast.error("No contacts to export");
    const csv = exportContactsToCsv(target);
    downloadCsvFile(csv, selected.length > 0 ? "selected-contacts.csv" : "agency-contacts.csv");
    toast.success(`Exported ${target.length} contacts to CSV`);
  };

  const handleImportCsv = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (event) => {
      const text = event.target?.result;
      if (!text) return toast.error("Empty CSV file");
      if (!targetAccountId) return toast.error("Choose the sub-account to import into first.");
      const parsed = parseContactsCsv(text, targetAccountId, file.name);
      if (parsed.length === 0) return toast.error("No valid contacts found in CSV");
      toast.loading(`Importing ${parsed.length} contacts…`, { id: "import" });
      const { imported } = await batchImportContacts(
        parsed,
        (d, t) => {
          toast.loading(`Importing ${d} of ${t} contacts…`, { id: "import" });
        },
        [],
        null,
        { fileName: file.name }
      );
      await load();
      toast.success(`Imported ${imported} contacts successfully`, { id: "import" });
    };
    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // Form Open & Save
  const openNew = () => {
    setForm(emptyForm);
    setFormErrors({});
    setEditing(null);
    setShowForm(true);
  };

  const openEdit = (c) => {
    setForm({ ...c, tags: Array.isArray(c.tags) ? c.tags : [] });
    setFormErrors({});
    setEditing(c.id);
    setShowForm(true);
  };

  const handleFormChange = (key, val) => {
    setForm(p => ({ ...p, [key]: val }));
    if (formErrors[key]) {
      setFormErrors(p => { const next = { ...p }; delete next[key]; return next; });
    }
  };

  const handleAddTagKey = (e) => {
    if ((e.key === "Enter" || e.key === ",") && tagInput.trim()) {
      e.preventDefault();
      const updated = addTagsCaseInsensitive(tagInput, form.tags || []);
      setForm(p => ({ ...p, tags: updated }));
      setTagInput("");
    } else if (e.key === "Backspace" && !tagInput && (form.tags || []).length > 0) {
      setForm(p => ({ ...p, tags: p.tags.slice(0, -1) }));
    }
  };

  const removeTag = (t) => {
    setForm(p => ({ ...p, tags: (p.tags || []).filter(x => x !== t) }));
  };

  const handleSave = async () => {
    const { isValid, errors } = validateContactForm(form);
    if (!isValid) {
      setFormErrors(errors);
      toast.error("Please fill in all required fields accurately");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        ...form,
        first_name: form.first_name.trim(),
        last_name: (form.last_name || "").trim(),
        email: (form.email || "").trim(),
        phone: (form.phone || "").trim(),
        company: (form.company || "").trim()
      };
      if (editing) {
        await _updateDoc("Contact", editing, payload);
        toast.success("Contact updated successfully");
      } else {
        if (!targetAccountId) {
          toast.error("Choose the sub-account this contact belongs to.");
          setSaving(false);
          return;
        }
        const currentUser = auth.currentUser;
        await _addDoc("Contact", {
          ...payload,
          sub_account_id: targetAccountId,
          agency_id: targetSubAccount?.agency_id || null,
          created_date: new Date().toISOString(),
          created_source: "manual",
          created_by_id: currentUser?.uid || "crm_user",
          created_by_name: currentUser?.displayName || currentUser?.email || "CRM UI"
        });
        toast.success("Contact created successfully");
      }
      setShowForm(false);
      load();
    } catch (err) {
      console.error("Save error:", err);
      toast.error("Failed to save contact");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    if (await confirmAction({ title: "Delete this contact?", description: "The contact is permanently deleted. This cannot be undone.", confirmText: "Delete Contact" })) {
      await _deleteDoc("Contact", id);
      toast.success("Contact deleted");
      load();
    }
  };

  const handleSaveSmartList = async (listData) => {
    try {
      if (listData?.id) {
        await _updateDoc("SmartList", listData.id, listData);
        setSmartLists(p => p.map(s => s.id === listData.id ? { ...s, ...listData } : s));
        toast.success(`Smart list '${listData.name}' updated`);
      } else {
        if (!targetAccountId) {
          toast.error("Choose a sub-account for this smart list first.");
          return;
        }
        const created = await _addDoc("SmartList", {
          ...listData,
          sub_account_id: targetAccountId,
          agency_id: targetSubAccount?.agency_id || null,
          created_at: new Date().toISOString()
        });
        setSmartLists(p => [...p, created]);
        setActiveSmartList(listData.name);
        toast.success(`Smart list '${listData.name}' created`);
      }
      setShowAddSmartListModal(false);
      setEditingSmartList(null);
    } catch (e) {
      toast.error("Failed to save smart list");
    }
  };

  return (
    <div className="flex flex-col bg-surface-1">
      {/* Top Header: Contacts Title and Actions */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-line">
        <div className="flex items-center gap-4">
          <h2 className="text-2xl font-semibold text-ink tracking-tight">Contacts</h2>
          <span className="bg-blue-500/10 text-blue-400 text-sm font-semibold px-3 py-1 rounded-full border border-blue-500/30">
            {contacts.length} Contacts
          </span>
        </div>
        <div className="flex items-center gap-3">
          <input type="file" accept=".csv" ref={fileInputRef} onChange={handleImportCsv} className="hidden" />
          {!accountId && (
            <NativeSelect
              size="sm"
              className="w-56"
              aria-label="Sub-account for new contacts"
              value={targetAccountId}
              onChange={(e) => setTargetAccountId(e.target.value)}
            >
              <option value="">Choose sub-account…</option>
              {subAccounts.map((sa) => <option key={sa.id} value={sa.id}>{sa.name || sa.id}</option>)}
            </NativeSelect>
          )}
          <Button variant="outline" size="sm" disabled={!targetAccountId} title={targetAccountId ? undefined : "Choose a sub-account first"} onClick={() => setShowImportWizard(true)} className="h-9 px-4 text-blue-400 border-primary hover:bg-blue-500/10 font-medium rounded-md shadow-sm">
            <Download aria-hidden="true" className="w-4 h-4 mr-2" /> Import
          </Button>
          <Button size="sm" disabled={!targetAccountId} title={targetAccountId ? undefined : "Choose a sub-account first"} onClick={openNew} className="h-9 px-4 bg-primary hover:bg-[#3b76f6] text-white font-medium rounded-md shadow-sm">
            <Plus aria-hidden="true" className="w-4 h-4 mr-1.5" /> Add Contact
          </Button>
          <Button aria-label="More actions" variant="ghost" size="icon" className="h-9 w-9 text-ink-3 rounded-md hover:bg-surface-3">
            <MoreHorizontal aria-hidden="true" className="w-5 h-5" />
          </Button>
        </div>
      </div>

      {/* Smart Lists Secondary Tabs */}
      <div className="flex items-center px-6 border-b border-line overflow-x-auto bg-surface-2/50">
        {["All", "Leads", "Customers", "Prospects", "Churned", ...smartLists.map(sl => sl.name)].map(tab => (
          <button
            key={tab}
            onClick={() => { setActiveSmartList(tab); setPage(1); }}
            className={cn(
              "flex items-center gap-2 px-4 py-3 text-[13px] font-semibold border-b-2 whitespace-nowrap -mb-px transition-colors",
              activeSmartList === tab
                ? "text-blue-400 border-primary bg-surface-1"
                : "text-ink-3 border-transparent hover:text-ink-2"
            )}
          >
            <LayoutGrid aria-hidden="true" className={cn("w-3.5 h-3.5", activeSmartList === tab ? "text-blue-400" : "text-ink-3")} />
            {tab}
          </button>
        ))}
        <button
          type="button"
          onClick={() => {
            setEditingSmartList(null);
            setShowAddSmartListModal(true);
          }}
          className="flex items-center gap-1.5 px-4 py-3 text-[13px] font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap border-b-2 border-transparent -mb-px"
        >
          <Plus aria-hidden="true" className="w-3.5 h-3.5" />
          Add smart list
        </button>
      </div>

      {/* Toolbar: Filters, Search */}
      <div className="flex items-center justify-between px-6 py-3 border-b border-line bg-surface-1">
        <div className="flex items-center gap-3">
          <Button variant="outline" size="sm" className="h-9 px-3 text-ink-2 border-line-2 font-medium rounded-md shadow-sm">
            <Filter aria-hidden="true" className="w-4 h-4 mr-2 text-ink-3" />
            Filters
          </Button>
          <Button variant="outline" size="sm" className="h-9 px-3 text-ink-2 border-line-2 font-medium rounded-md shadow-sm">
            <ArrowUpDown aria-hidden="true" className="w-4 h-4 mr-2 text-ink-3" />
            Sort
          </Button>
        </div>
        <div className="flex items-center gap-6">
          <div className="relative w-[300px]">
            <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-3" />
            <Input
              placeholder="Search Contacts"
              className="pl-9 h-9 bg-surface-1 border-line-2 focus-visible:ring-[#2563eb] text-sm rounded-md shadow-sm"
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(1); }}
            />
          </div>
          <button className="flex items-center gap-2 text-[14px] font-semibold text-ink-2 hover:text-ink">
            <Settings aria-hidden="true" className="w-4 h-4" />
            Manage fields
          </button>
        </div>
      </div>

      {/* Bulk Actions Bar if selected */}
      {selected.length > 0 && (
        <div className="flex items-center justify-between px-6 py-3 bg-blue-500/10 border-b border-blue-500/30">
          <div className="flex items-center gap-4">
            <span className="text-sm font-semibold text-blue-300">
              {selected.length} Selected
            </span>
            <div className="h-4 w-px bg-blue-500/25" />
            <button
              onClick={() => setShowBulkSmsModal(true)}
              className="text-sm font-semibold text-blue-400 hover:underline flex items-center gap-1"
            >
              <MessageSquare aria-hidden="true" className="w-4 h-4" /> Send SMS
            </button>
            <button onClick={handleBulkAddTag} className="text-sm font-medium text-blue-300 hover:underline">Add Tag</button>
            <button onClick={handleExportCsv} className="text-sm font-medium text-blue-300 hover:underline">Export</button>
            <button onClick={handleBulkDelete} className="text-sm font-medium text-red-400 hover:underline">Delete</button>
          </div>
          <button onClick={() => setSelected([])} className="text-sm font-medium text-blue-300 hover:underline">Clear selection</button>
        </div>
      )}

      {/* Table */}
      <div className="overflow-x-auto min-h-[500px]">
        {loading ? (
          <div className="flex justify-center py-20"><div className="w-8 h-8 border-4 border-primary/30 border-t-[#2563eb] rounded-full animate-spin" /></div>
        ) : (
          <table className="w-full text-[14px] text-left">
            <thead className="font-semibold text-ink-2 border-b border-line">
              <tr>
                <th className="w-12 px-6 py-3">
                  <input type="checkbox" checked={paginated.length > 0 && paginated.every(c => selected.includes(c.id))} onChange={toggleSelectAll} className="rounded border-line-2 text-blue-400 focus-visible:ring-[#2563eb]" />
                </th>
                {[
                  { label: "Contact name", key: "name" },
                  { label: "Phone", key: "phone" },
                  { label: "Email", key: "email" },
                  { label: "Business name", key: "company" },
                  { label: "Created (EDT)", key: "created_date" },
                  { label: "Last activity (EDT)", key: "last_activity" },
                  { label: "Tags", key: "tags" }
                ].map(col => (
                  <th key={col.key} onClick={() => handleSort(col.key)} className="px-4 py-3 cursor-pointer hover:bg-surface-2 select-none whitespace-nowrap">
                    {col.label}
                    <SortIcon field={col.key} />
                  </th>
                ))}
                <th className="px-4 py-3 w-10"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {paginated.map(c => {
                const isSelected = selected.includes(c.id);
                const initials = `${c.first_name?.[0] || ""}${c.last_name?.[0] || ""}`.toUpperCase();
                const avatarColor = getAvatarColor(c.first_name || "A");

                return (
                  <tr key={c.id} className={cn("hover:bg-surface-2 transition-colors bg-surface-1", isSelected && "bg-blue-500/5")}>
                    <td className="px-6 py-4">
                      <input type="checkbox" checked={isSelected} onChange={() => toggleSelect(c.id)} className="rounded border-line-2 text-blue-400 focus-visible:ring-[#2563eb]" />
                    </td>
                    <td className="px-4 py-4">
                      <div className="flex items-center gap-3">
                        <div className={cn("w-8 h-8 rounded-full flex items-center justify-center font-semibold text-[11px] tracking-wide shrink-0", avatarColor)}>
                          {initials}
                        </div>
                        <span className="font-medium text-ink-2 truncate max-w-[200px] md:max-w-[300px] lg:max-w-[400px]">{c.first_name} {c.last_name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-4">
                      {c.phone ? (
                        <div className="flex items-center gap-2 text-ink-2">
                          <Phone aria-hidden="true" className="w-4 h-4 text-ink-3" /> {c.phone}
                        </div>
                      ) : <span className="text-ink-3">—</span>}
                    </td>
                    <td className="px-4 py-4">
                      {c.email ? (
                        <div className="flex items-center gap-2 text-ink-2">
                          <Mail aria-hidden="true" className="w-4 h-4 text-ink-3" /> {c.email}
                        </div>
                      ) : <span className="text-ink-3">—</span>}
                    </td>
                    <td className="px-4 py-4 text-ink-2">{c.company || <span className="text-ink-3">—</span>}</td>
                    <td className="px-4 py-4 text-ink-2">
                      {c.created_date ? new Date(c.created_date).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : "—"}
                    </td>
                    <td className="px-4 py-4 text-ink-2">—</td>
                    <td className="px-4 py-4">
                      <div className="flex flex-wrap gap-1.5">
                        {c.tags?.map(t => (
                          <TagBadge
                            key={t}
                            tag={t}
                            showParent={true}
                            size="xs"
                          />
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-4 text-right">
                       <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button aria-label="More actions" variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-ink-2 hover:bg-surface-3">
                              <MoreHorizontal aria-hidden="true" className="w-5 h-5" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-36 shadow-lg rounded-xl border-line">
                            <DropdownMenuItem onClick={() => openEdit(c)} className="font-medium text-ink-2 cursor-pointer"><Edit aria-hidden="true" className="w-4 h-4 mr-2 text-ink-3" /> Edit</DropdownMenuItem>
                            <DropdownMenuItem onClick={() => handleDelete(c.id)} className="font-medium text-red-400 cursor-pointer"><Trash2 aria-hidden="true" className="w-4 h-4 mr-2" /> Delete</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination Footer */}
      <div className="flex items-center justify-between px-6 py-4 border-t border-line bg-surface-1">
        <span className="text-[13px] font-medium text-ink-3">
          {sorted.length > 0 ? `Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, sorted.length)} of ${sorted.length} contacts` : "0 contacts"}
        </span>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-medium text-ink-3">Rows per page:</span>
            <Select value={pageSize.toString()} onValueChange={v => { setPageSize(Number(v)); setPage(1); }}>
              <SelectTrigger className="h-8 w-[70px] text-[13px] bg-surface-1 border-line-2">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAGE_SIZE_OPTIONS.map(s => <SelectItem key={s} value={s.toString()}>{s}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} className="h-8 px-3 text-[13px] border-line-2">Prev</Button>
            <Button variant="outline" size="sm" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="h-8 px-3 text-[13px] border-line-2">Next</Button>
          </div>
        </div>
      </div>

      {/* Add / Edit Contact Form Dialog (Re-used from original) */}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-lg rounded-xl p-6 bg-surface-1 shadow-2xl border-line">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold text-ink">{editing ? "Edit Contact" : "Add New Contact"}</DialogTitle>
            {!editing && !accountId && targetAccountId && (
              <p className="text-[12.5px] text-ink-3">Adding to {subAccountName(targetAccountId) || "the selected sub-account"}.</p>
            )}
          </DialogHeader>
          <div className="grid grid-cols-2 gap-5 py-4">
             <div>
               <Label className="text-sm font-semibold text-ink-2">First Name <span className="text-red-400" aria-hidden="true">*</span></Label>
               <Input value={form.first_name} onChange={e => handleFormChange("first_name", e.target.value)} className={cn("mt-1.5 h-10 border-line-2", formErrors.first_name ? "border-red-500" : "")} />
             </div>
             <div>
               <Label className="text-sm font-semibold text-ink-2">Last Name</Label>
               <Input value={form.last_name} onChange={e => handleFormChange("last_name", e.target.value)} className="mt-1.5 h-10 border-line-2" />
             </div>
             <div className="col-span-2">
               <Label className="text-sm font-semibold text-ink-2">Email Address</Label>
               <Input inputMode="email" spellCheck={false} value={form.email} onChange={e => handleFormChange("email", e.target.value)} className={cn("mt-1.5 h-10 border-line-2", formErrors.email ? "border-red-500" : "")} />
             </div>
             <div className="col-span-2 sm:col-span-1">
               <Label className="text-sm font-semibold text-ink-2">Phone Number</Label>
               <PhoneInput
                 value={form.phone}
                 onChange={e => handleFormChange("phone", e.target.value)}
                 className="mt-1.5"
                 error={Boolean(formErrors.phone)}
               />
             </div>
             <div className="col-span-2 sm:col-span-1">
               <Label className="text-sm font-semibold text-ink-2">Business Name</Label>
               <Input value={form.company} onChange={e => handleFormChange("company", e.target.value)} className="mt-1.5 h-10 border-line-2" />
             </div>
             <div className="col-span-2">
               <Label className="text-sm font-semibold text-ink-2">Tags</Label>
               <div className="flex flex-wrap gap-2 my-2">
                 {(form.tags || []).map(t => (
                   <span key={t} className="flex items-center gap-1 text-[13px] font-medium bg-surface-3 text-ink-2 px-2.5 py-1 rounded-md border border-line">
                     {t} <button aria-label="Remove tag" type="button" onClick={() => removeTag(t)}><X aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 hover:text-ink" /></button>
                   </span>
                 ))}
               </div>
               <Input value={tagInput} onChange={e => setTagInput(e.target.value)} onKeyDown={handleAddTagKey} placeholder="Type tag and press Enter" className="mt-1.5 h-10 border-line-2" />
             </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowForm(false)} className="rounded-md font-semibold">Cancel</Button>
            <Button onClick={handleSave} disabled={saving} className="bg-primary hover:bg-[#3b76f6] text-white rounded-md font-semibold px-6">{saving ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Full GoHighLevel 4-Step Import Wizard */}
      {showImportWizard && (
        <ImportWizard
          accountId={targetAccountId || undefined}
          onClose={() => setShowImportWizard(false)}
          onViewBulkActions={() => {
            setShowImportWizard(false);
            window.location.search = "?tab=bulk-actions";
          }}
          onComplete={(result) => {
            setShowImportWizard(false);
            load();
            if (result?.smartListName) {
              setActiveSmartList(result.smartListName);
            }
          }}
        />
      )}

      {/* Bulk SMS Broadcast Modal */}
      <BulkSmsModal
        open={showBulkSmsModal}
        onClose={() => setShowBulkSmsModal(false)}
        selectedContacts={contacts.filter((c) => selected.includes(c.id))}
        accountId={accountId || targetAccountId}
        onViewActions={() => {
          setShowBulkSmsModal(false);
          window.location.search = "?tab=bulk-actions";
        }}
        onComplete={() => {
          setSelected([]);
          load();
        }}
      />

      {/* Add / Edit Smart List Modal */}
      {showAddSmartListModal && (
        <AddSmartListPanel
          initialData={editingSmartList}
          contacts={contacts}
          onSave={handleSaveSmartList}
          onClose={() => {
            setShowAddSmartListModal(false);
            setEditingSmartList(null);
          }}
          onDelete={editingSmartList ? async () => {
            if (!(await confirmAction({ title: `Delete smart list "${editingSmartList.name}"?`, description: "Only the saved list is removed. The contacts in it are not deleted.", confirmText: "Delete List" }))) return;
            await _deleteDoc("SmartList", editingSmartList.id);
            setSmartLists(p => p.filter(s => s.id !== editingSmartList.id));
            if (activeSmartList === editingSmartList.name) setActiveSmartList("All");
            setShowAddSmartListModal(false);
            setEditingSmartList(null);
            toast.success("Smart list deleted");
          } : undefined}
        />
      )}
    </div>
  );
}
