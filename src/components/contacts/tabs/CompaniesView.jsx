import { useState, useMemo, useEffect, useRef } from "react";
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
  Filter,
  List,
  LayoutGrid,
  Mail,
  UserPlus,
  Trash2,
  Eye,
  Download,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { collection, addDoc, updateDoc, doc, getDocs, query, where, deleteDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import PhoneInput from "@/components/ui/phone-input";
import { requestDialer } from "@/lib/dialerStore";
import { useNavigate } from "react-router-dom";
import { cn } from "@/lib/utils";
import ImportCompaniesModal from "@/components/contacts/ImportCompaniesModal";
import ImportCompanyConfirmModal from "@/components/contacts/ImportCompanyConfirmModal";
import {
  parseCompaniesCsv,
  exportCompaniesToCsv,
  batchImportCompanies,
  downloadCsvFile
} from "@/utils/csvHelper";

export default function CompaniesView({
  accountId,
  contacts = [],
  onOpenCompany,
  onRefresh,
}) {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [industryFilter, setIndustryFilter] = useState("all");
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
      const q = query(collection(db, "Company"), where("sub_account_id", "==", accountId));
      const snap = await getDocs(q);
      const items = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      setDbCompanies(items);
    } catch (err) {
      console.error("Failed to load Company collection:", err);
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
        created_at: comp.created_at || "",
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
    return businessList.filter((b) => {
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
  }, [businessList, search, industryFilter]);

  // Metrics
  const metrics = useMemo(() => {
    const totalBiz = businessList.length;
    const totalContactsLinked = businessList.reduce((acc, b) => acc + b.contacts.length, 0);
    const avgContacts = totalBiz > 0 ? (totalContactsLinked / totalBiz).toFixed(1) : 0;
    const topIndustry = industries.length > 0 ? industries[0] : "General";
    return { totalBiz, totalContactsLinked, avgContacts, topIndustry };
  }, [businessList, industries]);

  // Contacts without any company
  const unlinkedContacts = useMemo(() => {
    return contacts.filter((c) => !(c.company || c.business_name || "").trim());
  }, [contacts]);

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
      selectedContactIds: b.contacts.map((c) => c.id),
    });
    setShowAddModal(true);
  };

  // Save Add/Edit Business
  const handleSaveBusiness = async (e) => {
    e?.preventDefault();
    const bName = bForm.name.trim();
    if (!bName) {
      toast.error("Business Name is required");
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
        updated_at: now,
      };

      // Also create or update record in Company collection
      try {
        if (editingBusiness?.id) {
          await updateDoc(doc(db, "Company", editingBusiness.id), {
            name: bName,
            sub_account_id: accountId,
            ...updates,
          });
        } else {
          await addDoc(collection(db, "Company"), {
            name: bName,
            sub_account_id: accountId,
            ...updates,
            created_at: now,
          });
        }
      } catch (companyErr) {
        console.warn("Company collection write:", companyErr);
      }

      // Update selected contacts in Contact collection
      const targetContactIds = bForm.selectedContactIds;
      if (targetContactIds.length > 0) {
        await Promise.all(
          targetContactIds.map(async (cid) => {
            await updateDoc(doc(db, "Contact", cid), updates);
          })
        );
      }

      // If editing an existing business name, update all contacts associated with it
      if (editingBusiness && editingBusiness.name !== bName) {
        const remainingContacts = editingBusiness.contacts.filter((c) => !targetContactIds.includes(c.id));
        await Promise.all(
          remainingContacts.map(async (c) => {
            await updateDoc(doc(db, "Contact", c.id), updates);
          })
        );
      }

      await fetchDbCompanies();
      toast.success(editingBusiness ? "Business details updated" : `Business "${bName}" added successfully`);
      setShowAddModal(false);
      onRefresh?.();
    } catch (err) {
      console.error("Failed to save business:", err);
      toast.error("Failed to save business");
    } finally {
      setSaving(false);
    }
  };

  // Delete Company
  const handleDeleteCompany = async (business) => {
    if (!business) return;
    if (!window.confirm(`Are you sure you want to delete company "${business.name}"?`)) return;
    toast.loading(`Deleting "${business.name}"...`, { id: "del-company" });
    try {
      if (business.id) {
        await deleteDoc(doc(db, "Company", business.id));
      }
      // Also delete any other records in dbCompanies with matching name
      const matching = dbCompanies.filter(
        (c) => (c.name || c.company || "").toLowerCase().trim() === business.name.toLowerCase().trim()
      );
      await Promise.all(matching.map((c) => deleteDoc(doc(db, "Company", c.id))));

      await fetchDbCompanies();
      if (selectedCompanyDrawer?.name?.toLowerCase() === business.name.toLowerCase()) {
        setSelectedCompanyDrawer(null);
      }
      toast.success(`Company "${business.name}" deleted`, { id: "del-company" });
      onRefresh?.();
    } catch (err) {
      console.error("Failed to delete company:", err);
      toast.error("Failed to delete company", { id: "del-company" });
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
        toast.error("The selected file is empty");
        return;
      }

      const parsed = parseCompaniesCsv(text, accountId);
      if (parsed.length === 0) {
        toast.error("No valid company records found in CSV");
        setImportHistory((prev) => [
          {
            id: Date.now(),
            source: fileName,
            importedBy: "You",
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
    toast.loading(`Importing ${parsed.length} companies...`, { id: "import-companies" });

    try {
      const { imported, updated, errors, skippedDuplicates, createdIds } = await batchImportCompanies(
        parsed,
        (done, total) => {
          toast.loading(`Importing ${done} of ${total} companies...`, { id: "import-companies" });
        },
        businessList,
        accountId,
        duplicateStrategy
      );

      // Refresh both Firestore companies and parent contacts
      await fetchDbCompanies();
      onRefresh?.();

      setImportHistory((prev) => [
        {
          id: Date.now(),
          source: fileName,
          importedBy: "You",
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
        toast.loading("Reverting imported companies...", { id: "undo-import" });
        try {
          await Promise.all(createdIds.map((id) => deleteDoc(doc(db, "Company", id))));
          await fetchDbCompanies();
          onRefresh?.();
          toast.success(`Import undone — removed ${createdIds.length} companies`, { id: "undo-import" });
        } catch (e) {
          console.error("Undo failed:", e);
          toast.error("Failed to undo import", { id: "undo-import" });
        }
      };

      let msg = `Successfully imported ${imported} companies!`;
      if (updated > 0 || skippedDuplicates > 0 || errors > 0) {
        const parts = [];
        if (imported > 0) parts.push(`${imported} added`);
        if (updated > 0) parts.push(`${updated} updated`);
        if (skippedDuplicates > 0) parts.push(`${skippedDuplicates} skipped as duplicates`);
        if (errors > 0) parts.push(`${errors} failed`);
        msg = `Company import finished (${parts.join(", ")})`;
      }

      toast.success(msg, {
        id: "import-companies",
        duration: 10000,
        action: createdIds.length > 0 ? { label: "Undo", onClick: undoImport } : undefined
      });
    } catch (err) {
      console.error("Company import error:", err);
      toast.error("Failed to import companies", { id: "import-companies" });
    } finally {
      setCsvImporting(false);
      setCsvPreview(null);
    }
  };

  // CSV Export
  const handleExportCsv = () => {
    const listToExport = filteredBusinesses.length > 0 ? filteredBusinesses : businessList;
    if (listToExport.length === 0) {
      toast.error("No companies to export");
      return;
    }

    const csvContent = exportCompaniesToCsv(listToExport);
    downloadCsvFile(csvContent, `companies-${new Date().toISOString().slice(0, 10)}.csv`);
    toast.success(`Exported ${listToExport.length} companies to CSV`);
  };

  // Link single contact to business
  const handleLinkContact = async (contactId, businessName) => {
    try {
      const bObj = businessList.find((b) => b.name.toLowerCase() === businessName.toLowerCase());
      const updates = {
        company: businessName,
        business_name: businessName,
        website: bObj?.website || "",
        business_phone: bObj?.phone || "",
        address: bObj?.address || "",
        city: bObj?.city || "",
        state: bObj?.state || "",
        updated_at: new Date().toISOString(),
      };
      await updateDoc(doc(db, "Contact", contactId), updates);
      toast.success(`Contact linked to ${businessName}`);
      setShowAddContactModal(null);
      onRefresh?.();
    } catch (err) {
      toast.error("Failed to link contact");
    }
  };

  const handleUnlinkContact = async (contactId, businessName) => {
    try {
      await updateDoc(doc(db, "Contact", contactId), {
        company: "",
        business_name: "",
        updated_at: new Date().toISOString(),
      });
      toast.success("Contact unlinked from company");
      onRefresh?.();
    } catch (err) {
      console.error("Failed to unlink contact:", err);
      toast.error("Failed to unlink contact");
    }
  };

  const activeDrawerCompany = useMemo(() => {
    if (!selectedCompanyDrawer) return null;
    return businessList.find((b) => b.name.toLowerCase() === selectedCompanyDrawer.name.toLowerCase()) || selectedCompanyDrawer;
  }, [selectedCompanyDrawer, businessList]);

  return (
    <div className="flex-1 overflow-auto p-6 bg-background select-none">
      {/* Top Header & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-blue-600/10 text-blue-600 flex items-center justify-center">
              <Building2 className="w-4 h-4" />
            </div>
            <h1 className="text-lg font-bold text-foreground tracking-tight">Companies</h1>
            <span className="text-xs font-semibold bg-primary/10 text-primary border border-primary/20 px-2.5 py-0.5 rounded-full">
              {businessList.length} Companies
            </span>
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            GoHighLevel-style B2B company accounts, organizational data, and contact associations
          </p>
        </div>

        <div className="flex items-center flex-wrap gap-2.5">
          {/* Search Input */}
          <div className="flex items-center gap-2 border border-border rounded-xl px-3 py-1.5 bg-card shadow-2xs">
            <Search className="w-3.5 h-3.5 text-muted-foreground" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search companies, city, industry..."
              className="text-xs outline-none bg-transparent w-48 text-foreground placeholder:text-muted-foreground"
            />
            {search && (
              <button type="button" onClick={() => setSearch("")} className="text-muted-foreground hover:text-foreground">
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Industry Filter */}
          {industries.length > 0 && (
            <div className="flex items-center gap-1 border border-border rounded-xl px-2.5 py-1.5 bg-card text-xs">
              <Filter className="w-3 h-3 text-muted-foreground" />
              <select
                value={industryFilter}
                onChange={(e) => setIndustryFilter(e.target.value)}
                className="bg-transparent text-xs font-medium outline-none text-foreground cursor-pointer"
              >
                <option value="all">All Industries</option>
                {industries.map((ind) => (
                  <option key={ind} value={ind}>{ind}</option>
                ))}
              </select>
            </div>
          )}

          {/* View Mode Toggle: Table vs Cards */}
          <div className="flex items-center border border-border rounded-xl p-0.5 bg-card">
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={cn(
                "p-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer",
                viewMode === "table" ? "bg-primary text-primary-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
              )}
              title="Table View (GoHighLevel Default)"
            >
              <List className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("cards")}
              className={cn(
                "p-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer",
                viewMode === "cards" ? "bg-primary text-primary-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
              )}
              title="Card View"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Hidden CSV File Input */}
          <input
            type="file"
            accept=".csv"
            ref={fileInputRef}
            onChange={handleImportCsv}
            className="hidden"
          />

          {/* Import Companies Button */}
          <button
            type="button"
            onClick={() => setShowImportModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 border border-border rounded-xl text-xs font-semibold text-foreground hover:bg-muted transition-colors shadow-2xs cursor-pointer"
            title="Import Companies from CSV"
          >
            <Download className="w-3.5 h-3.5 text-muted-foreground" />
            <span>Import</span>
          </button>

          {/* Export Companies Button */}
          <button
            type="button"
            onClick={handleExportCsv}
            className="flex items-center gap-1.5 px-3 py-1.5 border border-border rounded-xl text-xs font-semibold text-foreground hover:bg-muted transition-colors shadow-2xs cursor-pointer"
            title="Export Companies to CSV"
          >
            <Download className="w-3.5 h-3.5 rotate-180 text-muted-foreground" />
            <span>Export</span>
          </button>

          {/* Add Company Button */}
          <button
            type="button"
            onClick={handleOpenAddModal}
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-primary-foreground rounded-xl text-xs font-bold hover:bg-primary/90 transition-all shadow-xs cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Company</span>
          </button>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        <div className="p-3.5 rounded-xl border border-border bg-card shadow-2xs">
          <p className="text-[11px] font-semibold text-muted-foreground">Total Companies</p>
          <p className="text-lg font-bold text-foreground mt-0.5">{metrics.totalBiz}</p>
        </div>
        <div className="p-3.5 rounded-xl border border-border bg-card shadow-2xs">
          <p className="text-[11px] font-semibold text-muted-foreground">Contacts in Companies</p>
          <p className="text-lg font-bold text-blue-600 dark:text-blue-400 mt-0.5">{metrics.totalContactsLinked}</p>
        </div>
        <div className="p-3.5 rounded-xl border border-border bg-card shadow-2xs">
          <p className="text-[11px] font-semibold text-muted-foreground">Avg. Contacts / Company</p>
          <p className="text-lg font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">{metrics.avgContacts}</p>
        </div>
        <div className="p-3.5 rounded-xl border border-border bg-card shadow-2xs">
          <p className="text-[11px] font-semibold text-muted-foreground">Top Industry</p>
          <p className="text-sm font-bold text-foreground truncate mt-1">{metrics.topIndustry}</p>
        </div>
      </div>

      {/* Main Companies View: Empty state or Table / Cards */}
      {filteredBusinesses.length === 0 ? (
        <div className="border border-border rounded-2xl bg-card p-12 text-center max-w-md mx-auto my-8 space-y-3 shadow-xs">
          <div className="w-12 h-12 rounded-2xl bg-muted flex items-center justify-center mx-auto text-muted-foreground">
            <Building2 className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-bold text-foreground">No Companies Found</h3>
          <p className="text-xs text-muted-foreground leading-relaxed">
            {search
              ? `No companies matching "${search}". Try searching for another name or keyword.`
              : "Add or bulk import your first company records to organize B2B client accounts and contact associations."}
          </p>
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowImportModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-border rounded-xl text-xs font-semibold hover:bg-muted transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Import CSV
            </button>
            <button
              type="button"
              onClick={handleOpenAddModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-primary text-primary-foreground rounded-xl text-xs font-bold hover:bg-primary/90 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Company
            </button>
          </div>
        </div>
      ) : viewMode === "table" ? (
        /* ── TABLE VIEW (GHL-Style CRM View) ── */
        <div className="border border-border rounded-2xl bg-card overflow-hidden shadow-2xs">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-muted/40 border-b border-border text-muted-foreground font-semibold uppercase text-[10px] tracking-wider select-none">
                <tr>
                  <th className="py-3 px-4">Company Name</th>
                  <th className="py-3 px-4">Phone</th>
                  <th className="py-3 px-4">Email</th>
                  <th className="py-3 px-4">Website</th>
                  <th className="py-3 px-4">Location</th>
                  <th className="py-3 px-4">Associated Contacts</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredBusinesses.map((b) => {
                  const initials = b.name.slice(0, 2).toUpperCase();
                  return (
                    <tr
                      key={b.name}
                      onClick={() => setSelectedCompanyDrawer(b)}
                      className="hover:bg-muted/30 transition-colors group cursor-pointer"
                    >
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 font-extrabold text-xs flex items-center justify-center flex-shrink-0">
                            {initials}
                          </div>
                          <div className="min-w-0">
                            <p className="font-bold text-foreground text-xs group-hover:text-primary transition-colors truncate">
                              {b.name}
                            </p>
                            {b.industry && (
                              <span className="inline-block mt-0.5 text-[10px] bg-muted px-1.5 py-0.2 rounded font-medium text-muted-foreground">
                                {b.industry}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                        {b.phone ? (
                          <button
                            type="button"
                            onClick={() => requestDialer(b.phone, true)}
                            className="flex items-center gap-1 text-foreground hover:text-emerald-600 font-medium cursor-pointer"
                          >
                            <Phone className="w-3 h-3 text-emerald-600 flex-shrink-0" />
                            <span>{b.phone}</span>
                          </button>
                        ) : (
                          <span className="text-muted-foreground/50">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                        {b.email ? (
                          <a
                            href={`mailto:${b.email}`}
                            className="flex items-center gap-1.5 text-foreground hover:text-primary font-medium"
                          >
                            <Mail className="w-3 h-3 text-muted-foreground flex-shrink-0" />
                            <span className="truncate max-w-[130px]">{b.email}</span>
                          </a>
                        ) : (
                          <span className="text-muted-foreground/50">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                        {b.website ? (
                          <a
                            href={b.website.startsWith("http") ? b.website : `https://${b.website}`}
                            target="_blank"
                            rel="noreferrer"
                            className="flex items-center gap-1 text-primary hover:underline font-medium"
                          >
                            <Globe className="w-3 h-3 flex-shrink-0" />
                            <span className="truncate max-w-[120px]">{b.website.replace(/^https?:\/\//, "")}</span>
                            <ExternalLink className="w-2.5 h-2.5 opacity-60" />
                          </a>
                        ) : (
                          <span className="text-muted-foreground/50">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-muted-foreground">
                        {[b.city, b.state].filter(Boolean).join(", ") || "—"}
                      </td>
                      <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedCompanyDrawer(b)}
                            className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300 hover:opacity-80 transition-opacity"
                          >
                            {b.contacts.length} {b.contacts.length === 1 ? "Contact" : "Contacts"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowAddContactModal(b.name)}
                            className="text-muted-foreground hover:text-primary p-1 rounded hover:bg-muted transition-colors cursor-pointer"
                            title="Link Contact"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => setSelectedCompanyDrawer(b)}
                            className="p-1.5 rounded-lg text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors cursor-pointer"
                            title="Open Company Details"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenEditModal(b)}
                            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                            title="Edit Company"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteCompany(b)}
                            className="p-1.5 rounded-lg text-muted-foreground hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                            title="Delete Company"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* ── CARD / GRID VIEW ── */
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredBusinesses.map((b) => {
            const initials = b.name.slice(0, 2).toUpperCase();
            return (
              <div
                key={b.name}
                className="border border-border rounded-2xl bg-card p-4 hover:border-primary/50 hover:shadow-md transition-all flex flex-col justify-between space-y-3 group"
              >
                <div>
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div
                      onClick={() => setSelectedCompanyDrawer(b)}
                      className="flex items-center gap-2.5 min-w-0 cursor-pointer"
                    >
                      <div className="w-10 h-10 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 font-extrabold text-sm flex items-center justify-center flex-shrink-0">
                        {initials}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-foreground truncate group-hover:text-primary transition-colors">
                          {b.name}
                        </p>
                        <div className="flex items-center gap-2 text-[11px] text-muted-foreground mt-0.5">
                          {b.industry ? (
                            <span className="bg-muted px-1.5 py-0.2 rounded font-medium text-[10px]">
                              {b.industry}
                            </span>
                          ) : null}
                          {(b.city || b.state) && (
                            <span className="flex items-center gap-0.5 truncate">
                              <MapPin className="w-2.5 h-2.5 flex-shrink-0" />
                              {[b.city, b.state].filter(Boolean).join(", ")}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => setSelectedCompanyDrawer(b)}
                        className="p-1 text-muted-foreground hover:text-primary hover:bg-muted rounded-lg transition-colors cursor-pointer"
                        title="View Company"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenEditModal(b)}
                        className="p-1 text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors cursor-pointer"
                        title="Edit Company"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteCompany(b)}
                        className="p-1 text-muted-foreground hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                        title="Delete Company"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Web & Phone details */}
                  <div className="flex items-center gap-3 text-[11px] text-muted-foreground mt-3 pt-2.5 border-t border-border/60">
                    {b.website && (
                      <a
                        href={b.website.startsWith("http") ? b.website : `https://${b.website}`}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 hover:text-primary truncate"
                      >
                        <Globe className="w-3 h-3 flex-shrink-0" />
                        <span className="truncate">{b.website.replace(/^https?:\/\//, "")}</span>
                        <ExternalLink className="w-2.5 h-2.5 opacity-60 flex-shrink-0" />
                      </a>
                    )}
                    {b.phone && (
                      <button
                        type="button"
                        onClick={() => requestDialer(b.phone, true)}
                        className="flex items-center gap-1 hover:text-emerald-600 cursor-pointer"
                      >
                        <Phone className="w-3 h-3 text-emerald-600 flex-shrink-0" />
                        <span>{b.phone}</span>
                      </button>
                    )}
                  </div>

                  {/* Associated Contacts */}
                  <div className="mt-3 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <Users className="w-3 h-3" /> Contacts ({b.contacts.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowAddContactModal(b.name)}
                        className="text-[10px] text-primary hover:underline font-bold cursor-pointer"
                      >
                        + Link Contact
                      </button>
                    </div>

                    <div className="space-y-1 max-h-24 overflow-y-auto pr-1">
                      {b.contacts.map((ct) => {
                        const ctName = `${ct.first_name || ""} ${ct.last_name || ""}`.trim() || ct.phone || "Contact";
                        return (
                          <div
                            key={ct.id}
                            onClick={() => accountId && navigate(`/account/${accountId}/contacts/${ct.id}`)}
                            className="flex items-center justify-between p-1.5 rounded-lg hover:bg-muted/70 cursor-pointer transition-colors group/ct"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-foreground truncate group-hover/ct:text-primary">
                                {ctName}
                              </p>
                              {ct.job_title && (
                                <p className="text-[10px] text-muted-foreground truncate">{ct.job_title}</p>
                              )}
                            </div>
                            <ChevronRight className="w-3 h-3 text-muted-foreground group-hover/ct:text-primary group-hover/ct:translate-x-0.5 transition-all flex-shrink-0" />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Card Actions */}
                <div className="pt-2 border-t border-border flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedCompanyDrawer(b)}
                    className="flex-1 py-1.5 px-3 bg-primary/10 hover:bg-primary/20 text-primary rounded-xl text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Company Details</span>
                  </button>
                  {b.phone && (
                    <button
                      type="button"
                      onClick={() => requestDialer(b.phone, true)}
                      className="p-1.5 border border-border rounded-xl text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950 transition-colors cursor-pointer"
                      title="Call Company"
                    >
                      <Phone className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── Slide-Over Drawer: Company Details (GoHighLevel style) ── */}
      {activeDrawerCompany && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-xs animate-in fade-in duration-150"
          onClick={() => setSelectedCompanyDrawer(null)}
        >
          <div
            className="w-full max-w-md bg-card h-full shadow-2xl border-l border-border flex flex-col animate-in slide-in-from-right duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-border bg-muted/20">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-blue-600/10 text-blue-600 font-extrabold text-sm flex items-center justify-center flex-shrink-0">
                  {activeDrawerCompany.name.slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-bold text-foreground truncate">{activeDrawerCompany.name}</h3>
                    {activeDrawerCompany.industry && (
                      <span className="text-[10px] font-semibold bg-muted px-2 py-0.5 rounded text-muted-foreground flex-shrink-0">
                        {activeDrawerCompany.industry}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground truncate">
                    {[activeDrawerCompany.city, activeDrawerCompany.state, activeDrawerCompany.country].filter(Boolean).join(", ") || "No address set"}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => handleOpenEditModal(activeDrawerCompany)}
                  className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors cursor-pointer"
                  title="Edit Company"
                >
                  <Edit3 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteCompany(activeDrawerCompany)}
                  className="p-1.5 text-muted-foreground hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                  title="Delete Company"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedCompanyDrawer(null)}
                  className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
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
                    className="p-2.5 rounded-xl border border-border bg-card hover:border-emerald-500/50 flex items-center gap-2 text-left transition-colors cursor-pointer"
                  >
                    <Phone className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="text-[10px] text-muted-foreground">Phone</p>
                      <p className="font-semibold text-foreground truncate">{activeDrawerCompany.phone}</p>
                    </div>
                  </button>
                )}
                {activeDrawerCompany.email && (
                  <a
                    href={`mailto:${activeDrawerCompany.email}`}
                    className="p-2.5 rounded-xl border border-border bg-card hover:border-primary/50 flex items-center gap-2 text-left transition-colors"
                  >
                    <Mail className="w-3.5 h-3.5 text-primary flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="text-[10px] text-muted-foreground">Email</p>
                      <p className="font-semibold text-foreground truncate">{activeDrawerCompany.email}</p>
                    </div>
                  </a>
                )}
                {activeDrawerCompany.website && (
                  <a
                    href={activeDrawerCompany.website.startsWith("http") ? activeDrawerCompany.website : `https://${activeDrawerCompany.website}`}
                    target="_blank"
                    rel="noreferrer"
                    className="p-2.5 rounded-xl border border-border bg-card hover:border-blue-500/50 flex items-center gap-2 text-left transition-colors col-span-2"
                  >
                    <Globe className="w-3.5 h-3.5 text-blue-600 flex-shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[10px] text-muted-foreground">Website</p>
                      <p className="font-semibold text-primary truncate flex items-center gap-1">
                        <span>{activeDrawerCompany.website}</span>
                        <ExternalLink className="w-2.5 h-2.5" />
                      </p>
                    </div>
                  </a>
                )}
              </div>

              {/* Associated Contacts */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-muted-foreground" />
                    <h4 className="text-xs font-bold text-foreground">
                      Associated Contacts ({activeDrawerCompany.contacts.length})
                    </h4>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddContactModal(activeDrawerCompany.name)}
                    className="text-[11px] text-primary font-bold hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <UserPlus className="w-3 h-3" />
                    <span>Link Contact</span>
                  </button>
                </div>

                {activeDrawerCompany.contacts.length === 0 ? (
                  <div className="border border-dashed border-border rounded-xl p-4 text-center text-xs text-muted-foreground">
                    No contacts associated yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {activeDrawerCompany.contacts.map((c) => {
                      const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "Contact";
                      return (
                        <div
                          key={c.id}
                          className="border border-border rounded-xl p-3 bg-card hover:border-primary/40 transition-colors flex items-center justify-between gap-3"
                        >
                          <div
                            onClick={() => navigate(`/account/${accountId}/contacts/${c.id}`)}
                            className="min-w-0 cursor-pointer flex-1"
                          >
                            <p className="text-xs font-bold text-foreground hover:text-primary transition-colors truncate">
                              {cName}
                            </p>
                            {c.job_title && (
                              <p className="text-[10px] text-muted-foreground truncate">{c.job_title}</p>
                            )}
                            <div className="flex items-center gap-2 text-[10px] text-muted-foreground mt-1">
                              {c.email && <span className="truncate">{c.email}</span>}
                              {c.phone && <span>• {c.phone}</span>}
                            </div>
                          </div>

                          <div className="flex items-center gap-1 flex-shrink-0">
                            {c.phone && (
                              <button
                                type="button"
                                onClick={() => requestDialer(c.phone, true)}
                                className="p-1.5 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950 rounded-lg cursor-pointer"
                                title="Call Contact"
                              >
                                <Phone className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => navigate(`/account/${accountId}/contacts/${c.id}`)}
                              className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg cursor-pointer"
                              title="View Contact Profile"
                            >
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleUnlinkContact(c.id, activeDrawerCompany.name)}
                              className="p-1.5 text-muted-foreground hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950 rounded-lg cursor-pointer"
                              title="Unlink from Company"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Full Address Details */}
              <div className="border-t border-border pt-4">
                <h4 className="text-xs font-bold text-foreground mb-2 flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-muted-foreground" /> Address Details
                </h4>
                <div className="space-y-1 text-xs text-muted-foreground bg-muted/20 p-3 rounded-xl border border-border/60">
                  {activeDrawerCompany.address && <p>{activeDrawerCompany.address}</p>}
                  <p>
                    {[activeDrawerCompany.city, activeDrawerCompany.state, activeDrawerCompany.postal_code].filter(Boolean).join(", ") || "City / State not specified"}
                  </p>
                  {activeDrawerCompany.country && <p>{activeDrawerCompany.country}</p>}
                </div>
              </div>
            </div>

            {/* Drawer Footer */}
            <div className="p-4 border-t border-border flex items-center justify-between bg-muted/20">
              <button
                type="button"
                onClick={() => {
                  onOpenCompany?.(activeDrawerCompany.name);
                  setSelectedCompanyDrawer(null);
                }}
                className="text-xs text-primary font-bold hover:underline flex items-center gap-1 cursor-pointer"
              >
                <Users className="w-3.5 h-3.5" /> View Contacts in List
              </button>
              <button
                type="button"
                onClick={() => setSelectedCompanyDrawer(null)}
                className="px-4 py-1.5 bg-muted text-foreground text-xs font-semibold rounded-xl hover:bg-muted/80 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL 1: Add / Edit Business Modal ── */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="bg-card rounded-2xl w-[520px] max-h-[85vh] flex flex-col shadow-2xl border border-border animate-in zoom-in-95 duration-150 overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-border bg-card">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
                  <Building2 className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-foreground">
                  {editingBusiness ? `Edit Business: ${editingBusiness.name}` : "Add New Business"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleSaveBusiness} className="flex-1 overflow-y-auto p-5 space-y-4">
              <div>
                <label className="text-xs font-bold text-foreground mb-1 block">
                  Business Name <span className="text-red-500">*</span>
                </label>
                <input
                  required
                  value={bForm.name}
                  onChange={(e) => setBForm((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder="e.g. Acme Corporation"
                  className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-primary bg-background text-foreground"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">Industry</label>
                  <input
                    value={bForm.industry}
                    onChange={(e) => setBForm((prev) => ({ ...prev, industry: e.target.value }))}
                    placeholder="e.g. Technology, Healthcare"
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-primary bg-background text-foreground"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">Website</label>
                  <input
                    value={bForm.website}
                    onChange={(e) => setBForm((prev) => ({ ...prev, website: e.target.value }))}
                    placeholder="https://acme.com"
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-primary bg-background text-foreground"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">Business Phone</label>
                  <PhoneInput
                    value={bForm.phone}
                    onChange={(e) => setBForm((prev) => ({ ...prev, phone: e.target.value }))}
                    placeholder="555 000-0000"
                    size="sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">Business Email</label>
                  <input
                    type="email"
                    value={bForm.email}
                    onChange={(e) => setBForm((prev) => ({ ...prev, email: e.target.value }))}
                    placeholder="contact@acme.com"
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-primary bg-background text-foreground"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-foreground mb-1 block">Street Address</label>
                <input
                  value={bForm.address}
                  onChange={(e) => setBForm((prev) => ({ ...prev, address: e.target.value }))}
                  placeholder="123 Market St, Suite 100"
                  className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-primary bg-background text-foreground"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">City</label>
                  <input
                    value={bForm.city}
                    onChange={(e) => setBForm((prev) => ({ ...prev, city: e.target.value }))}
                    placeholder="New York"
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-primary bg-background text-foreground"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">State</label>
                  <input
                    value={bForm.state}
                    onChange={(e) => setBForm((prev) => ({ ...prev, state: e.target.value }))}
                    placeholder="NY"
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-primary bg-background text-foreground"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">Postal Code</label>
                  <input
                    value={bForm.postal_code}
                    onChange={(e) => setBForm((prev) => ({ ...prev, postal_code: e.target.value }))}
                    placeholder="10001"
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-primary bg-background text-foreground"
                  />
                </div>
              </div>

              {/* Assign Contacts */}
              <div>
                <label className="text-xs font-bold text-foreground mb-1.5 flex items-center justify-between">
                  <span>Assign Contacts to this Business</span>
                  <span className="text-[10px] text-muted-foreground font-normal">
                    {bForm.selectedContactIds.length} selected
                  </span>
                </label>
                <div className="max-h-36 overflow-y-auto border border-input rounded-xl p-2 divide-y divide-border/60 bg-muted/20">
                  {contacts.length === 0 ? (
                    <p className="text-xs text-muted-foreground p-2">No contacts in account</p>
                  ) : (
                    contacts.map((c) => {
                      const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "Contact";
                      const isChecked = bForm.selectedContactIds.includes(c.id);
                      return (
                        <label
                          key={c.id}
                          className="flex items-center justify-between py-1.5 px-1 cursor-pointer hover:bg-muted rounded"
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
                              className="rounded text-primary h-3.5 w-3.5"
                            />
                            <span className="text-xs font-medium text-foreground">{cName}</span>
                          </div>
                          <span className="text-[10px] text-muted-foreground">
                            {c.company ? `(${c.company})` : "Unassigned"}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Footer */}
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 border border-border rounded-xl text-xs font-medium hover:bg-muted text-foreground"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 bg-primary text-primary-foreground rounded-xl text-xs font-bold hover:bg-primary/90 disabled:opacity-60 flex items-center gap-1.5"
                >
                  {saving ? "Saving..." : <><Check className="w-3.5 h-3.5" /> Save Business</>}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL 2: Link Contact to Business Modal ── */}
      {showAddContactModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="bg-card rounded-2xl w-[440px] max-h-[80vh] flex flex-col shadow-2xl border border-border animate-in zoom-in-95 duration-150 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border bg-card">
              <div>
                <h3 className="text-sm font-bold text-foreground">Link Contact to {showAddContactModal}</h3>
                <p className="text-xs text-muted-foreground mt-0.5">Select an unlinked contact to associate with this business</p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddContactModal(null)}
                className="p-1 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 divide-y divide-border/60">
              {unlinkedContacts.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-6">
                  All current contacts already have a business assigned!
                </p>
              ) : (
                unlinkedContacts.map((c) => {
                  const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "Contact";
                  return (
                    <div
                      key={c.id}
                      className="flex items-center justify-between py-2 px-2 hover:bg-muted rounded-lg transition-colors"
                    >
                      <div>
                        <p className="text-xs font-semibold text-foreground">{cName}</p>
                        <p className="text-[10px] text-muted-foreground">{c.phone || c.email || "No details"}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleLinkContact(c.id, showAddContactModal)}
                        className="px-3 py-1 bg-primary/10 hover:bg-primary/20 text-primary text-xs font-bold rounded-lg transition-colors cursor-pointer"
                      >
                        Link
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