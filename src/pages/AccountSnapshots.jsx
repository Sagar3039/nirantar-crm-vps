import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertCircle, ArrowRight, Copy, Download, Eye, Layers, Link2, Link2Off, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Page, PageHeader, PageTabs, Toolbar, EmptyState, SearchInput, Field, NativeSelect, FormDialog, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements } from "@/lib/EntitlementsContext";
import {
  listSnapshots, createSnapshot, deleteSnapshot, createSnapshotShareLink, revokeSnapshotShareLink,
  previewSharedSnapshot, importSharedSnapshot, snapshotShareUrl, parseShareToken, SNAPSHOT_COMPONENT_GROUPS,
} from "@/lib/snapshotsApi";
import DeploySnapshotDialog, { SnapshotContents, useAgencySubAccounts } from "@/components/snapshots/DeploySnapshotDialog";

const ALL_GROUPS = SNAPSHOT_COMPONENT_GROUPS.map((g) => g.key);
const emptyCreateForm = (sourceSubAccountId = "") => ({ name: "", description: "", sourceSubAccountId, includeComponents: ALL_GROUPS });

const SUMMARY_LABELS = {
  workflows: "Workflows", email_templates: "Email templates", sms_templates: "SMS templates", snippets: "Snippets",
  pipelines: "Pipelines", calendars: "Calendars", calendar_groups: "Calendar groups", custom_fields: "Custom fields",
  custom_values: "Custom values", tags: "Tags", trigger_links: "Trigger links", forms: "Forms", smart_lists: "Smart lists",
  sites: "Sites", folders: "Folders",
};

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");

export default function AccountSnapshots() {
  const { activeAgencyId, user } = useAuth();
  const ent = useEntitlements();
  const agencyId = activeAgencyId || user?.agencyId || user?.agency_id;
  const [searchParams, setSearchParams] = useSearchParams();

  const [snapshots, setSnapshots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [filterTab, setFilterTab] = useState("all");
  const subs = useAgencySubAccounts(agencyId);

  const [deployTarget, setDeployTarget] = useState(null);
  const [viewSnapshot, setViewSnapshot] = useState(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createForm, setCreateForm] = useState(emptyCreateForm());

  const [shareFor, setShareFor] = useState(null); // { snapshot, url }
  const [sharing, setSharing] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [importInput, setImportInput] = useState("");
  const [importPreview, setImportPreview] = useState(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState("");

  const canUse = !ent.ready || ent.hasFeature("snapshots");

  const loadData = async () => {
    if (!agencyId) return;
    setLoading(true);
    setLoadError("");
    try {
      const res = await listSnapshots(agencyId);
      setSnapshots(res.snapshots || []);
    } catch (err) {
      setLoadError(err.message || "Could not load snapshots.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadData(); }, [agencyId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Share links look like /snapshots?import=<token>: open the import dialog with a preview.
  useEffect(() => {
    const token = searchParams.get("import");
    if (token && agencyId) {
      setImportInput(token);
      setImportOpen(true);
      runPreview(token);
    }
  }, [agencyId]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return snapshots.filter((s) => {
      if (q && !`${s.name || ""} ${s.description || ""}`.toLowerCase().includes(q)) return false;
      if (filterTab === "prebuilt") return s.is_prebuilt;
      if (filterTab === "custom") return !s.is_prebuilt;
      return true;
    });
  }, [snapshots, search, filterTab]);

  const openCreate = () => {
    if (subs.items.length === 0) {
      toast.error("Create a sub-account first: a snapshot copies the setup of an existing sub-account.");
      return;
    }
    setCreateForm(emptyCreateForm(subs.items[0].id));
    setCreateOpen(true);
  };

  const handleCreate = async () => {
    if (!createForm.name.trim()) return toast.error("Enter a snapshot name.");
    if (!createForm.sourceSubAccountId) return toast.error("Choose the sub-account to copy from.");
    if (createForm.includeComponents.length === 0) return toast.error("Choose at least one thing to include.");
    setCreating(true);
    try {
      const created = await createSnapshot(agencyId, { ...createForm, name: createForm.name.trim() });
      toast.success(`Snapshot "${created.name}" created.`);
      setCreateOpen(false);
      await loadData();
    } catch (err) {
      toast.error(err.message || "Could not create the snapshot.");
    } finally {
      setCreating(false);
    }
  };

  const toggleGroup = (key) => setCreateForm((p) => ({
    ...p,
    includeComponents: p.includeComponents.includes(key) ? p.includeComponents.filter((k) => k !== key) : [...p.includeComponents, key],
  }));

  const handleDelete = async (s) => {
    const ok = await confirmAction({
      title: `Delete snapshot "${s.name}"?`,
      description: "The snapshot and its share link are deleted. Sub-accounts it was deployed to keep their copies. This cannot be undone.",
      confirmText: "Delete Snapshot",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deleteSnapshot(agencyId, s.id);
      toast.success(`Snapshot "${s.name}" deleted.`);
      await loadData();
    } catch (err) {
      toast.error(err.message || "Could not delete the snapshot.");
    }
  };

  const handleCreateShare = async (s) => {
    if (s.share_enabled) {
      const ok = await confirmAction({
        title: "Create a new share link?",
        description: "The current link stops working. Agencies that already imported the snapshot keep their copy.",
        confirmText: "Create New Link",
      });
      if (!ok) return;
    }
    setSharing(true);
    try {
      const res = await createSnapshotShareLink(agencyId, s.id);
      setShareFor({ snapshot: s, url: snapshotShareUrl(res.token) });
      await loadData();
    } catch (err) {
      toast.error(err.message || "Could not create a share link.");
    } finally {
      setSharing(false);
    }
  };

  const handleRevokeShare = async (s) => {
    const ok = await confirmAction({
      title: `Turn off the share link for "${s.name}"?`,
      description: "Anyone holding the link can no longer import this snapshot. Copies already imported are not affected.",
      confirmText: "Turn Off Link",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await revokeSnapshotShareLink(agencyId, s.id);
      toast.success("Share link turned off.");
      setShareFor(null);
      await loadData();
    } catch (err) {
      toast.error(err.message || "Could not turn off the share link.");
    }
  };

  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Link copied.");
    } catch {
      toast.error("Could not copy. Select the link and copy it manually.");
    }
  };

  async function runPreview(raw) {
    const token = parseShareToken(raw);
    setImportPreview(null);
    setImportError("");
    if (!token) {
      setImportError("Paste a share link or token.");
      return;
    }
    setImportBusy(true);
    try {
      setImportPreview({ token, ...(await previewSharedSnapshot(agencyId, token)) });
    } catch (err) {
      setImportError(err.message || "This share link is not valid.");
    } finally {
      setImportBusy(false);
    }
  }

  const closeImport = (v) => {
    if (importBusy) return;
    setImportOpen(v);
    if (!v) {
      setImportInput("");
      setImportPreview(null);
      setImportError("");
      if (searchParams.get("import")) {
        searchParams.delete("import");
        setSearchParams(searchParams, { replace: true });
      }
    }
  };

  const handleImport = async () => {
    if (!importPreview) {
      await runPreview(importInput);
      return;
    }
    setImportBusy(true);
    try {
      const created = await importSharedSnapshot(agencyId, importPreview.token);
      toast.success(`Imported "${created.name}" into your snapshots.`);
      setImportBusy(false);
      closeImport(false);
      setFilterTab("custom");
      await loadData();
    } catch (err) {
      setImportError(err.message || "Could not import the snapshot.");
      setImportBusy(false);
    }
  };

  const prebuiltCount = snapshots.filter((s) => s.is_prebuilt).length;

  return (
    <Page>
      <PageHeader
        title="Account Snapshots"
        description="Capture a sub-account's setup, deploy it into other sub-accounts, or share it with another agency."
        actions={
          <>
            <Button size="sm" variant="outline" onClick={() => setImportOpen(true)} disabled={!canUse}>
              <Download aria-hidden="true" /> Import Snapshot
            </Button>
            <Button size="sm" onClick={openCreate} disabled={!canUse || subs.loading}>
              <Plus aria-hidden="true" /> Create Snapshot
            </Button>
          </>
        }
      >
        <PageTabs
          value={filterTab}
          onChange={setFilterTab}
          items={[
            { key: "all", label: "All", count: snapshots.length },
            { key: "prebuilt", label: "Industry Templates", count: prebuiltCount },
            { key: "custom", label: "Your Snapshots", count: snapshots.length - prebuiltCount },
          ]}
        />
      </PageHeader>

      {!canUse && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
          <div className="text-[13px]">
            <p className="font-medium text-amber-200">Snapshots are not included in your plan</p>
            <p className="mt-0.5 text-amber-300/80">You can look through the industry templates. Upgrade in Settings → Billing to create, deploy and share snapshots.</p>
          </div>
        </div>
      )}

      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Search snapshots…" className="w-full sm:w-72" />
        <p className="ml-auto text-[12.5px] tabular-nums text-ink-3">
          {filtered.length} {filtered.length === 1 ? "snapshot" : "snapshots"}
        </p>
      </Toolbar>

      {loading ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-label="Loading snapshots…">
          {[0, 1, 2].map((i) => <div key={i} className="panel h-[220px] animate-pulse" />)}
        </div>
      ) : loadError ? (
        <div className="panel">
          <EmptyState icon={AlertCircle} title="Snapshots could not be loaded" body={loadError} action={<Button size="sm" variant="outline" onClick={loadData}>Try Again</Button>} />
        </div>
      ) : filtered.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={Layers}
            title={search ? "No snapshots match" : "No snapshots yet"}
            body={search ? `Nothing matches "${search}".` : "Create a snapshot from a sub-account you have set up, or import one from a share link."}
            action={search ? <Button size="sm" variant="outline" onClick={() => setSearch("")}>Clear Search</Button> : undefined}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((s) => {
            const deployments = s.stats?.deployments_count || 0;
            return (
              <article key={s.id} className="panel flex flex-col p-4 transition-colors hover:border-line-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[12px] font-medium text-ink-3">{s.is_prebuilt ? "Industry template" : s.imported_from ? "Imported snapshot" : "Your snapshot"}</span>
                    {s.share_enabled && <StatusPill tone="blue" dot={false}>Shared</StatusPill>}
                  </div>
                  {!s.is_prebuilt && (
                    <Button aria-label={`Delete ${s.name}`} variant="ghost" size="icon" className="-mr-1.5 -mt-1.5 h-7 w-7 text-ink-4 hover:bg-red-500/10 hover:text-red-300" onClick={() => handleDelete(s)}>
                      <Trash2 aria-hidden="true" />
                    </Button>
                  )}
                </div>
                <h3 className="mt-2 line-clamp-1 text-[14px] font-semibold text-ink">{s.name}</h3>
                <p className="mt-1 line-clamp-2 min-h-[38px] text-[12.5px] leading-[19px] text-ink-3">{s.description || "No description."}</p>
                <SnapshotContents stats={s.stats} className="mt-4 flex-1 content-start border-t border-line pt-3" />
                <div className="mt-4 flex items-center justify-between gap-2 border-t border-line pt-3">
                  <span className="text-[12px] tabular-nums text-ink-3">
                    {s.is_prebuilt ? "Provided by the platform" : deployments > 0 ? `Deployed ${deployments} ${deployments === 1 ? "time" : "times"}` : `Created ${fmtDate(s.created_date)}`}
                  </span>
                  <div className="flex items-center gap-1">
                    <Button variant="ghost" size="sm" className="h-7 px-2 text-ink-3" onClick={() => setViewSnapshot(s)}>
                      <Eye aria-hidden="true" /> View
                    </Button>
                    {!s.is_prebuilt && (
                      <Button variant="ghost" size="sm" className="h-7 px-2 text-ink-3" disabled={!canUse || sharing} onClick={() => (s.share_enabled ? setShareFor({ snapshot: s, url: null }) : handleCreateShare(s))}>
                        <Link2 aria-hidden="true" /> Share
                      </Button>
                    )}
                    <Button variant="outline" size="sm" className="h-7 px-2.5" disabled={!canUse} onClick={() => setDeployTarget(s)}>
                      Deploy <ArrowRight aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <DeploySnapshotDialog
        open={Boolean(deployTarget)}
        onOpenChange={(v) => !v && setDeployTarget(null)}
        agencyId={agencyId}
        snapshot={deployTarget}
        subAccounts={subs.items}
        onDeployed={loadData}
      />

      {/* Create */}
      <FormDialog
        open={createOpen}
        onOpenChange={(v) => !creating && setCreateOpen(v)}
        title="Create Snapshot"
        description="Copies the selected setup of a sub-account. Contacts, conversations and other customer data are never included."
        onSubmit={handleCreate}
        submitting={creating}
        submitText={creating ? "Creating…" : "Create Snapshot"}
        size="lg"
      >
        <div className="space-y-4">
          <Field label="Snapshot name" required>
            <Input value={createForm.name} onChange={(e) => setCreateForm((p) => ({ ...p, name: e.target.value }))} placeholder="e.g. MedSpa Starter" maxLength={120} autoComplete="off" />
          </Field>
          <Field label="Description">
            <Input value={createForm.description} onChange={(e) => setCreateForm((p) => ({ ...p, description: e.target.value }))} placeholder="What this snapshot sets up" maxLength={500} autoComplete="off" />
          </Field>
          <Field label="Copy from">
            <NativeSelect value={createForm.sourceSubAccountId} onChange={(e) => setCreateForm((p) => ({ ...p, sourceSubAccountId: e.target.value }))}>
              {subs.items.map((sa) => <option key={sa.id} value={sa.id}>{sa.name || sa.id}</option>)}
            </NativeSelect>
          </Field>
          <fieldset className="space-y-2">
            <legend className="text-[12.5px] font-medium text-ink-2">Include</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {SNAPSHOT_COMPONENT_GROUPS.map((g) => {
                const id = `snap-inc-${g.key}`;
                const checked = createForm.includeComponents.includes(g.key);
                return (
                  <label key={g.key} htmlFor={id} className={`flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 transition-colors ${checked ? "border-line-2 bg-surface-3" : "border-line hover:bg-surface-2"}`}>
                    <input id={id} type="checkbox" checked={checked} onChange={() => toggleGroup(g.key)} className="mt-0.5 h-3.5 w-3.5 accent-[#2563eb]" />
                    <span className="min-w-0">
                      <span className="block text-[13px] text-ink">{g.label}</span>
                      <span className="block text-[11.5px] leading-4 text-ink-3">{g.hint}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        </div>
      </FormDialog>

      {/* View */}
      <FormDialog
        open={Boolean(viewSnapshot)}
        onOpenChange={(v) => !v && setViewSnapshot(null)}
        title={viewSnapshot?.name || "Snapshot"}
        description={viewSnapshot?.description}
        cancelText="Close"
        footerStart={canUse && viewSnapshot ? (
          <Button type="button" size="sm" onClick={() => { const s = viewSnapshot; setViewSnapshot(null); setDeployTarget(s); }}>Deploy This Snapshot</Button>
        ) : null}
      >
        {viewSnapshot && (
          <div className="space-y-4 text-[13px]">
            {viewSnapshot.source_sub_account_name && <p className="text-[12.5px] text-ink-3">Captured from {viewSnapshot.source_sub_account_name} on {fmtDate(viewSnapshot.created_date)}.</p>}
            {Object.keys(viewSnapshot.summary || {}).length === 0 && <p className="text-ink-3">This snapshot is empty.</p>}
            {Object.entries(viewSnapshot.summary || {}).map(([key, names]) => (
              <div key={key} className="space-y-1.5">
                <h4 className="text-[12.5px] font-medium text-ink-2">{SUMMARY_LABELS[key] || key} <span className="tabular-nums text-ink-3">({viewSnapshot.stats?.[`${key}_count`] ?? names.length})</span></h4>
                <div className="flex flex-wrap gap-1">
                  {names.map((n, i) => <span key={`${n}-${i}`} className="rounded-md border border-line bg-surface-3 px-1.5 py-0.5 text-[12px] text-ink-2">{n}</span>)}
                </div>
              </div>
            ))}
          </div>
        )}
      </FormDialog>

      {/* Share */}
      <FormDialog
        open={Boolean(shareFor)}
        onOpenChange={(v) => !v && setShareFor(null)}
        title="Share Snapshot"
        description={shareFor ? `Another agency can import a copy of "${shareFor.snapshot.name}" with this link.` : ""}
        cancelText="Close"
        footerStart={shareFor ? (
          <>
            <Button type="button" size="sm" variant="outline" disabled={sharing} onClick={() => handleCreateShare(shareFor.snapshot)}>
              <Link2 aria-hidden="true" /> {shareFor.url ? "Create New Link" : "Create Link"}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="text-red-300 hover:text-red-200" onClick={() => handleRevokeShare(shareFor.snapshot)}>
              <Link2Off aria-hidden="true" /> Turn Off
            </Button>
          </>
        ) : null}
      >
        {shareFor?.url ? (
          <div className="space-y-2">
            <Field label="Share link" hint="Copy it now: for security only a fingerprint is stored, so this exact link is shown once.">
              <div className="flex gap-2">
                <Input readOnly value={shareFor.url} className="font-mono text-[12px]" onFocus={(e) => e.target.select()} />
                <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => copy(shareFor.url)}><Copy aria-hidden="true" /> Copy</Button>
              </div>
            </Field>
            <p className="text-[12px] text-ink-3">The importing agency gets its own copy; later changes here are not sent to them.</p>
          </div>
        ) : (
          <p className="text-[13px] text-ink-2">
            Sharing is on. The link was shown when it was created and cannot be displayed again. Create a new link to get one to copy (the old link then stops working), or turn sharing off.
          </p>
        )}
      </FormDialog>

      {/* Import */}
      <FormDialog
        open={importOpen}
        onOpenChange={closeImport}
        title="Import Snapshot"
        description="Paste a share link you received from another agency."
        onSubmit={handleImport}
        submitting={importBusy}
        submitText={importPreview ? (importBusy ? "Importing…" : "Import Snapshot") : (importBusy ? "Checking…" : "Check Link")}
      >
        <div className="space-y-4">
          <Field label="Share link or token" error={importError}>
            <Input
              value={importInput}
              onChange={(e) => { setImportInput(e.target.value); setImportPreview(null); setImportError(""); }}
              placeholder={`${window.location.origin}/snapshots?import=…`}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          {importPreview && (
            <div className="rounded-lg border border-line bg-surface-2 p-3">
              <p className="text-[13px] font-medium text-ink">{importPreview.name}</p>
              {importPreview.from_agency_name && <p className="mt-0.5 text-[12px] text-ink-3">Shared by {importPreview.from_agency_name}</p>}
              {importPreview.description && <p className="mt-1 text-[12.5px] text-ink-3">{importPreview.description}</p>}
              <SnapshotContents stats={importPreview.stats} className="mt-3 border-t border-line pt-3" />
            </div>
          )}
        </div>
      </FormDialog>
    </Page>
  );
}
