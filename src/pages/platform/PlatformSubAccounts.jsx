import { useState, useEffect } from "react";
import {
  Building2, Search, Plus, ExternalLink,
  CheckCircle2, RefreshCw, Trash2, Edit2
} from "lucide-react";
import { collection, getDocs, doc, deleteDoc, updateDoc, addDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import SubAccountForm from "@/components/subaccounts/SubAccountForm";
import { assignSubAccountOwnerAfterSave, prepareSubAccountDoc } from "@/lib/subAccountOwner";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export default function PlatformSubAccounts() {
  const navigate = useNavigate();
  const [subAccounts, setSubAccounts] = useState([]);
  const [agencies, setAgencies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [selectedAgencyFilter, setSelectedAgencyFilter] = useState("all");
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingSubAccount, setEditingSubAccount] = useState(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const [agSnap, subSnap] = await Promise.all([
        getDocs(collection(db, "Agency")).catch(() => ({ docs: [] })),
        getDocs(collection(db, "SubAccount")).catch(() => ({ docs: [] })),
      ]);
      setAgencies((agSnap.docs || []).map((d) => ({ id: d.id, ...d.data() })));
      setSubAccounts((subSnap.docs || []).map((d) => ({ id: d.id, ...d.data() })));
    } catch (err) {
      console.error("Error loading subaccounts:", err);
      toast.error("Failed to load sub-accounts");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const filteredAccounts = subAccounts.filter((acc) => {
    const matchesAgency = selectedAgencyFilter === "all" || acc.agency_id === selectedAgencyFilter;
    const q = search.toLowerCase().trim();
    const matchesSearch =
      !q ||
      acc.name?.toLowerCase().includes(q) ||
      acc.city?.toLowerCase().includes(q) ||
      acc.business_type?.toLowerCase().includes(q) ||
      agencies.find((a) => a.id === acc.agency_id)?.name?.toLowerCase().includes(q);
    return matchesAgency && matchesSearch;
  });

  const handleSaveSubAccount = async (formData) => {
    try {
      const cleanEmail = (formData.email || "").trim().toLowerCase();
      const preparedData = prepareSubAccountDoc({ ...formData, email: cleanEmail });

      if (editingSubAccount) {
        await updateDoc(doc(db, "SubAccount", editingSubAccount.id), {
          ...preparedData,
          updated_date: new Date().toISOString(),
        });
        if (cleanEmail) {
          await assignSubAccountOwnerAfterSave(editingSubAccount.id, preparedData);
        }
        toast.success(`Sub-account "${formData.name}" updated`);
      } else {
        const createdRef = await addDoc(collection(db, "SubAccount"), {
          ...preparedData,
          status: "active",
          created_date: new Date().toISOString(),
          updated_date: new Date().toISOString(),
        });
        if (cleanEmail) {
          await assignSubAccountOwnerAfterSave(createdRef.id, preparedData);
        }
        toast.success(`Sub-account "${formData.name}" created`);
      }
      setShowCreateModal(false);
      setEditingSubAccount(null);
      loadData();
    } catch (err) {
      console.error("Error saving sub-account:", err);
      toast.error(err.message || "Failed to save sub-account");
    }
  };

  const handleDelete = async (id, name) => {
    if (!window.confirm(`Are you sure you want to delete sub-account "${name}"? This action cannot be undone.`)) return;
    try {
      await deleteDoc(doc(db, "SubAccount", id));
      toast.success(`Sub-account "${name}" deleted`);
      loadData();
    } catch (err) {
      console.error("Error deleting sub-account:", err);
      toast.error("Failed to delete sub-account");
    }
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto font-sans">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 leading-tight">
              All Platform Sub-Accounts
            </h1>
            <span className="bg-blue-50 border border-blue-200/80 text-blue-700 text-xs font-bold px-2.5 py-0.5 rounded-full">
              {subAccounts.length} Total
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 font-medium mt-0.5">
            Global catalog of all client sub-account locations across all agencies.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            size="sm"
            onClick={() => {
              setEditingSubAccount(null);
              setShowCreateModal(true);
            }}
            className="rounded-2xl text-xs gap-2 h-11 px-5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white shadow-xs font-bold transition-all cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Create Sub-Account</span>
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={loadData}
            disabled={loading}
            className="rounded-2xl text-xs gap-1.5 h-11 px-4 bg-white border-slate-200/80 text-slate-700 hover:bg-slate-50 shadow-2xs font-bold transition-all cursor-pointer"
          >
            <RefreshCw className={cn("w-3.5 h-3.5 text-slate-400", loading && "animate-spin")} />
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="bg-white border border-slate-200/80 rounded-3xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 shadow-xs">
        {/* Search */}
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search sub-accounts by name, city, agency..."
            className="pl-10 text-xs h-10 rounded-2xl bg-slate-50 border-slate-200 text-slate-900 placeholder:text-slate-400"
          />
        </div>

        {/* Agency Filter */}
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-slate-500">Filter by Agency:</span>
          <select
            value={selectedAgencyFilter}
            onChange={(e) => setSelectedAgencyFilter(e.target.value)}
            className="h-10 px-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 outline-none cursor-pointer"
          >
            <option value="all">All Agencies ({subAccounts.length})</option>
            {agencies.map((ag) => (
              <option key={ag.id} value={ag.id}>
                🏢 {ag.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Sub-Accounts Table */}
      <div className="bg-white border border-slate-200/80 rounded-3xl overflow-hidden shadow-xs">
        {loading ? (
          <div className="py-24 text-center text-xs text-slate-400 flex flex-col items-center gap-3">
            <RefreshCw className="w-8 h-8 animate-spin text-blue-600" />
            <p className="font-bold text-slate-700">Loading sub-accounts...</p>
          </div>
        ) : filteredAccounts.length === 0 ? (
          <div className="py-20 text-center text-xs text-slate-400 space-y-2">
            <Building2 className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="font-bold text-slate-900 text-sm">No sub-accounts found</p>
            <p className="text-slate-400">Try changing your search or agency filter.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/60 text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                  <th className="py-4 px-5">Sub-Account</th>
                  <th className="py-4 px-4">Parent Agency</th>
                  <th className="py-4 px-4">Location / Type</th>
                  <th className="py-4 px-4">Status</th>
                  <th className="py-4 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredAccounts.map((acc) => {
                  const parentAgency = agencies.find((a) => a.id === acc.agency_id);
                  return (
                    <tr key={acc.id} className="hover:bg-slate-50/70 transition-colors group">
                      <td className="py-4 px-5">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center font-bold text-blue-700 text-sm shadow-2xs">
                            {acc.name?.[0] || "S"}
                          </div>
                          <div>
                            <p className="font-bold text-slate-900 text-sm">{acc.name}</p>
                            <p className="text-[11px] text-slate-400 truncate mt-0.5">{acc.email || "No email"}</p>
                          </div>
                        </div>
                      </td>

                      <td className="py-4 px-4">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-100 border border-slate-200/80 text-slate-700 font-bold text-xs">
                          🏢 {parentAgency?.name || acc.agency_id || "Unassigned"}
                        </span>
                      </td>

                      <td className="py-4 px-4 text-slate-700">
                        <p className="font-bold">{acc.city || "—"}</p>
                        <p className="text-[11px] text-slate-400 capitalize">{acc.business_type?.replace(/_/g, " ") || "Business"}</p>
                      </td>

                      <td className="py-4 px-4">
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 border border-emerald-200 text-emerald-700">
                          <CheckCircle2 className="w-3 h-3" />
                          {acc.status || "active"}
                        </span>
                      </td>

                      <td className="py-4 px-5 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            size="sm"
                            onClick={() => navigate(`/account/${acc.id}/dashboard`)}
                            className="h-8 rounded-xl text-xs bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-bold gap-1 shadow-2xs cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3" />
                            Open View
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setEditingSubAccount(acc);
                              setShowCreateModal(true);
                            }}
                            className="h-8 w-8 p-0 rounded-xl text-slate-400 hover:text-slate-800 hover:bg-slate-100"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => handleDelete(acc.id, acc.name)}
                            className="h-8 w-8 p-0 rounded-xl text-red-500 hover:bg-red-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* SubAccount Create/Edit Modal */}
      <Dialog open={showCreateModal} onOpenChange={setShowCreateModal}>
        <DialogContent className="max-w-xl rounded-3xl bg-white border-slate-200 text-slate-900 p-6 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-slate-900">
              {editingSubAccount ? "Edit Sub-Account" : "Create New Sub-Account"}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Assign sub-account to an agency tenant and configure location parameters.
            </DialogDescription>
          </DialogHeader>

          <SubAccountForm
            initialData={editingSubAccount}
            agencies={agencies}
            onSubmit={handleSaveSubAccount}
            onCancel={() => setShowCreateModal(false)}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}
