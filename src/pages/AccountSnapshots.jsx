import { useState, useEffect, useMemo } from "react";
import {
  Layers, Plus, Trash2, Workflow, FileText,
  Calendar as CalendarIcon, ArrowRight, CheckCircle2, Loader2, Search, Check, AlertCircle, Eye
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, PageTabs, Toolbar, EmptyState } from "@/components/app/kit";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle
} from "@/components/ui/dialog";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { db } from "@/lib/firebase";
import { collection, query, where, getDocs } from "firebase/firestore";
import { listSnapshots, createSnapshot, deploySnapshot, deleteSnapshot } from "@/lib/snapshotsApi";
import { toast } from "sonner";
import { confirmAction } from "@/components/app/confirm";

export default function AccountSnapshots() {
  const { activeAgencyId, user } = useAuth();
  const ent = useEntitlements();

  const [snapshots, setSnapshots] = useState([]);
  const [subAccounts, setSubAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filterTab, setFilterTab] = useState("all"); // "all" | "prebuilt" | "custom"

  // Deploy Dialog State
  const [deployTargetSnapshot, setDeployTargetSnapshot] = useState(null);
  const [selectedSubAccountId, setSelectedSubAccountId] = useState("");
  const [deploying, setDeploying] = useState(false);

  // Create Dialog State
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newSnapshotForm, setNewSnapshotForm] = useState({
    name: "",
    description: "",
    sourceSubAccountId: "",
    includeComponents: ["pipelines", "workflows", "templates", "calendars", "tags"],
  });

  // Details Modal
  const [viewSnapshot, setViewSnapshot] = useState(null);

  const agencyId = activeAgencyId || user?.agencyId || user?.agency_id;

  const loadData = async () => {
    if (!agencyId) return;
    try {
      setLoading(true);
      const [snapRes, subsSnap] = await Promise.all([
        listSnapshots(agencyId).catch(() => ({ snapshots: [] })),
        getDocs(query(collection(db, "SubAccount"), where("agency_id", "==", agencyId))).catch(() => ({ docs: [] })),
      ]);
      setSnapshots(snapRes.snapshots || []);
      const subs = subsSnap.docs ? subsSnap.docs.map((d) => ({ id: d.id, ...d.data() })) : [];
      setSubAccounts(subs);
      if (subs.length > 0 && !selectedSubAccountId) {
        setSelectedSubAccountId(subs[0].id);
      }
    } catch (err) {
      toast.error(err.message || "Failed to load snapshots.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [agencyId]);

  const filteredSnapshots = useMemo(() => {
    return (snapshots || []).filter((s) => {
      const matchSearch =
        (s.name || "").toLowerCase().includes(search.toLowerCase()) ||
        (s.description || "").toLowerCase().includes(search.toLowerCase());
      if (!matchSearch) return false;
      if (filterTab === "prebuilt") return s.is_prebuilt;
      if (filterTab === "custom") return !s.is_prebuilt;
      return true;
    });
  }, [snapshots, search, filterTab]);

  const handleOpenDeploy = (snap) => {
    setDeployTargetSnapshot(snap);
    if (subAccounts.length > 0 && !selectedSubAccountId) {
      setSelectedSubAccountId(subAccounts[0].id);
    }
  };

  const handleDeploy = async () => {
    if (!selectedSubAccountId) {
      toast.error("Please select a target sub-account.");
      return;
    }
    if (!deployTargetSnapshot) return;

    try {
      setDeploying(true);
      const res = await deploySnapshot(agencyId, deployTargetSnapshot.id, selectedSubAccountId);
      const parts = [];
      if (res.deployed.pipelines) parts.push(`${res.deployed.pipelines} pipeline(s)`);
      if (res.deployed.workflows) parts.push(`${res.deployed.workflows} workflow(s)`);
      if (res.deployed.templates) parts.push(`${res.deployed.templates} template(s)`);
      if (res.deployed.calendars) parts.push(`${res.deployed.calendars} calendar(s)`);

      const summary = parts.length > 0 ? parts.join(", ") : "no new items (already exist)";
      toast.success(`Successfully deployed "${deployTargetSnapshot.name}" to ${res.target_sub_account_name}! Installed: ${summary}.`);
      setDeployTargetSnapshot(null);
      loadData();
    } catch (err) {
      toast.error(err.message || "Deployment failed.");
    } finally {
      setDeploying(false);
    }
  };

  const handleCreateSnapshot = async (e) => {
    e.preventDefault();
    if (!newSnapshotForm.name.trim()) {
      toast.error("Snapshot name is required.");
      return;
    }
    if (!newSnapshotForm.sourceSubAccountId) {
      toast.error("Please select a source sub-account to snapshot.");
      return;
    }

    try {
      setCreating(true);
      await createSnapshot(agencyId, newSnapshotForm);
      toast.success(`Snapshot "${newSnapshotForm.name}" created successfully!`);
      setCreateDialogOpen(false);
      setNewSnapshotForm({
        name: "",
        description: "",
        sourceSubAccountId: subAccounts[0]?.id || "",
        includeComponents: ["pipelines", "workflows", "templates", "calendars", "tags"],
      });
      loadData();
    } catch (err) {
      toast.error(err.message || "Failed to create snapshot.");
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteSnapshot = async (snapId, snapName) => {
    if (!(await confirmAction({ title: `Delete snapshot "${snapName}"?`, description: "The custom snapshot is permanently deleted. This cannot be undone.", confirmText: "Delete Snapshot" }))) {
      return;
    }
    try {
      await deleteSnapshot(agencyId, snapId);
      toast.success(`Snapshot "${snapName}" deleted.`);
      loadData();
    } catch (err) {
      toast.error(err.message || "Failed to delete snapshot.");
    }
  };

  const toggleComponentCheckbox = (comp) => {
    setNewSnapshotForm((prev) => {
      const exists = prev.includeComponents.includes(comp);
      return {
        ...prev,
        includeComponents: exists
          ? prev.includeComponents.filter((c) => c !== comp)
          : [...prev.includeComponents, comp],
      };
    });
  };

  const prebuiltCount = snapshots.filter((s) => s.is_prebuilt).length;
  const customCount = snapshots.length - prebuiltCount;

  return (
    <Page>
      <PageHeader
        title="Account Snapshots"
        description="Save a sub-account's pipelines, automations and templates, then deploy them into other sub-accounts."
        actions={
          <Button
            size="sm"
            onClick={() => {
              if (subAccounts.length === 0) {
                toast.error("You need at least one sub-account to capture a custom snapshot.");
                return;
              }
              setNewSnapshotForm((p) => ({ ...p, sourceSubAccountId: subAccounts[0].id }));
              setCreateDialogOpen(true);
            }}
          >
            <Plus aria-hidden="true" /> Create Snapshot
          </Button>
        }
      >
        <PageTabs
          value={filterTab}
          onChange={setFilterTab}
          items={[
            { key: "all", label: "All", count: snapshots.length },
            { key: "prebuilt", label: "Industry Templates", count: prebuiltCount },
            { key: "custom", label: "Custom Snapshots", count: customCount },
          ]}
        />
      </PageHeader>

      {ent.ready && !ent.hasFeature("snapshots") && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
          <div className="text-[13px]">
            <p className="font-medium text-amber-200">Custom snapshots need the Unlimited or Agency Pro plan</p>
            <p className="mt-0.5 text-amber-300/80">
              You can preview industry templates now. To capture and deploy your own snapshots, upgrade in Settings → Billing.
            </p>
          </div>
        </div>
      )}

      <Toolbar>
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" aria-hidden="true" />
          <Input
            placeholder="Search snapshots…"
            aria-label="Search snapshots"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-8 pl-8 text-[13px]"
          />
        </div>
        <p className="ml-auto text-[12.5px] tabular-nums text-ink-3">
          {filteredSnapshots.length} {filteredSnapshots.length === 1 ? "snapshot" : "snapshots"}
        </p>
      </Toolbar>

      {loading ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-label="Loading snapshots…">
          {[0, 1, 2].map((i) => <div key={i} className="panel h-[220px] animate-pulse" />)}
        </div>
      ) : filteredSnapshots.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={Layers}
            title={search ? "No snapshots match" : "No snapshots yet"}
            body={search ? `Nothing matches "${search}". Try another name.` : "Create a snapshot from an existing sub-account to reuse its pipelines and automations."}
            action={search ? <Button size="sm" variant="outline" onClick={() => setSearch("")}>Clear Search</Button> : undefined}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filteredSnapshots.map((s) => {
            const comps = s.components || {};
            const counts = [
              { icon: Layers, n: comps.pipelines?.length || s.stats?.pipelines_count || 0, one: "Pipeline" },
              { icon: Workflow, n: comps.workflows?.length || s.stats?.workflows_count || 0, one: "Workflow" },
              { icon: FileText, n: comps.templates?.length || s.stats?.templates_count || 0, one: "Template" },
              { icon: CalendarIcon, n: comps.calendars?.length || s.stats?.calendars_count || 0, one: "Calendar" },
            ];
            const deploymentsCount = s.stats?.deployments_count || 0;

            return (
              <article key={s.id} className="panel flex flex-col p-4 transition-colors hover:border-line-2">
                <div className="flex items-start justify-between gap-3">
                  <span className="text-[12px] font-medium text-ink-3">
                    {s.is_prebuilt ? "Industry template" : "Custom snapshot"}
                  </span>
                  {!s.is_prebuilt && (
                    <Button
                      aria-label={`Delete ${s.name}`}
                      title="Delete snapshot"
                      variant="ghost"
                      size="icon"
                      className="-mr-1.5 -mt-1.5 h-7 w-7 text-ink-4 hover:bg-red-500/10 hover:text-red-300"
                      onClick={() => handleDeleteSnapshot(s.id, s.name)}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  )}
                </div>

                <h3 className="mt-2 line-clamp-1 text-[14px] font-semibold text-ink">{s.name}</h3>
                <p className="mt-1 line-clamp-2 min-h-[38px] text-[12.5px] leading-[19px] text-ink-3">
                  {s.description || "Pipelines, automations and templates ready to deploy."}
                </p>

                <dl className="mt-4 grid flex-1 grid-cols-2 content-start gap-y-1.5 border-t border-line pt-3 text-[12.5px] text-ink-2">
                  {counts.map((c) => (
                    <div key={c.one} className="flex items-center gap-1.5">
                      <c.icon className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" />
                      <dt className="sr-only">{c.one}s</dt>
                      <dd className="tabular-nums">{c.n} {c.one}{c.n === 1 ? "" : "s"}</dd>
                    </div>
                  ))}
                </dl>

                <div className="mt-4 flex items-center justify-between gap-2 border-t border-line pt-3">
                  <span className="text-[12px] text-ink-3 tabular-nums">
                    {deploymentsCount > 0 ? `Deployed ${deploymentsCount} ${deploymentsCount === 1 ? "time" : "times"}` : "Not deployed yet"}
                  </span>
                  <div className="flex items-center gap-1">
                    <Button variant="ghost" size="sm" className="h-7 px-2 text-ink-3" onClick={() => setViewSnapshot(s)}>
                      <Eye aria-hidden="true" /> View
                    </Button>
                    <Button variant="outline" size="sm" className="h-7 px-2.5" onClick={() => handleOpenDeploy(s)}>
                      Deploy <ArrowRight aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* ===================== DEPLOY SNAPSHOT MODAL ===================== */}
      <Dialog open={Boolean(deployTargetSnapshot)} onOpenChange={(v) => !v && !deploying && setDeployTargetSnapshot(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              Deploy Snapshot
            </DialogTitle>
            <DialogDescription>
              Copy this snapshot's pipelines, automations and templates into a sub-account.
            </DialogDescription>
          </DialogHeader>

          {deployTargetSnapshot && (
            <div className="space-y-4 py-2">
              <div className="rounded-lg border border-line bg-surface-2 p-3">
                <p className="text-[13px] font-medium text-ink">{deployTargetSnapshot.name}</p>
                <p className="mt-0.5 text-[12px] text-ink-3">{deployTargetSnapshot.description}</p>
              </div>

              {/* Items included summary */}
              <div className="space-y-2">
                <p className="text-[12.5px] font-medium text-ink-2">Included</p>
                <div className="divide-y divide-line rounded-lg border border-line px-3 text-[13px]">
                  <div className="flex justify-between py-2">
                    <span className="text-ink-3">Pipelines</span>
                    <span className="font-medium tabular-nums text-ink">{deployTargetSnapshot.components?.pipelines?.length || 0}</span>
                  </div>
                  <div className="flex justify-between py-2">
                    <span className="text-ink-3">Automations (Workflows)</span>
                    <span className="font-medium tabular-nums text-ink">{deployTargetSnapshot.components?.workflows?.length || 0}</span>
                  </div>
                  <div className="flex justify-between py-2">
                    <span className="text-ink-3">Email & SMS Templates</span>
                    <span className="font-medium tabular-nums text-ink">{deployTargetSnapshot.components?.templates?.length || 0}</span>
                  </div>
                  <div className="flex justify-between py-2">
                    <span className="text-ink-3">Booking Calendars</span>
                    <span className="font-medium tabular-nums text-ink">{deployTargetSnapshot.components?.calendars?.length || 0}</span>
                  </div>
                </div>
              </div>

              {/* Select Target SubAccount */}
              <div className="space-y-2">
                <Label htmlFor="snap-deploy-target" className="text-[12.5px] font-medium text-ink-2">
                  Deploy Into
                </Label>
                {subAccounts.length === 0 ? (
                  <p className="text-[12.5px] text-red-300">No sub-accounts yet. Create a sub-account first.</p>
                ) : (
                  <select
                    className="h-9 w-full rounded-lg border border-line-2 bg-surface-2 px-3 text-[13px] text-ink"
                    id="snap-deploy-target"
                    value={selectedSubAccountId}
                    onChange={(e) => setSelectedSubAccountId(e.target.value)}
                  >
                    {subAccounts.map((sa) => (
                      <option key={sa.id} value={sa.id}>
                        {sa.name} ({sa.email || sa.id})
                      </option>
                    ))}
                  </select>
                )}
                <p className="text-[12px] text-ink-3">
                  Existing pipelines and assets with matching names will not be duplicated.
                </p>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              variant="ghost"
              disabled={deploying}
              onClick={() => setDeployTargetSnapshot(null)}
            >
              Cancel
            </Button>
            <Button
              disabled={deploying || subAccounts.length === 0}
              onClick={handleDeploy}
            >
              {deploying ? <Loader2 className="animate-spin" aria-hidden="true" /> : <CheckCircle2 aria-hidden="true" />}
              {deploying ? "Deploying…" : "Deploy Snapshot"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ===================== CREATE SNAPSHOT MODAL ===================== */}
      <Dialog open={createDialogOpen} onOpenChange={(v) => !v && !creating && setCreateDialogOpen(false)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Create Snapshot
            </DialogTitle>
            <DialogDescription>
              Save a sub-account's pipelines, automations and templates so you can reuse them.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateSnapshot} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="snap-name" className="text-[12.5px] font-medium">Snapshot Name</Label>
              <Input
                id="snap-name"
                placeholder="e.g. MedSpa Starter"
                value={newSnapshotForm.name}
                onChange={(e) => setNewSnapshotForm((p) => ({ ...p, name: e.target.value }))}
                className="h-9"
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="snap-desc" className="text-[12.5px] font-medium">Description</Label>
              <Input
                id="snap-desc"
                placeholder="What this snapshot sets up"
                value={newSnapshotForm.description}
                onChange={(e) => setNewSnapshotForm((p) => ({ ...p, description: e.target.value }))}
                className="h-9"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="snap-source" className="text-[12.5px] font-medium">Copy From</Label>
              <select
                id="snap-source"
                className="h-9 w-full rounded-lg border border-line-2 bg-surface-2 px-3 text-[13px] text-ink"
                value={newSnapshotForm.sourceSubAccountId}
                onChange={(e) => setNewSnapshotForm((p) => ({ ...p, sourceSubAccountId: e.target.value }))}
              >
                {subAccounts.map((sa) => (
                  <option key={sa.id} value={sa.id}>
                    {sa.name} ({sa.email || sa.id})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <p className="text-[12.5px] font-medium text-ink-2">Include</p>
              <div className="grid grid-cols-2 gap-2 text-[13px]">
                {[
                  { id: "pipelines", label: "Pipelines & Stages" },
                  { id: "workflows", label: "Automations (Workflows)" },
                  { id: "templates", label: "Email / SMS Templates" },
                  { id: "calendars", label: "Calendars & Time Slots" },
                  { id: "tags", label: "Custom Contact Tags" },
                ].map((item) => {
                  const checked = newSnapshotForm.includeComponents.includes(item.id);
                  return (
                    <label
                      key={item.id}
                      onClick={() => toggleComponentCheckbox(item.id)}
                      className={`flex cursor-pointer select-none items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors ${checked ? "border-line-2 bg-surface-3 text-ink" : "border-line text-ink-3 hover:bg-surface-2"}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {}}
                        className="accent-[#2563eb]"
                      />
                      <span>{item.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="ghost"
                disabled={creating}
                onClick={() => setCreateDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={creating}
              >
                {creating ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Check aria-hidden="true" />}
                {creating ? "Creating…" : "Create Snapshot"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ===================== VIEW DETAILS MODAL ===================== */}
      <Dialog open={Boolean(viewSnapshot)} onOpenChange={(v) => !v && setViewSnapshot(null)}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {viewSnapshot?.name}
            </DialogTitle>
            <DialogDescription>
              {viewSnapshot?.description}
            </DialogDescription>
          </DialogHeader>

          {viewSnapshot && (
            <div className="space-y-5 py-2 text-[13px]">
              {/* Pipelines */}
              <div className="space-y-1.5">
                <h4 className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2">
                  <Layers className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" /> Pipelines ({viewSnapshot.components?.pipelines?.length || 0})
                </h4>
                <div className="space-y-2">
                  {(viewSnapshot.components?.pipelines || []).map((p, idx) => (
                    <div key={idx} className="space-y-1.5 rounded-lg border border-line bg-surface-2 p-2.5">
                      <p className="font-medium text-ink">{p.name}</p>
                      <div className="flex flex-wrap gap-1">
                        {(p.stages || []).map((st) => (
                          <span key={st.id || st.name} className="rounded-md border border-line bg-surface-3 px-1.5 py-0.5 text-[11.5px] text-ink-2">
                            {st.name}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Workflows */}
              <div className="space-y-1.5">
                <h4 className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2">
                  <Workflow className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" /> Automations ({viewSnapshot.components?.workflows?.length || 0})
                </h4>
                <div className="space-y-1.5">
                  {(viewSnapshot.components?.workflows || []).map((w, idx) => (
                    <div key={idx} className="flex items-center justify-between rounded-lg border border-line bg-surface-2 px-2.5 py-2">
                      <span className="font-medium text-ink">{w.name}</span>
                      <span className="text-[12px] text-ink-3">{w.triggers?.[0]?.type || "event"}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Templates */}
              <div className="space-y-1.5">
                <h4 className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2">
                  <FileText className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" /> Templates ({viewSnapshot.components?.templates?.length || 0})
                </h4>
                <div className="space-y-1.5">
                  {(viewSnapshot.components?.templates || []).map((t, idx) => (
                    <div key={idx} className="flex items-center justify-between rounded-lg border border-line bg-surface-2 px-2.5 py-2">
                      <span className="font-medium text-ink">{t.name}</span>
                      <span className="rounded border border-line-2 px-1.5 font-mono text-[11px] uppercase text-ink-3">
                        {t.type}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Calendars */}
              <div className="space-y-1.5">
                <h4 className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2">
                  <CalendarIcon className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" /> Calendars ({viewSnapshot.components?.calendars?.length || 0})
                </h4>
                <div className="space-y-1.5">
                  {(viewSnapshot.components?.calendars || []).map((c, idx) => (
                    <div key={idx} className="flex items-center justify-between rounded-lg border border-line bg-surface-2 px-2.5 py-2">
                      <span className="font-medium text-ink">{c.name}</span>
                      <span className="text-[12px] text-ink-3">{c.slot_duration || 30} mins</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              onClick={() => {
                const target = viewSnapshot;
                setViewSnapshot(null);
                handleOpenDeploy(target);
              }}
            >
              Deploy This Snapshot
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
