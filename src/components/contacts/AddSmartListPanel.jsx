import { useState, useMemo, useEffect } from "react";
import { useParams } from "react-router-dom";
import { useFilterLookups } from "@/components/contacts/useFilterLookups";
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
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";

// Labels: contacts:smartLists.sort_fields.<value> / smartLists.columns.<key>.
const SORT_FIELD_OPTIONS = ["name", "created_date", "last_activity_at", "opportunity_value", "lead_score"];

const POPULAR_COLUMNS = ["phone", "email", "company", "created_date", "last_activity_at", "tags", "status", "source", "job_title", "city"];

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
  const { t } = useTranslation("contacts");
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
  const lookups = useFilterLookups(accountId);
  const catalog = useMemo(() => buildFieldCatalog(customFields, { members, lookups }), [customFields, members, lookups]);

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
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      {/* Slide-over Drawer Panel; own close button in the header, so the built-in corner X (first child) is hidden */}
      <SheetContent side="right" aria-describedby={undefined} className="w-full max-w-[560px] sm:max-w-[560px] gap-0 bg-surface-1 p-0 h-full flex flex-col border-l border-line-2 [&>button:first-child]:hidden">
        
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-line bg-surface-1">
          <div className="flex items-center gap-2">
            <SheetTitle className="text-[15px] font-semibold text-ink">
              {isEditing ? t("smartLists.panel.edit") : t("smartLists.panel.new")}
            </SheetTitle>
          </div>
          <button aria-label={t("common:actions.close")}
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
              {t("smartLists.panel.name")} <span aria-hidden="true" className="text-red-400">*</span>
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
                placeholder={t("smartLists.panel.name_placeholder")}
                className="flex-1 text-xs outline-none bg-transparent text-ink placeholder:text-ink-4"
              />
            </div>
          </div>

          {/* Contact Count Badge */}
          {(contacts.length > 0 || large) && (
            <div className="flex items-center justify-between bg-blue-500/7 border border-blue-500/30 rounded-lg px-3 py-2 text-xs text-blue-300">
              <span className="font-medium">{t("smartLists.panel.matching")}</span>
              <span className="font-semibold bg-blue-500/15 text-blue-300 px-2 py-0.5 rounded-full text-[11px]">
                {large
                  ? serverCount === null ? t("smartLists.panel.counting") : serverCount === undefined ? t("smartLists.panel.count_failed") : t("smartLists.panel.of", { count: formatNumber(serverCount), total: formatNumber(accountTotal) })
                  : t("smartLists.panel.of", { count: formatNumber(matchingCount), total: formatNumber(contacts.length) })}
              </span>
            </div>
          )}

          {/* SECTION 1: FILTERS */}
          <div className="rounded-xl border border-line p-3.5 space-y-2">
            <label htmlFor="sl-visibility" className="text-xs font-semibold text-ink block">{t("smartLists.panel.visibility")}</label>
            <select
              id="sl-visibility"
              value={visibility}
              onChange={e => setVisibility(e.target.value)}
              className="w-full border border-line rounded-lg px-2.5 py-1.5 text-xs text-ink-2 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
            >
              {SMART_LIST_VISIBILITY.map(o => <option key={o.value} value={o.value}>{t(`smartLists.visibility.${o.value}`, { defaultValue: o.label })}</option>)}
            </select>
            {visibility === "shared" && (
              <div role="group" aria-label={t("smartLists.panel.members")} className="max-h-36 overflow-y-auto rounded-lg border border-line bg-surface-1 px-2 py-1">
                {members.length === 0 && <p className="py-1 text-[12px] text-ink-4">{t("smartLists.panel.no_members")}</p>}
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
              {t("smartLists.tag_everyone.label")}
            </label>
            {tagEveryone && (
              <>
                <input
                  id="sl-tag-everyone"
                  aria-label={t("smartLists.tag_everyone.input")}
                  autoComplete="off"
                  list="sl-tag-everyone-options"
                  value={tagEveryoneText}
                  onChange={(e) => setTagEveryoneText(e.target.value)}
                  placeholder={t("smartLists.tag_everyone.placeholder")}
                  className="w-full border border-line-2 rounded-lg px-2.5 py-1.5 text-xs text-ink bg-surface-1 placeholder:text-ink-4 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
                />
                <datalist id="sl-tag-everyone-options">
                  {(availableTags || []).slice(0, 500).map((tag) => {
                    const n = typeof tag === "string" ? tag : tag?.name;
                    return n ? <option key={n} value={n} /> : null;
                  })}
                </datalist>
                <p className="text-[11.5px] text-ink-3">{t("smartLists.tag_everyone.hint")}</p>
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
                <span>{countConditions(filters) ? t("smartLists.sections.conditions_count", { count: countConditions(filters) }) : t("smartLists.sections.conditions")}</span>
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
                <span>{t("smartLists.sections.sort")}</span>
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
                  <label className="text-[11px] font-semibold text-ink-2 mb-1 block">{t("smartLists.sections.sort_field")}</label>
                  <select
                    value={sortField}
                    onChange={e => setSortField(e.target.value)}
                    className="w-full border border-line rounded-lg px-2.5 py-1.5 text-xs text-ink-2 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
                  >
                    {SORT_FIELD_OPTIONS.map(value => (
                      <option key={value} value={value}>{t(`smartLists.sort_fields.${value}`)}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-ink-2 mb-1 block">{t("smartLists.sections.direction")}</label>
                  <select
                    value={sortDirection}
                    onChange={e => setSortDirection(e.target.value)}
                    className="w-full border border-line rounded-lg px-2.5 py-1.5 text-xs text-ink-2 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
                  >
                    <option value="desc">{t("smartLists.sections.desc")}</option>
                    <option value="asc">{t("smartLists.sections.asc")}</option>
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
                <span>{t("smartLists.sections.columns", { count: selectedColumns.length })}</span>
              </div>
              {openSections.columns ? (
                <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3" />
              ) : (
                <ChevronRight aria-hidden="true" className="w-4 h-4 text-ink-3" />
              )}
            </button>

            {openSections.columns && (
              <div className="p-3.5 border-t border-line">
                <p className="text-[11px] text-ink-3 mb-2">{t("smartLists.sections.columns_hint")}</p>
                <div className="grid grid-cols-2 gap-2">
                  {POPULAR_COLUMNS.map(key => {
                    const isChecked = selectedColumns.includes(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => toggleColumn(key)}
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
                        <span className="truncate">{t(`smartLists.columns.${key}`)}</span>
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
                  <span>{t("smartLists.actions.export")}</span>
                </button>
              )}
              {onDuplicate && (
                <button
                  type="button"
                  onClick={() => onDuplicate(initialData)}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-ink-2 hover:bg-surface-3 rounded-lg transition-colors"
                >
                  <Copy aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                  <span>{t("smartLists.actions.duplicate")}</span>
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  onClick={() => onDelete(initialData)}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-red-400 hover:bg-red-500/10 rounded-lg transition-colors"
                >
                  <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>{t("smartLists.actions.delete")}</span>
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
            {t("common:actions.cancel")}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={!name.trim()}
            className="px-4 py-2 bg-primary text-white text-xs font-semibold rounded-lg hover:bg-[#3b76f6] disabled:opacity-50 transition-colors shadow-sm"
          >
            {isEditing ? t("common:actions.save_changes") : t("smartLists.actions.create")}
          </button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
