import { useState, useMemo } from "react";
import {
  X, Pencil, SlidersHorizontal, ArrowUpDown, LayoutGrid,
  Copy, Download, Trash2, ChevronDown, ChevronRight, Check, Filter
} from "lucide-react";
import { cn } from "@/lib/utils";

const STATUS_OPTIONS = [
  { value: "all", label: "All Statuses" },
  { value: "lead", label: "Leads Only" },
  { value: "prospect", label: "Prospects Only" },
  { value: "customer", label: "Customers Only" },
  { value: "churned", label: "Churned Only" },
];

const SOURCE_OPTIONS = [
  { value: "all", label: "All Sources" },
  { value: "website", label: "Website" },
  { value: "referral", label: "Referral" },
  { value: "form", label: "Form Submission" },
  { value: "facebook", label: "Facebook / Meta" },
  { value: "organic", label: "Organic Search" },
  { value: "paid_ads", label: "Paid Ads" },
  { value: "cold_outreach", label: "Cold Outreach" },
  { value: "import", label: "Import" },
];

const SORT_FIELD_OPTIONS = [
  { value: "name", label: "Contact Name" },
  { value: "created_date", label: "Date Created" },
  { value: "last_contacted", label: "Last Activity" },
  { value: "opportunity_value", label: "Opportunity Value" },
  { value: "lead_score", label: "Lead Score" },
];

const POPULAR_COLUMNS = [
  { key: "phone", label: "Phone" },
  { key: "email", label: "Email" },
  { key: "company", label: "Business Name" },
  { key: "created_date", label: "Created Date" },
  { key: "last_contacted", label: "Last Activity" },
  { key: "tags", label: "Tags" },
  { key: "status", label: "Contact Status" },
  { key: "source", label: "Source" },
  { key: "job_title", label: "Job Title" },
  { key: "city", label: "City" },
];

export default function AddSmartListPanel({
  name: propName,
  setName: propSetName,
  status: propStatus,
  setStatus: propSetStatus,
  initialData = null,
  contacts = [],
  availableTags = [],
  onSave,
  onClose,
  onDelete,
  onDuplicate,
  onExport
}) {
  const isEditing = Boolean(initialData?.id);

  // Form State
  const [name, setName] = useState(initialData?.name || propName || "");
  const [status, setStatus] = useState(initialData?.status || propStatus || "all");
  const [tag, setTag] = useState(initialData?.tag || "all");
  const [source, setSource] = useState(initialData?.source || "all");
  const [hasPhone, setHasPhone] = useState(Boolean(initialData?.hasPhone));
  const [hasEmail, setHasEmail] = useState(Boolean(initialData?.hasEmail));

  const [sortField, setSortField] = useState(initialData?.sortField || "created_date");
  const [sortDirection, setSortDirection] = useState(initialData?.sortDirection || "desc");

  const [selectedColumns, setSelectedColumns] = useState(() => {
    if (Array.isArray(initialData?.visibleColumns) && initialData.visibleColumns.length > 0) {
      return initialData.visibleColumns;
    }
    return ["name", "phone", "email", "company", "created_date", "last_contacted", "tags"];
  });

  // Accordion Section Visibility
  const [openSections, setOpenSections] = useState({
    filters: true,
    sort: false,
    columns: false,
  });

  const toggleSection = (key) => {
    setOpenSections(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const toggleColumn = (colKey) => {
    setSelectedColumns(prev =>
      prev.includes(colKey)
        ? prev.filter(k => k !== colKey)
        : [...prev, colKey]
    );
  };

  // Preview count of matching contacts
  const matchingCount = useMemo(() => {
    if (!contacts.length) return 0;
    return contacts.filter(c => {
      if (status !== "all" && c.status !== status) return false;
      if (tag !== "all" && !(c.tags || []).some(t => t.toLowerCase() === tag.toLowerCase())) return false;
      if (source !== "all" && c.source !== source) return false;
      if (hasPhone && !c.phone) return false;
      if (hasEmail && !c.email) return false;
      return true;
    }).length;
  }, [contacts, status, tag, source, hasPhone, hasEmail]);

  // Extract unique tags from contacts if none passed
  const tagsList = useMemo(() => {
    if (availableTags.length > 0) return availableTags;
    const set = new Set();
    contacts.forEach(c => {
      (c.tags || []).forEach(t => { if (t) set.add(t); });
    });
    return Array.from(set).sort();
  }, [availableTags, contacts]);

  const handleSave = () => {
    if (propSetName) propSetName(name);
    if (propSetStatus) propSetStatus(status);

    const payload = {
      ...(initialData?.id ? { id: initialData.id } : {}),
      name: name.trim(),
      status,
      tag: tag === "all" ? null : tag,
      source: source === "all" ? null : source,
      hasPhone,
      hasEmail,
      sortField,
      sortDirection,
      visibleColumns: selectedColumns
    };

    if (onSave) {
      onSave(payload);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex animate-in fade-in duration-200">
      {/* Backdrop */}
      <div onClick={onClose} className="flex-1 bg-black/40 backdrop-blur-[2px]" />

      {/* Slide-over Drawer Panel */}
      <div className="w-[380px] bg-white h-full shadow-2xl flex flex-col border-l border-slate-200 animate-in slide-in-from-right duration-300">
        
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 bg-white">
          <div className="flex items-center gap-2">
            <span className="p-1.5 rounded-lg bg-blue-50 text-[#188bf6]">
              <Filter className="w-4 h-4" />
            </span>
            <h2 className="text-sm font-bold text-slate-800">
              {isEditing ? "Edit Smart List" : "Add Smart List"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          
          {/* Smart List Name */}
          <div>
            <label className="text-xs font-semibold text-slate-700 mb-1.5 block">
              Smart list name <span className="text-red-500">*</span>
            </label>
            <div className="flex items-center gap-2 border border-slate-300 focus-within:border-[#188bf6] focus-within:ring-1 focus-within:ring-[#188bf6] rounded-lg px-3 py-2 bg-white transition-all">
              <Pencil className="w-4 h-4 text-slate-400 flex-shrink-0" />
              <input
                autoFocus
                value={name}
                onChange={e => {
                  setName(e.target.value);
                  if (propSetName) propSetName(e.target.value);
                }}
                placeholder="e.g. VIP Customers, New Leads"
                className="flex-1 text-xs outline-none bg-transparent text-slate-800 placeholder:text-slate-400"
              />
            </div>
          </div>

          {/* Contact Count Badge */}
          {contacts.length > 0 && (
            <div className="flex items-center justify-between bg-blue-50/70 border border-blue-100 rounded-lg px-3 py-2 text-xs text-blue-800">
              <span className="font-medium">Matching contacts:</span>
              <span className="font-bold bg-blue-100 text-blue-900 px-2 py-0.5 rounded-full text-[11px]">
                {matchingCount} of {contacts.length}
              </span>
            </div>
          )}

          {/* SECTION 1: FILTERS */}
          <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
            <button
              type="button"
              onClick={() => toggleSection("filters")}
              className="w-full flex items-center justify-between px-3.5 py-2.5 bg-slate-50/80 hover:bg-slate-100 text-left transition-colors"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#188bf6]" />
                <span>Filters & Criteria</span>
              </div>
              {openSections.filters ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {openSections.filters && (
              <div className="p-3.5 space-y-3 border-t border-slate-100">
                {/* Contact Status */}
                <div>
                  <label className="text-[11px] font-semibold text-slate-600 mb-1 block">Contact Status</label>
                  <select
                    value={status}
                    onChange={e => {
                      setStatus(e.target.value);
                      if (propSetStatus) propSetStatus(e.target.value);
                    }}
                    className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-700 outline-none focus:border-[#188bf6] bg-white"
                  >
                    {STATUS_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>

                {/* Tag Filter */}
                <div>
                  <label className="text-[11px] font-semibold text-slate-600 mb-1 block">Has Tag</label>
                  <select
                    value={tag}
                    onChange={e => setTag(e.target.value)}
                    className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-700 outline-none focus:border-[#188bf6] bg-white"
                  >
                    <option value="all">Any Tag (No Tag Filter)</option>
                    {tagsList.map(t => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>

                {/* Source Filter */}
                <div>
                  <label className="text-[11px] font-semibold text-slate-600 mb-1 block">Lead Source</label>
                  <select
                    value={source}
                    onChange={e => setSource(e.target.value)}
                    className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-700 outline-none focus:border-[#188bf6] bg-white"
                  >
                    {SOURCE_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>

                {/* Requirements Checks */}
                <div className="pt-2 border-t border-slate-100 space-y-2">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={hasPhone}
                      onChange={e => setHasPhone(e.target.checked)}
                      className="rounded border-slate-300 text-[#188bf6] focus:ring-[#188bf6] h-3.5 w-3.5"
                    />
                    <span className="text-xs text-slate-700">Must have phone number</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={hasEmail}
                      onChange={e => setHasEmail(e.target.checked)}
                      className="rounded border-slate-300 text-[#188bf6] focus:ring-[#188bf6] h-3.5 w-3.5"
                    />
                    <span className="text-xs text-slate-700">Must have email address</span>
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* SECTION 2: SORT BY */}
          <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
            <button
              type="button"
              onClick={() => toggleSection("sort")}
              className="w-full flex items-center justify-between px-3.5 py-2.5 bg-slate-50/80 hover:bg-slate-100 text-left transition-colors"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                <ArrowUpDown className="w-3.5 h-3.5 text-[#188bf6]" />
                <span>Sort order</span>
              </div>
              {openSections.sort ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {openSections.sort && (
              <div className="p-3.5 space-y-3 border-t border-slate-100">
                <div>
                  <label className="text-[11px] font-semibold text-slate-600 mb-1 block">Sort By Field</label>
                  <select
                    value={sortField}
                    onChange={e => setSortField(e.target.value)}
                    className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-700 outline-none focus:border-[#188bf6] bg-white"
                  >
                    {SORT_FIELD_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-slate-600 mb-1 block">Direction</label>
                  <select
                    value={sortDirection}
                    onChange={e => setSortDirection(e.target.value)}
                    className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-700 outline-none focus:border-[#188bf6] bg-white"
                  >
                    <option value="desc">Descending (Newest / Highest First)</option>
                    <option value="asc">Ascending (Oldest / A-Z First)</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* SECTION 3: FIELDS / COLUMNS */}
          <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
            <button
              type="button"
              onClick={() => toggleSection("columns")}
              className="w-full flex items-center justify-between px-3.5 py-2.5 bg-slate-50/80 hover:bg-slate-100 text-left transition-colors"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                <LayoutGrid className="w-3.5 h-3.5 text-[#188bf6]" />
                <span>Columns & Fields ({selectedColumns.length})</span>
              </div>
              {openSections.columns ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {openSections.columns && (
              <div className="p-3.5 border-t border-slate-100">
                <p className="text-[11px] text-slate-500 mb-2">Select visible columns when viewing this smart list:</p>
                <div className="grid grid-cols-2 gap-2">
                  {POPULAR_COLUMNS.map(col => {
                    const isChecked = selectedColumns.includes(col.key);
                    return (
                      <button
                        key={col.key}
                        type="button"
                        onClick={() => toggleColumn(col.key)}
                        className={cn(
                          "flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs text-left transition-colors",
                          isChecked
                            ? "border-[#188bf6] bg-blue-50/50 text-[#188bf6] font-medium"
                            : "border-slate-200 hover:bg-slate-50 text-slate-600"
                        )}
                      >
                        <div className={cn(
                          "w-3.5 h-3.5 rounded flex items-center justify-center text-[10px]",
                          isChecked ? "bg-[#188bf6] text-white" : "border border-slate-300"
                        )}>
                          {isChecked && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                        </div>
                        <span className="truncate">{col.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* SECTION 4: ACTIONS (When editing existing or list created) */}
          {isEditing && (
            <div className="pt-2 border-t border-slate-200 space-y-1">
              {onExport && (
                <button
                  type="button"
                  onClick={() => onExport(initialData)}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500" />
                  <span>Export contacts in list</span>
                </button>
              )}
              {onDuplicate && (
                <button
                  type="button"
                  onClick={() => onDuplicate(initialData)}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
                >
                  <Copy className="w-3.5 h-3.5 text-slate-500" />
                  <span>Duplicate this list</span>
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  onClick={() => onDelete(initialData)}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete smart list</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={!name.trim()}
            className="px-4 py-2 bg-[#188bf6] text-white text-xs font-semibold rounded-lg hover:bg-blue-600 disabled:opacity-50 transition-colors shadow-sm"
          >
            {isEditing ? "Save Changes" : "Create Smart List"}
          </button>
        </div>
      </div>
    </div>
  );
}
