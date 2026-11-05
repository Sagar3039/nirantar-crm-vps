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
import { _getDocs, _listDocs, _addDoc, _updateDoc, _deleteDoc, _getDoc } from "@/lib/firestoreCrud";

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
    "bg-emerald-200 text-emerald-800",
    "bg-yellow-200 text-yellow-800",
    "bg-fuchsia-200 text-fuchsia-800",
    "bg-blue-200 text-blue-800",
    "bg-orange-200 text-orange-800",
    "bg-purple-200 text-purple-800",
    "bg-rose-200 text-rose-800",
    "bg-cyan-200 text-cyan-800"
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
    if (sortField !== field) return <ArrowUpDown className="w-3 h-3 text-slate-300 ml-1 inline-block" />;
    return sortDirection === "asc" ? <ArrowUp className="w-3 h-3 text-slate-500 ml-1 inline-block" /> : <ArrowDown className="w-3 h-3 text-slate-500 ml-1 inline-block" />;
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
    if (confirm(`Are you sure you want to delete ${count} contacts?`)) {
      toast.loading("Deleting contacts...", { id: "bulk-del" });
      try {
        await Promise.all(selected.map(id => _deleteDoc("Contact", id)));
        setContacts(prev => prev.filter(c => !selected.includes(c.id)));
        setSelected([]);

        try {
          const userName = auth.currentUser?.displayName || "Tuhin Das";
          const subId = contacts[0]?.sub_account_id || localStorage.getItem("currentAccountId") || "";
          await addDoc(collection(db, "BulkAction"), {
            sub_account_id: subId,
            action_name: `Bulk delete (${count} contacts)`,
            operation: "Delete",
            type: "delete",
            channel: "delete",
            status: "completed",
            created_by: userName,
            created_at: new Date().toISOString(),
            completed_at: new Date().toISOString(),
            stats: { total: count, eligible: count, sent: count, delivered: count, failed: 0, skipped: 0 }
          });
        } catch (e) {
          console.warn("Could not record bulk delete action:", e);
        }

        toast.success("Contacts deleted successfully", { id: "bulk-del" });
      } catch (err) {
        toast.error("Failed to delete contacts", { id: "bulk-del" });
      }
    }
  };

  const handleBulkAddTag = async () => {
    if (!selected.length) return;
    const tag = prompt("Enter tag to add (comma-separated for multiples):");
    if (!tag || !tag.trim()) return;

    const count = selected.length;
    toast.loading("Adding tags...", { id: "bulk-tag" });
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

      try {
        const userName = auth.currentUser?.displayName || "Tuhin Das";
        const subId = contacts[0]?.sub_account_id || localStorage.getItem("currentAccountId") || "";
        await addDoc(collection(db, "BulkAction"), {
          sub_account_id: subId,
          action_name: `Add tag: ${tag}`,
          operation: "Add tag",
          type: "tag_add",
          channel: "tag",
          status: "completed",
          created_by: userName,
          created_at: new Date().toISOString(),
          completed_at: new Date().toISOString(),
          stats: { total: count, eligible: count, sent: count, delivered: count, failed: 0, skipped: 0 }
        });
      } catch (e) {
        console.warn("Could not record bulk tag action:", e);
      }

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
      const parsed = parseContactsCsv(text, null, file.name);
      if (parsed.length === 0) return toast.error("No valid contacts found in CSV");
      toast.loading(`Importing ${parsed.length} contacts...`, { id: "import" });
      const { imported } = await batchImportContacts(
        parsed,
        (d, t) => {
          toast.loading(`Importing ${d} of ${t} contacts...`, { id: "import" });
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
        const currentUser = auth.currentUser;
        await _addDoc("Contact", {
          ...payload,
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
    if (confirm("Are you sure you want to delete this contact?")) {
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
        const created = await _addDoc("SmartList", {
          ...listData,
          sub_account_id: accountId || null,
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
    <div className="flex flex-col bg-white">
      {/* Top Header: Contacts Title and Actions */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
        <div className="flex items-center gap-4">
          <h2 className="text-2xl font-bold text-slate-800 tracking-tight">Contacts</h2>
          <span className="bg-blue-50 text-[#188bf6] text-sm font-semibold px-3 py-1 rounded-full border border-blue-100">
            {contacts.length} Contacts
          </span>
        </div>
        <div className="flex items-center gap-3">
          <input type="file" accept=".csv" ref={fileInputRef} onChange={handleImportCsv} className="hidden" />
          <Button variant="outline" size="sm" onClick={() => setShowImportWizard(true)} className="h-9 px-4 text-[#188bf6] border-[#188bf6] hover:bg-blue-50 font-medium rounded-md shadow-sm">
            <Download className="w-4 h-4 mr-2" /> Import
          </Button>
          <Button size="sm" onClick={openNew} className="h-9 px-4 bg-[#188bf6] hover:bg-blue-600 text-white font-medium rounded-md shadow-sm">
            <Plus className="w-4 h-4 mr-1.5" /> Add Contact
          </Button>
          <Button variant="ghost" size="icon" className="h-9 w-9 text-slate-500 rounded-md hover:bg-slate-100">
            <MoreHorizontal className="w-5 h-5" />
          </Button>
        </div>
      </div>

      {/* Smart Lists Secondary Tabs */}
      <div className="flex items-center px-6 border-b border-slate-200 overflow-x-auto bg-slate-50/50">
        {["All", "Leads", "Customers", "Prospects", "Churned", ...smartLists.map(sl => sl.name)].map(tab => (
          <button
            key={tab}
            onClick={() => { setActiveSmartList(tab); setPage(1); }}
            className={cn(
              "flex items-center gap-2 px-4 py-3 text-[13px] font-semibold border-b-2 whitespace-nowrap -mb-px transition-colors",
              activeSmartList === tab
                ? "text-[#188bf6] border-[#188bf6] bg-white"
                : "text-slate-500 border-transparent hover:text-slate-700"
            )}
          >
            <LayoutGrid className={cn("w-3.5 h-3.5", activeSmartList === tab ? "text-[#188bf6]" : "text-slate-400")} />
            {tab}
          </button>
        ))}
        <button
          type="button"
          onClick={() => {
            setEditingSmartList(null);
            setShowAddSmartListModal(true);
          }}
          className="flex items-center gap-1.5 px-4 py-3 text-[13px] font-medium text-[#188bf6] hover:text-blue-700 whitespace-nowrap border-b-2 border-transparent -mb-px"
        >
          <Plus className="w-3.5 h-3.5" />
          Add smart list
        </button>
      </div>

      {/* Toolbar: Filters, Search */}
      <div className="flex items-center justify-between px-6 py-3 border-b border-slate-200 bg-white">
        <div className="flex items-center gap-3">
          <Button variant="outline" size="sm" className="h-9 px-3 text-slate-700 border-slate-300 font-medium rounded-md shadow-sm">
            <Filter className="w-4 h-4 mr-2 text-slate-500" />
            Filters
          </Button>
          <Button variant="outline" size="sm" className="h-9 px-3 text-slate-700 border-slate-300 font-medium rounded-md shadow-sm">
            <ArrowUpDown className="w-4 h-4 mr-2 text-slate-500" />
            Sort
          </Button>
        </div>
        <div className="flex items-center gap-6">
          <div className="relative w-[300px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <Input
              placeholder="Search Contacts"
              className="pl-9 h-9 bg-white border-slate-300 focus-visible:ring-[#188bf6] text-sm rounded-md shadow-sm"
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(1); }}
            />
          </div>
          <button className="flex items-center gap-2 text-[14px] font-semibold text-slate-600 hover:text-slate-900">
            <Settings className="w-4 h-4" />
            Manage fields
          </button>
        </div>
      </div>

      {/* Bulk Actions Bar if selected */}
      {selected.length > 0 && (
        <div className="flex items-center justify-between px-6 py-3 bg-blue-50 border-b border-blue-100">
          <div className="flex items-center gap-4">
            <span className="text-sm font-semibold text-blue-800">
              {selected.length} Selected
            </span>
            <div className="h-4 w-px bg-blue-200" />
            <button
              onClick={() => setShowBulkSmsModal(true)}
              className="text-sm font-semibold text-[#188bf6] hover:underline flex items-center gap-1"
            >
              <MessageSquare className="w-4 h-4" /> Send SMS
            </button>
            <button onClick={handleBulkAddTag} className="text-sm font-medium text-blue-700 hover:underline">Add Tag</button>
            <button onClick={handleExportCsv} className="text-sm font-medium text-blue-700 hover:underline">Export</button>
            <button onClick={handleBulkDelete} className="text-sm font-medium text-red-600 hover:underline">Delete</button>
          </div>
          <button onClick={() => setSelected([])} className="text-sm font-medium text-blue-700 hover:underline">Clear selection</button>
        </div>
      )}

      {/* Table */}
      <div className="overflow-x-auto min-h-[500px]">
        {loading ? (
          <div className="flex justify-center py-20"><div className="w-8 h-8 border-4 border-[#188bf6]/30 border-t-[#188bf6] rounded-full animate-spin" /></div>
        ) : (
          <table className="w-full text-[14px] text-left">
            <thead className="font-semibold text-slate-700 border-b border-slate-200">
              <tr>
                <th className="w-12 px-6 py-3">
                  <input type="checkbox" checked={paginated.length > 0 && paginated.every(c => selected.includes(c.id))} onChange={toggleSelectAll} className="rounded border-slate-300 text-[#188bf6] focus:ring-[#188bf6]" />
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
                  <th key={col.key} onClick={() => handleSort(col.key)} className="px-4 py-3 cursor-pointer hover:bg-slate-50 select-none whitespace-nowrap">
                    {col.label}
                    <SortIcon field={col.key} />
                  </th>
                ))}
                <th className="px-4 py-3 w-10"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginated.map(c => {
                const isSelected = selected.includes(c.id);
                const initials = `${c.first_name?.[0] || ""}${c.last_name?.[0] || ""}`.toUpperCase();
                const avatarColor = getAvatarColor(c.first_name || "A");

                return (
                  <tr key={c.id} className={cn("hover:bg-slate-50 transition-colors bg-white", isSelected && "bg-blue-50/40")}>
                    <td className="px-6 py-4">
                      <input type="checkbox" checked={isSelected} onChange={() => toggleSelect(c.id)} className="rounded border-slate-300 text-[#188bf6] focus:ring-[#188bf6]" />
                    </td>
                    <td className="px-4 py-4">
                      <div className="flex items-center gap-3">
                        <div className={cn("w-8 h-8 rounded-full flex items-center justify-center font-bold text-[11px] tracking-wide shrink-0", avatarColor)}>
                          {initials}
                        </div>
                        <span className="font-medium text-slate-700 truncate max-w-[200px] md:max-w-[300px] lg:max-w-[400px]">{c.first_name} {c.last_name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-4">
                      {c.phone ? (
                        <div className="flex items-center gap-2 text-slate-600">
                          <Phone className="w-4 h-4 text-slate-400" /> {c.phone}
                        </div>
                      ) : <span className="text-slate-300">—</span>}
                    </td>
                    <td className="px-4 py-4">
                      {c.email ? (
                        <div className="flex items-center gap-2 text-slate-600">
                          <Mail className="w-4 h-4 text-slate-400" /> {c.email}
                        </div>
                      ) : <span className="text-slate-300">—</span>}
                    </td>
                    <td className="px-4 py-4 text-slate-600">{c.company || <span className="text-slate-300">—</span>}</td>
                    <td className="px-4 py-4 text-slate-600">
                      {c.created_date ? new Date(c.created_date).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : "—"}
                    </td>
                    <td className="px-4 py-4 text-slate-600">—</td>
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
                            <Button variant="ghost" size="icon" className="h-8 w-8 text-slate-400 hover:text-slate-600 hover:bg-slate-100">
                              <MoreHorizontal className="w-5 h-5" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-36 shadow-lg rounded-xl border-slate-100">
                            <DropdownMenuItem onClick={() => openEdit(c)} className="font-medium text-slate-700 cursor-pointer"><Edit className="w-4 h-4 mr-2 text-slate-400" /> Edit</DropdownMenuItem>
                            <DropdownMenuItem onClick={() => handleDelete(c.id)} className="font-medium text-red-600 cursor-pointer"><Trash2 className="w-4 h-4 mr-2" /> Delete</DropdownMenuItem>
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
      <div className="flex items-center justify-between px-6 py-4 border-t border-slate-200 bg-white">
        <span className="text-[13px] font-medium text-slate-500">
          {sorted.length > 0 ? `Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, sorted.length)} of ${sorted.length} contacts` : "0 contacts"}
        </span>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-medium text-slate-500">Rows per page:</span>
            <Select value={pageSize.toString()} onValueChange={v => { setPageSize(Number(v)); setPage(1); }}>
              <SelectTrigger className="h-8 w-[70px] text-[13px] bg-white border-slate-300">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAGE_SIZE_OPTIONS.map(s => <SelectItem key={s} value={s.toString()}>{s}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} className="h-8 px-3 text-[13px] border-slate-300">Prev</Button>
            <Button variant="outline" size="sm" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="h-8 px-3 text-[13px] border-slate-300">Next</Button>
          </div>
        </div>
      </div>

      {/* Add / Edit Contact Form Dialog (Re-used from original) */}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-lg rounded-xl p-6 bg-white shadow-2xl border-slate-100">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold text-slate-800">{editing ? "Edit Contact" : "Add New Contact"}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-5 py-4">
             <div>
               <Label className="text-sm font-semibold text-slate-700">First Name <span className="text-red-500">*</span></Label>
               <Input value={form.first_name} onChange={e => handleFormChange("first_name", e.target.value)} className={cn("mt-1.5 h-10 border-slate-300", formErrors.first_name ? "border-red-500" : "")} />
             </div>
             <div>
               <Label className="text-sm font-semibold text-slate-700">Last Name</Label>
               <Input value={form.last_name} onChange={e => handleFormChange("last_name", e.target.value)} className="mt-1.5 h-10 border-slate-300" />
             </div>
             <div className="col-span-2">
               <Label className="text-sm font-semibold text-slate-700">Email Address</Label>
               <Input value={form.email} onChange={e => handleFormChange("email", e.target.value)} className={cn("mt-1.5 h-10 border-slate-300", formErrors.email ? "border-red-500" : "")} />
             </div>
             <div className="col-span-2 sm:col-span-1">
               <Label className="text-sm font-semibold text-slate-700">Phone Number</Label>
               <PhoneInput
                 value={form.phone}
                 onChange={e => handleFormChange("phone", e.target.value)}
                 className="mt-1.5"
                 error={Boolean(formErrors.phone)}
               />
             </div>
             <div className="col-span-2 sm:col-span-1">
               <Label className="text-sm font-semibold text-slate-700">Business Name</Label>
               <Input value={form.company} onChange={e => handleFormChange("company", e.target.value)} className="mt-1.5 h-10 border-slate-300" />
             </div>
             <div className="col-span-2">
               <Label className="text-sm font-semibold text-slate-700">Tags</Label>
               <div className="flex flex-wrap gap-2 my-2">
                 {(form.tags || []).map(t => (
                   <span key={t} className="flex items-center gap-1 text-[13px] font-medium bg-slate-100 text-slate-700 px-2.5 py-1 rounded-md border border-slate-200">
                     {t} <button type="button" onClick={() => removeTag(t)}><X className="w-3.5 h-3.5 text-slate-400 hover:text-slate-800" /></button>
                   </span>
                 ))}
               </div>
               <Input value={tagInput} onChange={e => setTagInput(e.target.value)} onKeyDown={handleAddTagKey} placeholder="Type tag and press Enter" className="mt-1.5 h-10 border-slate-300" />
             </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowForm(false)} className="rounded-md font-semibold">Cancel</Button>
            <Button onClick={handleSave} disabled={saving} className="bg-[#188bf6] hover:bg-blue-600 text-white rounded-md font-semibold px-6">{saving ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Full GoHighLevel 4-Step Import Wizard */}
      {showImportWizard && (
        <ImportWizard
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
        accountId={accountId}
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
            if (!confirm(`Delete smart list '${editingSmartList.name}'?`)) return;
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
