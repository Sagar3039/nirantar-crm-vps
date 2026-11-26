import { useState, useEffect } from "react";
import {
  Users, Search, Shield, RefreshCw, KeyRound
} from "lucide-react";
import { sendResetLink } from "@/components/auth/sendResetLink";
import ResetReadiness from "@/components/auth/ResetReadiness";
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";
import { collection, getDocs, query, where } from "firebase/firestore";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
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

const SCOPED_ROLES = ["sub_account_admin", "staff", "viewer"];
const roleLabel = (value) => ROLE_OPTIONS.find((r) => r.value === value)?.label || value;

/**
 * Changing someone's role says WHERE it applies: an agency owner owns one agency; a sub-account admin, staff member or
 * viewer holds that role in the sub-accounts chosen here (roles they hold in other agencies' sub-accounts are kept).
 */
function ChangeRoleDialog({ target, role, agencies, onClose, onSaved }) {
  const isScoped = SCOPED_ROLES.includes(role);
  const [agencyId, setAgencyId] = useState(target?.agency_id || agencies[0]?.id || "");
  const [subs, setSubs] = useState([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [picked, setPicked] = useState(() => new Set(
    Object.entries(target?.subaccount_access || {}).filter(([, v]) => v?.role === role).map(([id]) => id)
  ));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isScoped || !agencyId) { setSubs([]); return; }
    let alive = true;
    setLoadingSubs(true);
    getDocs(query(collection(db, "SubAccount"), where("agency_id", "==", agencyId)))
      .then((snap) => { if (alive) setSubs(snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))); })
      .catch(() => { if (alive) setSubs([]); })
      .finally(() => { if (alive) setLoadingSubs(false); });
    return () => { alive = false; };
  }, [isScoped, agencyId]);

  const inAgency = [...picked].filter((id) => subs.some((s) => s.id === id));
  const moving = role === "agency_owner" && target?.agency_id && agencyId && target.agency_id !== agencyId;
  const canSave = role === "platform_admin" || (agencyId && (!isScoped || inAgency.length > 0));

  const save = async () => {
    setSaving(true);
    try {
      const payload = role === "platform_admin"
        ? { uid: target.id, role }
        : role === "agency_owner"
          ? { uid: target.id, role, agency_id: agencyId }
          : { uid: target.id, role, agency_id: agencyId, assigned_subaccounts: inAgency, scoped_role: true };
      await httpsCallable(functions, "setUserStatus")(payload);
      toast.success(`${target.display_name || target.email} is now ${roleLabel(role)}${role === "agency_owner" ? ` of ${agencies.find((a) => a.id === agencyId)?.name || "the agency"}` : isScoped ? ` in ${inAgency.length} sub-account${inAgency.length === 1 ? "" : "s"}` : ""}.`);
      onSaved();
    } catch (err) {
      toast.error(err.message || "Could not change the role");
    } finally {
      setSaving(false);
    }
  };

  const fieldCls = "h-9 w-full rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60";
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle className="text-[15px] font-semibold text-ink">Make {target.display_name || target.email} {roleLabel(role)}</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            {role === "platform_admin" && "A platform admin can see and change everything, in every agency. Only give this to people who run the platform."}
            {role === "agency_owner" && "An agency owner runs one agency and all of its sub-accounts. Choose which agency."}
            {isScoped && `Choose the agency, then the sub-accounts where they are ${roleLabel(role)}. Roles they hold in other agencies' sub-accounts stay as they are.`}
          </DialogDescription>
        </DialogHeader>
        {role !== "platform_admin" ? (
          <label className="flex flex-col gap-1 text-[12.5px] font-medium text-ink-2">
            Agency
            <select value={agencyId} onChange={(e) => { setAgencyId(e.target.value); }} className={fieldCls}>
              <option value="" disabled>Choose an agency</option>
              {agencies.map((a) => <option key={a.id} value={a.id}>{a.name || a.id}</option>)}
            </select>
          </label>
        ) : null}
        {moving ? (
          <p role="alert" className="text-[12.5px] text-amber-500">They belong to {agencies.find((a) => a.id === target.agency_id)?.name || "another agency"} now: this moves them to the chosen agency as its owner.</p>
        ) : null}
        {isScoped && agencyId ? (
          <fieldset className="max-h-64 overflow-y-auto rounded-lg border border-line p-2">
            <legend className="px-1 text-[12.5px] font-medium text-ink-2">Sub-accounts</legend>
            {loadingSubs ? <p role="status" className="px-1 py-2 text-[12.5px] text-ink-3">Loading…</p> : null}
            {!loadingSubs && subs.length === 0 ? <p className="px-1 py-2 text-[12.5px] text-ink-3">This agency has no sub-accounts yet.</p> : null}
            {subs.map((sub) => (
              <label key={sub.id} className="flex items-center gap-2 rounded px-1 py-1 text-[13px] text-ink hover:bg-surface-2">
                <input
                  type="checkbox"
                  checked={picked.has(sub.id)}
                  onChange={(e) => setPicked((prev) => { const next = new Set(prev); if (e.target.checked) next.add(sub.id); else next.delete(sub.id); return next; })}
                />
                {sub.name || sub.id}
              </label>
            ))}
          </fieldset>
        ) : null}
        {isScoped && agencyId && !loadingSubs && subs.length > 0 && inAgency.length === 0 ? (
          <p className="text-[12px] text-ink-3">Pick at least one sub-account.</p>
        ) : null}
        <DialogFooter className="pt-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving || !canSave}>{saving ? "Saving…" : `Make ${roleLabel(role)}`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function PlatformUsers() {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState([]);
  const [agencies, setAgencies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [agencyFilter, setAgencyFilter] = useState("all");
  const [workingUid, setWorkingUid] = useState(null);
  const [roleChange, setRoleChange] = useState(null); // { target, role }: the dialog asking where the role applies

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
                            onChange={(e) => { if (e.target.value !== (u.role || "staff")) setRoleChange({ target: u, role: e.target.value }); }}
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
      {roleChange ? (
        <ChangeRoleDialog
          target={roleChange.target}
          role={roleChange.role}
          agencies={agencies}
          onClose={() => setRoleChange(null)}
          onSaved={() => { setRoleChange(null); loadUsers(); }}
        />
      ) : null}
    </Page>
  );
}
