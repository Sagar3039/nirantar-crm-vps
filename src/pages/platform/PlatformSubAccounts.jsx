import { useState, useEffect } from "react";
import { listAgencyDocs, listSubAccountDocs, docsSnap } from "@/lib/tenancyApi";
import { vpsCallable } from "@/lib/vpsCallable";
import {
  Building2, Search, Plus, ExternalLink,
  RefreshCw, Trash2, Edit2
} from "lucide-react";
import { subAccountOnVps, writeSubAccount } from "@/lib/tenancyWrites";
import { changedFields } from "@/lib/tenancyWritesModel";
import { createSubAccount } from "@/lib/subAccountCreate";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import SubAccountForm from "@/components/subaccounts/SubAccountForm";
import { assignSubAccountOwnerAfterSave, prepareSubAccountDoc } from "@/lib/subAccountOwner";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { confirmAction } from "@/components/app/confirm";

const EMPTY_FORM = {
  name: "", business_type: "", first_name: "", last_name: "",
  email: "", phone: "", phone_country_code: "", address: "",
  city: "", state: "", country: "", postal_code: "", website: "",
  timezone: "", status: "active", plan: "starter", social_links: {}, agency_id: "",
};
import { cn } from "@/lib/utils";
import { Page, PageHeader, Section, Toolbar, EmptyState, StatusPill } from "@/components/app/kit";
import { subAccountLifecycle } from "@/lib/subAccountScope";

/** Paused / pending deletion from lifecycle_status, else status (lib/subAccountScope.subAccountLifecycle). */
const lifecycleOf = subAccountLifecycle;
const LIFECYCLE_LABELS = { active: "Active", paused: "Paused", pending_deletion: "Pending deletion", suspended: "Suspended", trial: "Trial" };
const lifecycleLabel = (s) => LIFECYCLE_LABELS[s] || String(s).replace(/_/g, " ");

export default function PlatformSubAccounts() {
  const navigate = useNavigate();
  const [subAccounts, setSubAccounts] = useState([]);
  const [agencies, setAgencies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [selectedAgencyFilter, setSelectedAgencyFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingSubAccount, setEditingSubAccount] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  // Fill the form whenever the dialog opens (new: blank with the first agency; edit: the account).
  useEffect(() => {
    if (!showCreateModal) return;
    setForm(editingSubAccount ? { ...EMPTY_FORM, ...editingSubAccount } : { ...EMPTY_FORM, agency_id: agencies[0]?.id || "" });
  }, [showCreateModal, editingSubAccount, agencies]);

  const loadData = async () => {
    setLoading(true);
    try {
      const [agSnap, subSnap] = await Promise.all([
        listAgencyDocs().then(docsSnap).catch(() => ({ docs: [] })),
        listSubAccountDocs().then(docsSnap).catch(() => ({ docs: [] })),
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
    const matchesStatus = statusFilter === "all" || lifecycleOf(acc) === statusFilter;
    const q = search.toLowerCase().trim();
    const matchesSearch =
      !q ||
      acc.name?.toLowerCase().includes(q) ||
      acc.city?.toLowerCase().includes(q) ||
      acc.business_type?.toLowerCase().includes(q) ||
      agencies.find((a) => a.id === acc.agency_id)?.name?.toLowerCase().includes(q);
    return matchesAgency && matchesStatus && matchesSearch;
  });

  const handleSaveSubAccount = async (formData) => {
    try {
      const cleanEmail = (formData.email || "").trim().toLowerCase();
      const preparedData = prepareSubAccountDoc({ ...formData, email: cleanEmail });

      if (editingSubAccount) {
        const edit = { ...preparedData, updated_date: new Date().toISOString() };
        // VPS sub-account: only the changed fields, to the VPS (the master) first, then to Firestore; others: Firestore
        // as before (src/lib/tenancyWrites.js).
        await writeSubAccount(editingSubAccount.id, subAccountOnVps(editingSubAccount.id) ? changedFields(editingSubAccount, edit) : edit, { label: "Sub-account" });
        if (cleanEmail) {
          await assignSubAccountOwnerAfterSave(editingSubAccount.id, preparedData);
        }
        toast.success(`Sub-account "${formData.name}" updated`);
      } else {
        if (!formData.agency_id) {
          toast.error("Choose the agency this sub-account belongs to.");
          return;
        }
        // Created on the VPS (src/lib/subAccountCreate.js): live there at once, plan limits, defaults and audit apply.
        const created = await createSubAccount({ agencyId: formData.agency_id, account: preparedData, isPlatformAdmin: true });
        for (const w of created.warnings || []) toast.warning(w);
        if (cleanEmail && created?.id && created.mirrored !== false) {
          await assignSubAccountOwnerAfterSave(created.id, preparedData);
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
    if (!(await confirmAction({ title: `Delete sub-account "${name}"?`, description: "It can be restored from the agency's Sub-Accounts page for 24 hours; after that it and all its data are permanently deleted.", confirmText: "Delete Sub-Account", typeToConfirm: name || undefined }))) return;
    try {
      // Same path agencies use: 24-hour undo window, then a full purge of the sub-account's data.
      await vpsCallable("subAccountLifecycle")({ accountId: id, action: "delete" });
      toast.success(`Sub-account "${name}" scheduled for deletion (24h undo)`);
      loadData();
    } catch (err) {
      console.error("Error deleting sub-account:", err);
      toast.error(err?.message || "Failed to delete sub-account");
    }
  };

  const statusTone = (s) => (s === "suspended" || s === "pending_deletion" ? "red" : s === "trial" ? "blue" : s === "paused" ? "neutral" : "green");
  const statusOptions = [...new Set(["active", "paused", "pending_deletion", ...subAccounts.map(lifecycleOf)])];

  return (
    <Page>
      <PageHeader
        title="Sub-Accounts"
        description={`${subAccounts.length} client sub-accounts across all agencies.`}
        actions={
          <>
            <Button
              variant="ghost"
              size="icon"
              onClick={loadData}
              disabled={loading}
              aria-label="Refresh"
              title="Refresh"
              className="h-8 w-8 text-ink-3"
            >
              <RefreshCw className={cn(loading && "animate-spin")} aria-hidden="true" />
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setEditingSubAccount(null);
                setShowCreateModal(true);
              }}
            >
              <Plus aria-hidden="true" />
              Create Sub-Account
            </Button>
          </>
        }
      />

      <Section flush>
        <Toolbar className="border-b border-line px-4 py-3">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" aria-hidden="true" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, city or agency…"
              aria-label="Search sub-accounts"
              className="h-8 pl-8 text-[13px]"
            />
          </div>
          <label className="ml-auto flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-1 pl-2.5 pr-1 text-[12.5px] text-ink-3 focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500">
            Status
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
              className="h-full cursor-pointer bg-transparent pr-1 text-[12.5px] font-medium text-ink-2 outline-none"
            >
              <option value="all">All</option>
              {statusOptions.map((s) => (
                <option key={s} value={s}>{lifecycleLabel(s)}</option>
              ))}
            </select>
          </label>
          <label className="flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-1 pl-2.5 pr-1 text-[12.5px] text-ink-3 focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500">
            Agency
            <select
              value={selectedAgencyFilter}
              onChange={(e) => setSelectedAgencyFilter(e.target.value)}
              aria-label="Filter by agency"
              className="h-full cursor-pointer bg-transparent pr-1 text-[12.5px] font-medium text-ink-2 outline-none"
            >
              <option value="all">All Agencies ({subAccounts.length})</option>
              {agencies.map((ag) => (
                <option key={ag.id} value={ag.id}>{ag.name}</option>
              ))}
            </select>
          </label>
        </Toolbar>

        {loading ? (
          <div className="space-y-px p-2" aria-busy="true" aria-label="Loading sub-accounts…">
            {[0, 1, 2, 3].map((i) => <div key={i} className="h-12 animate-pulse rounded-md bg-surface-2" />)}
          </div>
        ) : filteredAccounts.length === 0 ? (
          <EmptyState
            icon={Building2}
            title="No sub-accounts match"
            body="Try another search or pick a different agency."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="h-9 border-b border-line text-[12px] text-ink-3">
                  <th className="px-5 font-medium">Sub-Account</th>
                  <th className="px-3 font-medium">Agency</th>
                  <th className="px-3 font-medium">Location</th>
                  <th className="px-3 font-medium">Status</th>
                  <th className="px-5"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-[13px]">
                {filteredAccounts.map((acc) => {
                  const parentAgency = agencies.find((a) => a.id === acc.agency_id);
                  return (
                    <tr key={acc.id} className="transition-colors hover:bg-surface-2">
                      <td className="px-5 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <span className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-md bg-surface-3 text-[11px] font-semibold text-ink-2 ring-1 ring-line-2">
                            {(acc.name?.[0] || "S").toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate font-medium text-ink">{acc.name}</p>
                            <p className="truncate text-[12px] text-ink-3">{acc.email || "No email"}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 text-ink-2">{parentAgency?.name || acc.agency_id || "Unassigned"}</td>
                      <td className="px-3">
                        <p className="text-ink-2">{acc.city || "—"}</p>
                        <p className="text-[12px] capitalize text-ink-3">{acc.business_type?.replace(/_/g, " ") || "Business"}</p>
                      </td>
                      <td className="px-3">
                        <StatusPill tone={statusTone(lifecycleOf(acc))}>{lifecycleLabel(lifecycleOf(acc))}</StatusPill>
                      </td>
                      <td className="px-5 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button size="sm" variant="outline" className="h-7" onClick={() => navigate(`/account/${acc.id}/dashboard`)}>
                            <ExternalLink aria-hidden="true" />
                            Open Account
                          </Button>
                          <Button
                            aria-label={`Edit ${acc.name}`}
                            title="Edit sub-account"
                            size="icon"
                            variant="ghost"
                            onClick={() => {
                              setEditingSubAccount(acc);
                              setShowCreateModal(true);
                            }}
                            className="h-7 w-7 text-ink-3"
                          >
                            <Edit2 aria-hidden="true" />
                          </Button>
                          <Button
                            aria-label={`Delete ${acc.name}`}
                            title="Delete sub-account"
                            size="icon"
                            variant="ghost"
                            onClick={() => handleDelete(acc.id, acc.name)}
                            className="h-7 w-7 text-ink-3 hover:bg-red-500/10 hover:text-red-300"
                          >
                            <Trash2 aria-hidden="true" />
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
      </Section>

      <Dialog open={showCreateModal} onOpenChange={setShowCreateModal}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{editingSubAccount ? "Edit Sub-Account" : "Create Sub-Account"}</DialogTitle>
            <DialogDescription>Pick the agency it belongs to and fill in the client's details.</DialogDescription>
          </DialogHeader>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!form.name?.trim()) { toast.error("Enter a business name"); return; }
              setSaving(true);
              try { await handleSaveSubAccount(form); } finally { setSaving(false); }
            }}
          >
            <div className="max-h-[60vh] overflow-y-auto pr-1">
              <SubAccountForm form={form} setForm={setForm} agencies={agencies} editingId={editingSubAccount?.id || null} />
            </div>
            <DialogFooter className="mt-5 gap-2">
              <Button type="button" variant="outline" onClick={() => setShowCreateModal(false)}>Cancel</Button>
              <Button type="submit" disabled={saving}>
                {saving ? "Saving…" : editingSubAccount ? "Save Changes" : "Create Sub-Account"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
