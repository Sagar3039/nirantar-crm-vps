import { useState, useEffect } from "react";
import {
  Users, Search, Shield, RefreshCw
} from "lucide-react";
import { httpsCallable } from "firebase/functions";
import { functions } from "@/lib/firebase";
import { collection, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";

const ROLE_OPTIONS = [
  { value: "platform_admin", label: "Platform Admin", style: "text-blue-700 bg-blue-50 border-blue-200" },
  { value: "agency_owner", label: "Agency Owner", style: "text-indigo-700 bg-indigo-50 border-indigo-200" },
  { value: "sub_account_admin", label: "Sub-Account Admin", style: "text-sky-700 bg-sky-50 border-sky-200" },
  { value: "staff", label: "Staff", style: "text-slate-700 bg-slate-100 border-slate-200" },
  { value: "viewer", label: "Viewer", style: "text-amber-700 bg-amber-50 border-amber-200" },
];

export default function PlatformUsers() {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState([]);
  const [agencies, setAgencies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [agencyFilter, setAgencyFilter] = useState("all");
  const [workingUid, setWorkingUid] = useState(null);

  const loadUsers = async () => {
    setLoading(true);
    try {
      const [agSnap, res] = await Promise.all([
        getDocs(collection(db, "Agency")).catch(() => ({ docs: [] })),
        httpsCallable(functions, "listUsers")({}),
      ]);

      setAgencies((agSnap.docs || []).map((d) => ({ id: d.id, ...d.data() })));
      setUsers(res.data?.users || []);
    } catch (err) {
      console.error("Error loading users:", err);
      toast.error(err.message || "Failed to load platform users");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadUsers();
  }, []);

  const handleUpdateUser = async (uid, patch) => {
    setWorkingUid(uid);
    setUsers((prev) => prev.map((u) => (u.id === uid ? { ...u, ...patch } : u)));
    try {
      await httpsCallable(functions, "setUserStatus")({ uid, ...patch });
      toast.success("User updated successfully");
    } catch (err) {
      console.error("Error updating user:", err);
      toast.error(err.message || "Failed to update user");
      loadUsers();
    } finally {
      setWorkingUid(null);
    }
  };

  const filteredUsers = users.filter((u) => {
    const matchesRole = roleFilter === "all" || u.role === roleFilter;
    const matchesAgency = agencyFilter === "all" || u.agency_id === agencyFilter;
    const q = search.toLowerCase().trim();
    const matchesSearch =
      !q ||
      u.display_name?.toLowerCase().includes(q) ||
      u.email?.toLowerCase().includes(q) ||
      u.phone_number?.toLowerCase().includes(q) ||
      agencies.find((a) => a.id === u.agency_id)?.name?.toLowerCase().includes(q);
    return matchesRole && matchesAgency && matchesSearch;
  });

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto font-sans">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 leading-tight">
              Global Platform Users & Roles
            </h1>
            <span className="bg-blue-50 border border-blue-200/80 text-blue-700 text-xs font-bold px-2.5 py-0.5 rounded-full">
              {users.length} Total Users
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 font-medium mt-0.5">
            Manage system-wide permissions, role assignments, agency affiliations, and account activation.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={loadUsers}
          disabled={loading}
          className="rounded-2xl text-xs gap-1.5 h-11 px-4 bg-white border-slate-200/80 text-slate-700 hover:bg-slate-50 shadow-2xs font-bold transition-all cursor-pointer"
        >
          <RefreshCw className={cn("w-3.5 h-3.5 text-slate-400", loading && "animate-spin")} />
          <span>Refresh</span>
        </Button>
      </div>

      {/* Filters Bar */}
      <div className="bg-white border border-slate-200/80 rounded-3xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 shadow-xs">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search users by name, email, phone, agency..."
            className="pl-10 text-xs h-10 rounded-2xl bg-slate-50 border-slate-200 text-slate-900 placeholder:text-slate-400"
          />
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Agency Filter */}
          <select
            value={agencyFilter}
            onChange={(e) => setAgencyFilter(e.target.value)}
            className="h-10 px-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 outline-none cursor-pointer"
          >
            <option value="all">All Agencies ({users.length})</option>
            {agencies.map((ag) => (
              <option key={ag.id} value={ag.id}>
                🏢 {ag.name}
              </option>
            ))}
          </select>

          {/* Role Filter */}
          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            className="h-10 px-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 outline-none cursor-pointer"
          >
            <option value="all">All Roles</option>
            {ROLE_OPTIONS.map((ro) => (
              <option key={ro.value} value={ro.value}>
                {ro.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Users Table */}
      <div className="bg-white border border-slate-200/80 rounded-3xl overflow-hidden shadow-xs">
        {loading ? (
          <div className="py-24 text-center text-xs text-slate-400 flex flex-col items-center gap-3">
            <RefreshCw className="w-8 h-8 animate-spin text-blue-600" />
            <p className="font-bold text-slate-700">Loading platform users...</p>
          </div>
        ) : filteredUsers.length === 0 ? (
          <div className="py-20 text-center text-xs text-slate-400 space-y-2">
            <Users className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="font-bold text-slate-900 text-sm">No users match criteria</p>
            <p className="text-slate-400">Try adjusting your search terms or filters.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/60 text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                  <th className="py-4 px-5">User Info</th>
                  <th className="py-4 px-4">Affiliated Agency</th>
                  <th className="py-4 px-4">Role</th>
                  <th className="py-4 px-4">Status</th>
                  <th className="py-4 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredUsers.map((u) => {
                  const isSelf = u.id === currentUser?.uid;
                  const parentAgency = agencies.find((a) => a.id === u.agency_id);
                  const roleMeta = ROLE_OPTIONS.find((r) => r.value === u.role) || ROLE_OPTIONS[3];

                  return (
                    <tr key={u.id} className="hover:bg-slate-50/70 transition-colors group">
                      <td className="py-4 px-5">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-2xl bg-gradient-to-r from-blue-600 to-indigo-600 text-white font-bold text-xs flex items-center justify-center flex-shrink-0 shadow-2xs">
                            {(u.display_name || u.email || "U")[0].toUpperCase()}
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <p className="font-bold text-slate-900 text-sm">
                                {u.display_name || u.email?.split("@")[0]}
                              </p>
                              {isSelf && (
                                <span className="text-[10px] font-bold bg-blue-50 text-blue-700 px-2 py-0.5 rounded-full border border-blue-200">
                                  You
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-400 truncate mt-0.5">{u.email}</p>
                            {u.phone_number && (
                              <p className="text-[10px] text-slate-500 mt-0.5">{u.phone_number}</p>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="py-4 px-4">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-100 border border-slate-200/80 text-slate-700 font-bold text-xs">
                          🏢 {parentAgency?.name || u.agency_id || "Global"}
                        </span>
                      </td>

                      <td className="py-4 px-4">
                        {!isSelf ? (
                          <select
                            value={u.role || "staff"}
                            disabled={workingUid === u.id}
                            onChange={(e) => handleUpdateUser(u.id, { role: e.target.value })}
                            className={`text-xs font-bold px-2.5 py-1.5 rounded-xl border outline-none cursor-pointer ${roleMeta.style}`}
                          >
                            {ROLE_OPTIONS.map((ro) => (
                              <option key={ro.value} value={ro.value} className="bg-white text-slate-900">
                                {ro.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className={`inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1 rounded-xl border ${roleMeta.style}`}>
                            <Shield className="w-3.5 h-3.5" />
                            {roleMeta.label}
                          </span>
                        )}
                      </td>

                      <td className="py-4 px-4">
                        {u.status === "active" && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 border border-emerald-200 text-emerald-700">
                            <span className="w-2 h-2 rounded-full bg-emerald-500" />
                            Active
                          </span>
                        )}
                        {u.status === "pending" && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 border border-amber-200 text-amber-700">
                            <span className="w-2 h-2 rounded-full bg-amber-500 animate-ping" />
                            Pending Approval
                          </span>
                        )}
                        {u.status === "suspended" && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-red-50 border border-red-200 text-red-700">
                            <span className="w-2 h-2 rounded-full bg-red-500" />
                            Suspended
                          </span>
                        )}
                      </td>

                      <td className="py-4 px-5 text-right">
                        {!isSelf && (
                          <div className="flex items-center justify-end gap-2">
                            {u.status === "pending" && (
                              <Button
                                size="sm"
                                onClick={() => handleUpdateUser(u.id, { status: "active" })}
                                className="h-8 rounded-xl text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
                              >
                                Approve
                              </Button>
                            )}
                            {u.status === "active" && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleUpdateUser(u.id, { status: "suspended" })}
                                className="h-8 rounded-xl text-xs border-red-200 text-red-600 hover:bg-red-50 font-bold cursor-pointer"
                              >
                                Suspend
                              </Button>
                            )}
                            {u.status === "suspended" && (
                              <Button
                                size="sm"
                                onClick={() => handleUpdateUser(u.id, { status: "active" })}
                                className="h-8 rounded-xl text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
                              >
                                Reactivate
                              </Button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
