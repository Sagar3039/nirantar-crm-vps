import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertCircle, ArrowRight, Copy, Download, Eye, Layers, Link2, Link2Off, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Page, PageHeader, PageTabs, Toolbar, EmptyState, SearchInput, Field, NativeSelect, FormDialog, StatusPill } from "@/components/app/kit";
import { SkeletonCards, SkeletonInline } from "@/components/ui/skeleton";
import { confirmAction } from "@/components/app/confirm";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements } from "@/lib/EntitlementsContext";
import {
  listSnapshots, createSnapshot, deleteSnapshot, createSnapshotShareLink, revokeSnapshotShareLink,
  previewSharedSnapshot, importSharedSnapshot, snapshotShareUrl, parseShareToken, SNAPSHOT_COMPONENT_GROUPS,
} from "@/lib/snapshotsApi";
import DeploySnapshotDialog, { SnapshotContents, useAgencySubAccounts } from "@/components/snapshots/DeploySnapshotDialog";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";

const ALL_GROUPS = SNAPSHOT_COMPONENT_GROUPS.map((g) => g.key);
const emptyCreateForm = (sourceSubAccountId = "") => ({ name: "", description: "", sourceSubAccountId, includeComponents: ALL_GROUPS });

// Summary keys are server values; only their labels are translated.
const summaryLabels = (t) => ({
  workflows: t("snapshots.summary.workflows"), email_templates: t("snapshots.summary.email_templates"), sms_templates: t("snapshots.summary.sms_templates"), snippets: t("snapshots.summary.snippets"),
  pipelines: t("snapshots.summary.pipelines"), calendars: t("snapshots.summary.calendars"), calendar_groups: t("snapshots.summary.calendar_groups"), custom_fields: t("snapshots.summary.custom_fields"),
  custom_values: t("snapshots.summary.custom_values"), tags: t("snapshots.summary.tags"), trigger_links: t("snapshots.summary.trigger_links"), forms: t("snapshots.summary.forms"), smart_lists: t("snapshots.summary.smart_lists"),
  sites: t("snapshots.summary.sites"), folders: t("snapshots.summary.folders"),
});

const fmtDate = (iso) => (iso ? formatDate(iso, { month: "short", day: "numeric", year: "numeric" }) : "");

export default function AccountSnapshots() {
  const { t } = useTranslation("pages");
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
      setLoadError(err.message || t("snapshots.errors.load"));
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
      toast.error(t("snapshots.create.need_sub_account"));
      return;
    }
    setCreateForm(emptyCreateForm(subs.items[0].id));
    setCreateOpen(true);
  };

  const handleCreate = async () => {
    if (!createForm.name.trim()) return toast.error(t("snapshots.create.need_name"));
    if (!createForm.sourceSubAccountId) return toast.error(t("snapshots.create.need_source"));
    if (createForm.includeComponents.length === 0) return toast.error(t("snapshots.create.need_include"));
    setCreating(true);
    try {
      const created = await createSnapshot(agencyId, { ...createForm, name: createForm.name.trim() });
      toast.success(t("snapshots.create.created", { name: created.name }));
      setCreateOpen(false);
      await loadData();
    } catch (err) {
      toast.error(err.message || t("snapshots.errors.create"));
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
      title: t("snapshots.delete.title", { name: s.name }),
      description: t("snapshots.delete.desc"),
      confirmText: t("snapshots.delete.confirm"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deleteSnapshot(agencyId, s.id);
      toast.success(t("snapshots.delete.done", { name: s.name }));
      await loadData();
    } catch (err) {
      toast.error(err.message || t("snapshots.errors.delete"));
    }
  };

  const handleCreateShare = async (s) => {
    if (s.share_enabled) {
      const ok = await confirmAction({
        title: t("snapshots.share.new_title"),
        description: t("snapshots.share.new_desc"),
        confirmText: t("snapshots.share.create_new"),
      });
      if (!ok) return;
    }
    setSharing(true);
    try {
      const res = await createSnapshotShareLink(agencyId, s.id);
      setShareFor({ snapshot: s, url: snapshotShareUrl(res.token) });
      await loadData();
    } catch (err) {
      toast.error(err.message || t("snapshots.errors.share_create"));
    } finally {
      setSharing(false);
    }
  };

  const handleRevokeShare = async (s) => {
    const ok = await confirmAction({
      title: t("snapshots.share.off_title", { name: s.name }),
      description: t("snapshots.share.off_desc"),
      confirmText: t("snapshots.share.off_confirm"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await revokeSnapshotShareLink(agencyId, s.id);
      toast.success(t("snapshots.share.off_done"));
      setShareFor(null);
      await loadData();
    } catch (err) {
      toast.error(err.message || t("snapshots.errors.share_off"));
    }
  };

  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("snapshots.share.copied"));
    } catch {
      toast.error(t("snapshots.share.copy_failed"));
    }
  };

  async function runPreview(raw) {
    const token = parseShareToken(raw);
    setImportPreview(null);
    setImportError("");
    if (!token) {
      setImportError(t("snapshots.import.need_token"));
      return;
    }
    setImportBusy(true);
    try {
      setImportPreview({ token, ...(await previewSharedSnapshot(agencyId, token)) });
    } catch (err) {
      setImportError(err.message || t("snapshots.import.invalid"));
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
      toast.success(t("snapshots.import.done", { name: created.name }));
      setImportBusy(false);
      closeImport(false);
      setFilterTab("custom");
      await loadData();
    } catch (err) {
      setImportError(err.message || t("snapshots.errors.import"));
      setImportBusy(false);
    }
  };

  const prebuiltCount = snapshots.filter((s) => s.is_prebuilt).length;

  return (
    <Page>
      <PageHeader
        title={t("snapshots.title")}
        description={t("snapshots.description")}
        actions={
          <>
            <Button size="sm" variant="outline" onClick={() => setImportOpen(true)} disabled={!canUse}>
              <Download aria-hidden="true" /> {t("snapshots.import.action")}
            </Button>
            <Button size="sm" onClick={openCreate} disabled={!canUse || subs.loading}>
              <Plus aria-hidden="true" /> {t("snapshots.create.action")}
            </Button>
          </>
        }
      >
        <PageTabs
          value={filterTab}
          onChange={setFilterTab}
          items={[
            { key: "all", label: t("snapshots.tabs.all"), count: snapshots.length },
            { key: "prebuilt", label: t("snapshots.tabs.prebuilt"), count: prebuiltCount },
            { key: "custom", label: t("snapshots.tabs.custom"), count: snapshots.length - prebuiltCount },
          ]}
        />
      </PageHeader>

      {!canUse && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
          <div className="text-[13px]">
            <p className="font-medium text-amber-200">{t("snapshots.locked.title")}</p>
            <p className="mt-0.5 text-amber-300/80">{t("snapshots.locked.body")}</p>
          </div>
        </div>
      )}

      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder={t("snapshots.search_ph")} className="w-full sm:w-72" />
        <p className="ml-auto text-[12.5px] tabular-nums text-ink-3">
          {loading ? <SkeletonInline className="w-20" /> : t("snapshots.count", { count: filtered.length })}
        </p>
      </Toolbar>

      {loading ? (
        <SkeletonCards count={6} lines={4} grid="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" className="[&>.panel]:min-h-[220px]" label={t("snapshots.loading")} />
      ) : loadError ? (
        <div className="panel">
          <EmptyState icon={AlertCircle} title={t("snapshots.errors.load_title")} body={loadError} action={<Button size="sm" variant="outline" onClick={loadData}>{t("snapshots.try_again")}</Button>} />
        </div>
      ) : filtered.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={Layers}
            title={search ? t("snapshots.empty.no_match") : t("snapshots.empty.title")}
            body={search ? t("snapshots.empty.no_match_body", { search }) : t("snapshots.empty.body")}
            action={search ? <Button size="sm" variant="outline" onClick={() => setSearch("")}>{t("snapshots.empty.clear_search")}</Button> : undefined}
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
                    <span className="text-[12px] font-medium text-ink-3">{s.is_prebuilt ? t("snapshots.card.prebuilt") : s.imported_from ? t("snapshots.card.imported") : t("snapshots.card.yours")}</span>
                    {s.share_enabled && <StatusPill tone="blue" dot={false}>{t("snapshots.card.shared")}</StatusPill>}
                  </div>
                  {!s.is_prebuilt && (
                    <Button aria-label={t("snapshots.card.delete_aria", { name: s.name })} variant="ghost" size="icon" className="-mr-1.5 -mt-1.5 h-7 w-7 text-ink-4 hover:bg-red-500/10 hover:text-red-300" onClick={() => handleDelete(s)}>
                      <Trash2 aria-hidden="true" />
                    </Button>
                  )}
                </div>
                <h3 className="mt-2 line-clamp-1 text-[14px] font-semibold text-ink">{s.name}</h3>
                <p className="mt-1 line-clamp-2 min-h-[38px] text-[12.5px] leading-[19px] text-ink-3">{s.description || t("snapshots.card.no_description")}</p>
                <SnapshotContents stats={s.stats} className="mt-4 flex-1 content-start border-t border-line pt-3" />
                <div className="mt-4 flex items-center justify-between gap-2 border-t border-line pt-3">
                  <span className="text-[12px] tabular-nums text-ink-3">
                    {s.is_prebuilt ? t("snapshots.card.provided") : deployments > 0 ? t("snapshots.card.deployed", { count: deployments }) : t("snapshots.card.created", { date: fmtDate(s.created_date) })}
                  </span>
                  <div className="flex items-center gap-1">
                    <Button variant="ghost" size="sm" className="h-7 px-2 text-ink-3" onClick={() => setViewSnapshot(s)}>
                      <Eye aria-hidden="true" /> {t("common:actions.view")}
                    </Button>
                    {!s.is_prebuilt && (
                      <Button variant="ghost" size="sm" className="h-7 px-2 text-ink-3" disabled={!canUse || sharing} onClick={() => (s.share_enabled ? setShareFor({ snapshot: s, url: null }) : handleCreateShare(s))}>
                        <Link2 aria-hidden="true" /> {t("snapshots.card.share")}
                      </Button>
                    )}
                    <Button variant="outline" size="sm" className="h-7 px-2.5" disabled={!canUse} onClick={() => setDeployTarget(s)}>
                      {t("snapshots.card.deploy")} <ArrowRight aria-hidden="true" />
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
        title={t("snapshots.create.action")}
        description={t("snapshots.create.desc")}
        onSubmit={handleCreate}
        submitting={creating}
        submitText={creating ? t("snapshots.create.creating") : t("snapshots.create.action")}
        size="lg"
      >
        <div className="space-y-4">
          <Field label={t("snapshots.create.name")} required>
            <Input value={createForm.name} onChange={(e) => setCreateForm((p) => ({ ...p, name: e.target.value }))} placeholder={t("snapshots.create.name_ph")} maxLength={120} autoComplete="off" />
          </Field>
          <Field label={t("snapshots.create.description")}>
            <Input value={createForm.description} onChange={(e) => setCreateForm((p) => ({ ...p, description: e.target.value }))} placeholder={t("snapshots.create.description_ph")} maxLength={500} autoComplete="off" />
          </Field>
          <Field label={t("snapshots.create.source")}>
            <NativeSelect value={createForm.sourceSubAccountId} onChange={(e) => setCreateForm((p) => ({ ...p, sourceSubAccountId: e.target.value }))}>
              {subs.items.map((sa) => <option key={sa.id} value={sa.id}>{sa.name || sa.id}</option>)}
            </NativeSelect>
          </Field>
          <fieldset className="space-y-2">
            <legend className="text-[12.5px] font-medium text-ink-2">{t("snapshots.create.include")}</legend>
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
        title={viewSnapshot?.name || t("snapshots.view.fallback_title")}
        description={viewSnapshot?.description}
        cancelText={t("common:actions.close")}
        footerStart={canUse && viewSnapshot ? (
          <Button type="button" size="sm" onClick={() => { const s = viewSnapshot; setViewSnapshot(null); setDeployTarget(s); }}>{t("snapshots.view.deploy")}</Button>
        ) : null}
      >
        {viewSnapshot && (
          <div className="space-y-4 text-[13px]">
            {viewSnapshot.source_sub_account_name && <p className="text-[12.5px] text-ink-3">{t("snapshots.view.captured", { source: viewSnapshot.source_sub_account_name, date: fmtDate(viewSnapshot.created_date) })}</p>}
            {Object.keys(viewSnapshot.summary || {}).length === 0 && <p className="text-ink-3">{t("snapshots.view.empty")}</p>}
            {Object.entries(viewSnapshot.summary || {}).map(([key, names]) => (
              <div key={key} className="space-y-1.5">
                <h4 className="text-[12.5px] font-medium text-ink-2">{summaryLabels(t)[key] || key} <span className="tabular-nums text-ink-3">({viewSnapshot.stats?.[`${key}_count`] ?? names.length})</span></h4>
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
        title={t("snapshots.share.title")}
        description={shareFor ? t("snapshots.share.desc", { name: shareFor.snapshot.name }) : ""}
        cancelText={t("common:actions.close")}
        footerStart={shareFor ? (
          <>
            <Button type="button" size="sm" variant="outline" disabled={sharing} onClick={() => handleCreateShare(shareFor.snapshot)}>
              <Link2 aria-hidden="true" /> {shareFor.url ? t("snapshots.share.create_new") : t("snapshots.share.create")}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="text-red-300 hover:text-red-200" onClick={() => handleRevokeShare(shareFor.snapshot)}>
              <Link2Off aria-hidden="true" /> {t("snapshots.share.turn_off")}
            </Button>
          </>
        ) : null}
      >
        {shareFor?.url ? (
          <div className="space-y-2">
            <Field label={t("snapshots.share.link")} hint={t("snapshots.share.link_hint")}>
              <div className="flex gap-2">
                <Input readOnly value={shareFor.url} className="font-mono text-[12px]" onFocus={(e) => e.target.select()} />
                <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => copy(shareFor.url)}><Copy aria-hidden="true" /> {t("common:actions.copy")}</Button>
              </div>
            </Field>
            <p className="text-[12px] text-ink-3">{t("snapshots.share.own_copy")}</p>
          </div>
        ) : (
          <p className="text-[13px] text-ink-2">
            {t("snapshots.share.on_hidden")}
          </p>
        )}
      </FormDialog>

      {/* Import */}
      <FormDialog
        open={importOpen}
        onOpenChange={closeImport}
        title={t("snapshots.import.action")}
        description={t("snapshots.import.desc")}
        onSubmit={handleImport}
        submitting={importBusy}
        submitText={importPreview ? (importBusy ? t("snapshots.import.importing") : t("snapshots.import.action")) : (importBusy ? t("snapshots.import.checking") : t("snapshots.import.check"))}
      >
        <div className="space-y-4">
          <Field label={t("snapshots.import.field")} error={importError}>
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
              {importPreview.from_agency_name && <p className="mt-0.5 text-[12px] text-ink-3">{t("snapshots.import.shared_by", { name: importPreview.from_agency_name })}</p>}
              {importPreview.description && <p className="mt-1 text-[12.5px] text-ink-3">{importPreview.description}</p>}
              <SnapshotContents stats={importPreview.stats} className="mt-3 border-t border-line pt-3" />
            </div>
          )}
        </div>
      </FormDialog>
    </Page>
  );
}
