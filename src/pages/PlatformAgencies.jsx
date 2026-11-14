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
import { Page, PageHeader, Section, StatCard, StatGrid, EmptyState, StatusPill } from "@/components/app/kit";
import { toast } from "sonner";
import { confirmAction } from "@/components/app/confirm";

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
    if (!(await confirmAction({ title: `Delete "${agency.name}"?`, description: "The agency is permanently deleted. This only works if it has no sub-accounts left.", confirmText: "Delete Agency", typeToConfirm: agency.name || undefined }))) return;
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

  const labelCls = "mb-1.5 block text-[12.5px] font-medium text-ink-3";
  const focusName = activeAgencyId ? (agencies.find((a) => a.id === activeAgencyId)?.name || activeAgencyId) : "All Agencies";

  return (
    <Page>
      <PageHeader
        title="Agencies"
        description="Create, open, suspend and remove agencies on the platform."
        actions={
          <>
            <Button
              variant="ghost"
              size="icon"
              onClick={load}
              disabled={loading}
              aria-label="Refresh"
              title="Refresh"
              className="h-8 w-8 text-ink-3"
            >
              <RefreshCw className={cn(loading && "animate-spin")} aria-hidden="true" />
            </Button>
            <Button size="sm" onClick={() => setShowForm(true)}>
              <Plus aria-hidden="true" />
              Create Agency
            </Button>
          </>
        }
      />

      <StatGrid>
        <StatCard label="Agencies" value={agencies.length} hint={`${activeAgenciesCount} active`} icon={Shield} />
        <StatCard label="Sub-Accounts" value={totalSubAccounts} hint="Across all agencies" icon={Building2} />
        <StatCard label="Members" value={totalUsers} hint="Owners, admins and staff" icon={UsersIcon} />
        <div className="panel p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-[12.5px] font-medium text-ink-3">Current Scope</p>
            <Layers aria-hidden="true" className="h-4 w-4 text-ink-4" />
          </div>
          <p className="mt-2 truncate text-[18px] font-semibold leading-8 tracking-[-0.01em] text-ink">{focusName}</p>
          {activeAgencyId ? (
            <button type="button" onClick={handleViewAllAgencies} className="mt-1 text-[12px] font-medium text-blue-300 hover:underline">
              Reset to All Agencies
            </button>
          ) : (
            <p className="mt-1 text-[12px] text-ink-3">Viewing every agency</p>
          )}
        </div>
      </StatGrid>

      <Section title="All Agencies" flush>
        {!loading && agencies.length === 0 ? (
          <EmptyState
            icon={Shield}
            title="No agencies yet"
            body="Create the first agency, then invite its owner."
            action={<Button size="sm" onClick={() => setShowForm(true)}><Plus aria-hidden="true" /> Create Agency</Button>}
          />
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {agencies.map((agency) => {
              const isSelected = activeAgencyId === agency.id;
              const suspended = agency.status === "suspended";
              return (
                <li
                  key={agency.id}
                  className={cn("flex flex-col gap-3 px-5 py-3 md:flex-row md:items-center", isSelected && "bg-surface-2")}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-lg bg-surface-3 text-[12px] font-semibold text-ink-2 ring-1 ring-line-2">
                      {agency.name?.[0]?.toUpperCase() || "A"}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-[13.5px] font-medium text-ink">{agency.name}</span>
                        <StatusPill tone={suspended ? "red" : "green"} className="capitalize">{agency.status || "active"}</StatusPill>
                        {isSelected && (
                          <StatusPill tone="blue" dot={false}><Check className="h-3 w-3" aria-hidden="true" /> Current Scope</StatusPill>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[12px] text-ink-3">
                        {agency.owner_email ? `${agency.owner_email} · ` : ""}
                        {subAccountCounts[agency.id] || 0} sub-accounts · {userCounts[agency.id] || 0} members
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-shrink-0 items-center gap-1">
                    <Button size="sm" variant="outline" className="h-7" onClick={() => handleSwitchAgency(agency)}>
                      {isSelected ? "Open Dashboard" : "Manage Agency"}
                      <ArrowRight aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-ink-3"
                      aria-label={`Edit ${agency.name}`}
                      title="Edit agency"
                      onClick={() => {
                        setEditAgency(agency);
                        setEditForm({ name: agency.name || "", owner_email: agency.owner_email || "", status: agency.status || "active" });
                      }}
                    >
                      <Edit3 aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-ink-3"
                      aria-label={suspended ? `Reactivate ${agency.name}` : `Suspend ${agency.name}`}
                      title={suspended ? "Reactivate agency" : "Suspend agency"}
                      onClick={() => toggleStatus(agency)}
                    >
                      {suspended ? <CheckCircle2 aria-hidden="true" /> : <Ban aria-hidden="true" />}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-ink-3 hover:bg-red-500/10 hover:text-red-300"
                      aria-label={`Delete ${agency.name}`}
                      title="Delete agency"
                      onClick={() => handleDelete(agency)}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {/* New Agency Modal */}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Agency</DialogTitle>
            <DialogDescription>Each agency is a separate workspace with its own sub-accounts and team.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label htmlFor="new-agency-name" className={labelCls}>Agency name *</Label>
              <Input
                id="new-agency-name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="e.g. Apex Digital Media"
              />
            </div>
            <div>
              <Label htmlFor="new-agency-owner" className={labelCls}>Owner email (optional)</Label>
              <Input
                id="new-agency-owner"
                value={form.owner_email}
                onChange={(e) => setForm((f) => ({ ...f, owner_email: e.target.value }))}
                placeholder="e.g. owner@apexdigital.com"
                type="email"
                name="owner_email"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={handleCreate} disabled={creating || !form.name.trim()}>
              {creating ? "Creating…" : "Create Agency"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Agency Modal */}
      <Dialog open={Boolean(editAgency)} onOpenChange={(open) => !open && setEditAgency(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Agency</DialogTitle>
            <DialogDescription>Change the agency name or status.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label htmlFor="edit-agency-name" className={labelCls}>Agency name *</Label>
              <Input
                id="edit-agency-name"
                value={editForm.name}
                onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div>
              <Label htmlFor="edit-agency-status" className={labelCls}>Status</Label>
              <select
                id="edit-agency-status"
                value={editForm.status}
                onChange={(e) => setEditForm((f) => ({ ...f, status: e.target.value }))}
                className="h-9 w-full rounded-lg border border-line-2 bg-surface-2 px-3 text-[13px] text-ink"
              >
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditAgency(null)}>Cancel</Button>
            <Button onClick={handleUpdate} disabled={updating || !editForm.name.trim()}>
              {updating ? "Saving…" : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
