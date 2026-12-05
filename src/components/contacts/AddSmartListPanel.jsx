import { useState, useMemo, useEffect } from "react";
import { useParams } from "react-router-dom";
import {
  X, Pencil, SlidersHorizontal, ArrowUpDown, LayoutGrid,
  Copy, Download, Trash2, ChevronDown, ChevronRight, Check
} from "lucide-react";
import { cn } from "@/lib/utils";
import SmartListConditions from "./SmartListConditions";
import { SMART_LIST_VISIBILITY, buildFieldCatalog, countConditions, filtersOf, matchesSmartList } from "@/lib/smartListFilter";
import { queryListCounts } from "@/lib/contactsServer";
import { listAssignees } from "@/lib/crmApi";
import { normalizeContactColumnKey, normalizeContactColumns } from "@/lib/lastActivity";
import { canonicalTagText } from "@/lib/tagNames";

const SORT_FIELD_OPTIONS = [
  { value: "name", label: "Contact Name" },
  { value: "created_date", label: "Date Created" },
  { value: "last_activity_at", label: "Last Activity" },
  { value: "opportunity_value", label: "Opportunity Value" },
  { value: "lead_score", label: "Lead Score" },
];

const POPULAR_COLUMNS = [
  { key: "phone", label: "Phone" },
  { key: "email", label: "Email" },
  { key: "company", label: "Business Name" },
  { key: "created_date", label: "Created Date" },
  { key: "last_activity_at", label: "Last Activity" },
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
  setStatus: _propSetStatus,
  initialData = null,
  contacts = [],
  availableTags = [],
  customFields = [],
  // Team for "Assigned To" conditions ([{ id, name, email }]); loaded with listAssignees when not passed.
  teamMembers,
  accountId: propAccountId,
  // The sub-account has too many contacts for the browser: the server counts the matches.
  large = false,
  accountTotal = 0,
  onSave,
  onClose,
  onDelete,
  onDuplicate,
  onExport
}) {
  const isEditing = Boolean(initialData?.id);

  // Form State
  const [name, setName] = useState(initialData?.name || propName || "");
  const [filters, setFilters] = useState(() => filtersOf(initialData || (propStatus && propStatus !== "all" ? { status: propStatus } : {})));
  const params = useParams();
  const accountId = propAccountId || params.accountId || null;
  const [loadedMembers, setLoadedMembers] = useState([]);
  useEffect(() => {
    if (teamMembers !== undefined || !accountId) return undefined;
    let cancelled = false;
    listAssignees(accountId)
      .then((list) => { if (!cancelled) setLoadedMembers(Array.isArray(list) ? list : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [teamMembers, accountId]);
  const members = teamMembers !== undefined ? teamMembers || [] : loadedMembers;
  const catalog = useMemo(() => buildFieldCatalog(customFields, { members }), [customFields, members]);

  // Lists saved before Last Activity had one field name use the key last_contacted: read as last_activity_at.
  const [visibility, setVisibility] = useState(initialData?.visibility || "everyone");
  const [sharedWith, setSharedWith] = useState(Array.isArray(initialData?.shared_with) ? initialData.shared_with : []);
  const [sortField, setSortField] = useState(normalizeContactColumnKey(initialData?.sortField || "created_date"));
  const [sortDirection, setSortDirection] = useState(initialData?.sortDirection || "desc");
  // "Tag everyone in this list": after saving, a server job adds these tags to every contact the list matches.
  const [tagEveryone, setTagEveryone] = useState(false);
  const [tagEveryoneText, setTagEveryoneText] = useState("");

  const [selectedColumns, setSelectedColumns] = useState(() => {
    if (Array.isArray(initialData?.visibleColumns) && initialData.visibleColumns.length > 0) {
      return normalizeContactColumns(initialData.visibleColumns);
    }
    return ["name", "phone", "email", "company", "created_date", "last_activity_at", "tags"];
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
    const list = { filters, contact_ids: initialData?.contact_ids };
    return contacts.filter((c) => matchesSmartList(c, list, catalog)).length;
  }, [contacts, filters, catalog, initialData]);

  const [serverCount, setServerCount] = useState(null); // null while counting, undefined when it failed
  const filtersKey = JSON.stringify(filters);
  useEffect(() => {
    if (!large || !accountId) return undefined;
    let alive = true;
    setServerCount(null);
    const timer = setTimeout(() => {
      queryListCounts(accountId, { specs: [{ conditions: JSON.parse(filtersKey) }] })
        .then((r) => { if (alive) setServerCount(r.specs?.[0] ?? undefined); })
        .catch(() => { if (alive) setServerCount(undefined); });
    }, 600);
    return () => { alive = false; clearTimeout(timer); };
  }, [large, accountId, filtersKey]);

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

    // Drop half-filled conditions (no value where one is needed) so the saved list does what it shows.
    const cleaned = {
      match: filters.match || "all",
      groups: filters.groups.map((g) => ({
        match: g.match || "all",
        conditions: g.conditions
          .filter((c) => c && c.field && c.operator)
          .map((c) => ({ field: c.field, operator: c.operator, value: Array.isArray(c.value) ? c.value.map((t) => String(t).trim()).filter(Boolean) : c.value ?? "" }))
      }))
    };

    const payload = {
      ...(initialData?.id ? { id: initialData.id } : {}),
      name: name.trim(),
      filters: cleaned,
      // The old flat fields are superseded by `filters`.
      status: "all",
      tag: null,
      source: null,
      hasPhone: false,
      hasEmail: false,
      sortField,
      sortDirection,
      visibleColumns: selectedColumns,
      visibility,
      shared_with: visibility === "shared" ? sharedWith : [],
    };
    // Not part of the list: the page starts the bulk tag job once the list is saved.
    const everyone = tagEveryone ? canonicalTagText(tagEveryoneText, availableTags).split(", ").filter(Boolean) : [];
    if (everyone.length) payload.tag_everyone = everyone;

    if (onSave) {
      onSave(payload);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex animate-in fade-in duration-200">
      {/* Backdrop */}
      <div aria-hidden="true" onClick={onClose} className="flex-1 bg-black/60" />

      {/* Slide-over Drawer Panel */}
      <div role="dialog" aria-modal="true" aria-labelledby="smart-list-panel-title" className="w-full max-w-[560px] bg-surface-1 h-full flex flex-col border-l border-line-2 animate-in slide-in-from-right duration-200">
        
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
          {(contacts.length > 0 || large) && (
            <div className="flex items-center justify-between bg-blue-500/7 border border-blue-500/30 rounded-lg px-3 py-2 text-xs text-blue-300">
              <span className="font-medium">Matching contacts:</span>
              <span className="font-semibold bg-blue-500/15 text-blue-300 px-2 py-0.5 rounded-full text-[11px]">
                {large
                  ? serverCount === null ? "Counting…" : serverCount === undefined ? "Could not be counted" : `${serverCount.toLocaleString()} of ${accountTotal.toLocaleString()}`
                  : `${matchingCount.toLocaleString()} of ${contacts.length.toLocaleString()}`}
              </span>
            </div>
          )}

          {/* SECTION 1: FILTERS */}
          <div className="rounded-xl border border-line p-3.5 space-y-2">
            <label htmlFor="sl-visibility" className="text-xs font-semibold text-ink block">Who can see this list</label>
            <select
              id="sl-visibility"
              value={visibility}
              onChange={e => setVisibility(e.target.value)}
              className="w-full border border-line rounded-lg px-2.5 py-1.5 text-xs text-ink-2 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
            >
              {SMART_LIST_VISIBILITY.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {visibility === "shared" && (
              <div role="group" aria-label="Team members who can see it" className="max-h-36 overflow-y-auto rounded-lg border border-line bg-surface-1 px-2 py-1">
                {members.length === 0 && <p className="py-1 text-[12px] text-ink-4">No team members found.</p>}
                {members.map(m => {
                  const uid = m.id || m.uid;
                  const on = sharedWith.includes(uid);
                  return (
                    <label key={uid} className="flex cursor-pointer items-center gap-2 py-0.5 text-[12.5px] text-ink-2">
                      <input type="checkbox" className="h-3.5 w-3.5 accent-primary" checked={on} onChange={() => setSharedWith(p => (on ? p.filter(x => x !== uid) : [...p, uid]))} />
                      {m.name || m.full_name || m.email || uid}
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-line p-3.5 space-y-2">
            <label className="flex cursor-pointer select-none items-center gap-2 text-xs font-semibold text-ink">
              <input type="checkbox" className="h-3.5 w-3.5 accent-primary" checked={tagEveryone} onChange={(e) => setTagEveryone(e.target.checked)} />
              Tag everyone in this list
            </label>
            {tagEveryone && (
              <>
                <input
                  id="sl-tag-everyone"
                  aria-label="Tag to add to everyone in this list"
                  autoComplete="off"
                  list="sl-tag-everyone-options"
                  value={tagEveryoneText}
                  onChange={(e) => setTagEveryoneText(e.target.value)}
                  placeholder="Tag name, e.g. Florida Leads (several: separate with commas)"
                  className="w-full border border-line-2 rounded-lg px-2.5 py-1.5 text-xs text-ink bg-surface-1 placeholder:text-ink-4 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
                />
                <datalist id="sl-tag-everyone-options">
                  {(availableTags || []).slice(0, 500).map((t) => {
                    const n = typeof t === "string" ? t : t?.name;
                    return n ? <option key={n} value={n} /> : null;
                  })}
                </datalist>
                <p className="text-[11.5px] text-ink-3">When you save, every contact this list matches gets the tag (on the server, in the background - all of them, not only the ones on screen). Existing tags are kept. Follow it under Bulk Actions.</p>
              </>
            )}
          </div>

          <div className="border border-line rounded-xl overflow-hidden bg-surface-1">
            <button
              type="button"
              onClick={() => toggleSection("filters")}
              className="w-full flex items-center justify-between px-3.5 py-2.5 bg-surface-2/80 hover:bg-surface-3 text-left transition-colors"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                <SlidersHorizontal aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                <span>Conditions{countConditions(filters) ? ` (${countConditions(filters)})` : ""}</span>
              </div>
              {openSections.filters ? (
                <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3" />
              ) : (
                <ChevronRight aria-hidden="true" className="w-4 h-4 text-ink-3" />
              )}
            </button>

            {openSections.filters && (
              <div className="border-t border-line p-3.5">
                <SmartListConditions value={filters} onChange={setFilters} catalog={catalog} tagsList={tagsList} />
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
