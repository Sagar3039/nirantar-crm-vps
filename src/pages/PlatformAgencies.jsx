import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import {
  Shield, Building2, Plus, RefreshCw, Ban, CheckCircle2, Trash2,
  Users as UsersIcon, ArrowRight, Edit3, Check, Layers
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { functions, db } from "@/lib/firebase";
import { httpsCallable } from "firebase/functions";
import { collection, getDocs } from "firebase/firestore";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

export default function PlatformAgencies() {
  const navigate = useNavigate();
  const { user, activeAgencyId, setActiveAgencyId } = useAuth();
  const [agencies, setAgencies] = useState([]);
  const [subAccountCounts, setSubAccountCounts] = useState({});
  const [userCounts, setUserCounts] = useState({});
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editAgency, setEditAgency] = useState(null);
  const [form, setForm] = useState({ name: "", owner_email: "" });
  const [editForm, setEditForm] = useState({ name: "", owner_email: "", status: "active" });

  const load = async () => {
    setLoading(true);
    try {
      const res = await httpsCallable(functions, "listAgencies")({});
      const list = res.data?.agencies || [];
      setAgencies(list);

      const [subAccSnap, usersSnap] = await Promise.all([
        getDocs(collection(db, "SubAccount")),
        getDocs(collection(db, "Users")),
      ]);
      const subCounts = {};
      subAccSnap.docs.forEach((d) => {
        const agencyId = d.data().agency_id;
        if (agencyId) subCounts[agencyId] = (subCounts[agencyId] || 0) + 1;
      });
      const uCounts = {};
      usersSnap.docs.forEach((d) => {
        const agencyId = d.data().agency_id;
        if (agencyId) uCounts[agencyId] = (uCounts[agencyId] || 0) + 1;
      });
      setSubAccountCounts(subCounts);
      setUserCounts(uCounts);
    } catch (err) {
      console.error("Failed to load agencies:", err);
      toast.error("Failed to load agencies");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const handleCreate = async () => {
    if (!form.name.trim()) return;
    setCreating(true);
    try {
      const res = await httpsCallable(functions, "createAgency")({
        name: form.name.trim(),
        owner_email: form.owner_email.trim() || null
      });
      toast.success("Agency created successfully");
      setShowForm(false);
      setForm({ name: "", owner_email: "" });
      if (res.data?.id) {
        setActiveAgencyId(res.data.id);
      }
      load();
    } catch (err) {
      console.error(err);
      toast.error(err.message || "Failed to create agency");
    } finally {
      setCreating(false);
    }
  };

  const handleUpdate = async () => {
    if (!editAgency || !editForm.name.trim()) return;
    setUpdating(true);
    try {
      await httpsCallable(functions, "updateAgency")({
        agencyId: editAgency.id,
        name: editForm.name.trim(),
        status: editForm.status,
      });
      toast.success("Agency updated successfully");
      setEditAgency(null);
      load();
    } catch (err) {
      console.error(err);
      toast.error(err.message || "Failed to update agency");
    } finally {
      setUpdating(false);
    }
  };

  const handleSwitchAgency = (agency) => {
    setActiveAgencyId(agency.id);
    toast.success(`Switched active context to: ${agency.name}`);
    navigate("/dashboard");
  };

  const handleViewAllAgencies = () => {
    setActiveAgencyId(null);
    toast.info("Switched to Global Multi-Agency Overview");
  };

  const toggleStatus = async (agency) => {
    const nextStatus = agency.status === "suspended" ? "active" : "suspended";
    try {
      await httpsCallable(functions, "updateAgency")({ agencyId: agency.id, status: nextStatus });
      toast.success(nextStatus === "suspended" ? "Agency suspended" : "Agency reactivated");
      load();
    } catch (err) {
      toast.error(err.message || "Failed to update agency");
    }
  };

  const handleDelete = async (agency) => {
    if (!window.confirm(`Delete "${agency.name}"? This only works if it has no sub-accounts left.`)) return;
    try {
      await httpsCallable(functions, "deleteAgency")({ agencyId: agency.id });
      if (activeAgencyId === agency.id) {
        setActiveAgencyId(null);
      }
      toast.success("Agency deleted");
      load();
    } catch (err) {
      toast.error(err.message || "Failed to delete agency");
    }
  };

  const totalSubAccounts = Object.values(subAccountCounts).reduce((a, b) => a + b, 0);
  const totalUsers = Object.values(userCounts).reduce((a, b) => a + b, 0);
  const activeAgenciesCount = agencies.filter((a) => a.status !== "suspended").length;

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto font-sans">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 leading-tight">
            Platform Agency Management
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 font-medium mt-0.5">
            Highest tier administration console. Manage, switch, and supervise all agencies across the platform.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <Button
            size="sm"
            onClick={() => setShowForm(true)}
            className="rounded-2xl text-xs gap-2 h-11 px-5 bg-blue-600 hover:bg-blue-700 text-white shadow-xs font-bold transition-all cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>New Agency</span>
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

      {/* Global KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-slate-900 border border-slate-800 text-white rounded-3xl p-6 shadow-sm flex flex-col justify-between group">
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-blue-200/90 tracking-wide">Total Agencies</span>
            <div className="w-8 h-8 rounded-full border border-white/20 bg-white/10 flex items-center justify-center text-white">
              <Shield className="w-4 h-4" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-white">{agencies.length}</div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-blue-500/20 text-blue-300 border border-blue-400/30 px-2.5 py-1 rounded-full text-[11px] font-bold">
              {activeAgenciesCount} Active Agencies
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-xs flex flex-col justify-between group hover:border-slate-300 transition-all">
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-slate-700 tracking-wide">Total Sub-Accounts</span>
            <div className="w-8 h-8 rounded-full border border-slate-200 flex items-center justify-center text-blue-600">
              <Building2 className="w-4 h-4" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900">{totalSubAccounts}</div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 border border-blue-200/60 px-2.5 py-1 rounded-full text-[11px] font-bold">
              Across all agencies
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-xs flex flex-col justify-between group hover:border-slate-300 transition-all">
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-slate-700 tracking-wide">Total Members</span>
            <div className="w-8 h-8 rounded-full border border-slate-200 flex items-center justify-center text-indigo-500">
              <UsersIcon className="w-4 h-4" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900">{totalUsers}</div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-indigo-50 text-indigo-700 border border-indigo-200/60 px-2.5 py-1 rounded-full text-[11px] font-bold">
              Owners, admins & staff
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-xs flex flex-col justify-between group hover:border-slate-300 transition-all">
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-slate-700 tracking-wide">Active Focus Scope</span>
            <div className="w-8 h-8 rounded-full border border-slate-200 flex items-center justify-center text-purple-600">
              <Layers className="w-4 h-4" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-base font-black tracking-tight text-slate-900 truncate">
              {activeAgencyId ? (agencies.find((a) => a.id === activeAgencyId)?.name || activeAgencyId) : "Global (All Agencies)"}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {activeAgencyId ? (
              <button
                type="button"
                onClick={handleViewAllAgencies}
                className="text-[11px] text-blue-600 hover:underline font-bold"
              >
                Reset to All Agencies
              </button>
            ) : (
              <span className="inline-flex items-center gap-1 bg-slate-50 text-slate-600 border border-slate-200/80 px-2.5 py-1 rounded-full text-[11px] font-bold">
                Master Multi-Tenant View
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Agency Cards List */}
      <div className="grid gap-3.5">
        {agencies.map((agency) => {
          const isSelected = activeAgencyId === agency.id;
          return (
            <div
              key={agency.id}
              className={cn(
                "flex flex-col md:flex-row md:items-center justify-between p-5 rounded-3xl border transition-all gap-4 shadow-xs",
                isSelected
                  ? "border-blue-300 bg-blue-50/50"
                  : "border-slate-200/80 bg-white hover:border-slate-300"
              )}
            >
              <div className="flex items-center gap-3.5">
                <div className={cn(
                  "w-11 h-11 rounded-2xl flex items-center justify-center flex-shrink-0 font-bold text-sm shadow-2xs",
                  isSelected ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-700"
                )}>
                  {agency.name?.[0]?.toUpperCase() || "A"}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-slate-900 text-sm">{agency.name}</span>
                    {isSelected && (
                      <span className="text-[10px] px-2.5 py-0.5 rounded-full bg-blue-600 text-white font-bold inline-flex items-center gap-1 shadow-2xs">
                        <Check className="w-3 h-3" /> Active Focus
                      </span>
                    )}
                    <span className={cn(
                      "text-[10px] px-2.5 py-0.5 rounded-full border font-bold",
                      agency.status === "suspended"
                        ? "bg-red-50 text-red-700 border-red-200"
                        : "bg-emerald-50 text-emerald-700 border-emerald-200"
                    )}>
                      {agency.status || "active"}
                    </span>
                  </div>
                  <div className="text-xs text-slate-400 flex flex-wrap items-center gap-3 mt-1 font-medium">
                    {agency.owner_email && <span>Owner: <strong className="text-slate-700">{agency.owner_email}</strong></span>}
                    <span className="flex items-center gap-1"><Building2 className="w-3.5 h-3.5 text-slate-400" />{subAccountCounts[agency.id] || 0} sub-accounts</span>
                    <span className="flex items-center gap-1"><UsersIcon className="w-3.5 h-3.5 text-slate-400" />{userCounts[agency.id] || 0} members</span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap md:flex-nowrap">
                <Button
                  size="sm"
                  variant={isSelected ? "secondary" : "default"}
                  onClick={() => handleSwitchAgency(agency)}
                  className={cn(
                    "text-xs font-bold h-9 rounded-xl transition-all cursor-pointer",
                    !isSelected && "bg-blue-600 hover:bg-blue-700 text-white shadow-2xs"
                  )}
                >
                  <ArrowRight className="w-3.5 h-3.5 mr-1" />
                  {isSelected ? "Open Dashboard" : "Manage Agency"}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 text-xs"
                  onClick={() => {
                    setEditAgency(agency);
                    setEditForm({ name: agency.name || "", owner_email: agency.owner_email || "", status: agency.status || "active" });
                  }}
                >
                  <Edit3 className="w-3.5 h-3.5 mr-1" /> Edit
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 text-xs"
                  onClick={() => toggleStatus(agency)}
                >
                  {agency.status === "suspended" ? (
                    <><CheckCircle2 className="w-3.5 h-3.5 mr-1 text-emerald-600" />Reactivate</>
                  ) : (
                    <><Ban className="w-3.5 h-3.5 mr-1 text-amber-600" />Suspend</>
                  )}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/40"
                  onClick={() => handleDelete(agency)}
                  title="Delete agency"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
              </div>
            </div>
          );
        })}
        {!loading && agencies.length === 0 && (
          <div className="text-center py-16 text-slate-400 text-sm border border-dashed rounded-xl bg-white dark:bg-slate-900">
            No agencies created yet. Click <strong>"New Agency"</strong> to provision the first agency.
          </div>
        )}
      </div>

      {/* New Agency Modal */}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create New Agency</DialogTitle>
            <DialogDescription>Create a new isolated agency tenant. You will be able to manage its sub-accounts and invite agency owners.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <Label className="text-xs font-medium">Agency Name *</Label>
              <Input
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="eg. Apex Digital Media"
                className="mt-1"
              />
            </div>
            <div>
              <Label className="text-xs font-medium">Owner Email (optional)</Label>
              <Input
                value={form.owner_email}
                onChange={(e) => setForm((f) => ({ ...f, owner_email: e.target.value }))}
                placeholder="eg. owner@apexdigital.com"
                className="mt-1"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" className="rounded-xl font-bold text-xs" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={handleCreate} disabled={creating || !form.name.trim()} className="rounded-xl font-bold text-xs bg-blue-600 hover:bg-blue-700 text-white shadow-2xs">
              {creating ? "Creating..." : "Create Agency"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Agency Modal */}
      <Dialog open={Boolean(editAgency)} onOpenChange={(open) => !open && setEditAgency(null)}>
        <DialogContent className="rounded-3xl">
          <DialogHeader>
            <DialogTitle>Edit Agency</DialogTitle>
            <DialogDescription>Update agency details and operational status.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <Label className="text-xs font-medium">Agency Name *</Label>
              <Input
                value={editForm.name}
                onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                className="mt-1 rounded-xl"
              />
            </div>
            <div>
              <Label className="text-xs font-medium">Status</Label>
              <select
                value={editForm.status}
                onChange={(e) => setEditForm((f) => ({ ...f, status: e.target.value }))}
                className="w-full mt-1 h-9 rounded-xl border border-input bg-background px-3 text-xs"
              >
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" className="rounded-xl font-bold text-xs" onClick={() => setEditAgency(null)}>Cancel</Button>
            <Button onClick={handleUpdate} disabled={updating || !editForm.name.trim()} className="rounded-xl font-bold text-xs bg-blue-600 hover:bg-blue-700 text-white shadow-2xs">
              {updating ? "Saving..." : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
