import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus, Search, Trash2, Copy, ExternalLink, Pencil, MousePointerClick, Link2, Folder } from "lucide-react";
import MergeFieldPicker from "@/components/bulk/MergeFieldPicker";
import { vpsList } from "@/lib/vpsRecords";
import { checkTriggerTargetUrl } from "@/lib/triggerLinkUrl";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { normalizeTargetUrl, triggerLinkUrl } from "@/lib/functionsBaseUrl";
import { Button } from "@/components/ui/button";
import { SkeletonChart, SkeletonInline, SkeletonList, SkeletonTable, SkeletonTableRows } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import {
  Page, PageHeader, PageTabs, Section, Toolbar, SearchInput, EmptyState, Pagination, StatGrid, StatCard, Field, FormDialog, NativeSelect,
} from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { localDayKey } from "@/lib/localeDefaults";
import { pgRequest } from "@/lib/contactsApi";
import { useTranslation, Trans } from "@/i18n/react";
import { formatDate, formatDateTime, formatNumber } from "@/i18n/format";

const PAGE_SIZE = 20;
// The links live on the VPS (server/src/conversations/triggerLinks.js).
const pgPath = (accountId, rest = "") => `/v1/accounts/${encodeURIComponent(accountId)}/trigger-links${rest}`;
const folderPath = (accountId, rest = "") => `/v1/accounts/${encodeURIComponent(accountId)}/trigger-link-folders${rest}`;
// absolute (the build's API base may be "/api" on the app's own host)
const linkUrlFor = (accountId, key) => triggerLinkUrl(key, null, accountId);

/** `copied` / `failed`: the (translated) messages shown after copying. */
const copy = async (text, copied, failed) => {
  try { await navigator.clipboard.writeText(text); toast.success(copied); } catch { toast.error(failed); }
};

const th = "h-9 px-4 text-left text-[12px] font-medium text-ink-3";
const td = "h-11 px-4";

export default function TriggerLinksView({ accountId }) {
  const { t } = useTranslation("conversations");
  const [links, setLinks] = useState([]);
  const [clicks, setClicks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [tab, setTab] = useState("link");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [modal, setModal] = useState(null); // { mode: "add" } | { mode: "edit", link }
  const [form, setForm] = useState({ name: "", target_url: "", folder_id: "" });
  const [saving, setSaving] = useState(false);
  // Folders ("New Folder", "Add to Folder"); folderFilter: "all" | "none" | a folder id
  const [folders, setFolders] = useState([]);
  const [folderFilter, setFolderFilter] = useState("all");
  const [folderModal, setFolderModal] = useState(null); // { folder? } add / rename
  const [folderName, setFolderName] = useState("");
  const [customValues, setCustomValues] = useState([]);
  const urlRef = useRef(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [l, c, f] = await Promise.all([
        pgRequest("GET", pgPath(accountId)).then((r) => r.links || []),
        pgRequest("GET", pgPath(accountId, "/clicks")).then((r) => r.clicks || []),
        pgRequest("GET", folderPath(accountId)).then((r) => r.folders || []).catch(() => []),
      ]);
      setFolders(f);
      setLinks(l.sort((a, b) => String(b.created_date).localeCompare(String(a.created_date))));
      setClicks(c.sort((a, b) => String(b.clicked_at).localeCompare(String(a.clicked_at))));
      setLoadError(false);
    } catch (err) {
      console.error("Failed to load trigger links:", err);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [accountId]);
  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return links.filter((l) => {
      if (folderFilter === "none" && l.folder_id) return false;
      if (folderFilter !== "all" && folderFilter !== "none" && l.folder_id !== folderFilter) return false;
      return !q || `${l.name} ${l.target_url} ${l.key}`.toLowerCase().includes(q);
    });
  }, [links, search, folderFilter]);
  const folderNameOf = useMemo(() => Object.fromEntries(folders.map((f) => [f.id, f.name])), [folders]);

  // The custom values the URL can use (the "Custom values" button), read once the dialog opens.
  useEffect(() => {
    if (!modal || customValues.length) return;
    vpsList(accountId, "CustomValue").then(setCustomValues).catch(() => {});
  }, [modal, accountId, customValues.length]);
  const insertTag = (tag) => {
    const el = urlRef.current;
    setForm((p) => {
      const at = el && typeof el.selectionStart === "number" ? el.selectionStart : p.target_url.length;
      return { ...p, target_url: p.target_url.slice(0, at) + tag + p.target_url.slice(at) };
    });
  };

  const saveFolder = async () => {
    const name = folderName.trim();
    if (!name) return;
    try {
      if (folderModal?.folder) await pgRequest("PATCH", folderPath(accountId, `/${encodeURIComponent(folderModal.folder.id)}`), { body: { name } });
      else await pgRequest("POST", folderPath(accountId), { body: { name } });
      toast.success(folderModal?.folder ? t("tools.trigger.folder_renamed") : t("tools.trigger.folder_created"));
      setFolderModal(null);
      await load();
    } catch (err) {
      toast.error(err?.status === 409 ? t("tools.trigger.folder_exists") : t("tools.trigger.folder_save_failed"));
    }
  };
  const removeFolder = async (f) => {
    const ok = await confirmAction({ title: t("tools.trigger.folder_delete_title", { name: f.name }), description: t("tools.trigger.folder_delete_description"), confirmText: t("tools.trigger.delete_confirm"), tone: "danger" });
    if (!ok) return;
    try {
      await pgRequest("DELETE", folderPath(accountId, `/${encodeURIComponent(f.id)}`));
      if (folderFilter === f.id) setFolderFilter("all");
      await load();
    } catch {
      toast.error(t("tools.trigger.folder_save_failed"));
    }
  };
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const openModal = (mode, link) => {
    setForm(link ? { name: link.name || "", target_url: link.target_url || "", folder_id: link.folder_id || "" } : { name: "", target_url: "", folder_id: folderFilter !== "all" && folderFilter !== "none" ? folderFilter : "" });
    setModal({ mode, link });
  };

  const save = async () => {
    const name = form.name.trim();
    if (!name) return toast.error(t("tools.trigger.name_required"));
    const { url, error } = checkTriggerTargetUrl(form.target_url, normalizeTargetUrl);
    if (error) return toast.error(error === "tag_in_host" ? t("tools.trigger.tag_in_host") : error);
    setSaving(true);
    const body = { name, target_url: url, folder_id: form.folder_id || null };
    try {
      if (modal.mode === "edit") await pgRequest("PATCH", pgPath(accountId, `/${encodeURIComponent(modal.link.id)}`), { body });
      else await pgRequest("POST", pgPath(accountId), { body });
      toast.success(modal.mode === "edit" ? t("tools.trigger.updated") : t("tools.trigger.created"));
      setModal(null);
      await load();
    } catch (err) {
      console.error(err);
      toast.error(err?.code === "permission-denied" ? t("tools.trigger.no_permission_change") : t("tools.trigger.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (link) => {
    const ok = await confirmAction({
      title: t("tools.trigger.delete_title", { name: link.name }),
      description: t("tools.trigger.delete_description"),
      confirmText: t("tools.trigger.delete_confirm"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await pgRequest("DELETE", pgPath(accountId, `/${encodeURIComponent(link.id)}`));
      setLinks((p) => p.filter((l) => l.id !== link.id));
      toast.success(t("tools.trigger.deleted"));
    } catch (err) {
      toast.error(err?.code === "permission-denied" ? t("tools.trigger.no_permission_delete") : t("tools.trigger.delete_failed"));
    }
  };

  return (
    <Page>
      <PageHeader
        as="h2"
        title={t("tools.trigger.title")}
        description={t("tools.trigger.description")}
        actions={
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={() => { setFolderName(""); setFolderModal({}); }}>
              <Folder aria-hidden="true" /> {t("tools.trigger.new_folder")}
            </Button>
            <Button type="button" onClick={() => openModal("add")}>
              <Plus aria-hidden="true" /> {t("tools.trigger.add")}
            </Button>
          </div>
        }
      >
        <PageTabs
          size="sm"
          items={[{ key: "link", label: t("tools.trigger.tab_links") }, { key: "folders", label: t("tools.trigger.tab_folders") }, { key: "analyze", label: t("tools.trigger.tab_analyze") }]}
          value={tab}
          onChange={setTab}
        />
      </PageHeader>

      {loadError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-3 text-[13px] text-red-300">
          <span>{t("tools.trigger.load_failed")}</span>
          <Button type="button" variant="outline" size="sm" onClick={load}>{t("tools.trigger.try_again")}</Button>
        </div>
      )}

      {tab === "link" ? (
        <Section flush>
          <Toolbar className="px-5 py-3 border-b border-line">
            <SearchInput
              value={search}
              onChange={(v) => { setSearch(v); setPage(1); }}
              placeholder={t("tools.trigger.search_placeholder")}
              className="w-72"
            />
            {folders.length > 0 && (
              <NativeSelect size="sm" aria-label={t("tools.trigger.folder_filter")} value={folderFilter} onChange={(e) => { setFolderFilter(e.target.value); setPage(1); }} className="min-w-[160px]">
                <option value="all">{t("tools.trigger.all_folders")}</option>
                <option value="none">{t("tools.trigger.no_folder")}</option>
                {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </NativeSelect>
            )}
          </Toolbar>

          {!loading && paginated.length === 0 ? (
            search ? (
              <EmptyState
                icon={Search}
                title={t("tools.trigger.no_match_title")}
                body={t("tools.trigger.no_match_body")}
                action={<Button type="button" variant="outline" onClick={() => { setSearch(""); setPage(1); }}>{t("tools.trigger.clear_search")}</Button>}
              />
            ) : (
              <EmptyState
                icon={Link2}
                title={t("tools.trigger.empty_title")}
                body={t("tools.trigger.empty_body")}
                action={<Button type="button" onClick={() => openModal("add")}><Plus aria-hidden="true" /> {t("tools.trigger.add")}</Button>}
              />
            )
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-[13px]">
                <thead className="border-b border-line">
                  <tr>
                    <th className={th}>{t("tools.trigger.col_name")}</th>
                    <th className={th}>{t("tools.trigger.col_destination")}</th>
                    <th className={th}>{t("tools.trigger.col_merge_tag")}</th>
                    <th className={cn(th, "text-right")}>{t("tools.trigger.col_clicks")}</th>
                    <th className={cn(th, "text-right")}>{t("tools.trigger.col_unique")}</th>
                    <th className={th}>{t("tools.trigger.col_date_added")}</th>
                    <th className="h-9 px-4"><span className="sr-only">{t("tools.trigger.col_actions")}</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {loading ? <SkeletonTableRows rows={8} cols={7} label={t("tools.trigger.loading")} /> : paginated.map((l) => (
                    <tr key={l.id} className="transition-colors hover:bg-surface-2">
                      <td className={cn(td, "font-medium text-ink")}>
                        {l.name}
                        {l.folder_id && folderNameOf[l.folder_id] && (
                          <span className="ml-2 inline-flex items-center gap-1 rounded border border-line bg-surface-3 px-1.5 text-[11px] font-normal text-ink-3"><Folder aria-hidden="true" className="h-3 w-3" />{folderNameOf[l.folder_id]}</span>
                        )}
                      </td>
                      <td className={cn(td, "max-w-[240px]")}>
                        <a href={l.target_url} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-blue-300 hover:text-blue-400 hover:underline" title={l.target_url}>
                          <span className="truncate">{l.target_url}</span> <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
                        </a>
                      </td>
                      <td className={td}>
                        <span className="flex items-center gap-1">
                          <code className="rounded-md border border-line bg-surface-3 px-1.5 py-0.5 font-mono text-[12px] text-ink-2">{`{{trigger_link.${l.key}}}`}</code>
                          <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-ink-3 hover:text-ink" aria-label={t("tools.trigger.copy_merge_tag")} title={t("tools.trigger.copy_merge_tag")} onClick={() => copy(`{{trigger_link.${l.key}}}`, t("tools.trigger.merge_tag_copied"), t("tools.trigger.copy_failed"))}>
                            <Copy aria-hidden="true" className="!size-3.5" />
                          </Button>
                        </span>
                      </td>
                      <td className={cn(td, "text-right tabular-nums text-ink-2")}>{l.click_count || 0}</td>
                      <td className={cn(td, "text-right tabular-nums text-ink-2")}>{l.unique_click_count || 0}</td>
                      <td className={cn(td, "whitespace-nowrap text-[12.5px] text-ink-3 tabular-nums")}>{(l.created_date && formatDate(l.created_date, { month: "short", day: "numeric", year: "numeric" })) || "—"}</td>
                      <td className={cn(td, "text-right whitespace-nowrap")}>
                        <div className="flex items-center justify-end gap-1">
                          <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-ink" aria-label={t("tools.trigger.copy_tracked_url")} title={t("tools.trigger.copy_tracked_url")} onClick={() => copy(linkUrlFor(accountId, l.key), t("tools.trigger.tracked_url_copied"), t("tools.trigger.copy_failed"))}>
                            <Link2 aria-hidden="true" className="!size-3.5" />
                          </Button>
                          <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-ink" aria-label={t("tools.trigger.edit_named", { name: l.name })} title={t("common:actions.edit")} onClick={() => openModal("edit", l)}>
                            <Pencil aria-hidden="true" className="!size-3.5" />
                          </Button>
                          <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-red-400" aria-label={t("tools.trigger.delete_named", { name: l.name })} title={t("common:actions.delete")} onClick={() => remove(l)}>
                            <Trash2 aria-hidden="true" className="!size-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <p className="border-t border-line px-5 py-2.5 text-[12px] text-ink-3">
            {t("tools.trigger.merge_tag_note")}
          </p>
          <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onPageChange={setPage} />
        </Section>
      ) : tab === "folders" ? (
        <Section flush>
          {loading && folders.length === 0 ? (
            <SkeletonList rows={3} avatar={false} label={t("tools.trigger.loading")} />
          ) : folders.length === 0 ? (
            <EmptyState
              icon={Folder}
              title={t("tools.trigger.folders_empty_title")}
              body={t("tools.trigger.folders_empty_body")}
              action={<Button type="button" onClick={() => { setFolderName(""); setFolderModal({}); }}><Plus aria-hidden="true" /> {t("tools.trigger.new_folder")}</Button>}
            />
          ) : (
            <ul className="divide-y divide-line" data-trigger-folders="">
              {folders.map((f) => (
                <li key={f.id} className="flex h-12 items-center gap-3 px-5 text-[13px]">
                  <Folder aria-hidden="true" className="h-4 w-4 text-ink-4" />
                  <button type="button" className="min-w-0 flex-1 truncate text-left font-medium text-ink hover:underline" onClick={() => { setFolderFilter(f.id); setTab("link"); setPage(1); }}>{f.name}</button>
                  <span className="text-ink-3 tabular-nums">{t("tools.trigger.folder_links", { count: links.filter((l) => l.folder_id === f.id).length })}</span>
                  <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-ink" aria-label={t("tools.trigger.folder_rename", { name: f.name })} onClick={() => { setFolderName(f.name); setFolderModal({ folder: f }); }}>
                    <Pencil aria-hidden="true" className="!size-3.5" />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-red-400" aria-label={t("tools.trigger.folder_delete", { name: f.name })} onClick={() => removeFolder(f)}>
                    <Trash2 aria-hidden="true" className="!size-3.5" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Section>
      ) : (
        <Analyze links={links} clicks={clicks} loading={loading} />
      )}

      <FormDialog
        open={!!folderModal}
        onOpenChange={(o) => { if (!o) setFolderModal(null); }}
        title={folderModal?.folder ? t("tools.trigger.rename_folder") : t("tools.trigger.new_folder")}
        onSubmit={saveFolder}
        submitDisabled={!folderName.trim()}
        size="sm"
      >
        <Field label={t("tools.trigger.folder_name")} required>
          <Input autoFocus value={folderName} maxLength={80} onChange={(e) => setFolderName(e.target.value)} />
        </Field>
      </FormDialog>

      <FormDialog
        open={!!modal}
        onOpenChange={(o) => { if (!o) setModal(null); }}
        title={modal?.mode === "edit" ? t("tools.trigger.edit_title") : t("tools.trigger.add")}
        description={t("tools.trigger.dialog_description")}
        onSubmit={save}
        submitText={saving ? t("common:status.saving") : modal?.mode === "edit" ? t("common:actions.save_changes") : t("tools.trigger.add")}
        submitting={saving}
        size="sm"
      >
        <div className="space-y-4">
          <Field label={t("tools.trigger.col_name")} required>
            <Input
              autoFocus
              autoComplete="off"
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              placeholder={t("tools.trigger.name_placeholder")}
            />
          </Field>
          <Field
            label={t("tools.trigger.destination_url")}
            required
            hint={modal?.mode === "edit" ? <Trans t={t} i18nKey="tools.trigger.key_never_changes" values={{ key: modal.link.key }} components={{ code: <code className="font-mono text-ink-2" /> }} /> : undefined}
          >
            <Input
              ref={urlRef}
              type="text"
              inputMode="url"
              autoComplete="url"
              spellCheck={false}
              value={form.target_url}
              onChange={(e) => setForm((p) => ({ ...p, target_url: e.target.value }))}
              placeholder="https://example.com/offer"
            />
            <div className="mt-1.5 flex items-center gap-2">
              <MergeFieldPicker onInsert={insertTag} accountId={accountId} customValues={customValues} side="bottom" />
              <span className="text-[11.5px] text-ink-4">{t("tools.trigger.custom_values_hint")}</span>
            </div>
          </Field>
          <Field label={t("tools.trigger.add_to_folder")} hint={t("common:status.optional")}>
            <NativeSelect value={form.folder_id} onChange={(e) => setForm((p) => ({ ...p, folder_id: e.target.value }))}>
              <option value="">{t("tools.trigger.no_folder")}</option>
              {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </NativeSelect>
          </Field>
        </div>
      </FormDialog>
    </Page>
  );
}

function Analyze({ links, clicks, loading }) {
  const { t } = useTranslation("conversations");
  const days = useMemo(() => {
    const out = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
      // Local day keys on both sides: the bars were keyed by the UTC day of local midnight (the day before, east of
      // UTC) while clicks used the local day, so in IST every click landed a bar late and today's were dropped.
      out.push({ key: localDayKey(d), label: formatDate(d, { month: "short", day: "numeric" }), n: 0 });
    }
    const byKey = Object.fromEntries(out.map((d) => [d.key, d]));
    for (const c of clicks) {
      const k = localDayKey(c.clicked_at);
      if (byKey[k]) byKey[k].n += 1;
    }
    return out;
  }, [clicks]);
  const max = Math.max(1, ...days.map((d) => d.n));
  const attributed = clicks.filter((c) => c.contact_id);
  const uniquePeople = new Set(attributed.map((c) => c.contact_id)).size;
  const nameOf = Object.fromEntries(links.map((l) => [l.id, l.name]));
  const perLink = links.map((l) => ({ ...l, total: l.click_count || 0, unique: l.unique_click_count || 0 })).sort((a, b) => b.total - a.total);

  if (loading) {
    return (
      <div className="flex flex-col gap-6">
        <StatGrid>
          {["total_clicks", "unique_contacts", "clicks_tied", "tab_links"].map((k) => (
            <StatCard key={k} label={t(`tools.trigger.${k}`)} value={<SkeletonInline className="w-16" label={t("tools.trigger.loading_clicks")} />} />
          ))}
        </StatGrid>
        <Section title={t("tools.trigger.per_day")} description={t("tools.trigger.per_day_hint", { n: formatNumber(1000) })}>
          <SkeletonChart bars={30} className="h-[150px] gap-1" label={t("tools.trigger.loading_clicks")} />
        </Section>
        <div className="grid gap-3 lg:grid-cols-2">
          <Section title={t("tools.trigger.by_link")} flush><SkeletonTable rows={5} cols={2} header={false} className="border-t border-line" label={t("tools.trigger.loading_clicks")} /></Section>
          <Section title={t("tools.trigger.recent_clicks")} flush><SkeletonList rows={4} avatar={false} className="border-t border-line" label={t("tools.trigger.loading_clicks")} /></Section>
        </div>
      </div>
    );
  }
  if (!links.length) {
    return (
      <Section flush>
        <EmptyState
          icon={MousePointerClick}
          title={t("tools.trigger.analyze_empty_title")}
          body={t("tools.trigger.analyze_empty_body")}
        />
      </Section>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <StatGrid>
        {[[t("tools.trigger.total_clicks"), links.reduce((n, l) => n + (l.click_count || 0), 0)], [t("tools.trigger.unique_contacts"), uniquePeople], [t("tools.trigger.clicks_tied"), attributed.length], [t("tools.trigger.tab_links"), links.length]].map(([label, value]) => (
          <StatCard key={label} label={label} value={value} />
        ))}
      </StatGrid>

      <Section title={t("tools.trigger.per_day")} description={t("tools.trigger.per_day_hint", { n: formatNumber(1000) })}>
        <div className="flex h-32 items-end gap-1" role="img" aria-label={t("tools.trigger.chart_label")}>
          {days.map((d) => (
            <div key={d.key} className="relative flex h-full flex-1 items-end" title={t("tools.trigger.bar_title", { day: d.label, count: d.n })}>
              <div className={cn("w-full rounded-t-sm", d.n ? "bg-primary" : "bg-surface-4")} style={{ height: `${Math.max(4, (d.n / max) * 100)}%` }} />
            </div>
          ))}
        </div>
        <div className="mt-1.5 flex justify-between text-[11px] text-ink-4 tabular-nums"><span>{days[0].label}</span><span>{days[days.length - 1].label}</span></div>
      </Section>

      <div className="grid gap-3 lg:grid-cols-2">
        <Section title={t("tools.trigger.by_link")} flush>
          <table className="w-full text-[13px]">
            <thead className="sr-only"><tr><th>{t("tools.trigger.link")}</th><th>{t("tools.trigger.col_clicks")}</th></tr></thead>
            <tbody className="divide-y divide-line border-t border-line">
              {perLink.map((l) => (
                <tr key={l.id}>
                  <td className="h-11 px-5 text-ink">{l.name}</td>
                  <td className="h-11 px-5 text-right tabular-nums text-ink-2">{l.total} <span className="text-[12px] text-ink-3">{t("tools.trigger.unique_count", { n: l.unique })}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
        <Section title={t("tools.trigger.recent_clicks")} flush>
          {clicks.length === 0 ? (
            <EmptyState compact icon={MousePointerClick} title={t("tools.trigger.no_clicks_title")} body={t("tools.trigger.no_clicks_body")} className="border-t border-line" />
          ) : (
            <ul className="max-h-72 divide-y divide-line overflow-y-auto border-t border-line">
              {clicks.slice(0, 30).map((c) => (
                <li key={c.id} className="flex min-h-11 items-center justify-between gap-3 px-5 py-2 text-[13px]">
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-ink">{c.contact_name || t("tools.trigger.unknown_visitor")}</span>
                    <span className="block truncate text-[12px] text-ink-3">{nameOf[c.link_id] || c.link_name}</span>
                  </span>
                  <span className="shrink-0 text-[12px] text-ink-3 tabular-nums">{formatDateTime(c.clicked_at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  );
}
