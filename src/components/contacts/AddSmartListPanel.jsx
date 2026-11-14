import { useState, useMemo } from "react";
import {
  X, Pencil, SlidersHorizontal, ArrowUpDown, LayoutGrid,
  Copy, Download, Trash2, ChevronDown, ChevronRight, Check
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
      <div aria-hidden="true" onClick={onClose} className="flex-1 bg-black/60" />

      {/* Slide-over Drawer Panel */}
      <div role="dialog" aria-modal="true" aria-labelledby="smart-list-panel-title" className="w-full max-w-[400px] bg-surface-1 h-full flex flex-col border-l border-line-2 animate-in slide-in-from-right duration-200">
        
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-line bg-surface-1">
          <div className="flex items-center gap-2">
            <h2 id="smart-list-panel-title" className="text-[15px] font-semibold text-ink">
              {isEditing ? "Edit Smart List" : "New Smart List"}
            </h2>
          </div>
          <button aria-label="Close"
            type="button"
            onClick={onClose}
            className="-mr-1.5 grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
          >
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          
          {/* Smart List Name */}
          <div>
            <label htmlFor="smart-list-name" className="text-[12.5px] font-medium text-ink-2 mb-1.5 block">
              List Name <span aria-hidden="true" className="text-red-400">*</span>
            </label>
            <div className="flex items-center gap-2 border border-line-2 focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25 rounded-lg px-3 h-9 bg-surface-1 transition">
              <Pencil aria-hidden="true" className="w-4 h-4 text-ink-3 flex-shrink-0" />
              <input
                id="smart-list-name"
                autoComplete="off"
                autoFocus
                value={name}
                onChange={e => {
                  setName(e.target.value);
                  if (propSetName) propSetName(e.target.value);
                }}
                placeholder="e.g. VIP Customers, New Leads"
                className="flex-1 text-xs outline-none bg-transparent text-ink placeholder:text-ink-4"
              />
            </div>
          </div>

          {/* Contact Count Badge */}
          {contacts.length > 0 && (
            <div className="flex items-center justify-between bg-blue-500/7 border border-blue-500/30 rounded-lg px-3 py-2 text-xs text-blue-300">
              <span className="font-medium">Matching contacts:</span>
              <span className="font-semibold bg-blue-500/15 text-blue-300 px-2 py-0.5 rounded-full text-[11px]">
                {matchingCount} of {contacts.length}
              </span>
            </div>
          )}

          {/* SECTION 1: FILTERS */}
          <div className="border border-line rounded-xl overflow-hidden bg-surface-1">
            <button
              type="button"
              onClick={() => toggleSection("filters")}
              className="w-full flex items-center justify-between px-3.5 py-2.5 bg-surface-2/80 hover:bg-surface-3 text-left transition-colors"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                <SlidersHorizontal aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                <span>Filters & Criteria</span>
              </div>
              {openSections.filters ? (
                <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3" />
              ) : (
                <ChevronRight aria-hidden="true" className="w-4 h-4 text-ink-3" />
              )}
            </button>

            {openSections.filters && (
              <div className="p-3.5 space-y-3 border-t border-line">
                {/* Contact Status */}
                <div>
                  <label className="text-[11px] font-semibold text-ink-2 mb-1 block">Contact Status</label>
                  <select
                    value={status}
                    onChange={e => {
                      setStatus(e.target.value);
                      if (propSetStatus) propSetStatus(e.target.value);
                    }}
                    className="w-full border border-line rounded-lg px-2.5 py-1.5 text-xs text-ink-2 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
                  >
                    {STATUS_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>

                {/* Tag Filter */}
                <div>
                  <label className="text-[11px] font-semibold text-ink-2 mb-1 block">Has Tag</label>
                  <select
                    value={tag}
                    onChange={e => setTag(e.target.value)}
                    className="w-full border border-line rounded-lg px-2.5 py-1.5 text-xs text-ink-2 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
                  >
                    <option value="all">Any Tag (No Tag Filter)</option>
                    {tagsList.map(t => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>

                {/* Source Filter */}
                <div>
                  <label className="text-[11px] font-semibold text-ink-2 mb-1 block">Lead Source</label>
                  <select
                    value={source}
                    onChange={e => setSource(e.target.value)}
                    className="w-full border border-line rounded-lg px-2.5 py-1.5 text-xs text-ink-2 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
                  >
                    {SOURCE_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>

                {/* Requirements Checks */}
                <div className="pt-2 border-t border-line space-y-2">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={hasPhone}
                      onChange={e => setHasPhone(e.target.checked)}
                      className="rounded border-line-2 text-blue-400 focus-visible:ring-[#2563eb] h-3.5 w-3.5"
                    />
                    <span className="text-xs text-ink-2">Must have phone number</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={hasEmail}
                      onChange={e => setHasEmail(e.target.checked)}
                      className="rounded border-line-2 text-blue-400 focus-visible:ring-[#2563eb] h-3.5 w-3.5"
                    />
                    <span className="text-xs text-ink-2">Must have email address</span>
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* SECTION 2: SORT BY */}
          <div className="border border-line rounded-xl overflow-hidden bg-surface-1">
            <button
              type="button"
              onClick={() => toggleSection("sort")}
              className="w-full flex items-center justify-between px-3.5 py-2.5 bg-surface-2/80 hover:bg-surface-3 text-left transition-colors"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                <ArrowUpDown aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                <span>Sort order</span>
              </div>
              {openSections.sort ? (
                <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3" />
              ) : (
                <ChevronRight aria-hidden="true" className="w-4 h-4 text-ink-3" />
              )}
            </button>

            {openSections.sort && (
              <div className="p-3.5 space-y-3 border-t border-line">
                <div>
                  <label className="text-[11px] font-semibold text-ink-2 mb-1 block">Sort By Field</label>
                  <select
                    value={sortField}
                    onChange={e => setSortField(e.target.value)}
                    className="w-full border border-line rounded-lg px-2.5 py-1.5 text-xs text-ink-2 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
                  >
                    {SORT_FIELD_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-ink-2 mb-1 block">Direction</label>
                  <select
                    value={sortDirection}
                    onChange={e => setSortDirection(e.target.value)}
                    className="w-full border border-line rounded-lg px-2.5 py-1.5 text-xs text-ink-2 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
                  >
                    <option value="desc">Descending (Newest / Highest First)</option>
                    <option value="asc">Ascending (Oldest / A-Z First)</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* SECTION 3: FIELDS / COLUMNS */}
          <div className="border border-line rounded-xl overflow-hidden bg-surface-1">
            <button
              type="button"
              onClick={() => toggleSection("columns")}
              className="w-full flex items-center justify-between px-3.5 py-2.5 bg-surface-2/80 hover:bg-surface-3 text-left transition-colors"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                <LayoutGrid aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                <span>Columns & Fields ({selectedColumns.length})</span>
              </div>
              {openSections.columns ? (
                <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3" />
              ) : (
                <ChevronRight aria-hidden="true" className="w-4 h-4 text-ink-3" />
              )}
            </button>

            {openSections.columns && (
              <div className="p-3.5 border-t border-line">
                <p className="text-[11px] text-ink-3 mb-2">Select visible columns when viewing this smart list:</p>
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
                            ? "border-primary bg-blue-500/5 text-blue-400 font-medium"
                            : "border-line hover:bg-surface-2 text-ink-2"
                        )}
                      >
                        <div className={cn(
                          "w-3.5 h-3.5 rounded flex items-center justify-center text-[11px]",
                          isChecked ? "bg-primary text-white" : "border border-line-2"
                        )}>
                          {isChecked && <Check aria-hidden="true" className="w-2.5 h-2.5 stroke-[3]" />}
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
            <div className="pt-2 border-t border-line space-y-1">
              {onExport && (
                <button
                  type="button"
                  onClick={() => onExport(initialData)}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-ink-2 hover:bg-surface-3 rounded-lg transition-colors"
                >
                  <Download aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                  <span>Export contacts in list</span>
                </button>
              )}
              {onDuplicate && (
                <button
                  type="button"
                  onClick={() => onDuplicate(initialData)}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-ink-2 hover:bg-surface-3 rounded-lg transition-colors"
                >
                  <Copy aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                  <span>Duplicate this list</span>
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  onClick={() => onDelete(initialData)}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-red-400 hover:bg-red-500/10 rounded-lg transition-colors"
                >
                  <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>Delete smart list</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-line bg-surface-2 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-ink-2 hover:bg-surface-4/60 rounded-lg transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={!name.trim()}
            className="px-4 py-2 bg-primary text-white text-xs font-semibold rounded-lg hover:bg-[#3b76f6] disabled:opacity-50 transition-colors shadow-sm"
          >
            {isEditing ? "Save Changes" : "Create Smart List"}
          </button>
        </div>
      </div>
    </div>
  );
}
