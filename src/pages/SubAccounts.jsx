import { createSubAccountApi } from "@/lib/billingApi";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import {
  Plus, Building2, Phone, Mail, MoreHorizontal, Edit, Trash2,
  ExternalLink, Search, RefreshCw, LayoutGrid, List, Sparkles, MapPin,
  CheckCircle2, Shield, ChevronRight, Copy, Check
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import SubAccountForm from "@/components/subaccounts/SubAccountForm";
import { assignSubAccountOwnerAfterSave, stripLegacyOwnerEmail } from "@/lib/subAccountOwner";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

const _listDocs = async (coll, sortField, limitNum, user) => {
  try {
    const fetchedMap = new Map();
    if (coll === "SubAccount") {
      if (user?.isPlatformAdmin) {
        const snap = await getDocs(collection(db, coll));
        snap.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
      } else {
        if (user?.agency_id) {
          try {
            const snap = await getDocs(query(collection(db, coll), where("agency_id", "==", user.agency_id)));
            snap.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
          } catch {}
        }
        const assigned = Array.isArray(user?.assigned_subaccounts) ? user.assigned_subaccounts : [];
        if (assigned.length > 0) {
          const snaps = await Promise.all(
            assigned.map((id) => getDoc(doc(db, coll, id)).catch(() => null))
          );
          snaps.filter((s) => s && s.exists()).forEach((s) => fetchedMap.set(s.id, { id: s.id, ...s.data() }));
        }
        if (user?.uid) {
          try {
            const ownSnap = await getDocs(query(collection(db, coll), where("owner_uid", "==", user.uid)));
            ownSnap.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
          } catch {}
        }
        if (user?.email) {
          const cleanEmail = user.email.toLowerCase().trim();
          try {
            const emailSnap = await getDocs(query(collection(db, coll), where("owner_email", "==", cleanEmail)));
            emailSnap.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
          } catch {}
          try {
            const emailSnap2 = await getDocs(query(collection(db, coll), where("email", "==", cleanEmail)));
            emailSnap2.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
          } catch {}
        }
      }
    } else {
      const snap = await getDocs(collection(db, coll));
      snap.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
    }
    let results = Array.from(fetchedMap.values());
    if (sortField) {
      const desc = sortField.startsWith('-');
      const field = desc ? sortField.slice(1) : sortField;
      results.sort((a, b) => {
        const aVal = a[field] || '';
        const bVal = b[field] || '';
        return desc ? (bVal > aVal ? 1 : -1) : (aVal > bVal ? 1 : -1);
      });
    }
    if (limitNum) {
      results = results.slice(0, limitNum);
    }
    return results;
  } catch (err) {
    console.error("Failed to list sub-accounts:", err);
    return [];
  }
};

const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), {
    ...data,
    created_date: new Date().toISOString(),
  });
  return { id: ref.id, ...data };
};

const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), {
    ...data,
    updated_at: new Date().toISOString(),
  });
  return { id, ...data };
};

const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};

const STATUS_CONFIG = {
  active: { label: "Active", style: "bg-emerald-50 text-emerald-700 border-emerald-200", dot: "bg-emerald-500" },
  trial: { label: "Trialing", style: "bg-blue-50 text-blue-700 border-blue-200", dot: "bg-blue-500" },
  suspended: { label: "Suspended", style: "bg-red-50 text-red-700 border-red-200", dot: "bg-red-500" },
};

const PLAN_CONFIG = {
  starter: { label: "Starter", style: "bg-slate-100 text-slate-700 border-slate-200" },
  pro: { label: "Pro Tier", style: "bg-purple-50 text-purple-700 border-purple-200 font-bold" },
  enterprise: { label: "Enterprise", style: "bg-amber-50 text-amber-800 border-amber-200 font-extrabold" },
};

const emptyForm = {
  name: "", business_type: "", first_name: "", last_name: "",
  email: "", phone: "", phone_country_code: "", address: "",
  city: "", state: "", country: "", postal_code: "", website: "",
  timezone: "", status: "active", plan: "starter", social_links: {}
};

export default function SubAccounts() {
  const navigate = useNavigate();
  const { user, activeAgencyId, setActiveAgencyId, refreshUserProfile } = useAuth();
  const ent = useEntitlements();
  const subLimit = ent.limit("sub_accounts");
  const subUsed = ent.usage?.sub_accounts ?? 0;
  const atLimit = !user?.isPlatformAdmin && subLimit !== -1 && subUsed >= subLimit;
  const [accounts, setAccounts] = useState([]);
  const [agencies, setAgencies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [createdCredentials, setCreatedCredentials] = useState(null);
  const [copiedPassword, setCopiedPassword] = useState(false);

  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [planFilter, setPlanFilter] = useState("all");
  const [selectedAgencyFilter, setSelectedAgencyFilter] = useState(activeAgencyId || "all");
  const [viewMode, setViewMode] = useState("grid"); // 'grid' | 'table'

  useEffect(() => {
    if (activeAgencyId) {
      setSelectedAgencyFilter(activeAgencyId);
    }
  }, [activeAgencyId]);

  const load = async () => {
    setLoading(true);
    try {
      if (user?.isPlatformAdmin) {
        const agSnap = await getDocs(collection(db, "Agency")).catch(() => ({ docs: [] }));
        setAgencies((agSnap.docs || []).map((d) => ({ id: d.id, ...d.data() })));
      }
      const data = await _listDocs("SubAccount", "-created_date", 150, user);
      setAccounts(data);
    } catch (err) {
      console.error("Failed to load subaccounts:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [user?.agency_id, user?.isPlatformAdmin]);

  const openNew = () => {
    setForm({
      ...emptyForm,
      agency_id: activeAgencyId || user?.agency_id || (agencies.length > 0 ? agencies[0].id : ""),
    });
    setEditing(null);
    setShowForm(true);
  };
  const openEdit = (a) => { setForm({...a}); setEditing(a.id); setShowForm(true); };

  const handleSave = async () => {
    if (!form.name?.trim()) {
      toast.error("Please enter an Account Name.");
      return;
    }
    const cleanEmail = (form.email || "").trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      toast.error("Please enter a valid Owner Email address for this sub-account.");
      return;
    }

    setSaving(true);
    try {
      // A sub-account always belongs to exactly one agency. Agency owners can
      // only create inside their own agency; only a platform admin picks one.
      const targetAgencyId = user?.isPlatformAdmin
        ? (form.agency_id || activeAgencyId || null)
        : (user?.agency_id || null);
      if (!targetAgencyId) {
        toast.error("No agency is linked to your account yet. Please reload or contact support.");
        setSaving(false);
        return;
      }

      if (editing) {
        const cleanForm = stripLegacyOwnerEmail({ ...form, email: cleanEmail, owner_email: cleanEmail });
        await _updateDoc("SubAccount", editing, { ...cleanForm, agency_id: targetAgencyId, email: cleanEmail, owner_email: cleanEmail });
        const assignResult = await assignSubAccountOwnerAfterSave(editing, cleanForm);
        if (assignResult?.uid) {
          await _updateDoc("SubAccount", editing, {
            owner_uid: assignResult.uid,
            owner_email: cleanEmail,
            email: cleanEmail,
          }).catch(() => {});
        }
        if (cleanEmail === user?.email?.toLowerCase() && typeof refreshUserProfile === "function") {
          await refreshUserProfile();
        }
        toast.success("Sub-account updated successfully");
      } else {
        const cleanForm = stripLegacyOwnerEmail({ ...form, email: cleanEmail, owner_email: cleanEmail });
        // Created server-side so the plan's sub-account limit cannot be bypassed.
        const created = await createSubAccountApi({ agencyId: targetAgencyId, account: cleanForm });
        await _updateDoc("SubAccount", created.id, { owner_email: cleanEmail, email: cleanEmail }).catch(() => {});
        const assignResult = await assignSubAccountOwnerAfterSave(created.id, cleanForm);
        if (assignResult?.uid) {
          await _updateDoc("SubAccount", created.id, {
            owner_uid: assignResult.uid,
            owner_email: cleanEmail,
            email: cleanEmail,
          }).catch(() => {});
        }
        if (cleanEmail === user?.email?.toLowerCase() && typeof refreshUserProfile === "function") {
          await refreshUserProfile();
        }
        if (assignResult?.isNew && assignResult?.tempPassword) {
          setCreatedCredentials({
            accountName: form.name,
            email: cleanEmail,
            tempPassword: assignResult.tempPassword,
            emailSent: assignResult.emailSent,
          });
        }
        toast.success("Sub-account created successfully");
      }
      setShowForm(false);
      load();
    } catch (err) {
      console.error("Save error:", err);
      toast.error("Failed to save sub-account: " + (err?.message || ""));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id, name) => {
    if (!window.confirm(`Are you sure you want to delete "${name || 'this account'}"?`)) return;
    try {
      await _deleteDoc("SubAccount", id);
      toast.success("Sub-account deleted");
      load();
    } catch (err) {
      toast.error("Failed to delete sub-account");
    }
  };

  // Filter accounts
  const filteredAccounts = accounts.filter((a) => {
    const matchesStatus =
      statusFilter === "all" ||
      (statusFilter === "active" && a.status === "active") ||
      (statusFilter === "trial" && a.status === "trial") ||
      (statusFilter === "suspended" && a.status === "suspended");

    const matchesPlan =
      planFilter === "all" ||
      (planFilter === "starter" && a.plan === "starter") ||
      (planFilter === "pro" && a.plan === "pro") ||
      (planFilter === "enterprise" && a.plan === "enterprise");

    const q = searchQuery.toLowerCase().trim();
    const matchesSearch =
      !q ||
      a.name?.toLowerCase().includes(q) ||
      a.business_type?.toLowerCase().includes(q) ||
      a.email?.toLowerCase().includes(q) ||
      a.city?.toLowerCase().includes(q);

    const matchesAgency =
      !user?.isPlatformAdmin ||
      selectedAgencyFilter === "all" ||
      a.agency_id === selectedAgencyFilter;

    return matchesStatus && matchesPlan && matchesSearch && matchesAgency;
  });

  const activeCount = accounts.filter(a => a.status === "active").length;
  const trialCount = accounts.filter(a => a.status === "trial").length;
  const enterpriseCount = accounts.filter(a => a.plan === "enterprise" || a.plan === "pro").length;

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto font-sans">
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 leading-tight">
            Sub-Accounts & Locations
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 font-medium mt-0.5">
            Launch and manage client CRM instances and telephony across your agency workspace.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {subLimit !== -1 && !user?.isPlatformAdmin && (
            <span className={`text-xs font-semibold px-3 py-1.5 rounded-full border ${atLimit ? "bg-red-50 text-red-700 border-red-200" : "bg-slate-50 text-slate-600 border-slate-200"}`}>{subUsed} of {subLimit} sub-account{subLimit === 1 ? "" : "s"}</span>
          )}
          <Button
            size="sm"
            disabled={atLimit}
            title={atLimit ? "Your plan's sub-account limit is reached. Upgrade in Settings → Billing." : undefined}
            onClick={openNew}
            className="rounded-2xl text-xs gap-2 h-11 px-5 bg-blue-600 hover:bg-blue-700 text-white shadow-xs font-bold transition-all cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Sub-Account</span>
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={load}
            disabled={loading}
            className="rounded-2xl text-xs gap-1.5 h-11 px-4 bg-white border-slate-200/80 text-slate-700 hover:bg-slate-50 shadow-2xs font-bold transition-all cursor-pointer"
          >
            <RefreshCw className={cn("w-3.5 h-3.5 text-slate-400", loading && "animate-spin")} />
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      {/* Donezo Top 4 Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-slate-900 border border-slate-800 text-white rounded-3xl p-6 shadow-sm flex flex-col justify-between group">
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-blue-200/90 tracking-wide">Total Sub-Accounts</span>
            <div className="w-8 h-8 rounded-full border border-white/20 bg-white/10 flex items-center justify-center text-white">
              <Building2 className="w-4 h-4" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-white">{accounts.length}</div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-blue-500/20 text-blue-300 border border-blue-400/30 px-2.5 py-1 rounded-full text-[11px] font-bold">
              Multi-Tenant Hierarchy
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-xs flex flex-col justify-between group hover:border-slate-300 transition-all">
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-slate-700 tracking-wide">Active Locations</span>
            <div className="w-8 h-8 rounded-full border border-slate-200 flex items-center justify-center text-blue-600">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900">{activeCount}</div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 border border-blue-200/60 px-2.5 py-1 rounded-full text-[11px] font-bold">
              {accounts.length ? Math.round((activeCount / accounts.length) * 100) : 0}% Active Rate
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-xs flex flex-col justify-between group hover:border-slate-300 transition-all">
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-slate-700 tracking-wide">Trial Locations</span>
            <div className="w-8 h-8 rounded-full border border-slate-200 flex items-center justify-center text-indigo-500">
              <Sparkles className="w-4 h-4" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900">{trialCount}</div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-indigo-50 text-indigo-700 border border-indigo-200/60 px-2.5 py-1 rounded-full text-[11px] font-bold">
              In Onboarding
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-xs flex flex-col justify-between group hover:border-slate-300 transition-all">
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-slate-700 tracking-wide">Pro & Enterprise</span>
            <div className="w-8 h-8 rounded-full border border-slate-200 flex items-center justify-center text-purple-600">
              <Shield className="w-4 h-4" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900">{enterpriseCount}</div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-purple-50 text-purple-700 border border-purple-200/60 px-2.5 py-1 rounded-full text-[11px] font-bold">
              High Value Accounts
            </span>
          </div>
        </div>
      </div>

      {/* Main Panel */}
      <div className="bg-white border border-slate-200 rounded-3xl shadow-sm overflow-hidden">
        {/* Controls & Filter Bar */}
        <div className="p-4 border-b border-slate-200 bg-slate-50/60 flex flex-col md:flex-row md:items-center justify-between gap-3">
          {/* Search Input */}
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by name, city, email, or type..."
              className="pl-10 text-xs h-10 rounded-xl bg-white border-slate-200 focus:bg-white"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-3 top-3 text-xs text-slate-400 hover:text-slate-600"
              >
                Clear
              </button>
            )}
          </div>

          {/* Filter & View Mode Controls */}
          <div className="flex items-center gap-2 flex-wrap">
            {/* Platform Admin Agency Filter */}
            {user?.isPlatformAdmin && agencies.length > 0 && (
              <div className="flex items-center gap-1.5 bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800/60 px-2.5 py-1 rounded-xl text-xs">
                <Shield className="w-3.5 h-3.5 text-purple-600 flex-shrink-0" />
                <select
                  value={selectedAgencyFilter}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSelectedAgencyFilter(val);
                    if (val !== "all") setActiveAgencyId(val);
                    else setActiveAgencyId(null);
                  }}
                  className="bg-transparent text-xs font-semibold text-purple-900 dark:text-purple-200 outline-none cursor-pointer"
                >
                  <option value="all">All Agencies ({accounts.length})</option>
                  {agencies.map((ag) => (
                    <option key={ag.id} value={ag.id}>
                      🏢 {ag.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Status filters */}
            <div className="flex items-center bg-slate-200/60 p-1 rounded-xl">
              {[
                { id: "all", label: "All Status" },
                { id: "active", label: "Active" },
                { id: "trial", label: "Trial" },
                { id: "suspended", label: "Suspended" },
              ].map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStatusFilter(st.id)}
                  className={cn(
                    "px-2.5 py-1 rounded-lg text-xs font-semibold transition-all",
                    statusFilter === st.id
                      ? "bg-white text-slate-900 shadow-2xs"
                      : "text-slate-500 hover:text-slate-800"
                  )}
                >
                  {st.label}
                </button>
              ))}
            </div>

            {/* View switcher (Grid vs Table) */}
            <div className="flex items-center bg-slate-200/60 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setViewMode("grid")}
                className={cn(
                  "p-1.5 rounded-lg text-xs transition-all",
                  viewMode === "grid" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-500 hover:text-slate-800"
                )}
                title="Grid View"
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode("table")}
                className={cn(
                  "p-1.5 rounded-lg text-xs transition-all",
                  viewMode === "table" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-500 hover:text-slate-800"
                )}
                title="Table View"
              >
                <List className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Content View */}
        {loading ? (
          <div className="py-24 text-center text-xs text-slate-400 flex flex-col items-center gap-3">
            <RefreshCw className="w-8 h-8 animate-spin text-blue-600" />
            <p className="font-semibold text-slate-600">Loading sub-accounts...</p>
          </div>
        ) : filteredAccounts.length === 0 ? (
          <div className="py-20 text-center text-xs text-slate-500 space-y-2">
            <Building2 className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="font-bold text-slate-700 text-sm">No sub-accounts found</p>
            <p className="text-slate-400 max-w-sm mx-auto">
              {searchQuery ? `No sub-accounts match "${searchQuery}"` : "Click 'Add Sub-Account' to create your first client location."}
            </p>
          </div>
        ) : viewMode === "grid" ? (
          /* GRID VIEW */
          <div className="p-6 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filteredAccounts.map((a) => {
              const statusCfg = STATUS_CONFIG[a.status] || STATUS_CONFIG.active;
              const planCfg = PLAN_CONFIG[a.plan] || PLAN_CONFIG.starter;
              const initials = a.name?.[0]?.toUpperCase() || "A";

              return (
                <div
                  key={a.id}
                  onClick={() => navigate(`/account/${a.id}/launchpad`)}
                  className="group bg-white border border-slate-200 rounded-3xl p-5 hover:shadow-xl hover:border-blue-300 transition-all cursor-pointer flex flex-col justify-between relative overflow-hidden"
                >
                  <div className="space-y-4">
                    {/* Header line */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-11 h-11 rounded-2xl bg-blue-600 text-white font-bold text-sm flex items-center justify-center shadow-xs flex-shrink-0">
                          {a.logo_url ? (
                            <img src={a.logo_url} alt="" className="w-full h-full rounded-2xl object-cover" />
                          ) : (
                            initials
                          )}
                        </div>
                        <div className="min-w-0">
                          <h3 className="font-bold text-slate-900 text-sm truncate group-hover:text-blue-600 transition-colors">
                            {a.name}
                          </h3>
                          <p className="text-xs text-slate-400 truncate mt-0.5">
                            {a.business_type || "Client Location"}
                          </p>
                        </div>
                      </div>

                      <DropdownMenu>
                        <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                          <Button variant="ghost" size="sm" className="h-8 w-8 p-0 rounded-xl hover:bg-slate-100 flex-shrink-0">
                            <MoreHorizontal className="w-4 h-4 text-slate-400" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()} className="w-52 p-1.5 rounded-2xl text-xs shadow-xl border-slate-200">
                          <DropdownMenuLabel className="font-bold text-[10px] text-slate-400 uppercase tracking-wider px-2 py-1">
                            Location Menu
                          </DropdownMenuLabel>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onClick={() => navigate(`/account/${a.id}/launchpad`)} className="cursor-pointer font-bold text-blue-600 focus:bg-blue-50 rounded-xl py-2">
                            <ExternalLink className="w-4 h-4 mr-2" /> Launch Account
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => openEdit(a)} className="cursor-pointer font-medium focus:bg-slate-100 rounded-xl py-2">
                            <Edit className="w-4 h-4 mr-2 text-slate-500" /> Edit Details
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => navigate(`/sub-accounts/${a.id}/config`)} className="cursor-pointer font-medium focus:bg-slate-100 rounded-xl py-2">
                            <Shield className="w-4 h-4 mr-2 text-slate-500" /> Configurations
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onClick={() => handleDelete(a.id, a.name)} className="cursor-pointer text-red-600 font-medium focus:bg-red-50 rounded-xl py-2">
                            <Trash2 className="w-4 h-4 mr-2" /> Delete Account
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>

                    {/* Metadata contact lines */}
                    <div className="space-y-1.5 pt-2 border-t border-slate-100 text-xs text-slate-500">
                      {a.email && (
                        <div className="flex items-center gap-2 truncate">
                          <Mail className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                          <span className="truncate">{a.email}</span>
                        </div>
                      )}
                      {a.phone && (
                        <div className="flex items-center gap-2 truncate">
                          <Phone className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                          <span className="truncate">{a.phone}</span>
                        </div>
                      )}
                      {a.city && (
                        <div className="flex items-center gap-2 truncate">
                          <MapPin className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                          <span className="truncate">{[a.city, a.state].filter(Boolean).join(", ")}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Footer Badges & Quick Action */}
                  <div className="pt-4 mt-4 border-t border-slate-100 flex items-center justify-between">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {user?.isPlatformAdmin && a.agency_id && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800 truncate max-w-[130px]">
                          🏢 {agencies.find((ag) => ag.id === a.agency_id)?.name || a.agency_id}
                        </span>
                      )}
                      <span className={cn("text-[11px] font-semibold px-2.5 py-0.5 rounded-full border flex items-center gap-1", statusCfg.style)}>
                        <span className={cn("w-1.5 h-1.5 rounded-full", statusCfg.dot)}></span>
                        {statusCfg.label}
                      </span>
                      <span className={cn("text-[11px] font-semibold px-2.5 py-0.5 rounded-full border", planCfg.style)}>
                        {planCfg.label}
                      </span>
                    </div>

                    <span className="text-xs font-bold text-blue-600 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                      Open <ChevronRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* TABLE VIEW */
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-100/50 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <th className="py-3.5 px-4">Account Name</th>
                  {user?.isPlatformAdmin && <th className="py-3.5 px-4">Agency</th>}
                  <th className="py-3.5 px-4">Business Type</th>
                  <th className="py-3.5 px-4">Contact Info</th>
                  <th className="py-3.5 px-4">Location</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4">Plan</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredAccounts.map((a) => {
                  const statusCfg = STATUS_CONFIG[a.status] || STATUS_CONFIG.active;
                  const planCfg = PLAN_CONFIG[a.plan] || PLAN_CONFIG.starter;
                  const initials = a.name?.[0]?.toUpperCase() || "A";

                  return (
                    <tr
                      key={a.id}
                      onClick={() => navigate(`/account/${a.id}/launchpad`)}
                      className="hover:bg-slate-50/90 transition-colors cursor-pointer group"
                    >
                      <td className="py-4 px-4 font-bold text-slate-900">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-xl bg-blue-600 text-white font-bold text-xs flex items-center justify-center shadow-xs flex-shrink-0">
                            {initials}
                          </div>
                          <span className="group-hover:text-blue-600 transition-colors truncate">{a.name}</span>
                        </div>
                      </td>
                      {user?.isPlatformAdmin && (
                        <td className="py-4 px-4">
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800">
                            🏢 {agencies.find((ag) => ag.id === a.agency_id)?.name || a.agency_id || "—"}
                          </span>
                        </td>
                      )}
                      <td className="py-4 px-4 text-slate-600 font-medium">{a.business_type || "Client Location"}</td>
                      <td className="py-4 px-4 text-slate-500">
                        <div>{a.email || "—"}</div>
                        <div className="text-[11px] text-slate-400">{a.phone || ""}</div>
                      </td>
                      <td className="py-4 px-4 text-slate-500">{[a.city, a.state].filter(Boolean).join(", ") || "—"}</td>
                      <td className="py-4 px-4">
                        <span className={cn("text-[10px] font-semibold px-2 py-0.5 rounded-full border inline-flex items-center gap-1", statusCfg.style)}>
                          <span className={cn("w-1.5 h-1.5 rounded-full", statusCfg.dot)}></span>
                          {statusCfg.label}
                        </span>
                      </td>
                      <td className="py-4 px-4">
                        <span className={cn("text-[10px] font-semibold px-2 py-0.5 rounded-full border", planCfg.style)}>
                          {planCfg.label}
                        </span>
                      </td>
                      <td className="py-4 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="sm" className="h-8 w-8 p-0 rounded-xl hover:bg-slate-200/60">
                              <MoreHorizontal className="w-4 h-4 text-slate-500" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-52 p-1.5 rounded-2xl text-xs shadow-xl border-slate-200">
                            <DropdownMenuLabel className="font-bold text-[10px] text-slate-400 uppercase tracking-wider px-2 py-1">
                              Location Menu
                            </DropdownMenuLabel>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={() => navigate(`/account/${a.id}/launchpad`)} className="cursor-pointer font-bold text-blue-600 focus:bg-blue-50 rounded-xl py-2">
                              <ExternalLink className="w-4 h-4 mr-2" /> Launch Account
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => openEdit(a)} className="cursor-pointer font-medium focus:bg-slate-100 rounded-xl py-2">
                              <Edit className="w-4 h-4 mr-2 text-slate-500" /> Edit Details
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={() => handleDelete(a.id, a.name)} className="cursor-pointer text-red-600 font-medium focus:bg-red-50 rounded-xl py-2">
                              <Trash2 className="w-4 h-4 mr-2" /> Delete Account
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Sub-Account Modal */}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-2xl rounded-3xl max-h-[90vh] overflow-y-auto shadow-2xl p-6">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold flex items-center gap-2">
              <Building2 className="w-5 h-5 text-blue-600" />
              {editing ? "Edit Sub-Account" : "Add New Sub-Account"}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 mt-1">
              {editing ? "Update details for this client location." : "Create a new sub-account instance for your client."}
            </DialogDescription>
          </DialogHeader>

          <div className="py-3">
            <SubAccountForm form={form} setForm={setForm} agencies={user?.isPlatformAdmin ? agencies : []} />
          </div>

          <DialogFooter className="pt-3 border-t border-slate-100">
            <Button variant="outline" onClick={() => setShowForm(false)} className="rounded-xl text-xs">
              Cancel
            </Button>
            <Button
              onClick={handleSave}
              disabled={saving || !form.name}
              className="rounded-xl text-xs bg-blue-600 hover:bg-blue-700 text-white font-semibold shadow-xs"
            >
              {saving ? "Saving..." : editing ? "Save Changes" : "Create Sub-Account"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Newly Created Owner Credentials Modal */}
      <Dialog open={Boolean(createdCredentials)} onOpenChange={(open) => !open && setCreatedCredentials(null)}>
        <DialogContent className="max-w-md rounded-3xl shadow-2xl p-6 bg-white border-slate-200">
          <DialogHeader>
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mb-2">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <DialogTitle className="text-lg font-bold text-slate-900">
              Sub-Account Owner Login Created
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              The owner account for <strong className="text-slate-800">{createdCredentials?.accountName}</strong> has been created in the database.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-3">
            <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-2.5">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Owner Email</span>
                <p className="text-xs font-semibold text-slate-900 mt-0.5">{createdCredentials?.email}</p>
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Temporary Password</span>
                <div className="flex items-center justify-between mt-1 gap-2">
                  <code className="text-xs font-mono font-bold bg-white px-3 py-1.5 rounded-xl border border-slate-200 text-slate-800 flex-1 truncate">
                    {createdCredentials?.tempPassword}
                  </code>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      navigator.clipboard.writeText(`Email: ${createdCredentials?.email}\nPassword: ${createdCredentials?.tempPassword}`);
                      setCopiedPassword(true);
                      setTimeout(() => setCopiedPassword(false), 2000);
                      toast.success("Credentials copied to clipboard");
                    }}
                    className="h-9 text-xs rounded-xl gap-1.5 px-3 shrink-0"
                  >
                    {copiedPassword ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5 text-slate-500" />}
                    <span>{copiedPassword ? "Copied" : "Copy"}</span>
                  </Button>
                </div>
              </div>
            </div>

            {createdCredentials?.emailSent ? (
              <p className="text-[11px] text-emerald-600 font-medium flex items-center gap-1.5">
                <Check className="w-3.5 h-3.5" /> Welcome & sign-in details have been emailed to {createdCredentials?.email}.
              </p>
            ) : (
              <p className="text-[11px] text-amber-600 font-medium">
                Note: Invite email couldn&apos;t be sent automatically. Please copy and share these credentials with the client.
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              onClick={() => setCreatedCredentials(null)}
              className="w-full rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs h-10"
            >
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}