import { useState, useMemo, useEffect, useRef } from "react";
import CustomFieldControl from "@/components/customFields/CustomFieldControl";
import { defaultCustomValues } from "@/lib/customFieldTypes";
import CompanyLists from "@/components/contacts/companies/CompanyLists";
import { CONTACT_COUNTRY_OPTIONS, withValue } from "@/lib/contactLocationOptions";
import { repeatsCompanyField } from "@/lib/companyListModel";
import {
  Building2,
  Search,
  Plus,
  Users,
  Phone,
  Globe,
  MapPin,
  ChevronRight,
  X,
  Check,
  Edit3,
  ExternalLink,
  List,
  LayoutGrid,
  Mail,
  UserPlus,
  Trash2,
  Eye,
  Download, Upload } from "lucide-react";
import { toast } from "sonner";
import PhoneInput from "@/components/ui/phone-input";
import { requestDialer } from "@/lib/dialerStore";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { SkeletonCards, SkeletonInline, SkeletonTable } from "@/components/ui/skeleton";
import { Section, EmptyState, Toolbar, Segmented, StatCard, StatGrid, Pagination } from "@/components/app/kit";
import ImportCompaniesModal from "@/components/contacts/ImportCompaniesModal";
import { fetchCompactContacts } from "@/lib/contactsServer";
import { pgListCompanies, pgGetContact } from "@/lib/contactsApi";
import { createCompany, deleteCompany, updateCompany, updateContact } from "@/lib/contactsWrite";
import ImportCompanyConfirmModal from "@/components/contacts/ImportCompanyConfirmModal";
import {
  parseCompaniesCsv,
  exportCompaniesToCsv,
  downloadCsvFile
} from "@/utils/csvHelper";
import { confirmAction } from "@/components/app/confirm";
import { importCompaniesOnServer } from "@/lib/companyImport";
import { topIndustry } from "@/lib/contactListModel";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";
import { CompanyFilters, CompanySort, CompanyColumns } from "@/components/contacts/companies/CompanyListControls";
import { COMPANY_COLUMNS, applyCompanyFilters, activeRuleCount, sortCompanies, nextSort, normalizeColumns, companyKey, companyValue } from "@/lib/companyListModel";

/** At most this many contacts in a pick list; the rest are found by typing. */
const PICK_MAX = 100;
const PAGE_SIZES = [25, 50, 100];
/** Optional columns shown as plain text (the first six have their own cells). */
const PLAIN_COLUMNS = ["industry", "address", "city", "state", "country", "postal_code", "description", "created_at"];

const contactText = (c) => `${c.first_name || ""} ${c.last_name || ""} ${c.email || ""} ${c.phone || ""} ${c.company || ""}`.toLowerCase();

/** The contacts a pick list shows for what was typed: chosen ones first, at most PICK_MAX. */
function pickable(list, text, chosen = []) {
  const q = text.trim().toLowerCase();
  const picked = new Set(chosen);
  const first = [];
  const rest = [];
  for (const c of list) {
    if (picked.has(c.id)) { if (first.length < PICK_MAX) first.push(c); } else if (rest.length < PICK_MAX && (!q || contactText(c).includes(q))) rest.push(c);
  }
  return [...first, ...rest].slice(0, PICK_MAX);
}

export default function CompaniesView({
  accountId,
  contacts: givenContacts = [],
  onOpenCompany,
  onRefresh,
  // The sub-account has too many contacts to load in full: their names and companies come compact from the server.
  large = false,
  version = 0,
  // Settings > Custom Fields of object Company ("Business"): shown in the Add / Edit Business window.
  companyFields = [],
}) {
  const { t } = useTranslation("contacts");
  const navigate = useNavigate();
  const [compact, setCompact] = useState({ rows: [], loading: large, done: 0, total: 0, error: "" });
  const [compactReload, setCompactReload] = useState(0);
  useEffect(() => {
    if (!large || !accountId) return undefined;
    let alive = true;
    setCompact((p) => ({ ...p, loading: true, error: "" }));
    fetchCompactContacts(accountId, { spec: {}, onProgress: (done, total) => { if (alive) setCompact((p) => ({ ...p, done, total })); } })
      .then((rows) => { if (alive) setCompact({ rows, loading: false, done: rows.length, total: rows.length, error: "" }); })
      .catch((err) => { if (alive) setCompact((p) => ({ ...p, loading: false, error: err?.message || t("companies.view.load_failed") })); });
    return () => { alive = false; };
  }, [large, accountId, version, compactReload]);
  const contacts = large ? compact.rows : givenContacts;
  const grouping = large && compact.loading && !compact.rows.length; // the companies are not known yet
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZES[0]);
  const [assignSearch, setAssignSearch] = useState("");
  const [linkSearch, setLinkSearch] = useState("");
  const [search, setSearch] = useState("");
  const [industryFilter, setIndustryFilter] = useState("all");
  // Filters (rules matched all / any), sort by any column, the column chooser and row selection.
  const [rules, setRules] = useState([]);
  const [ruleMatch, setRuleMatch] = useState("all");
  const [sort, setSort] = useState(null);
  const columnsKey = `companies.columns.${accountId || "default"}`;
  const [columns, setColumnsState] = useState(() => {
    try { return normalizeColumns(JSON.parse(localStorage.getItem(columnsKey) || "null")); } catch { return normalizeColumns(null); }
  });
  const setColumns = (next) => {
    const list = normalizeColumns(next);
    setColumnsState(list);
    try { localStorage.setItem(columnsKey, JSON.stringify(list)); } catch { /* private mode */ }
  };
  const show = (key) => columns.includes(key);
  const [selected, setSelected] = useState(() => new Set());
  const [viewMode, setViewMode] = useState("table"); // 'table' | 'cards'
  const [selectedCompanyDrawer, setSelectedCompanyDrawer] = useState(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingBusiness, setEditingBusiness] = useState(null);
  const [showAddContactModal, setShowAddContactModal] = useState(null); // businessName

  // Import / Export State
  const fileInputRef = useRef(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importHistory, setImportHistory] = useState([]);
  const [csvPreview, setCsvPreview] = useState(null); // { companies, fileName, startedAt }
  const [csvImporting, setCsvImporting] = useState(false);

  // Database Companies from 'Company' collection
  const [dbCompanies, setDbCompanies] = useState([]);
  const [loadingDbCompanies, setLoadingDbCompanies] = useState(false);

  const fetchDbCompanies = async () => {
    if (!accountId) return;
    try {
      setLoadingDbCompanies(true);
      const items = await pgListCompanies(accountId);
      setDbCompanies(items);
      return items;
    } catch (err) {
      console.error("Failed to load Company collection:", err);
      return null;
    } finally {
      setLoadingDbCompanies(false);
    }
  };

  useEffect(() => {
    fetchDbCompanies();
  }, [accountId]);

  // Form state for Add/Edit Business Modal
  const [bForm, setBForm] = useState({
    name: "",
    website: "",
    phone: "",
    email: "",
    industry: "",
    address: "",
    city: "",
    state: "",
    postal_code: "",
    country: "",
    selectedContactIds: [],
  });
  const [saving, setSaving] = useState(false);
  // Escape closes the form, else the company panel (unless something on top, a menu or a confirmation, took the key).
  useEffect(() => {
    if (!showAddModal && !selectedCompanyDrawer) return undefined;
    const onKey = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      if (showAddModal) setShowAddModal(false);
      else setSelectedCompanyDrawer(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [showAddModal, selectedCompanyDrawer]);
  // A custom field that repeats one of the form's own inputs ("Business Website") shows only when it holds something.
  const formCompanyFields = companyFields.filter((cf) => !repeatsCompanyField(cf) || String(editingBusiness?.custom_fields?.[cf.id] ?? "") !== "");

  // Group contacts by Business / Company + Firestore Company collection
  const businessList = useMemo(() => {
    const map = new Map();

    // 1. First add all companies from 'Company' collection
    dbCompanies.forEach((comp) => {
      const bName = (comp.name || comp.company || comp.business_name || "").trim();
      if (!bName) return;
      const key = bName.toLowerCase();
      map.set(key, {
        id: comp.id,
        name: bName,
        contacts: [],
        website: comp.website || "",
        phone: comp.business_phone || comp.phone || "",
        email: comp.business_email || comp.email || "",
        address: comp.address || comp.street_address || "",
        city: comp.city || "",
        state: comp.state || "",
        country: comp.country || "",
        postal_code: comp.postal_code || "",
        industry: comp.industry || "",
        description: comp.description || "",
        domain: comp.domain || "",
        custom_fields: comp.custom_fields || {},
        created_at: comp.created_at || comp.created_date || "",
        isFromDb: true,
      });
    });

    // 2. Attach contacts and discover any companies existing only on contacts
    contacts.forEach((c) => {
      const bName = (c.company || c.business_name || "").trim();
      if (!bName) return;
      const key = bName.toLowerCase();

      let existing = map.get(key);
      if (!existing) {
        existing = {
          name: bName,
          contacts: [],
          website: c.website || "",
          phone: c.business_phone || c.phone || "",
          email: c.business_email || c.email || "",
          address: c.address || c.street_address || "",
          city: c.city || "",
          state: c.state || "",
          country: c.country || "",
          postal_code: c.postal_code || "",
          industry: c.industry || "",
        };
        map.set(key, existing);
      }

      existing.contacts.push(c);

      // Inherit details if missing
      if (!existing.website && c.website) existing.website = c.website;
      if (!existing.phone && (c.business_phone || c.phone)) existing.phone = c.business_phone || c.phone;
      if (!existing.email && (c.business_email || c.email)) existing.email = c.business_email || c.email;
      if (!existing.address && (c.address || c.street_address)) existing.address = c.address || c.street_address;
      if (!existing.city && c.city) existing.city = c.city;
      if (!existing.state && c.state) existing.state = c.state;
      if (!existing.industry && c.industry) existing.industry = c.industry;
    });

    return Array.from(map.values()).sort((a, b) => b.contacts.length - a.contacts.length);
  }, [contacts, dbCompanies]);

  // Unique industries for filter
  const industries = useMemo(() => {
    const set = new Set();
    businessList.forEach((b) => {
      if (b.industry?.trim()) set.add(b.industry.trim());
    });
    return Array.from(set).sort();
  }, [businessList]);

  // Filter businesses by search & industry
  const filteredBusinesses = useMemo(() => {
    const searched = businessList.filter((b) => {
      if (industryFilter !== "all" && b.industry?.toLowerCase() !== industryFilter.toLowerCase()) {
        return false;
      }
      if (!search.trim()) return true;
      const q = search.trim().toLowerCase();
      if (b.name.toLowerCase().includes(q)) return true;
      if (b.industry?.toLowerCase().includes(q)) return true;
      if (b.city?.toLowerCase().includes(q)) return true;
      if (b.state?.toLowerCase().includes(q)) return true;
      if (b.contacts.some((c) => `${c.first_name || ""} ${c.last_name || ""} ${c.email || ""}`.toLowerCase().includes(q))) {
        return true;
      }
      return false;
    });
    return sortCompanies(applyCompanyFilters(searched, rules, ruleMatch), sort);
  }, [businessList, search, industryFilter, rules, ruleMatch, sort]);
  const filtering = Boolean(search.trim()) || industryFilter !== "all" || activeRuleCount(rules) > 0;

  useEffect(() => { setPage(1); }, [search, industryFilter, pageSize, rules, ruleMatch, sort]);
  // Selection keeps only companies still in the filtered list.
  useEffect(() => {
    setSelected((prev) => {
      if (!prev.size) return prev;
      const keep = new Set(filteredBusinesses.map(companyKey));
      const next = new Set([...prev].filter((k) => keep.has(k)));
      return next.size === prev.size ? prev : next;
    });
  }, [filteredBusinesses]);
  const pagedBusinesses = filteredBusinesses.slice((page - 1) * pageSize, page * pageSize);

  // Metrics
  const metrics = useMemo(() => {
    const totalBiz = businessList.length;
    const totalContactsLinked = businessList.reduce((acc, b) => acc + b.contacts.length, 0);
    const avgContacts = totalBiz > 0 ? (totalContactsLinked / totalBiz).toFixed(1) : 0;
    return { totalBiz, totalContactsLinked, avgContacts, topIndustry: topIndustry(businessList, t("companies.view.stats.general")) };
  }, [businessList, t]);

  // Contacts without any company
  const unlinkedContacts = useMemo(() => {
    return contacts.filter((c) => !(c.company || c.business_name || "").trim());
  }, [contacts]);

  /**
   * Links a contact to a company. The company link (name) is always written; company details
   * (website, address, ...) only fill fields the contact has left empty, so a contact's own data
   * is never overwritten by the company's.
   */
  const linkContactToCompany = async (contactId, companyName, details = {}, companyId = null) => {
    const fromApi = await pgGetContact(accountId, contactId).catch(() => null);
    const current = fromApi || contacts.find((c) => c.id === contactId) || {};
    const isEmpty = (v) => !String(v ?? "").trim();
    const patch = { company: companyName, business_name: companyName, updated_at: new Date().toISOString() };
    if (companyId) patch.company_id = companyId;
    for (const [field, raw] of Object.entries(details)) {
      const value = String(raw ?? "").trim();
      if (!value) continue;
      const own = field === "address" ? current.address || current.street_address : current[field];
      if (isEmpty(own)) patch[field] = value;
    }
    await updateContact(accountId, contactId, patch);
  };

  // Open modal for creating new business
  const handleOpenAddModal = () => {
    setBForm({
      name: "",
      website: "",
      phone: "",
      email: "",
      industry: "",
      address: "",
      city: "",
      state: "",
      postal_code: "",
      country: "",
      description: "",
      domain: "",
      custom_fields: defaultCustomValues(companyFields),
      selectedContactIds: [],
    });
    setEditingBusiness(null);
    setShowAddModal(true);
  };

  // Open modal for editing business
  const handleOpenEditModal = (b) => {
    setEditingBusiness(b);
    setBForm({
      name: b.name,
      website: b.website || "",
      phone: b.phone || "",
      email: b.email || "",
      industry: b.industry || "",
      address: b.address || "",
      city: b.city || "",
      state: b.state || "",
      postal_code: b.postal_code || "",
      country: b.country || "",
      description: b.description || "",
      domain: b.domain || "",
      custom_fields: { ...(b.custom_fields || {}) },
      selectedContactIds: b.contacts.map((c) => c.id),
    });
    setShowAddModal(true);
  };

  // Save Add/Edit Business
  const handleSaveBusiness = async (e, { another = false } = {}) => {
    e?.preventDefault();
    const bName = bForm.name.trim();
    if (!bName) {
      toast.error(t("companies.view.name_required"));
      return;
    }

    setSaving(true);
    try {
      const now = new Date().toISOString();
      const updates = {
        company: bName,
        business_name: bName,
        website: bForm.website.trim(),
        business_phone: bForm.phone.trim(),
        business_email: bForm.email.trim(),
        industry: bForm.industry.trim(),
        address: bForm.address.trim(),
        city: bForm.city.trim(),
        state: bForm.state.trim(),
        postal_code: bForm.postal_code.trim(),
        country: bForm.country.trim(),
        description: (bForm.description || "").trim(),
        domain: (bForm.domain || "").trim(),
        updated_at: now,
      };

      // Also create or update record in Company collection
      let companyId = editingBusiness?.id || null;
      try {
        if (editingBusiness?.id) {
          await updateCompany(accountId, editingBusiness.id, {
            name: bName,
            sub_account_id: accountId,
            ...updates,
            ...(companyFields.length ? { custom_fields: bForm.custom_fields || {} } : {}),
          });
        } else {
          const created = await createCompany(accountId, {
            name: bName,
            sub_account_id: accountId,
            ...updates,
            ...(companyFields.length ? { custom_fields: bForm.custom_fields || {} } : {}),
            created_at: now,
          });
          companyId = created.id;
        }
      } catch (companyErr) {
        console.warn("Company collection write:", companyErr);
        throw companyErr; // never "added" when it was not saved
      }

      // Company details only fill empty contact fields; the company link is always written.
      const contactDetails = {
        website: updates.website,
        business_phone: updates.business_phone,
        business_email: updates.business_email,
        industry: updates.industry,
        address: updates.address,
        city: updates.city,
        state: updates.state,
        postal_code: updates.postal_code,
        country: updates.country,
      };

      // Update selected contacts in Contact collection
      const targetContactIds = bForm.selectedContactIds;
      if (targetContactIds.length > 0) {
        await Promise.all(targetContactIds.map((cid) => linkContactToCompany(cid, bName, contactDetails, companyId)));
      }

      // If editing an existing business name, re-point the other contacts linked to it
      if (editingBusiness && editingBusiness.name !== bName) {
        const remainingContacts = editingBusiness.contacts.filter((c) => !targetContactIds.includes(c.id));
        await Promise.all(remainingContacts.map((c) => linkContactToCompany(c.id, bName, contactDetails, companyId)));
      }

      await fetchDbCompanies();
      toast.success(editingBusiness ? t("companies.view.updated") : t("companies.view.added", { name: bName }));
      if (another) handleOpenAddModal();
      else setShowAddModal(false);
      onRefresh?.();
    } catch (err) {
      console.error("Failed to save business:", err);
      toast.error(t("companies.view.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  // Delete Company
  const handleDeleteCompany = async (business) => {
    if (!business) return;
    if (!(await confirmAction({ title: t("companies.view.delete_title", { name: business.name }), description: t("companies.delete.description"), confirmText: t("companies.delete.confirm") }))) return;
    toast.loading(t("companies.view.deleting", { name: business.name }), { id: "del-company" });
    try {
      if (business.id) {
        await deleteCompany(accountId, business.id);
      }
      // Also delete any other records in dbCompanies with matching name
      const matching = dbCompanies.filter(
        (c) => c.id && c.id !== business.id && (c.name || c.company || "").toLowerCase().trim() === business.name.toLowerCase().trim()
      );
      await Promise.all(matching.map((c) => deleteCompany(accountId, c.id)));

      await fetchDbCompanies();
      if (selectedCompanyDrawer?.name?.toLowerCase() === business.name.toLowerCase()) {
        setSelectedCompanyDrawer(null);
      }
      toast.success(t("companies.view.deleted", { name: business.name }), { id: "del-company" });
      onRefresh?.();
    } catch (err) {
      console.error("Failed to delete company:", err);
      toast.error(t("companies.delete.failed"), { id: "del-company" });
    }
  };

  // CSV Import File Selection
  const handleImportCsv = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const startedAt = new Date().toISOString();
    const fileName = file.name;

    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target?.result;
      if (!text) {
        toast.error(t("companies.view.file_empty"));
        return;
      }

      const parsed = parseCompaniesCsv(text, accountId);
      if (parsed.length === 0) {
        toast.error(t("companies.import.no_records"));
        setImportHistory((prev) => [
          {
            id: Date.now(),
            source: fileName,
            importedBy: t("companies.import_modal.you"),
            status: "failed",
            records: 0,
            updated: 0,
            skippedDuplicates: 0,
            startedAt,
            completedAt: new Date().toISOString()
          },
          ...prev
        ]);
        return;
      }

      // Open confirmation preview modal
      setCsvPreview({ companies: parsed, fileName, startedAt });
    };

    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // Confirm CSV Import
  const confirmCsvImport = async (duplicateStrategy = "skip") => {
    if (!csvPreview) return;
    const { companies: parsed, fileName, startedAt } = csvPreview;

    setCsvImporting(true);
    toast.loading(t("companies.view.sending", { count: parsed.length }), { id: "import-companies" });

    try {
      // Runs on the server (src/lib/companyImport.js): this window may close, the import carries on.
      const res = await importCompaniesOnServer({
        accountId,
        companies: parsed,
        existing: businessList,
        strategy: duplicateStrategy,
        fileName,
        onStarted: () => {
          setCsvImporting(false);
          setCsvPreview(null);
          toast.loading(t("companies.import.on_server", { count: parsed.length }), { id: "import-companies" });
        },
        onProgress: (done, total) => {
          toast.loading(t("companies.import.progress", { done, total }), { id: "import-companies" });
        }
      });
      if (res.running) return;
      const { imported, updated, errors, skippedDuplicates } = res;

      // Refresh both Firestore companies and parent contacts
      const fresh = await fetchDbCompanies();
      const createdIds = res.bulkActionId ? (fresh || []).filter((c) => c.created_bulk_action_id === res.bulkActionId).map((c) => c.id) : [];
      onRefresh?.();

      setImportHistory((prev) => [
        {
          id: Date.now(),
          source: fileName,
          importedBy: t("companies.import_modal.you"),
          status: errors > 0 && imported === 0 && updated === 0 ? "failed" : "completed",
          records: imported,
          updated,
          skippedDuplicates,
          startedAt,
          completedAt: new Date().toISOString()
        },
        ...prev
      ]);

      const undoImport = async () => {
        if (!createdIds || createdIds.length === 0) return;
        toast.loading(t("companies.view.reverting"), { id: "undo-import" });
        try {
          await Promise.all(createdIds.map((id) => deleteCompany(accountId, id)));
          await fetchDbCompanies();
          onRefresh?.();
          toast.success(t("companies.view.undone", { count: createdIds.length }), { id: "undo-import" });
        } catch (e) {
          console.error("Undo failed:", e);
          toast.error(t("companies.view.undo_failed"), { id: "undo-import" });
        }
      };

      let msg = t("companies.view.import_success", { count: imported });
      if (updated > 0 || skippedDuplicates > 0 || errors > 0) {
        const parts = [];
        if (imported > 0) parts.push(t("companies.view.import_parts.added", { count: imported }));
        if (updated > 0) parts.push(t("companies.view.import_parts.updated", { count: updated }));
        if (skippedDuplicates > 0) parts.push(t("companies.view.import_parts.skipped", { count: skippedDuplicates }));
        if (errors > 0) parts.push(t("companies.view.import_parts.failed", { count: errors }));
        msg = t("companies.view.import_finished", { parts: parts.join(", ") });
      }

      toast.success(msg, {
        id: "import-companies",
        duration: 10000,
        action: createdIds.length > 0 ? { label: t("companies.view.undo"), onClick: undoImport } : undefined
      });
    } catch (err) {
      console.error("Company import error:", err);
      toast.error(err?.message ? t("companies.view.import_failed_reason", { reason: err.message }) : t("companies.view.import_failed"), { id: "import-companies" });
    } finally {
      setCsvImporting(false);
      setCsvPreview(null);
    }
  };

  // Bulk actions on the ticked companies
  const selectedBusinesses = useMemo(() => filteredBusinesses.filter((b) => selected.has(companyKey(b))), [filteredBusinesses, selected]);
  const pageKeys = pagedBusinesses.map(companyKey);
  const pageAllSelected = pageKeys.length > 0 && pageKeys.every((k) => selected.has(k));
  const toggleOne = (b) => setSelected((prev) => {
    const next = new Set(prev);
    const k = companyKey(b);
    if (next.has(k)) next.delete(k); else next.add(k);
    return next;
  });
  const togglePage = () => setSelected((prev) => {
    const next = new Set(prev);
    if (pageAllSelected) pageKeys.forEach((k) => next.delete(k)); else pageKeys.forEach((k) => next.add(k));
    return next;
  });
  const handleExportSelected = () => {
    if (!selectedBusinesses.length) return;
    downloadCsvFile(exportCompaniesToCsv(selectedBusinesses), `companies_${new Date().toISOString().split("T")[0]}.csv`);
    toast.success(t("companies.export.done", { count: selectedBusinesses.length }));
  };
  const handleDeleteSelected = async () => {
    const list = selectedBusinesses;
    if (!list.length) return;
    if (!(await confirmAction({ title: t("companies.list.bulk_delete_title", { count: list.length }), description: t("companies.delete.description"), confirmText: t("companies.delete.confirm") }))) return;
    toast.loading(t("companies.list.bulk_deleting", { count: list.length }), { id: "del-companies" });
    const names = new Set(list.map(companyKey));
    const ids = [...new Set([
      ...list.map((b) => b.id).filter(Boolean),
      ...dbCompanies.filter((c) => c.id && names.has(String(c.name || c.company || "").trim().toLowerCase())).map((c) => c.id),
    ])];
    let failed = 0;
    for (const id of ids) {
      try { await deleteCompany(accountId, id); } catch (err) { failed += 1; console.error("Failed to delete company:", err); }
    }
    await fetchDbCompanies();
    setSelected(new Set());
    if (selectedCompanyDrawer && names.has(companyKey(selectedCompanyDrawer))) setSelectedCompanyDrawer(null);
    if (failed) toast.error(t("companies.list.bulk_delete_partial", { count: failed }), { id: "del-companies" });
    else toast.success(t("companies.list.bulk_deleted", { count: list.length }), { id: "del-companies" });
    onRefresh?.();
  };

  // CSV Export
  const handleExportCsv = () => {
    const listToExport = filteredBusinesses.length > 0 ? filteredBusinesses : businessList;
    if (listToExport.length === 0) {
      toast.error(t("companies.export.none"));
      return;
    }

    const csvContent = exportCompaniesToCsv(listToExport);
    downloadCsvFile(csvContent, `companies-${new Date().toISOString().slice(0, 10)}.csv`);
    toast.success(t("companies.export.done", { count: listToExport.length }));
  };

  // Link single contact to business
  const handleLinkContact = async (contactId, businessName) => {
    try {
      const bObj = businessList.find((b) => b.name.toLowerCase() === businessName.toLowerCase());
      await linkContactToCompany(contactId, businessName, {
        website: bObj?.website,
        business_phone: bObj?.phone,
        address: bObj?.address,
        city: bObj?.city,
        state: bObj?.state,
      }, bObj?.id || null);
      toast.success(t("companies.view.linked", { name: businessName }));
      setShowAddContactModal(null);
      onRefresh?.();
    } catch (err) {
      toast.error(t("companies.view.link_failed"));
    }
  };

  const handleUnlinkContact = async (contactId, businessName) => {
    try {
      await updateContact(accountId, contactId, {
        company: "",
        business_name: "",
        updated_at: new Date().toISOString(),
        // PostgreSQL keeps the link itself (company_id): it goes too.
        company_id: null,
      });
      toast.success(t("companies.view.unlinked"));
      onRefresh?.();
    } catch (err) {
      console.error("Failed to unlink contact:", err);
      toast.error(t("companies.view.unlink_failed"));
    }
  };

  const activeDrawerCompany = useMemo(() => {
    if (!selectedCompanyDrawer) return null;
    return businessList.find((b) => b.name.toLowerCase() === selectedCompanyDrawer.name.toLowerCase()) || selectedCompanyDrawer;
  }, [selectedCompanyDrawer, businessList]);

  const ICON_BTN = "grid h-7 w-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink";
  const TH = "h-9 whitespace-nowrap border-b border-line px-4 text-[12px] font-medium text-ink-3";
  const TD = "h-11 whitespace-nowrap border-b border-line px-4 text-[13px] text-ink-2";

  return (
    <div className="flex flex-col gap-6">
      {/* Hidden CSV File Input */}
      <input
        type="file"
        accept=".csv"
        ref={fileInputRef}
        onChange={handleImportCsv}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />

      {/* Metrics */}
      <StatGrid>
        <StatCard label={t("companies.view.stats.companies")} value={grouping ? <SkeletonInline /> : metrics.totalBiz} />
        <StatCard label={t("companies.view.stats.linked")} value={grouping ? <SkeletonInline /> : metrics.totalContactsLinked} />
        <StatCard label={t("companies.view.stats.per_company")} value={grouping ? <SkeletonInline /> : metrics.avgContacts} />
        <StatCard label={t("companies.view.stats.top_industry")} value={grouping ? <SkeletonInline className="w-24" /> : <span className="block truncate text-[18px] leading-8">{metrics.topIndustry}</span>} />
      </StatGrid>

      <div className="flex flex-col gap-3">
        <CompanyLists
          accountId={accountId}
          view={{ rules, match: ruleMatch, sort, columns }}
          onApply={(v) => { setRules(v?.rules || []); setRuleMatch(v?.match || "all"); setSort(v?.sort || null); if (v) setColumns(v.columns); }}
        />
        <Toolbar>
          <div className="relative w-full sm:w-64">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
            <input
              type="search"
              aria-label={t("companies.view.search_aria")}
              autoComplete="off"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("companies.view.search_placeholder")}
              className="h-8 w-full rounded-lg border border-line-2 bg-surface-1 pl-8 pr-8 text-[13px] text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] hover:border-line-3 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
            />
            {search && (
              <button aria-label={t("companies.view.clear_search")} type="button" onClick={() => setSearch("")} className="absolute right-1.5 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink">
                <X aria-hidden="true" className="h-3 w-3" />
              </button>
            )}
          </div>

          {industries.length > 0 && (
            <label className="inline-flex h-8 items-center gap-2 rounded-lg border border-line-2 bg-surface-1 pl-2.5 pr-1 text-[12.5px]">
              <span className="text-ink-3">{t("companies.fields.industry")}</span>
              <select
                value={industryFilter}
                onChange={(e) => setIndustryFilter(e.target.value)}
                className="h-7 cursor-pointer rounded-md bg-transparent pr-1 font-medium text-ink focus-visible:outline-none"
              >
                <option value="all">{t("companies.view.industry_any")}</option>
                {industries.map((ind) => (
                  <option key={ind} value={ind}>{ind}</option>
                ))}
              </select>
            </label>
          )}

          <CompanyFilters rules={rules} match={ruleMatch} onChange={(next, m) => { setRules(next); setRuleMatch(m); }} />
          <CompanySort sort={sort} onChange={setSort} />

          <span className="text-[12.5px] tabular-nums text-ink-3">
            {t("companies.view.count", { count: filteredBusinesses.length })}
          </span>

          <div className="ml-auto flex items-center gap-2">
            {viewMode === "table" && <CompanyColumns columns={columns} onChange={setColumns} />}
            <Segmented
              items={[
                { key: "table", label: <span className="inline-flex items-center gap-1.5"><List aria-hidden="true" className="h-3.5 w-3.5" />{t("companies.view.mode.table")}</span> },
                { key: "cards", label: <span className="inline-flex items-center gap-1.5"><LayoutGrid aria-hidden="true" className="h-3.5 w-3.5" />{t("companies.view.mode.cards")}</span> },
              ]}
              value={viewMode}
              onChange={setViewMode}
            />
            <Button variant="outline" size="sm" onClick={() => setShowImportModal(true)}>
              <Download aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("common:actions.import")}
            </Button>
            <Button variant="outline" size="sm" onClick={handleExportCsv}>
              <Upload aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("common:actions.export")}
            </Button>
            {businessList.length > 0 && (
              <Button size="sm" onClick={handleOpenAddModal}>
                <Plus aria-hidden="true" /> {t("companies.actions.add")}
              </Button>
            )}
          </div>
        </Toolbar>

      {/* Main Companies View: Empty state or Table / Cards */}
      {large && compact.error ? (
        <Section flush>
          <EmptyState icon={Building2} title={t("companies.view.load_failed_title")} body={compact.error} action={<Button variant="outline" size="sm" onClick={() => setCompactReload((n) => n + 1)}>{t("common:actions.try_again")}</Button>} />
        </Section>
      ) : grouping ? (
        <>
          {compact.total ? (
            <p className="text-[12.5px] tabular-nums text-ink-3" role="status">{t("companies.view.grouping_progress", { done: formatNumber(compact.done), total: formatNumber(compact.total) })}</p>
          ) : null}
          {viewMode === "table" ? (
            <Section flush className="overflow-hidden">
              <SkeletonTable rows={8} cols={5} checkbox label={t("companies.view.grouping")} />
            </Section>
          ) : (
            <SkeletonCards count={6} lines={3} grid="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" label={t("companies.view.grouping")} />
          )}
        </>
      ) : filteredBusinesses.length === 0 ? (
        <Section flush>
          {filtering ? (
            <EmptyState
              icon={Search}
              title={t("companies.view.no_match_title")}
              body={t("companies.view.no_match_body")}
              action={<Button variant="outline" size="sm" onClick={() => { setSearch(""); setIndustryFilter("all"); setRules([]); setRuleMatch("all"); }}>{t("companies.view.clear_search_button")}</Button>}
            />
          ) : (
            <EmptyState
              icon={Building2}
              title={t("companies.view.empty_title")}
              body={t("companies.view.empty_body")}
              action={
                <>
                  <Button variant="outline" size="sm" onClick={() => setShowImportModal(true)}>
                    <Download aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("companies.view.import_csv")}
                  </Button>
                  <Button size="sm" onClick={handleOpenAddModal}>
                    <Plus aria-hidden="true" /> {t("companies.actions.add")}
                  </Button>
                </>
              }
            />
          )}
        </Section>
      ) : viewMode === "table" ? (
        <Section flush className="overflow-hidden">
          {selected.size > 0 && (
            <div role="toolbar" aria-label={t("companies.list.bulk_toolbar")} className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2 px-3 py-2 text-[12.5px]">
              <span className="font-medium text-ink">{t("companies.list.selected", { count: selected.size })}</span>
              {selected.size < filteredBusinesses.length && (
                <button type="button" className="text-primary hover:underline" onClick={() => setSelected(new Set(filteredBusinesses.map(companyKey)))}>
                  {t("companies.list.select_all", { count: filteredBusinesses.length })}
                </button>
              )}
              <button type="button" className="text-ink-3 hover:text-ink hover:underline" onClick={() => setSelected(new Set())}>{t("companies.list.clear_selection")}</button>
              <div className="ml-auto flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={handleExportSelected}>
                  <Upload aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("common:actions.export")}
                </Button>
                <Button variant="outline" size="sm" onClick={handleDeleteSelected} className="text-red-300 hover:text-red-200">
                  <Trash2 aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("companies.list.delete_selected")}
                </Button>
              </div>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full border-separate border-spacing-0 text-left">
              <thead>
                <tr>
                  <th scope="col" className={`${TH} w-8`}>
                    <input type="checkbox" aria-label={t("companies.list.select_page")} checked={pageAllSelected} onChange={togglePage} className="h-3.5 w-3.5 cursor-pointer accent-primary" />
                  </th>
                  {COMPANY_COLUMNS.filter((c) => show(c.key)).map((c) => (
                    <th key={c.key} scope="col" className={TH} aria-sort={sort?.key === c.key ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
                      <button type="button" onClick={() => setSort(nextSort(sort, c.key))} className="inline-flex items-center gap-1 hover:text-ink">
                        {t(c.labelKey)}
                        {sort?.key === c.key && <span aria-hidden="true">{sort.dir === "asc" ? "↑" : "↓"}</span>}
                      </button>
                    </th>
                  ))}
                  <th scope="col" className={TH}><span className="sr-only">{t("companies.view.cols.row_actions")}</span></th>
                </tr>
              </thead>
              <tbody>
                {pagedBusinesses.map((b) => {
                  const initials = b.name.slice(0, 2).toUpperCase();
                  const isSelected = selected.has(companyKey(b));
                  return (
                    <tr
                      key={b.name}
                      onClick={() => setSelectedCompanyDrawer(b)}
                      className={`group cursor-pointer transition-colors hover:bg-surface-2 ${isSelected ? "bg-primary/5" : ""}`}
                    >
                      <td className={`${TD} w-8`} onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" aria-label={t("companies.list.select_name", { name: b.name })} checked={isSelected} onChange={() => toggleOne(b)} className="h-3.5 w-3.5 cursor-pointer accent-primary" />
                      </td>
                      <td className={TD}>
                        <div className="flex items-center gap-2.5">
                          <span aria-hidden="true" className="grid h-6 w-6 shrink-0 place-items-center rounded-md border border-line bg-surface-3 text-[10.5px] font-medium text-ink-2">
                            {initials}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); setSelectedCompanyDrawer(b); }}
                            className="truncate rounded text-left font-medium text-ink hover:underline hover:decoration-line-2 hover:underline-offset-4"
                          >
                            {b.name}
                          </button>
                          {b.industry && (
                            <span className="inline-flex h-5 shrink-0 items-center rounded-md border border-line-2 bg-surface-3 px-1.5 text-[11.5px] text-ink-3">
                              {b.industry}
                            </span>
                          )}
                        </div>
                      </td>
                      {show("phone") && <td className={TD} onClick={(e) => e.stopPropagation()}>
                        {b.phone ? (
                          <button
                            type="button"
                            onClick={() => requestDialer(b.phone, true)}
                            aria-label={t("companies.view.call_name", { name: b.name })}
                            className="-mx-1.5 inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 tabular-nums transition-colors hover:bg-surface-3 hover:text-ink"
                          >
                            <Phone aria-hidden="true" className="h-3 w-3 text-ink-4" />
                            <span>{b.phone}</span>
                          </button>
                        ) : (
                          <span className="text-ink-4">—</span>
                        )}
                      </td>}
                      {show("email") && <td className={TD} onClick={(e) => e.stopPropagation()}>
                        {b.email ? (
                          <a href={`mailto:${b.email}`} className="block max-w-[180px] truncate hover:text-ink hover:underline hover:underline-offset-4">
                            {b.email}
                          </a>
                        ) : (
                          <span className="text-ink-4">—</span>
                        )}
                      </td>}
                      {show("website") && <td className={TD} onClick={(e) => e.stopPropagation()}>
                        {b.website ? (
                          <a
                            href={b.website.startsWith("http") ? b.website : `https://${b.website}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex max-w-[160px] items-center gap-1 hover:text-ink hover:underline hover:underline-offset-4"
                          >
                            <span className="truncate">{b.website.replace(/^https?:\/\//, "")}</span>
                            <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-4" />
                          </a>
                        ) : (
                          <span className="text-ink-4">—</span>
                        )}
                      </td>}
                      {show("location") && <td className={`${TD} text-ink-3`}>
                        {[b.city, b.state].filter(Boolean).join(", ") || <span className="text-ink-4">—</span>}
                      </td>}
                      {show("contacts") && <td className={TD} onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setSelectedCompanyDrawer(b)}
                            className="rounded-md px-1.5 py-0.5 tabular-nums transition-colors hover:bg-surface-3 hover:text-ink"
                          >
                            {t("companies.view.contacts_count", { count: b.contacts.length })}
                          </button>
                          <button aria-label={t("companies.view.link_to_name", { name: b.name })}
                            type="button"
                            onClick={() => setShowAddContactModal(b.name)}
                            className={ICON_BTN}
                            title={t("companies.view.link_contact_title")}
                          >
                            <UserPlus aria-hidden="true" className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>}
                      {PLAIN_COLUMNS.filter(show).map((key) => {
                        const v = key === "created_at" ? (b.created_at ? new Date(b.created_at).toLocaleDateString() : "") : companyValue(b, key);
                        return (
                          <td key={key} className={`${TD} text-ink-3`}>
                            {v ? <span className="block max-w-[220px] truncate" title={String(v)}>{v}</span> : <span className="text-ink-4">—</span>}
                          </td>
                        );
                      })}
                      <td className={`${TD} text-right`} onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-0.5 opacity-70 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                          <button aria-label={t("companies.view.open_name", { name: b.name })} type="button" onClick={() => setSelectedCompanyDrawer(b)} className={ICON_BTN} title={t("companies.view.open_company")}>
                            <Eye aria-hidden="true" className="h-3.5 w-3.5" />
                          </button>
                          <button aria-label={t("companies.view.edit_name", { name: b.name })} type="button" onClick={() => handleOpenEditModal(b)} className={ICON_BTN} title={t("companies.view.edit_company_lower")}>
                            <Edit3 aria-hidden="true" className="h-3.5 w-3.5" />
                          </button>
                          <button aria-label={t("companies.view.delete_name", { name: b.name })} type="button" onClick={() => handleDeleteCompany(b)} className={`${ICON_BTN} hover:bg-red-500/10 hover:text-red-300`} title={t("companies.delete.aria")}>
                            <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {filteredBusinesses.length > PAGE_SIZES[0] && (
            <Pagination page={page} pageSize={pageSize} total={filteredBusinesses.length} onPageChange={setPage} onPageSizeChange={setPageSize} pageSizes={PAGE_SIZES} />
          )}
        </Section>
      ) : (
        /* ── CARD / GRID VIEW ── */
        <>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {pagedBusinesses.map((b) => {
            const initials = b.name.slice(0, 2).toUpperCase();
            return (
              <div
                key={b.name}
                className="panel panel-hover flex flex-col justify-between space-y-3 p-4 group"
              >
                <div>
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                      onClick={() => setSelectedCompanyDrawer(b)}
                      className="flex items-center gap-2.5 min-w-0 cursor-pointer"
                    >
                      <div className="w-10 h-10 rounded-xl border border-line bg-surface-3 text-ink-2 font-medium text-sm flex items-center justify-center flex-shrink-0">
                        {initials}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-ink truncate group-hover:text-ink transition-colors">
                          {b.name}
                        </p>
                        <div className="flex items-center gap-2 text-[11px] text-ink-3 mt-0.5">
                          {b.industry ? (
                            <span className="bg-surface-3 px-1.5 py-0.2 rounded font-medium text-[11px]">
                              {b.industry}
                            </span>
                          ) : null}
                          {(b.city || b.state) && (
                            <span className="flex items-center gap-0.5 truncate">
                              <MapPin aria-hidden="true" className="w-2.5 h-2.5 flex-shrink-0" />
                              {[b.city, b.state].filter(Boolean).join(", ")}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-0.5">
                      <button aria-label={t("companies.view.view_company")}
                        type="button"
                        onClick={() => setSelectedCompanyDrawer(b)}
                        className="p-1 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-lg transition-colors cursor-pointer"
                        title={t("companies.view.view_company")}
                      >
                        <Eye aria-hidden="true" className="w-3.5 h-3.5" />
                      </button>
                      <button aria-label={t("companies.view.edit_company")}
                        type="button"
                        onClick={() => handleOpenEditModal(b)}
                        className="p-1 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-lg transition-colors cursor-pointer"
                        title={t("companies.view.edit_company")}
                      >
                        <Edit3 aria-hidden="true" className="w-3.5 h-3.5" />
                      </button>
                      <button aria-label={t("companies.delete.confirm")}
                        type="button"
                        onClick={() => handleDeleteCompany(b)}
                        className="p-1 text-ink-3 hover:text-red-400 hover:bg-red-500/10 rounded-lg transition-colors cursor-pointer"
                        title={t("companies.delete.confirm")}
                      >
                        <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Web & Phone details */}
                  <div className="flex items-center gap-3 text-[11px] text-ink-3 mt-3 pt-2.5 border-t border-line">
                    {b.website && (
                      <a
                        href={b.website.startsWith("http") ? b.website : `https://${b.website}`}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 hover:text-ink truncate"
                      >
                        <Globe aria-hidden="true" className="w-3 h-3 flex-shrink-0" />
                        <span className="truncate">{b.website.replace(/^https?:\/\//, "")}</span>
                        <ExternalLink aria-hidden="true" className="w-2.5 h-2.5 opacity-60 flex-shrink-0" />
                      </a>
                    )}
                    {b.phone && (
                      <button
                        type="button"
                        onClick={() => requestDialer(b.phone, true)}
                        className="flex items-center gap-1 hover:text-ink cursor-pointer"
                      >
                        <Phone aria-hidden="true" className="w-3 h-3 text-ink-4 flex-shrink-0" />
                        <span>{b.phone}</span>
                      </button>
                    )}
                  </div>

                  {/* Associated Contacts */}
                  <div className="mt-3 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-ink-3">
                      <span className="flex items-center gap-1">
                        <Users aria-hidden="true" className="w-3 h-3" /> {t("companies.view.card_contacts", { count: b.contacts.length })}
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowAddContactModal(b.name)}
                        className="text-[11px] text-blue-400 hover:underline font-semibold cursor-pointer"
                      >
                        {t("companies.view.plus_link_contact")}
                      </button>
                    </div>

                    <div className="space-y-1 max-h-24 overflow-y-auto pr-1">
                      {b.contacts.slice(0, 20).map((ct) => {
                        const ctName = `${ct.first_name || ""} ${ct.last_name || ""}`.trim() || ct.phone || t("companies.view.contact_fallback");
                        return (
                          <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                            key={ct.id}
                            onClick={() => accountId && navigate(`/account/${accountId}/contacts/${ct.id}`)}
                            className="flex items-center justify-between p-1.5 rounded-lg hover:bg-surface-2 cursor-pointer transition-colors group/ct"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-ink truncate group-hover/ct:text-blue-400">
                                {ctName}
                              </p>
                              {ct.job_title && (
                                <p className="text-[11px] text-ink-3 truncate">{ct.job_title}</p>
                              )}
                            </div>
                            <ChevronRight aria-hidden="true" className="w-3 h-3 text-ink-3 group-hover/ct:text-blue-400 group-hover/ct:translate-x-0.5 transition flex-shrink-0" />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Card Actions */}
                <div className="pt-2 border-t border-line flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedCompanyDrawer(b)}
                    className="flex-1 py-1.5 px-3 border border-line-2 bg-surface-1 text-ink hover:bg-surface-3 rounded-xl text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Eye aria-hidden="true" className="w-3.5 h-3.5" />
                    <span>{t("companies.view.details")}</span>
                  </button>
                  {b.phone && (
                    <button aria-label={t("companies.view.call_company")}
                      type="button"
                      onClick={() => requestDialer(b.phone, true)}
                      className="p-1.5 border border-line rounded-xl text-ink-2 hover:bg-surface-3 hover:text-ink transition-colors cursor-pointer"
                      title={t("companies.view.call_company")}
                    >
                      <Phone aria-hidden="true" className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {filteredBusinesses.length > PAGE_SIZES[0] && (
          <Pagination page={page} pageSize={pageSize} total={filteredBusinesses.length} onPageChange={setPage} onPageSizeChange={setPageSize} pageSizes={PAGE_SIZES} className="mt-3" />
        )}
        </>
      )}
      </div>

      {/* ── Slide-Over Drawer: Company Details ── */}
      {activeDrawerCompany && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60 animate-in fade-in duration-150"
          onClick={() => setSelectedCompanyDrawer(null)}
        >
          <div
            className="w-full max-w-md bg-surface-1 h-full shadow-2xl border-l border-line flex flex-col animate-in slide-in-from-right duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-line bg-surface-2">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl border border-line bg-surface-3 text-ink-2 font-semibold text-sm flex items-center justify-center flex-shrink-0">
                  {activeDrawerCompany.name.slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-ink truncate">{activeDrawerCompany.name}</h3>
                    {activeDrawerCompany.industry && (
                      <span className="text-[11px] font-semibold bg-surface-3 px-2 py-0.5 rounded text-ink-3 flex-shrink-0">
                        {activeDrawerCompany.industry}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-ink-3 truncate">
                    {[activeDrawerCompany.city, activeDrawerCompany.state, activeDrawerCompany.country].filter(Boolean).join(", ") || t("companies.view.no_address")}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button aria-label={t("companies.view.edit_company")}
                  type="button"
                  onClick={() => handleOpenEditModal(activeDrawerCompany)}
                  className="p-1.5 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-lg transition-colors cursor-pointer"
                  title={t("companies.view.edit_company")}
                >
                  <Edit3 aria-hidden="true" className="w-4 h-4" />
                </button>
                <button aria-label={t("companies.delete.confirm")}
                  type="button"
                  onClick={() => handleDeleteCompany(activeDrawerCompany)}
                  className="p-1.5 text-ink-3 hover:text-red-400 hover:bg-red-500/10 rounded-lg transition-colors cursor-pointer"
                  title={t("companies.delete.confirm")}
                >
                  <Trash2 aria-hidden="true" className="w-4 h-4" />
                </button>
                <button aria-label={t("common:actions.close")}
                  type="button"
                  onClick={() => setSelectedCompanyDrawer(null)}
                  className="p-1.5 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-lg transition-colors cursor-pointer"
                >
                  <X aria-hidden="true" className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Quick Info Bar */}
              <div className="grid grid-cols-2 gap-2 text-xs">
                {activeDrawerCompany.phone && (
                  <button
                    type="button"
                    onClick={() => requestDialer(activeDrawerCompany.phone, true)}
                    className="p-2.5 rounded-xl border border-line bg-surface-1 hover:border-emerald-500/50 flex items-center gap-2 text-left transition-colors cursor-pointer"
                  >
                    <Phone aria-hidden="true" className="w-3.5 h-3.5 text-ink-4 flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="text-[11px] text-ink-3">{t("companies.fields.phone")}</p>
                      <p className="font-semibold text-ink truncate">{activeDrawerCompany.phone}</p>
                    </div>
                  </button>
                )}
                {activeDrawerCompany.email && (
                  <a
                    href={`mailto:${activeDrawerCompany.email}`}
                    className="p-2.5 rounded-xl border border-line bg-surface-1 hover:border-primary/50 flex items-center gap-2 text-left transition-colors"
                  >
                    <Mail aria-hidden="true" className="w-3.5 h-3.5 text-blue-400 flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="text-[11px] text-ink-3">{t("companies.fields.email")}</p>
                      <p className="font-semibold text-ink truncate">{activeDrawerCompany.email}</p>
                    </div>
                  </a>
                )}
                {activeDrawerCompany.website && (
                  <a
                    href={activeDrawerCompany.website.startsWith("http") ? activeDrawerCompany.website : `https://${activeDrawerCompany.website}`}
                    target="_blank"
                    rel="noreferrer"
                    className="p-2.5 rounded-xl border border-line bg-surface-1 hover:border-blue-500/50 flex items-center gap-2 text-left transition-colors col-span-2"
                  >
                    <Globe aria-hidden="true" className="w-3.5 h-3.5 text-blue-400 flex-shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] text-ink-3">{t("companies.fields.website")}</p>
                      <p className="font-semibold text-blue-400 truncate flex items-center gap-1">
                        <span>{activeDrawerCompany.website}</span>
                        <ExternalLink aria-hidden="true" className="w-2.5 h-2.5" />
                      </p>
                    </div>
                  </a>
                )}
              </div>

              {/* Associated Contacts */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1.5">
                    <Users aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                    <h4 className="text-xs font-semibold text-ink">
                      {t("companies.view.associated", { count: activeDrawerCompany.contacts.length })}
                    </h4>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddContactModal(activeDrawerCompany.name)}
                    className="text-[11px] text-blue-400 font-semibold hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <UserPlus aria-hidden="true" className="w-3 h-3" />
                    <span>{t("companies.view.link_contact")}</span>
                  </button>
                </div>

                {activeDrawerCompany.contacts.length === 0 ? (
                  <div className="border border-dashed border-line rounded-xl p-4 text-center text-xs text-ink-3">
                    {t("companies.view.no_associated")}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {activeDrawerCompany.contacts.slice(0, 200).map((c) => {
                      const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || t("companies.view.contact_fallback");
                      return (
                        <div
                          key={c.id}
                          className="border border-line rounded-xl p-3 bg-surface-1 hover:border-primary/40 transition-colors flex items-center justify-between gap-3"
                        >
                          <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                            onClick={() => navigate(`/account/${accountId}/contacts/${c.id}`)}
                            className="min-w-0 cursor-pointer flex-1"
                          >
                            <p className="text-xs font-semibold text-ink hover:text-ink transition-colors truncate">
                              {cName}
                            </p>
                            {c.job_title && (
                              <p className="text-[11px] text-ink-3 truncate">{c.job_title}</p>
                            )}
                            <div className="flex items-center gap-2 text-[11px] text-ink-3 mt-1">
                              {c.email && <span className="truncate">{c.email}</span>}
                              {c.phone && <span>• {c.phone}</span>}
                            </div>
                          </div>

                          <div className="flex items-center gap-1 flex-shrink-0">
                            {c.phone && (
                              <button aria-label={t("companies.view.call_contact")}
                                type="button"
                                onClick={() => requestDialer(c.phone, true)}
                                className="p-1.5 text-ink-2 hover:bg-surface-3 hover:text-ink rounded-lg cursor-pointer"
                                title={t("companies.view.call_contact")}
                              >
                                <Phone aria-hidden="true" className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button aria-label={t("companies.view.view_profile")}
                              type="button"
                              onClick={() => navigate(`/account/${accountId}/contacts/${c.id}`)}
                              className="p-1.5 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-lg cursor-pointer"
                              title={t("companies.view.view_profile")}
                            >
                              <ChevronRight aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                            <button aria-label={t("companies.view.unlink")}
                              type="button"
                              onClick={() => handleUnlinkContact(c.id, activeDrawerCompany.name)}
                              className="p-1.5 text-ink-3 hover:text-red-400 hover:bg-red-500/10 :bg-red-950 rounded-lg cursor-pointer"
                              title={t("companies.view.unlink")}
                            >
                              <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Full Address Details */}
              <div className="border-t border-line pt-4">
                <h4 className="text-xs font-semibold text-ink mb-2 flex items-center gap-1.5">
                  <MapPin aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" /> {t("companies.view.address_details")}
                </h4>
                <div className="space-y-1 text-xs text-ink-3 bg-surface-2 p-3 rounded-xl border border-line">
                  {activeDrawerCompany.address && <p>{activeDrawerCompany.address}</p>}
                  <p>
                    {[activeDrawerCompany.city, activeDrawerCompany.state, activeDrawerCompany.postal_code].filter(Boolean).join(", ") || t("companies.view.no_city")}
                  </p>
                  {activeDrawerCompany.country && <p>{activeDrawerCompany.country}</p>}
                </div>
              </div>
            </div>

            {/* Drawer Footer */}
            <div className="p-4 border-t border-line flex items-center justify-between bg-surface-2">
              <button
                type="button"
                onClick={() => {
                  onOpenCompany?.(activeDrawerCompany.name);
                  setSelectedCompanyDrawer(null);
                }}
                className="text-xs text-blue-400 font-semibold hover:underline flex items-center gap-1 cursor-pointer"
              >
                <Users aria-hidden="true" className="w-3.5 h-3.5" /> {t("companies.view.view_in_list")}
              </button>
              <button
                type="button"
                onClick={() => setSelectedCompanyDrawer(null)}
                className="px-4 py-1.5 bg-surface-3 text-ink text-xs font-semibold rounded-xl hover:bg-surface-2 cursor-pointer"
              >
                {t("common:actions.close")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL 1: Add / Edit Business Modal ── */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <div className="bg-surface-1 rounded-xl w-[520px] max-h-[85vh] flex flex-col shadow-2xl border border-line animate-in zoom-in-95 duration-150 overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-line bg-surface-1">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-primary/10 text-blue-400 flex items-center justify-center">
                  <Building2 aria-hidden="true" className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-semibold text-ink">
                  {editingBusiness ? t("companies.view.edit_business", { name: editingBusiness.name }) : t("companies.view.add_business")}
                </h3>
              </div>
              <button aria-label={t("common:actions.close")}
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1 hover:bg-surface-3 rounded-lg text-ink-3 hover:text-ink"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleSaveBusiness} className="flex-1 overflow-y-auto p-5 space-y-4">
              <div>
                <label className="text-xs font-semibold text-ink mb-1 block">
                  {t("companies.view.form.name")} <span className="text-red-400" aria-hidden="true">*</span>
                </label>
                <input
                  required
                  value={bForm.name}
                  onChange={(e) => setBForm((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder={t("companies.view.form.name_placeholder")}
                  className="w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-ink mb-1 block">{t("companies.fields.industry")}</label>
                  <input
                    value={bForm.industry}
                    onChange={(e) => setBForm((prev) => ({ ...prev, industry: e.target.value }))}
                    placeholder={t("companies.view.form.industry_placeholder")}
                    className="w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-ink mb-1 block">{t("companies.fields.website")}</label>
                  <input
                    value={bForm.website}
                    onChange={(e) => setBForm((prev) => ({ ...prev, website: e.target.value }))}
                    placeholder="https://acme.com"
                    className="w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-ink mb-1 block">{t("companies.view.form.phone")}</label>
                  <PhoneInput
                    value={bForm.phone}
                    onChange={(e) => setBForm((prev) => ({ ...prev, phone: e.target.value }))}
                    size="sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-ink mb-1 block">{t("companies.view.form.email")}</label>
                  <input spellCheck={false}
                    type="email"
                    value={bForm.email}
                    onChange={(e) => setBForm((prev) => ({ ...prev, email: e.target.value }))}
                    placeholder="contact@acme.com"
                    className="w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-ink mb-1 block">{t("companies.view.form.street")}</label>
                <input
                  value={bForm.address}
                  onChange={(e) => setBForm((prev) => ({ ...prev, address: e.target.value }))}
                  placeholder={t("companies.view.form.street_placeholder")}
                  className="w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-xs font-semibold text-ink mb-1 block">{t("companies.view.form.city")}</label>
                  <input
                    value={bForm.city}
                    onChange={(e) => setBForm((prev) => ({ ...prev, city: e.target.value }))}
                    placeholder={t("companies.view.form.city_placeholder")}
                    className="w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-ink mb-1 block">{t("companies.view.form.state")}</label>
                  <input
                    value={bForm.state}
                    onChange={(e) => setBForm((prev) => ({ ...prev, state: e.target.value }))}
                    placeholder="NY"
                    className="w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-ink mb-1 block">{t("companies.view.form.postal")}</label>
                  <input
                    value={bForm.postal_code}
                    onChange={(e) => setBForm((prev) => ({ ...prev, postal_code: e.target.value }))}
                    placeholder="10001"
                    className="w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="biz-country" className="text-xs font-semibold text-ink mb-1 block">{t("companies.list.cols.country")}</label>
                  <select id="biz-country" value={bForm.country} onChange={(e) => setBForm((prev) => ({ ...prev, country: e.target.value }))} className="w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink">
                    <option value="">{t("companies.view.form.country_none")}</option>
                    {withValue(CONTACT_COUNTRY_OPTIONS, bForm.country).map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="biz-domain" className="text-xs font-semibold text-ink mb-1 block">{t("companies.view.form.domain")}</label>
                  <input id="biz-domain" value={bForm.domain || ""} onChange={(e) => setBForm((prev) => ({ ...prev, domain: e.target.value }))} placeholder="acme.com" className="w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink" />
                </div>
              </div>
              <div>
                <label htmlFor="biz-description" className="text-xs font-semibold text-ink mb-1 block">{t("companies.list.cols.description")}</label>
                <textarea id="biz-description" rows={3} value={bForm.description || ""} onChange={(e) => setBForm((prev) => ({ ...prev, description: e.target.value }))} className="w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink" />
              </div>

              {formCompanyFields.length > 0 && (
                <fieldset className="space-y-3">
                  <legend className="text-xs font-semibold text-ink mb-1.5">{t("companies.view.form.custom_fields")}</legend>
                  {formCompanyFields.map((cf) => (
                    <div key={cf.id}>
                      <label htmlFor={`biz-cf-${cf.id}`} className="text-xs font-semibold text-ink mb-1 block">{cf.field_name || cf.name}</label>
                      <CustomFieldControl
                        id={`biz-cf-${cf.id}`}
                        cf={cf}
                        value={bForm.custom_fields?.[cf.id] ?? ""}
                        inputClassName="w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink"
                        onDraft={(v) => setBForm((prev) => ({ ...prev, custom_fields: { ...(prev.custom_fields || {}), [cf.id]: v } }))}
                        onCommit={(v) => setBForm((prev) => ({ ...prev, custom_fields: { ...(prev.custom_fields || {}), [cf.id]: v } }))}
                      />
                    </div>
                  ))}
                </fieldset>
              )}

              {/* Assign Contacts */}
              <div>
                <label className="text-xs font-semibold text-ink mb-1.5 flex items-center justify-between">
                  <span>{t("companies.view.form.assign")}</span>
                  <span className="text-[11px] text-ink-3 font-normal">
                    {t("companies.view.form.selected", { count: bForm.selectedContactIds.length })}
                  </span>
                </label>
                {contacts.length > 20 && (
                  <input
                    value={assignSearch}
                    onChange={(e) => setAssignSearch(e.target.value)}
                    aria-label={t("companies.view.form.search_assign_aria")}
                    placeholder={contacts.length > PICK_MAX ? t("companies.view.form.search_n", { n: formatNumber(contacts.length) }) : t("companies.view.form.search")}
                    className="mb-1.5 w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink"
                  />
                )}
                <div className="max-h-36 overflow-y-auto border border-line-2 rounded-xl p-2 divide-y divide-border/60 bg-surface-2">
                  {contacts.length === 0 ? (
                    <p className="text-xs text-ink-3 p-2">{t("companies.view.form.no_contacts")}</p>
                  ) : (
                    pickable(contacts, assignSearch, bForm.selectedContactIds).map((c) => {
                      const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || t("companies.view.contact_fallback");
                      const isChecked = bForm.selectedContactIds.includes(c.id);
                      return (
                        <label
                          key={c.id}
                          className="flex items-center justify-between py-1.5 px-1 cursor-pointer hover:bg-surface-3 rounded"
                        >
                          <div className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                setBForm((prev) => ({
                                  ...prev,
                                  selectedContactIds: e.target.checked
                                    ? [...prev.selectedContactIds, c.id]
                                    : prev.selectedContactIds.filter((id) => id !== c.id),
                                }));
                              }}
                              className="rounded text-blue-400 h-3.5 w-3.5"
                            />
                            <span className="text-xs font-medium text-ink">{cName}</span>
                          </div>
                          <span className="text-[11px] text-ink-3">
                            {c.company ? `(${c.company})` : t("companies.view.form.unassigned")}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Footer */}
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-line">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 border border-line rounded-xl text-xs font-medium hover:bg-surface-3 text-ink"
                >
                  {t("common:actions.cancel")}
                </button>
                {!editingBusiness && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={(e) => handleSaveBusiness(e, { another: true })}
                    className="px-4 py-2 border border-line rounded-xl text-xs font-medium hover:bg-surface-3 text-ink disabled:opacity-60"
                  >
                    {t("companies.view.form.save_another")}
                  </button>
                )}
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 bg-primary text-white rounded-xl text-xs font-semibold hover:bg-[#3b76f6] disabled:opacity-60 flex items-center gap-1.5"
                >
                  {saving ? t("common:status.saving") : <><Check aria-hidden="true" className="w-3.5 h-3.5" /> {t("companies.view.form.save")}</>}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL 2: Link Contact to Business Modal ── */}
      {showAddContactModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <div className="bg-surface-1 rounded-xl w-[440px] max-h-[80vh] flex flex-col shadow-2xl border border-line animate-in zoom-in-95 duration-150 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-line bg-surface-1">
              <div>
                <h3 className="text-sm font-semibold text-ink">{t("companies.view.link_modal.title", { name: showAddContactModal })}</h3>
                <p className="text-xs text-ink-3 mt-0.5">{t("companies.view.link_modal.hint")}</p>
              </div>
              <button aria-label={t("common:actions.close")}
                type="button"
                onClick={() => setShowAddContactModal(null)}
                className="p-1 hover:bg-surface-3 rounded-lg text-ink-3 hover:text-ink"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>

            {unlinkedContacts.length > 20 && (
              <div className="px-4 pt-3">
                <input
                  value={linkSearch}
                  onChange={(e) => setLinkSearch(e.target.value)}
                  aria-label={t("companies.view.link_modal.search_aria")}
                  placeholder={t("companies.view.form.search_n", { n: formatNumber(unlinkedContacts.length) })}
                  className="w-full border border-line-2 rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-canvas text-ink"
                />
              </div>
            )}
            <div className="flex-1 overflow-y-auto p-4 divide-y divide-border/60">
              {unlinkedContacts.length === 0 ? (
                <p className="text-xs text-ink-3 text-center py-6">
                  {t("companies.view.link_modal.all_assigned")}
                </p>
              ) : (
                pickable(unlinkedContacts, linkSearch).map((c) => {
                  const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || t("companies.view.contact_fallback");
                  return (
                    <div
                      key={c.id}
                      className="flex items-center justify-between py-2 px-2 hover:bg-surface-3 rounded-lg transition-colors"
                    >
                      <div>
                        <p className="text-xs font-semibold text-ink">{cName}</p>
                        <p className="text-[11px] text-ink-3">{c.phone || c.email || t("companies.view.link_modal.no_details")}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleLinkContact(c.id, showAddContactModal)}
                        className="px-3 py-1 border border-line-2 bg-surface-1 text-ink hover:bg-surface-3 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                      >
                        {t("companies.view.link_modal.link")}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Import Companies Modal ── */}
      <ImportCompaniesModal
        open={showImportModal}
        onClose={() => setShowImportModal(false)}
        onStartCsv={() => {
          setShowImportModal(false);
          fileInputRef.current?.click();
        }}
        history={importHistory}
      />

      {/* ── Import Confirmation Preview Modal ── */}
      <ImportCompanyConfirmModal
        open={!!csvPreview}
        companies={csvPreview?.companies || []}
        fileName={csvPreview?.fileName}
        existingCompanies={businessList}
        onConfirm={confirmCsvImport}
        onCancel={() => setCsvPreview(null)}
        importing={csvImporting}
      />
    </div>
  );
}