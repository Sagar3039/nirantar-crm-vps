/** The Templates tab: reusable documents. Use (start a document), edit, duplicate, delete; new blank template. */
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { LayoutTemplate, Plus, Pencil, Eye, Copy, Trash2, AlertTriangle, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import { Toolbar, SearchInput, EmptyState } from "@/components/app/kit";
import { RowMenu } from "@/components/automation/list/ListUi";
import { confirmAction } from "@/components/app/confirm";
import { filterTemplates, templateStats, blankTemplateData, duplicateTemplateData } from "./manageModel";
import { createTemplate, softDeleteTemplate, seedStarterTemplates, errorMessage } from "./documentsData";
import { TemplateThumb, KIND_LABEL, fmtRelative, PreviewDialog } from "./ui";
import { useTranslation } from "@/i18n/react";

export default function TemplatesTab({
  accountId, templates, loading, error, onRetry, canEdit, canCreate, uid, info, onUse, onEdit, onCreated,
}) {
  const { t } = useTranslation("documents");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const live = useMemo(() => filterTemplates(templates, ""), [templates]);
  const rows = useMemo(() => filterTemplates(templates, q), [templates, q]);

  const newTemplate = async () => {
    setBusy(true);
    try {
      const id = await createTemplate(blankTemplateData({ accountId, agencyId: info?.agencyId, uid }));
      onCreated?.(id);
    } catch (err) {
      toast.error(errorMessage(err, t("manage.templates.createFailed")));
    } finally {
      setBusy(false);
    }
  };

  const duplicate = async (tpl) => {
    try {
      await createTemplate(duplicateTemplateData(tpl, { uid }));
      toast.success(t("manage.templates.duplicated"));
    } catch (err) {
      toast.error(errorMessage(err, t("manage.templates.duplicateFailed")));
    }
  };

  const remove = async (tpl) => {
    const ok = await confirmAction({
      title: t("manage.templates.deleteTitle", { name: tpl.name || t("manage.templates.untitled") }),
      description: t("manage.templates.deleteBody"),
      confirmText: t("manage.templates.deleteConfirm"),
    });
    if (!ok) return;
    try {
      await softDeleteTemplate(tpl.id, tpl.sub_account_id);
      toast.success(t("manage.templates.deleted"));
    } catch (err) {
      toast.error(errorMessage(err, t("manage.templates.deleteFailed")));
    }
  };

  const addStarters = async () => {
    setBusy(true);
    try {
      await seedStarterTemplates({ accountId, agencyId: info?.agencyId, uid, currency: info?.currency });
      toast.success(t("manage.templates.startersAdded"));
    } catch (err) {
      toast.error(errorMessage(err, t("manage.templates.startersFailed")));
    } finally {
      setBusy(false);
    }
  };

  let body;
  if (loading) {
    body = (
      <div className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-busy="true" aria-label={t("manage.templates.loading")}>
        {[0, 1, 2, 3].map((i) => <div key={i} className="h-64 animate-pulse rounded-xl bg-surface-2" />)}
      </div>
    );
  } else if (error) {
    body = (
      <EmptyState
        icon={AlertTriangle}
        title={error === "denied" ? t("manage.templates.denied") : t("manage.templates.loadFailed")}
        body={error === "denied" ? t("manage.deniedBody") : t("manage.checkConnection")}
        action={error === "denied" ? null : <Button variant="outline" onClick={onRetry}>{t("common:actions.try_again")}</Button>}
      />
    );
  } else if (!live.length) {
    body = (
      <EmptyState
        icon={LayoutTemplate}
        title={t("manage.templates.emptyTitle")}
        body={t("manage.templates.emptyBody")}
        action={canEdit ? (
          <>
            <Button onClick={newTemplate} disabled={busy}><Plus aria-hidden="true" /> {t("manage.templates.new")}</Button>
            <Button variant="outline" onClick={addStarters} disabled={busy}><Sparkles aria-hidden="true" /> {t("manage.templates.addStarters")}</Button>
          </>
        ) : (
          <LockedButton variant="default" icon={Plus} label={t("manage.perm.createTemplates")} requestKey="payments" accountId={accountId} reason={t("manage.perm.viewers")}>{t("manage.templates.new")}</LockedButton>
        )}
      />
    );
  } else if (!rows.length) {
    body = <EmptyState compact icon={LayoutTemplate} title={t("manage.templates.noMatch")} body={t("manage.tryAnotherSearch")} action={<Button variant="outline" onClick={() => setQ("")}>{t("manage.clearSearch")}</Button>} />;
  } else {
    body = (
      <ul className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {rows.map((tpl) => {
          const st = templateStats(tpl);
          return (
            <li key={tpl.id} className="flex flex-col overflow-hidden rounded-xl border border-line bg-surface-1 transition-colors hover:border-line-2">
              <button type="button" onClick={() => setPreview(tpl)} aria-label={t("manage.templates.previewOf", { name: tpl.name || t("manage.templates.template") })} className="h-40 bg-surface-2 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50">
                <TemplateThumb blocks={tpl.blocks} />
              </button>
              <div className="flex flex-1 flex-col gap-2 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[13.5px] font-medium text-ink">{tpl.name || t("manage.templates.untitled")}</p>
                    <p className="truncate text-[12px] text-ink-3">
                      {KIND_LABEL[tpl.kind] || KIND_LABEL.other} · {t("manage.templates.fields", { count: st.fields })}{st.roles.length ? ` · ${t("manage.templates.signers", { count: st.roles.length, roles: st.roles.join(", ") })}` : ""}
                    </p>
                  </div>
                  <RowMenu
                    label={t("manage.templates.actionsFor", { name: tpl.name || t("manage.templates.template") })}
                    items={[
                      { label: canEdit ? t("common:actions.edit") : t("manage.open"), icon: canEdit ? Pencil : Eye, onSelect: () => onEdit(tpl) },
                      { label: t("manage.preview"), icon: Eye, onSelect: () => setPreview(tpl) },
                      { label: t("manage.duplicate"), icon: Copy, hidden: !canEdit, onSelect: () => duplicate(tpl) },
                      { separator: true },
                      { label: t("common:actions.delete"), icon: Trash2, danger: true, locked: !canEdit && t("manage.perm.deleteTemplates"), onSelect: () => remove(tpl) },
                    ]}
                  />
                </div>
                <p className="text-[11.5px] text-ink-4">{t("manage.templates.updated", { when: fmtRelative(tpl.updated_at || tpl.created_at) || t("manage.templates.recently") })}</p>
                <div className="mt-auto flex gap-2 pt-1">
                  {canCreate && <Button size="sm" className="flex-1" onClick={() => onUse(tpl)}>{t("manage.templates.use")}</Button>}
                  <Button size="sm" variant="outline" className={canCreate ? "" : "flex-1"} onClick={() => onEdit(tpl)}>{canEdit ? t("common:actions.edit") : t("manage.open")}</Button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <section className="panel overflow-hidden" aria-label={t("manage.templates.title")}>
      <Toolbar className="border-b border-line px-4 py-3">
        <SearchInput value={q} onChange={setQ} placeholder={t("manage.templates.search")} className="min-w-[200px] flex-1 sm:max-w-sm" />
        <p className="text-[12.5px] tabular-nums text-ink-3" aria-live="polite">{loading ? "" : t("manage.templates.count", { count: rows.length })}</p>
        {canEdit && live.length > 0 && (
          <Button size="sm" variant="outline" className="ml-auto h-8" onClick={newTemplate} disabled={busy}><Plus aria-hidden="true" /> {t("manage.templates.new")}</Button>
        )}
        {!canEdit && live.length > 0 && (
          <LockedButton size="sm" className="ml-auto h-8" icon={Plus} label={t("manage.perm.createTemplates")} requestKey="payments" accountId={accountId} reason={t("manage.perm.viewers")}>{t("manage.templates.new")}</LockedButton>
        )}
      </Toolbar>
      {body}
      <PreviewDialog
        open={Boolean(preview)}
        onOpenChange={(v) => { if (!v) setPreview(null); }}
        title={preview?.name || t("manage.templates.previewTitle")}
        description={t("manage.templates.previewBody", { tag: "{{contact.name}}" })}
        doc={preview ? { ...preview, status: "draft", recipients: [] } : null}
      />
    </section>
  );
}
