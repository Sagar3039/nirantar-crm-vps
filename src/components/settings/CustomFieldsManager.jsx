import { useEffect, useState, useMemo } from "react";
import { useParams } from "react-router-dom";
import { cn } from "@/lib/utils";
import { PageHeader, PageTabs, Segmented } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { _listDocs, _addDoc, _updateDoc, _deleteDoc } from "@/lib/firestoreCrud";
import {
  Plus, Search, Copy, Trash2, ChevronDown,
  X, Check, Edit2, Folder as FolderIcon, MoreVertical, Lock, Columns,
  Filter, FolderPlus, ArrowUpDown, ArrowUp, ArrowDown, Download
} from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { confirmAction, promptText } from "@/components/app/confirm";
import { toCsv } from "@/lib/csv";
import { downloadCsvFile } from "@/utils/csvHelper";
import { browserTimeZone, timeZoneAbbr } from "@/lib/localeDefaults";

// Dates below are formatted in the viewer's own time zone; name it in the column headers.
const CREATED_LABEL = `Created (${timeZoneAbbr(browserTimeZone())})`;

const OBJECT_TYPES = ["All", "Contact", "Opportunity", "Business"];
const FIELD_TYPE_LABELS = {
  text: "Single line",
  number: "Number",
  date: "Date",
  checkbox: "Checkbox",
  dropdown: "Dropdown (single)",
  textarea: "Paragraph",
  phone: "Phone",
  monetary: "Monetary",
  multiselect: "Dropdown (multiple)",
  radio: "Radio select",
  file: "File upload",
  signature: "Signature",
  richtext: "Rich text",
  url: "URL",
  email: "Email"
};
const FIELD_TYPES = Object.keys(FIELD_TYPE_LABELS);

const SYSTEM_FIELDS = new Set([
  "First Name", "Last Name", "Email", "Phone", "Business Name",
  "Country", "Postal Code", "Date Of Birth"
]);

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

function toKey(name, objectType = "Contact") {
  const slug = name.toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
  return `{{${objectType.toLowerCase()}.${slug}}}`;
}

const DEFAULT_FIELDS = [
  // Contact (23)
  { field_name: "First Name", field_type: "text", folder: "Contact", object_type: "Contact" },
  { field_name: "Last Name", field_type: "text", folder: "Contact", object_type: "Contact" },
  { field_name: "Email", field_type: "text", folder: "Contact", object_type: "Contact" },
  { field_name: "Phone", field_type: "text", folder: "Contact", object_type: "Contact" },
  { field_name: "Date Of Birth", field_type: "date", folder: "Contact", object_type: "Contact" },
  { field_name: "Contact Source", field_type: "dropdown", folder: "Contact", object_type: "Contact" },
  { field_name: "Contact Type", field_type: "dropdown", folder: "Contact", object_type: "Contact" },
  { field_name: "Company LinkedIn URL", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "Company Size", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "Experience", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "Socials", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "Other URL", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "Industry", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "Designation", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "LinkedIn URL", field_type: "text", folder: "General Info", object_type: "Contact" },
  { field_name: "Tags", field_type: "text", folder: "General Info", object_type: "Contact" },
  { field_name: "Notes", field_type: "textarea", folder: "General Info", object_type: "Contact" },
  { field_name: "Address", field_type: "text", folder: "General Info", object_type: "Contact" },
  { field_name: "City", field_type: "text", folder: "General Info", object_type: "Contact" },
  { field_name: "State", field_type: "text", folder: "General Info", object_type: "Contact" },
  { field_name: "Country", field_type: "dropdown", folder: "Company Info", object_type: "Contact" },
  { field_name: "Postal Code", field_type: "text", folder: "Company Info", object_type: "Contact" },
  { field_name: "Website", field_type: "text", folder: "Company Info", object_type: "Contact" },
  // Opportunity (10)
  { field_name: "Deal Value", field_type: "number", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Probability", field_type: "number", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Close Date", field_type: "date", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Stage", field_type: "dropdown", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Source", field_type: "dropdown", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Lost Reason", field_type: "text", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Campaign", field_type: "text", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Assigned To", field_type: "text", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Created By", field_type: "text", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Opportunity Notes", field_type: "textarea", folder: "Opportunity Details", object_type: "Opportunity" },
  // Business (10)
  { field_name: "Business Name", field_type: "text", folder: "Company Info", object_type: "Business" },
  { field_name: "Business Industry", field_type: "dropdown", folder: "Company Info", object_type: "Business" },
  { field_name: "Employee Count", field_type: "number", folder: "Company Info", object_type: "Business" },
  { field_name: "Annual Revenue", field_type: "number", folder: "Company Info", object_type: "Business" },
  { field_name: "Business Website", field_type: "text", folder: "Company Info", object_type: "Business" },
  { field_name: "Business Country", field_type: "dropdown", folder: "Company Info", object_type: "Business" },
  { field_name: "Business Postal Code", field_type: "text", folder: "Company Info", object_type: "Business" },
  { field_name: "Time Zone", field_type: "dropdown", folder: "Company Info", object_type: "Business" },
  { field_name: "Currency", field_type: "dropdown", folder: "Company Info", object_type: "Business" },
  { field_name: "Business Description", field_type: "textarea", folder: "Company Info", object_type: "Business" },
];

const DEFAULT_FOLDERS = [
  { name: "Contact", object_type: "Contact" },
  { name: "Opportunity Details", object_type: "Opportunity" },
  { name: "General Info", object_type: "Contact" },
  { name: "Additional Info", object_type: "Contact" },
  { name: "Company Info", object_type: "Contact" },
];

function formatDate(str) {
  if (!str) return "";
  const d = new Date(str);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" }) +
    " " + d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
}

export default function CustomFieldsManager({ accountId: propAccountId, initialObjectType = "All" } = {}) {
  const params = useParams();
  const accountId = propAccountId || params.accountId;

  const [fields, setFields] = useState([]);
  const [folders, setFolders] = useState([]);
  const [loading, setLoading] = useState(true);

  const [objectTab, setObjectTab] = useState(initialObjectType);
  const [viewMode, setViewMode] = useState("fields");

  const [search, setSearch] = useState("");
  const [filterFieldType, setFilterFieldType] = useState("all");
  const [filterCreated, setFilterCreated] = useState("all");
  const [filterFolder, setFilterFolder] = useState("all");

  const [sortField, setSortField] = useState("created_date");
  const [sortDir, setSortDir] = useState("desc");

  const [selected, setSelected] = useState([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [columns, setColumns] = useState({ fieldType: true, folder: true, key: true, created: true });
  const [showColumnsMenu, setShowColumnsMenu] = useState(false);

  const [showFieldModal, setShowFieldModal] = useState(false);
  const [editingField, setEditingField] = useState(null);
  const [form, setForm] = useState({ field_name: "", object_type: "Contact", folder: "", field_type: "text", options: [] });
  const [newOption, setNewOption] = useState("");

  const [showFolderModal, setShowFolderModal] = useState(false);
  const [folderForm, setFolderForm] = useState({ name: "", object_type: "Contact" });
  const [editingFolderId, setEditingFolderId] = useState(null);

  const [copied, setCopied] = useState(null);

  // Load + seed
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const allFields = await _listDocs("CustomField", );
        const relevantFields = (allFields || []).filter(f => !f.sub_account_id || f.sub_account_id === accountId);

        const allFolders = await _listDocs("Folder", );
        const relevantFolders = (allFolders || []).filter(f => !f.sub_account_id || f.sub_account_id === accountId);

        // First visit: create the default fields and folders. Only sub-account admins may write them (security
        // rules), so for staff the seed is refused - they then see the list as it is, without an error.
        const seed = async (rows, write) => {
          try {
            return await Promise.all(rows.map(write));
          } catch (err) {
            if (err?.code !== "permission-denied") throw err;
            return [];
          }
        };

        if (relevantFields.length === 0 && !cancelled) {
          const created = await seed(DEFAULT_FIELDS, (f) =>
            _addDoc("CustomField", {
              ...f,
              unique_key: toKey(f.field_name, f.object_type),
              sub_account_id: accountId,
              created_date: new Date().toISOString()
            })
          );
          if (!cancelled) setFields(created);
        } else if (!cancelled) {
          setFields(relevantFields);
        }

        if (relevantFolders.length === 0 && !cancelled) {
          const createdFolders = await seed(DEFAULT_FOLDERS, (f) => _addDoc("Folder", { ...f, sub_account_id: accountId }));
          if (!cancelled) setFolders(createdFolders);
        } else if (!cancelled) {
          setFolders(relevantFolders);
        }
      } catch (err) {
        console.error("Failed to load custom fields:", err);
        toast.error("Failed to load custom fields");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [accountId]);

  // Counts per object type
  const counts = useMemo(() => {
    const c = { All: fields.length, Contact: 0, Opportunity: 0, Business: 0 };
    fields.forEach(f => {
      const t = f.object_type || "Contact";
      if (c[t] !== undefined) c[t]++;
    });
    return c;
  }, [fields]);

  const folderCounts = useMemo(() => {
    const c = { All: folders.length, Contact: 0, Opportunity: 0, Business: 0 };
    folders.forEach(f => {
      const t = f.object_type || "Contact";
      if (c[t] !== undefined) c[t]++;
    });
    return c;
  }, [folders]);

  // Fields filtered
  const filteredFields = useMemo(() => {
    return fields.filter(f => {
      if (objectTab !== "All" && (f.object_type || "Contact") !== objectTab) return false;
      if (filterFieldType !== "all" && (f.field_type || "text") !== filterFieldType) return false;
      if (filterFolder !== "all" && (f.folder || "") !== filterFolder) return false;
      if (filterCreated !== "all") {
        const d = new Date(f.created_date || f.created_at);
        const now = new Date();
        const diffDays = (now - d) / 86400000;
        if (filterCreated === "today" && diffDays > 1) return false;
        if (filterCreated === "7d" && diffDays > 7) return false;
        if (filterCreated === "30d" && diffDays > 30) return false;
      }
      if (search.trim()) {
        const q = search.toLowerCase();
        const hay = `${f.field_name || ""} ${f.folder || ""} ${f.unique_key || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [fields, objectTab, filterFieldType, filterFolder, filterCreated, search]);

  const sortedFields = useMemo(() => {
    return [...filteredFields].sort((a, b) => {
      let va = a[sortField] ?? "";
      let vb = b[sortField] ?? "";
      if (sortField === "field_name") { va = (va || "").toLowerCase(); vb = (vb || "").toLowerCase(); }
      else if (sortField === "created_date") { va = new Date(a.created_date || a.created_at || 0).getTime(); vb = new Date(b.created_date || b.created_at || 0).getTime(); }
      else if (typeof va === "string") va = va.toLowerCase();
      if (va < vb) return sortDir === "asc" ? -1 : 1;
      if (va > vb) return sortDir === "asc" ? 1 : -1;
      return 0;
    });
  }, [filteredFields, sortField, sortDir]);

  const totalPages = Math.max(1, Math.ceil(sortedFields.length / pageSize));
  const paginatedFields = sortedFields.slice((page - 1) * pageSize, page * pageSize);

  // Folders filtered
  const filteredFolders = useMemo(() => {
    return folders.filter(f => {
      if (objectTab !== "All" && (f.object_type || "Contact") !== objectTab) return false;
      if (search.trim()) {
        if (!f.name?.toLowerCase().includes(search.toLowerCase())) return false;
      }
      return true;
    });
  }, [folders, objectTab, search]);

  const folderTotalPages = Math.max(1, Math.ceil(filteredFolders.length / pageSize));
  const paginatedFolders = filteredFolders.slice((page - 1) * pageSize, page * pageSize);

  // Reset page on filter change
  useEffect(() => { setPage(1); setSelected([]); }, [objectTab, viewMode, search, filterFieldType, filterFolder, filterCreated, pageSize]);

  const toggleAll = () => {
    if (selected.length === paginatedFields.length) setSelected([]);
    else setSelected(paginatedFields.map(f => f.id));
  };
  const toggleOne = (id) => setSelected(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id]);

  const copyKey = (key, id) => {
    navigator.clipboard.writeText(key);
    setCopied(id);
    setTimeout(() => setCopied(null), 1500);
  };

  const handleSort = (col) => {
    if (sortField === col) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortField(col); setSortDir("asc"); }
  };

  // Field CRUD
  const openCreateField = () => {
    setEditingField(null);
    setForm({ field_name: "", object_type: objectTab === "All" ? "Contact" : objectTab, folder: "", field_type: "text", options: [] });
    setShowFieldModal(true);
  };
  const openEditField = (f) => {
    setEditingField(f);
    setForm({ field_name: f.field_name, object_type: f.object_type || "Contact", folder: f.folder || "", field_type: f.field_type || "text", options: f.options || [] });
    setShowFieldModal(true);
  };
  const saveField = async () => {
    if (!form.field_name.trim()) { toast.error("Field name is required"); return; }
    try {
      if (editingField) {
        const updated = await _updateDoc("CustomField", editingField.id, {
          ...form,
          unique_key: toKey(form.field_name, form.object_type)
        });
        setFields(p => p.map(f => f.id === editingField.id ? updated : f));
        toast.success("Field updated");
      } else {
        const created = await _addDoc("CustomField", {
          ...form,
          unique_key: toKey(form.field_name, form.object_type),
          sub_account_id: accountId,
          created_date: new Date().toISOString()
        });
        setFields(p => [created, ...p]);
        toast.success("Field created");
      }
      setShowFieldModal(false);
      setEditingField(null);
      setForm({ field_name: "", object_type: "Contact", folder: "", field_type: "text", options: [] });
    } catch (err) {
      console.error(err);
      toast.error("Failed to save field");
    }
  };
  const deleteField = async (f) => {
    if (SYSTEM_FIELDS.has(f.field_name)) { toast.error("System fields cannot be deleted"); return; }
    if (!(await confirmAction({ title: `Delete field "${f.field_name}"?`, description: "The field is removed from forms and records. Data stored in it is no longer shown.", confirmText: "Delete Field" }))) return;
    try {
      await _deleteDoc("CustomField", f.id);
      setFields(p => p.filter(x => x.id !== f.id));
      toast.success("Field deleted");
    } catch (err) {
      toast.error("Failed to delete field");
    }
  };
  const moveField = async (f) => {
    const folderName = await promptText({ title: `Move "${f.name || f.label || "field"}"`, label: "Folder", description: "Leave empty to move it out of any folder.", defaultValue: f.folder || "", required: false, confirmText: "Move Field" });
    if (folderName === null) return;
    try {
      const updated = await _updateDoc("CustomField", f.id, { folder: folderName.trim() });
      setFields(p => p.map(x => x.id === f.id ? updated : x));
      toast.success("Field moved");
    } catch (err) {
      toast.error("Failed to move field");
    }
  };

  // "More options": export the fields (the selected ones, else everything the filters show) and delete the selected
  // ones. System fields are never deleted.
  const selectedFields = fields.filter(f => selected.includes(f.id));
  const deletableSelected = selectedFields.filter(f => !SYSTEM_FIELDS.has(f.field_name));
  const exportFields = () => {
    const list = selectedFields.length > 0 ? selectedFields : sortedFields;
    if (list.length === 0) { toast.error("No fields to export."); return; }
    const rows = [
      ["Field name", "Object", "Field type", "Folder", "Key", "Options", CREATED_LABEL],
      ...list.map(f => [
        f.field_name || "",
        f.object_type || "Contact",
        FIELD_TYPE_LABELS[f.field_type || "text"] || f.field_type || "",
        f.folder || "",
        f.unique_key || "",
        (Array.isArray(f.options) ? f.options : []).join("; "),
        formatDate(f.created_date || f.created_at),
      ]),
    ];
    downloadCsvFile(toCsv(rows), "custom-fields.csv");
    toast.success(`Exported ${list.length} field${list.length === 1 ? "" : "s"}.`);
  };
  const deleteSelectedFields = async () => {
    const targets = deletableSelected;
    if (targets.length === 0) return;
    const skipped = selectedFields.length - targets.length;
    const ok = await confirmAction({
      title: `Delete ${targets.length} field${targets.length === 1 ? "" : "s"}?`,
      description: `The fields are removed from forms and records. Data stored in them is no longer shown.${skipped ? ` ${skipped} system field${skipped === 1 ? " is" : "s are"} kept.` : ""}`,
      confirmText: targets.length === 1 ? "Delete Field" : "Delete Fields",
    });
    if (!ok) return;
    setBulkDeleting(true);
    const results = await Promise.allSettled(targets.map(f => _deleteDoc("CustomField", f.id)));
    const deletedIds = targets.filter((_, i) => results[i].status === "fulfilled").map(f => f.id);
    setFields(p => p.filter(x => !deletedIds.includes(x.id)));
    setSelected(p => p.filter(id => !deletedIds.includes(id)));
    setBulkDeleting(false);
    const failed = targets.length - deletedIds.length;
    if (failed === 0) toast.success(`Deleted ${deletedIds.length} field${deletedIds.length === 1 ? "" : "s"}.`);
    else toast.error(`${failed} field${failed === 1 ? "" : "s"} could not be deleted${deletedIds.length ? ` (${deletedIds.length} deleted)` : ""}. You may not have permission.`);
  };

  const addOption = () => {
    if (newOption.trim()) {
      setForm(p => ({ ...p, options: [...(p.options || []), newOption.trim()] }));
      setNewOption("");
    }
  };
  const removeOption = (idx) => setForm(p => ({ ...p, options: p.options.filter((_, i) => i !== idx) }));

  // Folder CRUD
  const openCreateFolder = () => {
    setEditingFolderId(null);
    setFolderForm({ name: "", object_type: objectTab === "All" ? "Contact" : objectTab });
    setShowFolderModal(true);
  };
  const openEditFolder = (f) => {
    setEditingFolderId(f.id);
    setFolderForm({ name: f.name, object_type: f.object_type || "Contact" });
    setShowFolderModal(true);
  };
  const saveFolder = async () => {
    if (!folderForm.name.trim()) { toast.error("Folder name is required"); return; }
    try {
      if (editingFolderId) {
        const updated = await _updateDoc("Folder", editingFolderId, { ...folderForm });
        setFolders(p => p.map(f => f.id === editingFolderId ? updated : f));
        toast.success("Folder updated");
      } else {
        const created = await _addDoc("Folder", { ...folderForm, sub_account_id: accountId });
        setFolders(p => [created, ...p]);
        toast.success("Folder created");
      }
      setShowFolderModal(false);
      setEditingFolderId(null);
      setFolderForm({ name: "", object_type: "Contact" });
    } catch (err) {
      toast.error("Failed to save folder");
    }
  };
  const deleteFolder = async (f) => {
    const count = fields.filter(x => (x.folder || "") === f.name && (x.object_type || "Contact") === (f.object_type || "Contact")).length;
    if (count > 0) {
      toast.error(`Cannot delete folder with ${count} field(s). Move or delete fields first.`);
      return;
    }
    if (!(await confirmAction({ title: `Delete folder "${f.name}"?`, description: "The empty folder is removed.", confirmText: "Delete Folder" }))) return;
    try {
      await _deleteDoc("Folder", f.id);
      setFolders(p => p.filter(x => x.id !== f.id));
      toast.success("Folder deleted");
    } catch (err) {
      toast.error("Failed to delete folder");
    }
  };

  const folderOptions = folders
    .filter(f => objectTab === "All" || (f.object_type || "Contact") === objectTab)
    .map(f => f.name);

  const visibleColCount = 3 + Object.values(columns).filter(Boolean).length; // checkbox + name + actions fixed + optional
  const totalColCount = 7;

  return (
    <div className="flex flex-col h-full min-h-0">
      <PageHeader
        className="pb-6"
        title="Custom Fields"
        description="Fields you add to contacts, opportunities and businesses to capture the data your team needs."
        actions={
          <>
            <Button type="button" variant="outline" size="sm" onClick={openCreateFolder}>
              <FolderPlus aria-hidden="true" className="w-4 h-4" /> Create Folder
            </Button>
            <Button type="button" size="sm" onClick={openCreateField}>
              <Plus aria-hidden="true" className="w-4 h-4" /> Create Field
            </Button>
          </>
        }
      >
        <PageTabs
          value={objectTab}
          onChange={setObjectTab}
          items={OBJECT_TYPES.map(t => ({ key: t, label: t, count: t === "All" ? counts.All : counts[t] }))}
        />
      </PageHeader>

      {/* Main White Card */}
      <div className="flex-1 flex flex-col panel min-h-0 overflow-hidden">

        {/* View toggle + controls */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between px-4 py-3 border-b border-line gap-3 flex-shrink-0">
          <Segmented
            value={viewMode}
            onChange={setViewMode}
            items={[
              { key: "fields", label: <span className="inline-flex items-center gap-1.5">Fields <span className="tabular-nums text-ink-3">{counts.All}</span></span> },
              { key: "folders", label: <span className="inline-flex items-center gap-1.5">Folders <span className="tabular-nums text-ink-3">{folderCounts.All}</span></span> },
            ]}
          />
          <div className="flex items-center flex-wrap gap-2">
            {selectedFields.length > 0 && viewMode === "fields" && (
              <span className="text-[12.5px] tabular-nums text-ink-3">{selectedFields.length} selected</span>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button aria-label="More options" type="button" className="grid h-8 w-8 place-items-center border border-line rounded-lg text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink" title="More options">
                  <MoreVertical aria-hidden="true" className="w-3.5 h-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuItem onSelect={exportFields} disabled={sortedFields.length === 0 && selectedFields.length === 0} className="cursor-pointer gap-2">
                  <Download aria-hidden="true" className="h-4 w-4 text-ink-3" />
                  {selectedFields.length > 0 ? `Export ${selectedFields.length} selected fields (CSV)` : `Export ${sortedFields.length} fields (CSV)`}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={deleteSelectedFields}
                  disabled={deletableSelected.length === 0 || bulkDeleting}
                  className="cursor-pointer gap-2 text-red-300 focus:text-red-300"
                >
                  <Trash2 aria-hidden="true" className="h-4 w-4" />
                  {deletableSelected.length > 0 ? `Delete ${deletableSelected.length} selected field${deletableSelected.length === 1 ? "" : "s"}` : "Delete selected fields"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Filters row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between px-4 py-2.5 border-b border-line gap-2 flex-shrink-0">
          <div className="flex items-center flex-wrap gap-2">
            {viewMode === "fields" ? (
              <>
                <FilterSelect
                  label="Field type" value={filterFieldType} onChange={setFilterFieldType}
                  options={[{ value: "all", label: "All" }, ...FIELD_TYPES.map(t => ({ value: t, label: FIELD_TYPE_LABELS[t] }))]}
                />
                <FilterSelect
                  label={CREATED_LABEL} value={filterCreated} onChange={setFilterCreated}
                  options={[{ value: "all", label: "All" }, { value: "today", label: "Today" }, { value: "7d", label: "Last 7 days" }, { value: "30d", label: "Last 30 days" }]}
                />
                <FilterSelect
                  label="Folder" value={filterFolder} onChange={setFilterFolder}
                  options={[{ value: "all", label: "All" }, ...folderOptions.map(f => ({ value: f, label: f }))]}
                />
              </>
            ) : (
              <FilterSelect
                label={CREATED_LABEL} value={filterCreated} onChange={setFilterCreated}
                options={[{ value: "all", label: "All" }, { value: "today", label: "Today" }, { value: "7d", label: "Last 7 days" }, { value: "30d", label: "Last 30 days" }]}
              />
            )}

            {/* Columns toggle */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowColumnsMenu(o => !o)}
                className="flex items-center gap-1.5 h-8 px-2.5 border border-line rounded-lg text-[12.5px] font-medium text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
                title="Toggle columns"
              >
                <Columns aria-hidden="true" className="w-3.5 h-3.5" />
                {visibleColCount}/{totalColCount} columns
              </button>
              {showColumnsMenu && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setShowColumnsMenu(false)} />
                  <div className="absolute top-9 left-0 z-50 w-44 bg-surface-1 border border-line rounded-xl shadow-xl py-1.5">
                    <p className="px-3 py-1 text-[10px] font-semibold text-ink-3 uppercase">Toggle columns</p>
                    {[
                      { key: "fieldType", label: "Field type" },
                      { key: "folder", label: "Folder name" },
                      { key: "key", label: "Key" },
                      { key: "created", label: "Created" },
                    ].map(col => (
                      <label key={col.key} className="flex items-center gap-2 px-3 py-1.5 text-xs hover:bg-surface-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={columns[col.key]}
                          onChange={e => setColumns(p => ({ ...p, [col.key]: e.target.checked }))}
                          className="rounded text-primary h-3.5 w-3.5"
                        />
                        {col.label}
                      </label>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 h-8 border border-line rounded-lg px-3 bg-surface-1 w-full sm:w-56 transition-colors hover:border-line-2 focus-within:ring-2 focus-within:ring-primary/60">
            <Search aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 flex-shrink-0" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={viewMode === "fields" ? "Search fields" : "Search folders"}
              type="search" aria-label="Search" className="text-[13px] text-ink outline-none bg-transparent flex-1 placeholder:text-ink-4"
            />
            {search && (
              <button aria-label="Clear search" type="button" onClick={() => setSearch("")} className="text-ink-3 hover:text-ink">
                <X aria-hidden="true" className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {/* Table area */}
        <div className="flex-1 overflow-auto min-h-0">
          {viewMode === "fields" ? (
            <table className="w-full text-[13px] border-collapse">
              <thead className="bg-surface-1 border-b border-line sticky top-0 z-10">
                <tr>
                  <th className="w-10 px-4 py-2.5 text-center">
                    <input
                      type="checkbox"
                      checked={paginatedFields.length > 0 && selected.length === paginatedFields.length}
                      onChange={toggleAll}
                      className="rounded accent-primary h-4 w-4"
                    />
                  </th>
                  <SortHeader label="Field name" col="field_name" sortField={sortField} sortDir={sortDir} onSort={handleSort} />
                  {columns.fieldType && <SortHeader label="Field type" col="field_type" sortField={sortField} sortDir={sortDir} onSort={handleSort} />}
                  {columns.folder && <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">Folder name</th>}
                  {columns.key && <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">Key</th>}
                  {columns.created && <SortHeader label={CREATED_LABEL} col="created_date" sortField={sortField} sortDir={sortDir} onSort={handleSort} />}
                  <th className="text-right px-4 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {loading ? (
                  <tr><td colSpan={totalColCount} className="text-center py-16">
                    <div className="flex flex-col items-center gap-2">
                      <div aria-hidden="true" className="w-5 h-5 border-2 border-ink-4 border-t-transparent rounded-full animate-spin" />
                      <p className="text-xs text-ink-3">Loading fields…</p>
                    </div>
                  </td></tr>
                ) : paginatedFields.length === 0 ? (
                  <tr><td colSpan={totalColCount} className="text-center py-16">
                    <div className="flex flex-col items-center gap-2 text-ink-3">
                      <div className="mb-1 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2"><FolderIcon aria-hidden="true" className="w-[18px] h-[18px] text-ink-3" /></div>
                      <p className="text-[14px] font-semibold text-ink">No fields match</p>
                      <p className="text-[13px] text-ink-3">Clear the filters, or create a field to start capturing new data.</p>
                    </div>
                  </td></tr>
                ) : paginatedFields.map(f => {
                  const isSystem = SYSTEM_FIELDS.has(f.field_name);
                  return (
                    <tr key={f.id} className="hover:bg-surface-2 transition-colors group">
                      <td className="px-4 py-2.5 text-center">
                        <input type="checkbox" checked={selected.includes(f.id)} onChange={() => toggleOne(f.id)} className="rounded accent-primary h-4 w-4" />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[13px] font-medium text-ink">{f.field_name}</span>
                          {isSystem && <Lock className="w-3 h-3 text-ink-3" title="System field" />}
                        </div>
                      </td>
                      {columns.fieldType && (
                        <td className="px-3 py-2.5 text-xs text-ink-3 whitespace-nowrap">
                          {FIELD_TYPE_LABELS[f.field_type || "text"] || f.field_type}
                        </td>
                      )}
                      {columns.folder && (
                        <td className="px-3 py-2.5">
                          {f.folder ? (
                            <span className="inline-flex items-center gap-1 text-[11.5px] bg-surface-3 text-ink-2 border border-line-2 px-2 py-0.5 rounded-full font-medium">
                              <FolderIcon aria-hidden="true" className="w-3 h-3" /> {f.folder}
                            </span>
                          ) : <span className="text-ink-4 text-xs">—</span>}
                        </td>
                      )}
                      {columns.key && (
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <code className="text-[12px] font-mono text-ink-3 truncate max-w-[200px]">{f.unique_key}</code>
                            <button type="button" onClick={() => copyKey(f.unique_key, f.id)} className="p-1 rounded hover:bg-surface-3 text-ink-3 hover:text-ink" title="Copy key">
                              {copied === f.id ? <Check aria-hidden="true" className="w-3 h-3 text-emerald-400" /> : <Copy aria-hidden="true" className="w-3 h-3" />}
                            </button>
                          </div>
                        </td>
                      )}
                      {columns.created && (
                        <td className="px-3 py-2.5 text-xs text-ink-3 whitespace-nowrap">{formatDate(f.created_date || f.created_at)}</td>
                      )}
                      <td className="px-4 py-2.5 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button aria-label="Edit" type="button" onClick={() => openEditField(f)} className="p-1.5 rounded text-ink-3 hover:text-primary hover:bg-surface-3" title="Edit">
                            <Edit2 aria-hidden="true" className="w-3.5 h-3.5" />
                          </button>
                          <button aria-label="Move to folder" type="button" onClick={() => moveField(f)} className="p-1.5 rounded text-ink-3 hover:text-primary hover:bg-surface-3" title="Move to folder">
                            <FolderIcon aria-hidden="true" className="w-3.5 h-3.5" />
                          </button>
                          <button aria-label={isSystem ? "System field" : "Delete"} type="button" onClick={() => deleteField(f)} disabled={isSystem} className="p-1.5 rounded text-ink-3 hover:text-red-400 hover:bg-red-500/10 disabled:opacity-30 disabled:cursor-not-allowed" title={isSystem ? "System field" : "Delete"}>
                            <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-[13px] border-collapse">
              <thead className="bg-surface-1 border-b border-line sticky top-0 z-10">
                <tr>
                  <th className="text-left px-4 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">Folder name</th>
                  <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">Number of fields</th>
                  <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">{CREATED_LABEL}</th>
                  <th className="text-right px-4 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {loading ? (
                  <tr><td colSpan={4} className="text-center py-16 text-xs text-ink-3">Loading folders…</td></tr>
                ) : paginatedFolders.length === 0 ? (
                  <tr><td colSpan={4} className="text-center py-16">
                    <div className="flex flex-col items-center gap-2 text-ink-3">
                      <div className="mb-1 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2"><FolderIcon aria-hidden="true" className="w-[18px] h-[18px] text-ink-3" /></div>
                      <p className="text-sm font-medium text-ink">No folders found</p>
                      <p className="text-xs">Create a folder to organize your fields.</p>
                    </div>
                  </td></tr>
                ) : paginatedFolders.map(f => {
                  const count = fields.filter(x => (x.folder || "") === f.name && (x.object_type || "Contact") === (f.object_type || "Contact")).length;
                  return (
                    <tr key={f.id} className="hover:bg-blue-500/5 transition-colors">
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-blue-500/10 text-blue-400">
                            <FolderIcon aria-hidden="true" className="w-3.5 h-3.5" />
                          </span>
                          <span className="text-[13px] font-medium text-ink">{f.name}</span>
                          <span className="text-[10px] text-ink-3 bg-surface-3 px-1.5 py-0.5 rounded-full">{f.object_type}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-sm text-ink font-medium">{count}</td>
                      <td className="px-3 py-2.5 text-xs text-ink-3 whitespace-nowrap">{formatDate(f.created_date || f.created_at)}</td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button aria-label="Edit" type="button" onClick={() => openEditFolder(f)} className="p-1.5 rounded text-ink-3 hover:text-primary hover:bg-surface-3" title="Edit">
                            <Edit2 aria-hidden="true" className="w-3.5 h-3.5" />
                          </button>
                          <button aria-label="Delete" type="button" onClick={() => deleteFolder(f)} className="p-1.5 rounded text-ink-3 hover:text-red-400 hover:bg-red-500/10" title="Delete">
                            <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer pagination */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between px-4 py-2.5 border-t border-line text-xs gap-2 flex-shrink-0">
          {viewMode === "fields" ? (
            <span className="text-ink-3 font-medium">
              {sortedFields.length === 0 ? "0 fields" : `${(page - 1) * pageSize + 1} - ${Math.min(page * pageSize, sortedFields.length)} of ${sortedFields.length}`}
            </span>
          ) : (
            <span className="text-ink-3 font-medium">
              {filteredFolders.length === 0 ? "0 folders" : `${(page - 1) * pageSize + 1} - ${Math.min(page * pageSize, filteredFolders.length)} of ${filteredFolders.length}`}
            </span>
          )}
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-ink-3">{viewMode === "fields" ? "Fields" : "Folders"} per page</span>
              <div className="relative">
                <select
                  value={pageSize}
                  onChange={e => setPageSize(Number(e.target.value))}
                  className="appearance-none border border-line rounded-lg pl-2.5 pr-7 py-1 text-xs bg-surface-1 outline-none font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  {PAGE_SIZE_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
                <ChevronDown aria-hidden="true" className="w-3 h-3 text-ink-3 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>
            <button
              type="button"
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page === 1}
              className="px-2.5 py-1 border border-line rounded-lg hover:bg-surface-3 disabled:opacity-40 font-medium"
            >
              Previous
            </button>
            {Array.from({ length: Math.min(viewMode === "fields" ? totalPages : folderTotalPages, 5) }, (_, i) => i + 1).map(p => (
              <button
                key={p}
                type="button"
                onClick={() => setPage(p)}
                className={cn(
                  "w-7 h-7 rounded text-xs font-medium border",
                  p === page ? "bg-primary text-white border-primary" : "border-line hover:bg-surface-3"
                )}
              >
                {p}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPage(p => Math.min(viewMode === "fields" ? totalPages : folderTotalPages, p + 1))}
              disabled={page === (viewMode === "fields" ? totalPages : folderTotalPages)}
              className="px-2.5 py-1 border border-line rounded-lg hover:bg-surface-3 disabled:opacity-40 font-medium"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* Field Modal */}
      {showFieldModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-surface-1 rounded-xl w-full max-w-md shadow-lg border border-line max-h-[90vh] flex flex-col animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-line">
              <h2 className="text-[13.5px] font-semibold text-ink">{editingField ? "Edit field" : "Create field"}</h2>
              <button aria-label="Close" type="button" onClick={() => { setShowFieldModal(false); setEditingField(null); }} className="p-1 rounded-md text-ink-3 hover:text-ink hover:bg-surface-3">
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
              <div>
                <label className="text-xs font-semibold mb-1 block text-ink">Field name <span className="text-red-500">*</span></label>
                <input
                  placeholder="e.g. Industry"
                  value={form.field_name}
                  onChange={e => setForm(p => ({ ...p, field_name: e.target.value }))}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold mb-1 block text-ink">Object</label>
                  <select
                    value={form.object_type}
                    onChange={e => setForm(p => ({ ...p, object_type: e.target.value, folder: "" }))}
                    className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1"
                  >
                    {["Contact", "Opportunity", "Business"].map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold mb-1 block text-ink">Field type</label>
                  <select
                    value={form.field_type}
                    onChange={e => setForm(p => ({ ...p, field_type: e.target.value }))}
                    className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1"
                  >
                    {FIELD_TYPES.map(t => <option key={t} value={t}>{FIELD_TYPE_LABELS[t]}</option>)}
                  </select>
                </div>
              </div>

              {form.field_type === "dropdown" && (
                <div className="space-y-2">
                  <label className="text-xs font-semibold block text-ink">Dropdown options</label>
                  <div className="flex gap-2">
                    <input
                      placeholder="Add option"
                      value={newOption}
                      onChange={e => setNewOption(e.target.value)}
                      onKeyDown={e => e.key === "Enter" && (e.preventDefault(), addOption())}
                      className="flex-1 border border-input rounded-lg px-3 py-1.5 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary"
                    />
                    <button type="button" onClick={addOption} className="px-3 py-1.5 bg-secondary text-secondary-foreground text-xs font-medium rounded-lg border border-line hover:bg-surface-3">Add</button>
                  </div>
                  <div className="space-y-1">
                    {(form.options || []).map((opt, idx) => (
                      <div key={idx} className="flex items-center justify-between bg-surface-2 px-3 py-1.5 rounded-lg border border-line text-sm">
                        <span>{opt}</span>
                        <button aria-label="Remove option" type="button" onClick={() => removeOption(idx)} className="text-ink-3 hover:text-red-500"><X aria-hidden="true" className="w-3.5 h-3.5" /></button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="text-xs font-semibold mb-1 block text-ink">Folder</label>
                <select
                  value={form.folder}
                  onChange={e => setForm(p => ({ ...p, folder: e.target.value }))}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1"
                >
                  <option value="">No folder</option>
                  {folders
                    .filter(f => (f.object_type || "Contact") === form.object_type)
                    .map(f => <option key={f.id} value={f.name}>{f.name}</option>)}
                </select>
              </div>

              <div className="bg-surface-2 rounded-lg px-3 py-2 text-xs text-ink-3">
                <span className="font-semibold">Key:</span>{" "}
                <code className="text-ink">{form.field_name ? toKey(form.field_name, form.object_type) : "—"}</code>
              </div>
            </div>
            <div className="px-5 py-3 border-t border-line flex items-center justify-end gap-2">
              <button type="button" onClick={() => { setShowFieldModal(false); setEditingField(null); }} className="px-3.5 py-1.5 text-xs font-medium border border-line rounded-lg hover:bg-surface-3">Cancel</button>
              <button type="button" onClick={saveField} className="px-4 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90">{editingField ? "Save changes" : "Create field"}</button>
            </div>
          </div>
        </div>
      )}

      {/* Folder Modal */}
      {showFolderModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-surface-1 rounded-xl w-full max-w-sm shadow-lg border border-line animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-line">
              <h2 className="text-[13.5px] font-semibold text-ink">{editingFolderId ? "Edit folder" : "Create folder"}</h2>
              <button aria-label="Close" type="button" onClick={() => { setShowFolderModal(false); setEditingFolderId(null); }} className="p-1 rounded-md text-ink-3 hover:text-ink hover:bg-surface-3">
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <div className="px-5 py-4 space-y-3.5">
              <div>
                <label className="text-xs font-semibold mb-1 block text-ink">Folder name <span className="text-red-500">*</span></label>
                <input
                  placeholder="e.g. Additional Info"
                  value={folderForm.name}
                  onChange={e => setFolderForm(p => ({ ...p, name: e.target.value }))}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary"
                />
              </div>
              <div>
                <label className="text-xs font-semibold mb-1 block text-ink">Object type</label>
                <select
                  value={folderForm.object_type}
                  onChange={e => setFolderForm(p => ({ ...p, object_type: e.target.value }))}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1"
                >
                  {["Contact", "Opportunity", "Business"].map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
            </div>
            <div className="px-5 py-3 border-t border-line flex items-center justify-end gap-2">
              <button type="button" onClick={() => { setShowFolderModal(false); setEditingFolderId(null); }} className="px-3.5 py-1.5 text-xs font-medium border border-line rounded-lg hover:bg-surface-3">Cancel</button>
              <button type="button" onClick={saveFolder} className="px-4 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90">{editingFolderId ? "Save changes" : "Create folder"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SortHeader({ label, col, sortField, sortDir, onSort }) {
  return (
    <th
      onClick={() => onSort(col)}
      className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap cursor-pointer hover:bg-surface-2 transition-colors select-none"
    >
      <div className="flex items-center gap-1.5">
        <span className={sortField === col ? "text-primary" : ""}>{label}</span>
        {sortField === col ? (
          sortDir === "asc" ? <ArrowUp aria-hidden="true" className="w-3 h-3 text-primary" /> : <ArrowDown aria-hidden="true" className="w-3 h-3 text-primary" />
        ) : (
          <ArrowUpDown aria-hidden="true" className="w-3 h-3 opacity-30" />
        )}
      </div>
    </th>
  );
}

function FilterSelect({ label, value, onChange, options }) {
  return (
    <div className="relative">
      <div className="flex items-center gap-1 h-8 border border-line rounded-lg pl-2.5 pr-7 bg-surface-1 text-[12.5px] transition-colors hover:border-line-2 focus-within:ring-2 focus-within:ring-primary/60">
        <Filter aria-hidden="true" className="w-3 h-3 text-ink-3" />
        <span className="text-ink-3">{label}:</span>
        <select
          value={value}
          onChange={e => onChange(e.target.value)}
          aria-label={label} className="outline-none bg-transparent font-medium text-ink cursor-pointer appearance-none"
        >
          {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
      <ChevronDown aria-hidden="true" className="w-3 h-3 text-ink-3 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
    </div>
  );
}