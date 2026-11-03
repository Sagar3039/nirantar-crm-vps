import { useState, useEffect, useMemo } from "react";
import {
  Layers, Plus, Copy, Trash2, Sparkles, Workflow, FileText,
  Calendar as CalendarIcon, ArrowRight, CheckCircle2, Loader2,
  Building2, Search, Check, AlertCircle, Eye
} from "lucide-react";
import { Button } from "@/components/ui/button";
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
    if (!window.confirm(`Are you sure you want to delete the custom snapshot "${snapName}"? This action cannot be undone.`)) {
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

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground tracking-tight">Account Snapshots & Templates</h1>
            <span className="text-xs bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-semibold px-2.5 py-0.5 rounded-full border border-emerald-500/20">
              Live Engine
            </span>
          </div>
          <p className="text-sm text-muted-foreground mt-1">
            Capture sales pipelines, automations, and templates to deploy into sub-accounts with one click.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            className="gap-2 rounded-xl bg-primary hover:bg-primary/90 text-white shadow-sm"
            onClick={() => {
              if (subAccounts.length === 0) {
                toast.error("You need at least one sub-account to capture a custom snapshot.");
                return;
              }
              setNewSnapshotForm((p) => ({ ...p, sourceSubAccountId: subAccounts[0].id }));
              setCreateDialogOpen(true);
            }}
          >
            <Plus className="w-4 h-4" /> Create Snapshot
          </Button>
        </div>
      </div>

      {/* Plan Feature Gate Notice (if on Starter) */}
      {ent.ready && !ent.hasFeature("snapshots") && (
        <div className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 flex items-start gap-3 text-amber-900 dark:text-amber-200">
          <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="text-xs space-y-1">
            <p className="font-semibold text-sm">Snapshots are an Unlimited & Agency Pro Tier Feature</p>
            <p className="text-muted-foreground">
              Your current Starter plan allows previewing pre-built templates. To capture and deploy custom snapshots to your client accounts, upgrade your plan in Settings → Billing.
            </p>
          </div>
        </div>
      )}

      {/* Filters and Search Bar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-card border border-border p-2.5 rounded-xl">
        <div className="inline-flex rounded-lg bg-muted p-1 text-xs font-semibold w-full sm:w-auto">
          <button
            onClick={() => setFilterTab("all")}
            className={`px-3 py-1.5 rounded-md transition-all ${filterTab === "all" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"}`}
          >
            All ({snapshots.length})
          </button>
          <button
            onClick={() => setFilterTab("prebuilt")}
            className={`px-3 py-1.5 rounded-md transition-all ${filterTab === "prebuilt" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"}`}
          >
            Pre-built Templates ({snapshots.filter((s) => s.is_prebuilt).length})
          </button>
          <button
            onClick={() => setFilterTab("custom")}
            className={`px-3 py-1.5 rounded-md transition-all ${filterTab === "custom" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"}`}
          >
            Custom Snapshots ({snapshots.filter((s) => !s.is_prebuilt).length})
          </button>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search templates & snapshots..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 h-9 text-xs rounded-lg"
          />
        </div>
      </div>

      {/* Snapshots Grid */}
      {loading ? (
        <div className="py-20 text-center space-y-3">
          <Loader2 className="w-8 h-8 animate-spin mx-auto text-primary" />
          <p className="text-xs text-muted-foreground">Loading templates & snapshots...</p>
        </div>
      ) : filteredSnapshots.length === 0 ? (
        <div className="text-center py-16 bg-card border border-border rounded-2xl p-8 space-y-3">
          <Layers className="w-10 h-10 mx-auto text-muted-foreground/40" />
          <h3 className="font-semibold text-sm">No Snapshots Found</h3>
          <p className="text-xs text-muted-foreground max-w-sm mx-auto">
            {search ? "No snapshots match your search filter." : "Create your first snapshot from an existing sub-account to reuse its pipelines and automations."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredSnapshots.map((s) => {
            const comps = s.components || {};
            const pipelinesCount = comps.pipelines?.length || s.stats?.pipelines_count || 0;
            const workflowsCount = comps.workflows?.length || s.stats?.workflows_count || 0;
            const templatesCount = comps.templates?.length || s.stats?.templates_count || 0;
            const calendarsCount = comps.calendars?.length || s.stats?.calendars_count || 0;
            const deploymentsCount = s.stats?.deployments_count || 0;

            return (
              <div
                key={s.id}
                className="bg-card border border-border rounded-2xl p-5 hover:shadow-md transition-all flex flex-col justify-between group relative"
              >
                <div>
                  <div className="flex items-start justify-between gap-3 mb-3">
                    <div className="flex items-center gap-2">
                      <div className="w-9 h-9 bg-primary/10 text-primary rounded-xl flex items-center justify-center shrink-0">
                        {s.is_prebuilt ? <Sparkles className="w-4 h-4 text-primary" /> : <Layers className="w-4 h-4 text-primary" />}
                      </div>
                      <div>
                        <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${s.is_prebuilt ? "bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20" : "bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20"}`}>
                          {s.is_prebuilt ? "Industry Template" : "Custom Snapshot"}
                        </span>
                      </div>
                    </div>
                    {!s.is_prebuilt && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="w-7 h-7 text-red-500 hover:text-red-700 hover:bg-red-500/10 rounded-lg"
                        title="Delete custom snapshot"
                        onClick={() => handleDeleteSnapshot(s.id, s.name)}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    )}
                  </div>

                  <h3 className="font-bold text-foreground text-sm line-clamp-1">{s.name}</h3>
                  <p className="text-xs text-muted-foreground mt-1 line-clamp-2 min-h-8 leading-relaxed">
                    {s.description || "Pre-configured CRM assets ready to deploy."}
                  </p>

                  {/* Components Tag Breakdown */}
                  <div className="mt-4 pt-3 border-t border-border/60 grid grid-cols-2 gap-2 text-[11px] text-muted-foreground">
                    <div className="flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-blue-500" />
                      <span>{pipelinesCount} Pipeline{pipelinesCount === 1 ? "" : "s"}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Workflow className="w-3.5 h-3.5 text-purple-500" />
                      <span>{workflowsCount} Workflow{workflowsCount === 1 ? "" : "s"}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-amber-500" />
                      <span>{templatesCount} Template{templatesCount === 1 ? "" : "s"}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <CalendarIcon className="w-3.5 h-3.5 text-emerald-500" />
                      <span>{calendarsCount} Calendar{calendarsCount === 1 ? "" : "s"}</span>
                    </div>
                  </div>
                </div>

                <div className="mt-5 pt-3 border-t border-border flex items-center justify-between gap-2">
                  <span className="text-[10px] text-muted-foreground">
                    {deploymentsCount > 0 ? `${deploymentsCount} deployed` : "Ready to deploy"}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 text-xs px-2.5 rounded-lg text-muted-foreground hover:text-foreground"
                      onClick={() => setViewSnapshot(s)}
                    >
                      <Eye className="w-3.5 h-3.5 mr-1" /> View
                    </Button>
                    <Button
                      size="sm"
                      className="h-8 text-xs px-3 rounded-lg bg-primary hover:bg-primary/90 text-white gap-1"
                      onClick={() => handleOpenDeploy(s)}
                    >
                      Deploy <ArrowRight className="w-3 h-3" />
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ===================== DEPLOY SNAPSHOT MODAL ===================== */}
      <Dialog open={Boolean(deployTargetSnapshot)} onOpenChange={(v) => !v && !deploying && setDeployTargetSnapshot(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Layers className="w-5 h-5 text-primary" /> Deploy Snapshot
            </DialogTitle>
            <DialogDescription>
              Clone configured pipelines, automations, and templates into a sub-account.
            </DialogDescription>
          </DialogHeader>

          {deployTargetSnapshot && (
            <div className="space-y-4 py-2">
              <div className="p-3 bg-muted/60 border border-border rounded-xl">
                <p className="text-xs font-bold text-foreground">{deployTargetSnapshot.name}</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">{deployTargetSnapshot.description}</p>
              </div>

              {/* Items included summary */}
              <div className="space-y-2">
                <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Included Configurations:
                </Label>
                <div className="bg-background border border-border rounded-xl p-3 text-xs divide-y divide-border/60">
                  <div className="py-1.5 flex justify-between">
                    <span className="text-muted-foreground">Pipelines</span>
                    <span className="font-semibold">{deployTargetSnapshot.components?.pipelines?.length || 0}</span>
                  </div>
                  <div className="py-1.5 flex justify-between">
                    <span className="text-muted-foreground">Automations (Workflows)</span>
                    <span className="font-semibold">{deployTargetSnapshot.components?.workflows?.length || 0}</span>
                  </div>
                  <div className="py-1.5 flex justify-between">
                    <span className="text-muted-foreground">Email & SMS Templates</span>
                    <span className="font-semibold">{deployTargetSnapshot.components?.templates?.length || 0}</span>
                  </div>
                  <div className="py-1.5 flex justify-between">
                    <span className="text-muted-foreground">Booking Calendars</span>
                    <span className="font-semibold">{deployTargetSnapshot.components?.calendars?.length || 0}</span>
                  </div>
                </div>
              </div>

              {/* Select Target SubAccount */}
              <div className="space-y-2">
                <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Deploy Into Sub-Account <span className="text-red-500">*</span>
                </Label>
                {subAccounts.length === 0 ? (
                  <p className="text-xs text-red-500">No active sub-accounts found. Create a sub-account first.</p>
                ) : (
                  <select
                    className="w-full h-9 rounded-lg border border-border bg-background px-3 text-xs text-foreground outline-none focus:ring-1 focus:ring-primary"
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
                <p className="text-[11px] text-muted-foreground">
                  Existing pipelines and assets with matching names will not be duplicated.
                </p>
              </div>
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              size="sm"
              disabled={deploying}
              onClick={() => setDeployTargetSnapshot(null)}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={deploying || subAccounts.length === 0}
              onClick={handleDeploy}
              className="text-xs bg-primary hover:bg-primary/90 text-white gap-1.5"
            >
              {deploying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              {deploying ? "Deploying Assets..." : "Confirm & Deploy"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ===================== CREATE SNAPSHOT MODAL ===================== */}
      <Dialog open={createDialogOpen} onOpenChange={(v) => !v && !creating && setCreateDialogOpen(false)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Plus className="w-5 h-5 text-primary" /> Create Custom Snapshot
            </DialogTitle>
            <DialogDescription>
              Extract pipelines, automations, and templates from a sub-account to save as a reusable agency template.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateSnapshot} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Snapshot Name <span className="text-red-500">*</span></Label>
              <Input
                placeholder="e.g. VIP Client Onboarding, MedSpa Starter"
                value={newSnapshotForm.name}
                onChange={(e) => setNewSnapshotForm((p) => ({ ...p, name: e.target.value }))}
                className="h-9 text-xs"
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Description</Label>
              <Input
                placeholder="Summary of pipelines and automations included"
                value={newSnapshotForm.description}
                onChange={(e) => setNewSnapshotForm((p) => ({ ...p, description: e.target.value }))}
                className="h-9 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Source Sub-Account <span className="text-red-500">*</span></Label>
              <select
                className="w-full h-9 rounded-lg border border-border bg-background px-3 text-xs text-foreground outline-none focus:ring-1 focus:ring-primary"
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
              <Label className="text-xs font-semibold">Components to Include in Snapshot:</Label>
              <div className="grid grid-cols-2 gap-2 text-xs">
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
                      className={`flex items-center gap-2 p-2 rounded-lg border cursor-pointer select-none transition-colors ${checked ? "bg-primary/10 border-primary/40 text-primary font-medium" : "bg-muted/40 border-border text-muted-foreground"}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {}}
                        className="rounded text-primary focus:ring-0"
                      />
                      <span>{item.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <DialogFooter className="gap-2 sm:gap-0 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={creating}
                onClick={() => setCreateDialogOpen(false)}
                className="text-xs"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={creating}
                className="text-xs bg-primary hover:bg-primary/90 text-white gap-1.5"
              >
                {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                {creating ? "Capturing Assets..." : "Create Snapshot"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ===================== VIEW DETAILS MODAL ===================== */}
      <Dialog open={Boolean(viewSnapshot)} onOpenChange={(v) => !v && setViewSnapshot(null)}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Eye className="w-4 h-4 text-primary" /> {viewSnapshot?.name}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {viewSnapshot?.description}
            </DialogDescription>
          </DialogHeader>

          {viewSnapshot && (
            <div className="space-y-4 py-2 text-xs">
              {/* Pipelines */}
              <div className="space-y-1.5">
                <h4 className="font-bold text-foreground flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-blue-500" /> Pipelines ({viewSnapshot.components?.pipelines?.length || 0})
                </h4>
                <div className="space-y-2">
                  {(viewSnapshot.components?.pipelines || []).map((p, idx) => (
                    <div key={idx} className="p-2.5 bg-muted/50 rounded-lg border border-border space-y-1">
                      <p className="font-semibold text-foreground">{p.name}</p>
                      <div className="flex flex-wrap gap-1">
                        {(p.stages || []).map((st) => (
                          <span key={st.id || st.name} className="text-[10px] px-2 py-0.5 rounded bg-background border border-border">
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
                <h4 className="font-bold text-foreground flex items-center gap-1.5">
                  <Workflow className="w-3.5 h-3.5 text-purple-500" /> Automations ({viewSnapshot.components?.workflows?.length || 0})
                </h4>
                <div className="space-y-1.5">
                  {(viewSnapshot.components?.workflows || []).map((w, idx) => (
                    <div key={idx} className="p-2 bg-muted/50 rounded-lg border border-border flex items-center justify-between">
                      <span className="font-medium text-foreground">{w.name}</span>
                      <span className="text-[10px] text-muted-foreground uppercase">{w.triggers?.[0]?.type || "event"}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Templates */}
              <div className="space-y-1.5">
                <h4 className="font-bold text-foreground flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-amber-500" /> Templates ({viewSnapshot.components?.templates?.length || 0})
                </h4>
                <div className="space-y-1.5">
                  {(viewSnapshot.components?.templates || []).map((t, idx) => (
                    <div key={idx} className="p-2 bg-muted/50 rounded-lg border border-border flex items-center justify-between">
                      <span className="font-medium text-foreground">{t.name}</span>
                      <span className="text-[10px] font-mono uppercase bg-background px-1.5 py-0.5 rounded border border-border">
                        {t.type}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Calendars */}
              <div className="space-y-1.5">
                <h4 className="font-bold text-foreground flex items-center gap-1.5">
                  <CalendarIcon className="w-3.5 h-3.5 text-emerald-500" /> Calendars ({viewSnapshot.components?.calendars?.length || 0})
                </h4>
                <div className="space-y-1.5">
                  {(viewSnapshot.components?.calendars || []).map((c, idx) => (
                    <div key={idx} className="p-2 bg-muted/50 rounded-lg border border-border flex items-center justify-between">
                      <span className="font-medium text-foreground">{c.name}</span>
                      <span className="text-[10px] text-muted-foreground">{c.slot_duration || 30} mins</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              size="sm"
              className="text-xs bg-primary hover:bg-primary/90 text-white"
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
    </div>
  );
}
