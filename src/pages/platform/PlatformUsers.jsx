import { useState, useEffect } from "react";
import {
  Users, Search, Shield, RefreshCw, KeyRound
} from "lucide-react";
import { sendResetLink } from "@/components/auth/sendResetLink";
import ResetReadiness from "@/components/auth/ResetReadiness";
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";
import { collection, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { Page, PageHeader, Section, Toolbar, EmptyState, StatusPill } from "@/components/app/kit";

const ROLE_OPTIONS = [
  { value: "platform_admin", label: "Platform Admin", style: "text-blue-300 bg-blue-500/10 border-blue-500/30" },
  { value: "agency_owner", label: "Agency Owner", style: "text-blue-300 bg-blue-500/10 border-blue-500/30" },
  { value: "sub_account_admin", label: "Sub-Account Admin", style: "text-sky-300 bg-sky-500/10 border-sky-500/30" },
  { value: "staff", label: "Staff", style: "text-ink-2 bg-surface-3 border-line" },
  { value: "viewer", label: "Viewer", style: "text-amber-300 bg-amber-500/10 border-amber-500/30" },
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

  const selectCls =
    "h-8 cursor-pointer rounded-lg border border-line bg-surface-1 px-2.5 text-[12.5px] font-medium text-ink-2 outline-none transition-colors hover:border-line-2";
  const statusMeta = {
    active: { tone: "green", label: "Active" },
    pending: { tone: "amber", label: "Pending Approval" },
    suspended: { tone: "red", label: "Suspended" },
  };

  return (
    <Page>
      <PageHeader
        title="Users & Roles"
        description={`${users.length} users across the platform. Change roles, approve sign-ups and suspend access.`}
        actions={
          <Button
            variant="ghost"
            size="icon"
            onClick={loadUsers}
            disabled={loading}
            aria-label="Refresh"
            title="Refresh"
            className="h-8 w-8 text-ink-3"
          >
            <RefreshCw className={cn(loading && "animate-spin")} aria-hidden="true" />
          </Button>
        }
      />

      <Section flush>
        <Toolbar className="border-b border-line px-4 py-3">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" aria-hidden="true" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, email, phone or agency…"
              aria-label="Search users"
              className="h-8 pl-8 text-[13px]"
            />
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <select value={agencyFilter} onChange={(e) => setAgencyFilter(e.target.value)} aria-label="Filter by agency" className={selectCls}>
              <option value="all">All Agencies ({users.length})</option>
              {agencies.map((ag) => (
                <option key={ag.id} value={ag.id}>{ag.name}</option>
              ))}
            </select>
            <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} aria-label="Filter by role" className={selectCls}>
              <option value="all">All Roles</option>
              {ROLE_OPTIONS.map((ro) => (
                <option key={ro.value} value={ro.value}>{ro.label}</option>
              ))}
            </select>
          </div>
        </Toolbar>

        {loading ? (
          <div className="space-y-px p-2" aria-busy="true" aria-label="Loading users…">
            {[0, 1, 2, 3].map((i) => <div key={i} className="h-12 animate-pulse rounded-md bg-surface-2" />)}
          </div>
        ) : filteredUsers.length === 0 ? (
          <EmptyState icon={Users} title="No users match" body="Try another search, agency or role." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="h-9 border-b border-line text-[12px] text-ink-3">
                  <th className="px-5 font-medium">User</th>
                  <th className="px-3 font-medium">Agency</th>
                  <th className="px-3 font-medium">Role</th>
                  <th className="px-3 font-medium">Status</th>
                  <th className="px-5"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-[13px]">
                {filteredUsers.map((u) => {
                  const isSelf = u.id === currentUser?.uid;
                  const parentAgency = agencies.find((a) => a.id === u.agency_id);
                  const roleMeta = ROLE_OPTIONS.find((r) => r.value === u.role) || ROLE_OPTIONS[3];
                  const st = statusMeta[u.status];

                  return (
                    <tr key={u.id} className="transition-colors hover:bg-surface-2">
                      <td className="px-5 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <span className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-full bg-surface-4 text-[11px] font-semibold text-ink ring-1 ring-line-2">
                            {(u.display_name || u.email || "U")[0].toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <p className="flex items-center gap-2 truncate font-medium text-ink">
                              {u.display_name || u.email?.split("@")[0]}
                              {isSelf && <StatusPill tone="blue" dot={false}>You</StatusPill>}
                            </p>
                            <p className="truncate text-[12px] text-ink-3">
                              {u.email}{u.phone_number ? ` · ${u.phone_number}` : ""}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="px-3 text-ink-2">{parentAgency?.name || u.agency_id || "Platform"}</td>

                      <td className="px-3">
                        {!isSelf ? (
                          <select
                            value={u.role || "staff"}
                            disabled={workingUid === u.id}
                            onChange={(e) => handleUpdateUser(u.id, { role: e.target.value })}
                            aria-label={`Role for ${u.email || u.display_name}`}
                            className={cn(selectCls, "h-7 disabled:opacity-50")}
                          >
                            {ROLE_OPTIONS.map((ro) => (
                              <option key={ro.value} value={ro.value} className="bg-surface-1 text-ink">{ro.label}</option>
                            ))}
                          </select>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-ink-2">
                            <Shield className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" />
                            {roleMeta.label}
                          </span>
                        )}
                      </td>

                      <td className="px-3 py-1.5">
                        {st && <StatusPill tone={st.tone}>{st.label}</StatusPill>}
                        <ResetReadiness verification={u.contact_verification} />
                      </td>

                      <td className="px-5 text-right">
                        {!isSelf && (
                          <div className="flex items-center justify-end gap-1">
                            {u.email && u.status !== "pending" && (
                              <Button size="sm" variant="ghost" className="h-7" title="Email them a password reset link" onClick={() => sendResetLink(u.email)}>
                                <KeyRound aria-hidden="true" className="h-3.5 w-3.5" />
                                Send Reset
                              </Button>
                            )}
                            {u.status === "pending" && (
                              <Button size="sm" variant="outline" className="h-7" onClick={() => handleUpdateUser(u.id, { status: "active" })}>
                                Approve User
                              </Button>
                            )}
                            {u.status === "active" && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-7 text-red-300 hover:bg-red-500/10 hover:text-red-300"
                                onClick={() => handleUpdateUser(u.id, { status: "suspended" })}
                              >
                                Suspend
                              </Button>
                            )}
                            {u.status === "suspended" && (
                              <Button size="sm" variant="outline" className="h-7" onClick={() => handleUpdateUser(u.id, { status: "active" })}>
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
      </Section>
    </Page>
  );
}
