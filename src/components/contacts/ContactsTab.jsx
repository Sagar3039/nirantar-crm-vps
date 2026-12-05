import { useState, useEffect, useMemo } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Search, Mail, Phone, MoreHorizontal,
  Trash2, Edit, Download, ArrowUpDown, ArrowUp,
  ArrowDown, X, Plus, Filter, Settings, LayoutGrid, MessageSquare, ExternalLink, History
} from "lucide-react";
import BulkSmsModal from "@/components/contacts/BulkSmsModal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import PhoneInput from "@/components/ui/phone-input";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator,
  DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { exportContactsToCsv, downloadCsvFile } from "@/utils/csvHelper";
import { validateContactForm, addTagsCaseInsensitive, withPendingTag } from "@/utils/validation";
import TagBadge from "@/components/common/TagBadge";
import TagSuggestInput from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import ImportWizard from "@/components/contacts/ImportWizard";
import AddSmartListPanel from "@/components/contacts/AddSmartListPanel";
import { auth } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { _listDocs, _addDoc, _updateDoc, _deleteDoc } from "@/lib/firestoreCrud";
import { listScoped } from "@/lib/tenantScope";
import { loadScopedContacts, newestScopedContacts, searchScopedContacts } from "@/lib/scopedContacts";
import { totalLabel } from "@/lib/accountStatsModel";
import { matchesSmartList } from "@/lib/smartListFilter";
import {
  CONTACT_SORT_OPTIONS, CONTACT_STATUSES, EMPTY_CONTACT_FILTERS, countActiveContactFilters, contactTagOptions,
  filterContacts, sortContacts,
} from "@/lib/contactListModel";
import { stripServerContactFields } from "@/lib/lastActivity";
import { CONTACT_MATCHED } from "@/lib/contactsApi";
import LastActivityCell from "@/components/contacts/LastActivityCell";
import { formatDateTimeInZone, resolveTimeZone, timeZoneAbbr } from "@/lib/localeDefaults";
import useAgencyBranding from "@/components/settings/agency/useAgencyBranding";
import { NativeSelect } from "@/components/app/kit";
import { confirmAction, promptText } from "@/components/app/confirm";
import { createContact, deleteContact, startContactsJob, updateContact } from "@/lib/contactsWrite";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
/** Every contact in reach is listed up to SMALL_ACCOUNT_MAX of them; above that the newest LIST_MAX (filters and search ask Firestore). */
const LIST_MAX = 500;
const BUILT_IN_LISTS = { Leads: "lead", Customers: "customer", Prospects: "prospect", Churned: "churned" };
/** Built-in tabs: these names are state keys (English); their labels are contacts:list.agency.tabs.<name>. */
const BUILT_IN_TABS = ["All", "Leads", "Customers", "Prospects", "Churned"];
const newestFirst = (a, b) => String(b.created_date || "").localeCompare(String(a.created_date || ""));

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
  const { t, i18n } = useTranslation("contacts");
  const lng = i18n.resolvedLanguage || i18n.language || "en";
  const { accountId } = useParams();
  const navigate = useNavigate();
  const [, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  // Times are shown in the agency's own time zone when it has one (Settings → Company), else the viewer's.
  const { agency } = useAgencyBranding(user?.agency_id || null);
  const displayTz = resolveTimeZone(agency?.timezone);
  const tzLabel = timeZoneAbbr(displayTz);
  const [contacts, setContacts] = useState([]);
  const [listInfo, setListInfo] = useState({ total: 0, complete: true, loaded: 0 });
  const [finding, setFinding] = useState(false);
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

  // Quick filters (status, tag, sub-account, has phone / email)
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState(EMPTY_CONTACT_FILTERS);
  const activeFiltersCount = countActiveContactFilters(filters);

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
      const [res, slData] = await Promise.all([
        loadScopedContacts({ preview: LIST_MAX }),
        _listDocs("SmartList", "-created_at", 50)
      ]);
      const data = [...res.contacts].sort(newestFirst);
      setListInfo({ total: res.total, complete: res.complete, loaded: data.length });
      // Last Activity is the server's last_activity_at only (messages and calls): never patched from other activity rows.
      const enriched = data;
      setContacts(enriched);
      setSmartLists(slData || []);
    } catch (err) {
      console.error("Error loading agency contacts:", err);
      toast.error(t("list.toasts.load_failed"));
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

  // More contacts than are listed: the search box, the status lists / filter, the tag and the sub-account filter look
  // through all of them in Firestore, and what they find joins the list (the filters below then apply as usual).
  const findKey = listInfo.complete ? "" : JSON.stringify({
    term: search.trim(),
    status: filters.status !== "all" ? filters.status : BUILT_IN_LISTS[activeSmartList] || null,
    tag: filters.tag !== "all" ? filters.tag : null,
    sub: filters.subAccount !== "all" ? filters.subAccount : null,
  });
  useEffect(() => {
    const spec = findKey ? JSON.parse(findKey) : {};
    if (!spec.term && !spec.status && !spec.tag && !spec.sub) {
      setFinding(false);
      return undefined;
    }
    let off = false;
    setFinding(true);
    const timer = setTimeout(() => {
      // Firestore and the sub-accounts on the VPS (src/lib/scopedContacts.js), merged newest first
      const run = spec.term
        ? searchScopedContacts(spec.term, { max: 200, accountId: spec.sub })
        : newestScopedContacts(LIST_MAX, { status: spec.tag ? null : spec.status, tag: spec.tag, accountId: spec.sub });
      run
        .then((list) => {
          if (off || !list.length) return;
          setContacts(prev => {
            const have = new Set(prev.map(c => c.id));
            const added = list.filter(c => !have.has(c.id));
            return added.length ? [...prev, ...added] : prev;
          });
        })
        .catch((err) => console.warn("Contacts could not be searched:", err?.code || err?.message))
        .finally(() => { if (!off) setFinding(false); });
    }, 300);
    return () => { off = true; clearTimeout(timer); };
  }, [findKey]);

  // Filter contacts
  const filtered = useMemo(() => {
    return filterContacts(contacts, filters).filter(c => {
      // Smart list filter
      if (activeSmartList === "Leads" && c.status !== "lead") return false;
      if (activeSmartList === "Customers" && c.status !== "customer") return false;
      if (activeSmartList === "Prospects" && c.status !== "prospect") return false;
      if (activeSmartList === "Churned" && c.status !== "churned") return false;

      // Custom SmartList (condition groups, and older flat lists, exactly as on the sub-account Contacts page)
      if (activeSmartList !== "All" && !["Leads", "Customers", "Prospects", "Churned"].includes(activeSmartList)) {
        const customSL = smartLists.find(s => s.name === activeSmartList);
        if (customSL && !matchesSmartList(c, customSL)) return false;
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
  }, [contacts, search, activeSmartList, smartLists, filters]);

  // Sort contacts (contacts without a value - never active, no name - go last either way)
  const sorted = useMemo(() => sortContacts(filtered, sortField, sortDirection), [filtered, sortField, sortDirection]);
  const tagOptions = useMemo(() => contactTagOptions(contacts), [contacts]);
  const { tags: knownTags } = useAccountTags(form.sub_account_id || targetAccountId, tagOptions);
  const activeSort = CONTACT_SORT_OPTIONS.find(o => o.field === sortField && o.dir === sortDirection);
  const setFilter = (key, value) => { setFilters(f => ({ ...f, [key]: value })); setPage(1); };
  const openContact = (c) => {
    if (!c?.sub_account_id) {
      toast.error(t("list.agency.no_sub_account"));
      return;
    }
    navigate(`/account/${c.sub_account_id}/contacts/${c.id}`);
  };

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

  // Bulk Actions run on the server, one job per sub-account of the selection (each is tracked under that
  // sub-account's Bulk Actions and its audit log, with a version-history snapshot before the change).
  const runJobs = async (op, params) => {
    const bySub = new Map();
    for (const id of selected) {
      const sub = contacts.find(x => x.id === id)?.sub_account_id || accountId || targetAccountId;
      if (!sub) continue;
      if (!bySub.has(sub)) bySub.set(sub, []);
      bySub.get(sub).push(id);
    }
    if (!bySub.size) return { started: 0, error: new Error(t("list.agency.pick_sub_account")) };
    const results = await Promise.allSettled([...bySub.entries()].map(([sub, ids]) => startContactsJob({ accountId: sub, op, contactIds: ids, params })));
    const failed = results.filter(r => r.status === "rejected");
    return { started: results.length - failed.length, error: failed[0]?.reason || null };
  };

  const handleBulkDelete = async () => {
    if (!selected.length) return;
    const count = selected.length;
    if (await confirmAction({ title: t("list.agency.delete.title", { count }), description: t("list.agency.delete.body"), confirmText: t("list.agency.delete.confirm") })) {
      const ids = [...selected];
      const { started, error } = await runJobs("delete", null);
      if (error && !started) {
        toast.error(error?.message || t("list.agency.delete.failed"), { id: "bulk-del" });
        return;
      }
      setContacts(prev => prev.filter(c => !ids.includes(c.id)));
      setSelected([]);
      (error ? toast.warning : toast.success)(error ? t("list.agency.delete.partial", { error: error.message }) : t("list.agency.delete.started", { count }), { id: "bulk-del" });
    }
  };

  const handleBulkAddTag = async () => {
    if (!selected.length) return;
    const tag = await promptText({ title: t("list.agency.tags.title", { count: selected.length }), label: t("list.agency.tags.label"), description: t("list.agency.tags.description"), placeholder: t("list.agency.tags.placeholder"), confirmText: t("list.agency.tags.confirm") });
    if (!tag || !tag.trim()) return;
    const tags = tag.split(",").map(x => x.trim()).filter(Boolean);
    const ids = [...selected];
    const { started, error } = await runJobs("add_tags", { tags });
    if (error && !started) {
      toast.error(error?.message || t("list.agency.tags.failed"), { id: "bulk-tag" });
      return;
    }
    setContacts(prev => prev.map(c => (ids.includes(c.id) ? { ...c, tags: addTagsCaseInsensitive(tags.join(", "), c.tags || []) } : c)));
    setSelected([]);
    (error ? toast.warning : toast.success)(error ? t("list.agency.tags.partial", { error: error.message }) : t("list.agency.tags.started"), { id: "bulk-tag" });
  };

  const handleExportCsv = () => {
    const target = selected.length > 0 ? contacts.filter(c => selected.includes(c.id)) : sorted;
    if (target.length === 0) return toast.error(t("list.toasts.nothing_to_export"));
    const csv = exportContactsToCsv(target);
    downloadCsvFile(csv, selected.length > 0 ? "selected-contacts.csv" : "agency-contacts.csv");
    toast.success(t("list.toasts.exported", { total: target.length }));
  };

  // Form Open & Save
  const openNew = () => {
    setForm(emptyForm);
    setFormErrors({});
    setTagInput("");
    setEditing(null);
    setShowForm(true);
  };

  const openEdit = (c) => {
    setForm({ ...c, tags: Array.isArray(c.tags) ? c.tags : [] });
    setFormErrors({});
    setTagInput("");
    setEditing(c.id);
    setShowForm(true);
  };

  const handleFormChange = (key, val) => {
    setForm(p => ({ ...p, [key]: val }));
    if (formErrors[key]) {
      setFormErrors(p => { const next = { ...p }; delete next[key]; return next; });
    }
  };

  // Enter / comma / a picked suggestion (TagSuggestInput): the tag as the sub-account spells it.
  const commitTag = (text) => {
    setForm(p => ({ ...p, tags: addTagsCaseInsensitive(text, p.tags || []) }));
    setTagInput("");
  };
  const handleAddTagKey = (e) => {
    if (e.key === "Backspace" && !tagInput && (form.tags || []).length > 0) {
      setForm(p => ({ ...p, tags: p.tags.slice(0, -1) }));
    }
  };

  const removeTag = (tag) => {
    setForm(p => ({ ...p, tags: (p.tags || []).filter(x => x !== tag) }));
  };

  const handleSave = async () => {
    const { isValid, errors } = validateContactForm(form);
    if (!isValid) {
      setFormErrors(errors);
      toast.error(t("list.toasts.fill_required"));
      return;
    }
    setSaving(true);
    try {
      // The edit form holds the whole contact: never send back the server-kept last activity (a stale copy would
      // move it back, and the rules refuse it anyway).
      const payload = stripServerContactFields({
        ...form,
        // A tag still typed in the tag box (not confirmed with Enter) is saved too.
        tags: withPendingTag(form.tags, tagInput, knownTags),
        first_name: form.first_name.trim(),
        last_name: (form.last_name || "").trim(),
        email: (form.email || "").trim(),
        phone: (form.phone || "").trim(),
        company: (form.company || "").trim()
      });
      if (editing) {
        await updateContact(form.sub_account_id || contacts.find((c) => c.id === editing)?.sub_account_id, editing, payload);
        toast.success(t("list.agency.updated"));
      } else {
        if (!targetAccountId) {
          toast.error(t("list.agency.choose_contact_account"));
          setSaving(false);
          return;
        }
        const currentUser = auth.currentUser;
        const saved = await createContact(targetAccountId, {
          ...payload,
          sub_account_id: targetAccountId,
          agency_id: targetSubAccount?.agency_id || null,
          created_date: new Date().toISOString(),
          created_source: "manual",
          created_by_id: currentUser?.uid || "crm_user",
          created_by_name: currentUser?.displayName || currentUser?.email || "CRM UI"
        });
        // The server applies the duplicate rule (email first, then phone): the contact may be an existing one.
        const matched = saved?.[CONTACT_MATCHED];
        if (matched === "email") toast.info(t("list.toasts.matched_email"), { duration: 8000 });
        else if (matched === "phone") toast.info(t("list.toasts.matched_phone"), { duration: 8000 });
        else toast.success(t("list.toasts.created"));
      }
      setTagInput("");
      setShowForm(false);
      load();
    } catch (err) {
      console.error("Save error:", err);
      toast.error(t("list.agency.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    if (await confirmAction({ title: t("list.agency.delete_one.title"), description: t("list.agency.delete_one.body"), confirmText: t("list.agency.delete_one.confirm") })) {
      await deleteContact(contacts.find((c) => c.id === id)?.sub_account_id, id);
      toast.success(t("list.agency.delete_one.done"));
      load();
    }
  };

  const handleSaveSmartList = async (listData) => {
    try {
      if (listData?.id) {
        await _updateDoc("SmartList", listData.id, listData, { accountId: smartLists.find((s) => s.id === listData.id)?.sub_account_id || null });
        setSmartLists(p => p.map(s => s.id === listData.id ? { ...s, ...listData } : s));
        toast.success(t("list.smart.updated", { name: listData.name }));
      } else {
        if (!targetAccountId) {
          toast.error(t("list.agency.choose_list_account"));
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
        toast.success(t("list.smart.created", { name: listData.name }));
      }
      setShowAddSmartListModal(false);
      setEditingSmartList(null);
    } catch (e) {
      toast.error(t("list.smart.save_failed"));
    }
  };

  return (
    <div className="flex flex-col bg-surface-1">
      {/* Top Header: Contacts Title and Actions */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-line">
        <div className="flex items-center gap-4">
          <h2 className="text-2xl font-semibold text-ink tracking-tight">{t("list.page.title")}</h2>
          <span className="bg-blue-500/10 text-blue-400 text-sm font-semibold px-3 py-1 rounded-full border border-blue-500/30">
            {t("list.agency.badge", { total: listInfo.complete ? formatNumber(contacts.length) : totalLabel({ ...listInfo, contacts }) })}
          </span>
        </div>
        <div className="flex items-center gap-3">
          {!accountId && (
            <NativeSelect
              size="sm"
              className="w-56"
              aria-label={t("list.agency.target.label")}
              value={targetAccountId}
              onChange={(e) => setTargetAccountId(e.target.value)}
            >
              <option value="">{t("list.agency.target.choose")}</option>
              {subAccounts.map((sa) => <option key={sa.id} value={sa.id}>{sa.name || sa.id}</option>)}
            </NativeSelect>
          )}
          <Button variant="outline" size="sm" disabled={!targetAccountId} title={targetAccountId ? undefined : t("list.agency.target.first")} onClick={() => setShowImportWizard(true)} className="h-9 px-4 text-blue-400 border-primary hover:bg-blue-500/10 font-medium rounded-md shadow-sm">
            <Download aria-hidden="true" className="w-4 h-4 mr-2" /> {t("common:actions.import")}
          </Button>
          <Button size="sm" disabled={!targetAccountId} title={targetAccountId ? undefined : t("list.agency.target.first")} onClick={openNew} className="h-9 px-4 bg-primary hover:bg-[#3b76f6] text-white font-medium rounded-md shadow-sm">
            <Plus aria-hidden="true" className="w-4 h-4 mr-1.5" /> {t("list.actions.add")}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button aria-label={t("list.agency.more")} variant="ghost" size="icon" className="h-9 w-9 text-ink-3 rounded-md hover:bg-surface-3">
                <MoreHorizontal aria-hidden="true" className="w-5 h-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onSelect={handleExportCsv} disabled={sorted.length === 0} className="cursor-pointer gap-2">
                <Download aria-hidden="true" className="h-4 w-4 text-ink-3" />
                {selected.length > 0 ? t("list.agency.export_selected", { count: selected.length }) : t("list.agency.export_shown", { count: sorted.length })}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSearchParams({ tab: "custom-fields" })} className="cursor-pointer gap-2">
                <Settings aria-hidden="true" className="h-4 w-4 text-ink-3" /> {t("list.agency.custom_fields")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSearchParams({ tab: "bulk-actions" })} className="cursor-pointer gap-2">
                <History aria-hidden="true" className="h-4 w-4 text-ink-3" /> {t("list.agency.bulk_history")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Smart Lists Secondary Tabs */}
      <div className="flex items-center px-6 border-b border-line overflow-x-auto bg-surface-2/50">
        {[...BUILT_IN_TABS, ...smartLists.map(sl => sl.name)].map(tab => (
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
            {BUILT_IN_TABS.includes(tab) ? t(`list.agency.tabs.${tab.toLowerCase()}`) : tab}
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
          {t("list.agency.add_smart_list")}
        </button>
      </div>

      {/* Toolbar: Filters, Search */}
      <div className="flex items-center justify-between px-6 py-3 border-b border-line bg-surface-1">
        <div className="flex items-center gap-3">
          <Button
            variant="outline"
            size="sm"
            aria-expanded={showFilters}
            aria-controls="agency-contact-filters"
            onClick={() => setShowFilters(v => !v)}
            className={cn("h-9 px-3 text-ink-2 border-line-2 font-medium rounded-md shadow-sm", activeFiltersCount > 0 && "border-primary/40 text-blue-300")}
          >
            <Filter aria-hidden="true" className="w-4 h-4 mr-2 text-ink-3" />
            {t("list.toolbar.filters")}
            {activeFiltersCount > 0 && (
              <span className="ml-1.5 rounded-full bg-primary/20 px-1.5 text-[11px] leading-4 tabular-nums text-blue-300">{activeFiltersCount}</span>
            )}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="h-9 px-3 text-ink-2 border-line-2 font-medium rounded-md shadow-sm">
                <ArrowUpDown aria-hidden="true" className="w-4 h-4 mr-2 text-ink-3" />
                <span className="text-ink-3">{t("list.sort.label")}</span>&nbsp;{activeSort ? t(`list.agency.sort.${activeSort.key}`, { defaultValue: activeSort.label }) : t("list.sort.custom")}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuLabel>{t("list.agency.sort.title")}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={activeSort?.key || ""}
                onValueChange={(key) => {
                  const opt = CONTACT_SORT_OPTIONS.find(o => o.key === key);
                  if (!opt) return;
                  setSortField(opt.field);
                  setSortDirection(opt.dir);
                  setPage(1);
                }}
              >
                {CONTACT_SORT_OPTIONS.map(opt => (
                  <DropdownMenuRadioItem key={opt.key} value={opt.key} className="cursor-pointer">{t(`list.agency.sort.${opt.key}`, { defaultValue: opt.label })}</DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="flex items-center gap-6">
          <div className="relative w-[300px]">
            <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-3" />
            <Input
              type="search"
              aria-label={t("list.search.label")}
              placeholder={t("list.agency.search_placeholder")}
              className="pl-9 h-9 bg-surface-1 border-line-2 focus-visible:ring-[#2563eb] text-sm rounded-md shadow-sm"
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(1); }}
            />
          </div>
          <button
            type="button"
            onClick={() => setSearchParams({ tab: "custom-fields" })}
            className="flex items-center gap-2 text-[14px] font-semibold text-ink-2 hover:text-ink"
          >
            <Settings aria-hidden="true" className="w-4 h-4" />
            {t("list.agency.manage_fields")}
          </button>
        </div>
      </div>

      {/* Quick filters */}
      {showFilters && (
        <div id="agency-contact-filters" className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2/60 px-6 py-2.5">
          <label className="inline-flex h-8 items-center gap-2 rounded-lg border border-line-2 bg-surface-1 pl-2.5 pr-1 text-[12.5px]">
            <span className="text-ink-3">{t("list.agency.filters.status")}</span>
            <select value={filters.status} onChange={e => setFilter("status", e.target.value)} className="h-7 rounded-md bg-transparent pr-1 font-medium capitalize text-ink focus-visible:outline-none">
              <option value="all">{t("list.agency.filters.any")}</option>
              {CONTACT_STATUSES.map(s => <option key={s} value={s}>{t(`list.contact_types.${s}`, { defaultValue: s.charAt(0).toUpperCase() + s.slice(1) })}</option>)}
            </select>
          </label>
          <label className="inline-flex h-8 items-center gap-2 rounded-lg border border-line-2 bg-surface-1 pl-2.5 pr-1 text-[12.5px]">
            <span className="text-ink-3">{t("list.agency.filters.tag")}</span>
            <select value={filters.tag} onChange={e => setFilter("tag", e.target.value)} className="h-7 max-w-[180px] rounded-md bg-transparent pr-1 font-medium text-ink focus-visible:outline-none">
              <option value="all">{t("list.agency.filters.any")}</option>
              {tagOptions.map(tag => <option key={tag} value={tag}>{tag}</option>)}
            </select>
          </label>
          {!accountId && subAccounts.length > 1 && (
            <label className="inline-flex h-8 items-center gap-2 rounded-lg border border-line-2 bg-surface-1 pl-2.5 pr-1 text-[12.5px]">
              <span className="text-ink-3">{t("list.agency.filters.sub_account")}</span>
              <select value={filters.subAccount} onChange={e => setFilter("subAccount", e.target.value)} className="h-7 max-w-[200px] rounded-md bg-transparent pr-1 font-medium text-ink focus-visible:outline-none">
                <option value="all">{t("list.agency.filters.any")}</option>
                {subAccounts.map(sa => <option key={sa.id} value={sa.id}>{sa.name || sa.id}</option>)}
              </select>
            </label>
          )}
          <label className="inline-flex h-8 cursor-pointer select-none items-center gap-2 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[12.5px] text-ink-2">
            <input type="checkbox" checked={filters.hasPhone} onChange={e => setFilter("hasPhone", e.target.checked)} className="h-3.5 w-3.5 cursor-pointer rounded border-line-2 accent-[#2563eb]" />
            {t("list.agency.filters.has_phone")}
          </label>
          <label className="inline-flex h-8 cursor-pointer select-none items-center gap-2 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[12.5px] text-ink-2">
            <input type="checkbox" checked={filters.hasEmail} onChange={e => setFilter("hasEmail", e.target.checked)} className="h-3.5 w-3.5 cursor-pointer rounded border-line-2 accent-[#2563eb]" />
            {t("list.agency.filters.has_email")}
          </label>
          {activeFiltersCount > 0 && (
            <Button variant="ghost" size="sm" className="ml-auto" onClick={() => { setFilters(EMPTY_CONTACT_FILTERS); setPage(1); }}>
              {t("list.chips.clear")}
            </Button>
          )}
        </div>
      )}

      {/* Bulk Actions Bar if selected */}
      {selected.length > 0 && (
        <div className="flex items-center justify-between px-6 py-3 bg-blue-500/10 border-b border-blue-500/30">
          <div className="flex items-center gap-4">
            <span className="text-sm font-semibold text-blue-300">
              {t("list.agency.selected", { count: selected.length })}
            </span>
            <div className="h-4 w-px bg-blue-500/25" />
            <button
              onClick={() => setShowBulkSmsModal(true)}
              className="text-sm font-semibold text-blue-400 hover:underline flex items-center gap-1"
            >
              <MessageSquare aria-hidden="true" className="w-4 h-4" /> {t("list.bulk.menu.send_sms")}
            </button>
            <button onClick={handleBulkAddTag} className="text-sm font-medium text-blue-300 hover:underline">{t("list.agency.add_tag")}</button>
            <button onClick={handleExportCsv} className="text-sm font-medium text-blue-300 hover:underline">{t("common:actions.export")}</button>
            <button onClick={handleBulkDelete} className="text-sm font-medium text-red-400 hover:underline">{t("common:actions.delete")}</button>
          </div>
          <button onClick={() => setSelected([])} className="text-sm font-medium text-blue-300 hover:underline">{t("list.agency.clear_selection")}</button>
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
                  { label: t("list.agency.columns.name"), key: "name" },
                  { label: t("list.agency.columns.phone"), key: "phone" },
                  { label: t("list.agency.columns.email"), key: "email" },
                  { label: t("list.agency.columns.company"), key: "company" },
                  { label: t("list.agency.columns.created", { zone: tzLabel }), key: "created_date" },
                  { label: t("list.agency.columns.last_activity", { zone: tzLabel }), key: "last_activity" },
                  { label: t("list.agency.columns.tags"), key: "tags" }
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
                    <td className="px-4 py-4 text-ink-2 whitespace-nowrap">
                      {formatDateTimeInZone(c.created_date || c.created_at, displayTz, lng === "en" ? undefined : { locale: lng }) || "—"}
                    </td>
                    <td className="px-4 py-4 text-ink-2 whitespace-nowrap">
                      <LastActivityCell contact={c} timeZone={displayTz} emptyClassName="text-ink-3" />
                    </td>
                    <td className="px-4 py-4">
                      <div className="flex flex-wrap gap-1.5">
                        {c.tags?.map(tag => (
                          <TagBadge
                            key={tag}
                            tag={tag}
                            showParent={true}
                            size="xs"
                          />
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-4 text-right">
                       <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button aria-label={t("list.agency.row.more", { name: `${c.first_name || ""} ${c.last_name || ""}`.trim() || t("list.agency.row.contact") })} variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-ink-2 hover:bg-surface-3">
                              <MoreHorizontal aria-hidden="true" className="w-5 h-5" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-44 shadow-lg rounded-xl border-line">
                            <DropdownMenuItem onSelect={() => openContact(c)} disabled={!c.sub_account_id} className="font-medium text-ink-2 cursor-pointer"><ExternalLink aria-hidden="true" className="w-4 h-4 mr-2 text-ink-3" /> {t("list.agency.row.open")}</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => openEdit(c)} className="font-medium text-ink-2 cursor-pointer"><Edit aria-hidden="true" className="w-4 h-4 mr-2 text-ink-3" /> {t("common:actions.edit")}</DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => handleDelete(c.id)} className="font-medium text-red-400 cursor-pointer"><Trash2 aria-hidden="true" className="w-4 h-4 mr-2" /> {t("common:actions.delete")}</DropdownMenuItem>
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
          {sorted.length > 0 ? t("list.agency.pager.showing", { start: (page - 1) * pageSize + 1, end: Math.min(page * pageSize, sorted.length), total: sorted.length }) : finding ? t("list.agency.pager.searching") : t("list.agency.pager.zero")}
          {!listInfo.complete && !loading && (
            <span className="ml-2 font-normal">
              {finding && sorted.length > 0 ? `${t("list.agency.pager.searching")} ` : ""}
              {t("list.agency.pager.partial", { loaded: formatNumber(listInfo.loaded), total: totalLabel({ ...listInfo, contacts }), max: LIST_MAX })}
            </span>
          )}
        </span>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-medium text-ink-3">{t("list.agency.pager.rows")}</span>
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
            <Button variant="outline" size="sm" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} className="h-8 px-3 text-[13px] border-line-2">{t("list.agency.pager.prev")}</Button>
            <Button variant="outline" size="sm" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="h-8 px-3 text-[13px] border-line-2">{t("common:actions.next")}</Button>
          </div>
        </div>
      </div>

      {/* Add / Edit Contact Form Dialog (Re-used from original) */}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-lg rounded-xl p-6 bg-surface-1 shadow-2xl border-line">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold text-ink">{editing ? t("list.agency.form.edit") : t("list.agency.form.new")}</DialogTitle>
            {!editing && !accountId && targetAccountId && (
              <p className="text-[12.5px] text-ink-3">{t("list.agency.form.adding_to", { name: subAccountName(targetAccountId) || t("list.agency.form.selected_account") })}</p>
            )}
          </DialogHeader>
          <div className="grid grid-cols-2 gap-5 py-4">
             <div>
               <Label className="text-sm font-semibold text-ink-2">{t("list.add.fields.first_name")} <span className="text-red-400" aria-hidden="true">*</span></Label>
               <Input value={form.first_name} onChange={e => handleFormChange("first_name", e.target.value)} className={cn("mt-1.5 h-10 border-line-2", formErrors.first_name ? "border-red-500" : "")} />
             </div>
             <div>
               <Label className="text-sm font-semibold text-ink-2">{t("list.add.fields.last_name")}</Label>
               <Input value={form.last_name} onChange={e => handleFormChange("last_name", e.target.value)} className="mt-1.5 h-10 border-line-2" />
             </div>
             <div className="col-span-2">
               <Label className="text-sm font-semibold text-ink-2">{t("list.agency.form.email")}</Label>
               <Input inputMode="email" spellCheck={false} value={form.email} onChange={e => handleFormChange("email", e.target.value)} className={cn("mt-1.5 h-10 border-line-2", formErrors.email ? "border-red-500" : "")} />
             </div>
             <div className="col-span-2 sm:col-span-1">
               <Label className="text-sm font-semibold text-ink-2">{t("list.agency.form.phone")}</Label>
               <PhoneInput
                 value={form.phone}
                 onChange={e => handleFormChange("phone", e.target.value)}
                 className="mt-1.5"
                 error={Boolean(formErrors.phone)}
               />
             </div>
             <div className="col-span-2 sm:col-span-1">
               <Label className="text-sm font-semibold text-ink-2">{t("list.add.fields.company")}</Label>
               <Input value={form.company} onChange={e => handleFormChange("company", e.target.value)} className="mt-1.5 h-10 border-line-2" />
             </div>
             <div className="col-span-2">
               <Label className="text-sm font-semibold text-ink-2">{t("list.add.fields.tags")}</Label>
               <div className="flex flex-wrap gap-2 my-2">
                 {(form.tags || []).map(tag => (
                   <span key={tag} className="flex items-center gap-1 text-[13px] font-medium bg-surface-3 text-ink-2 px-2.5 py-1 rounded-md border border-line">
                     {tag} <button aria-label={t("list.agency.form.remove_tag")} type="button" onClick={() => removeTag(tag)}><X aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 hover:text-ink" /></button>
                   </span>
                 ))}
               </div>
               <TagSuggestInput as={Input} aria-label={t("list.agency.form.add_tag")} value={tagInput} onChange={setTagInput} onCommit={commitTag} suggestions={knownTags} exclude={form.tags || []} onKeyDown={handleAddTagKey} placeholder={t("list.agency.form.tag_placeholder")} className="mt-1.5" inputClassName="h-10 border-line-2" />
             </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowForm(false)} className="rounded-md font-semibold">{t("common:actions.cancel")}</Button>
            <Button onClick={handleSave} disabled={saving} className="bg-primary hover:bg-[#3b76f6] text-white rounded-md font-semibold px-6">{saving ? t("list.agency.form.saving") : t("common:actions.save")}</Button>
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
          contacts={listInfo.complete ? contacts : []}
          availableTags={listInfo.complete ? undefined : tagOptions}
          onSave={handleSaveSmartList}
          onClose={() => {
            setShowAddSmartListModal(false);
            setEditingSmartList(null);
          }}
          onDelete={editingSmartList ? async () => {
            if (!(await confirmAction({ title: t("list.smart.delete_title", { name: editingSmartList.name }), description: t("list.smart.delete_body"), confirmText: t("list.smart.delete_confirm") }))) return;
            await _deleteDoc("SmartList", editingSmartList.id, { accountId: editingSmartList.sub_account_id || null });
            setSmartLists(p => p.filter(s => s.id !== editingSmartList.id));
            if (activeSmartList === editingSmartList.name) setActiveSmartList("All");
            setShowAddSmartListModal(false);
            setEditingSmartList(null);
            toast.success(t("list.smart.deleted"));
          } : undefined}
        />
      )}
    </div>
  );
}
