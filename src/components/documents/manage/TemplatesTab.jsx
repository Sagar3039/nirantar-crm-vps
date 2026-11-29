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

export default function TemplatesTab({
  accountId, templates, loading, error, onRetry, canEdit, canCreate, uid, info, onUse, onEdit, onCreated,
}) {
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
      toast.error(errorMessage(err, "Could not create the template."));
    } finally {
      setBusy(false);
    }
  };

  const duplicate = async (t) => {
    try {
      await createTemplate(duplicateTemplateData(t, { uid }));
      toast.success("Template duplicated");
    } catch (err) {
      toast.error(errorMessage(err, "Could not duplicate the template."));
    }
  };

  const remove = async (t) => {
    const ok = await confirmAction({
      title: `Delete "${t.name || "Untitled template"}"?`,
      description: "Documents already made from it are not affected.",
      confirmText: "Delete Template",
    });
    if (!ok) return;
    try {
      await softDeleteTemplate(t.id, t.sub_account_id);
      toast.success("Template deleted");
    } catch (err) {
      toast.error(errorMessage(err, "Could not delete the template."));
    }
  };

  const addStarters = async () => {
    setBusy(true);
    try {
      await seedStarterTemplates({ accountId, agencyId: info?.agencyId, uid, currency: info?.currency });
      toast.success("Starter templates added");
    } catch (err) {
      toast.error(errorMessage(err, "Could not add the starter templates."));
    } finally {
      setBusy(false);
    }
  };

  let body;
  if (loading) {
    body = (
      <div className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-busy="true" aria-label="Loading templates">
        {[0, 1, 2, 3].map((i) => <div key={i} className="h-64 animate-pulse rounded-xl bg-surface-2" />)}
      </div>
    );
  } else if (error) {
    body = (
      <EmptyState
        icon={AlertTriangle}
        title={error === "denied" ? "You don't have access to templates here" : "Templates couldn't be loaded"}
        body={error === "denied" ? "Ask a sub-account admin to give you access to Payments." : "Check your connection and try again."}
        action={error === "denied" ? null : <Button variant="outline" onClick={onRetry}>Try again</Button>}
      />
    );
  } else if (!live.length) {
    body = (
      <EmptyState
        icon={LayoutTemplate}
        title="No templates yet"
        body="Templates are reusable proposals and contracts. Make one once, then send it to any contact in a few clicks."
        action={canEdit ? (
          <>
            <Button onClick={newTemplate} disabled={busy}><Plus aria-hidden="true" /> New template</Button>
            <Button variant="outline" onClick={addStarters} disabled={busy}><Sparkles aria-hidden="true" /> Add starter templates</Button>
          </>
        ) : (
          <LockedButton variant="default" icon={Plus} label="Create templates" requestKey="payments" accountId={accountId} reason="Viewers can look but not change anything.">New template</LockedButton>
        )}
      />
    );
  } else if (!rows.length) {
    body = <EmptyState compact icon={LayoutTemplate} title="No templates match" body="Try another search." action={<Button variant="outline" onClick={() => setQ("")}>Clear search</Button>} />;
  } else {
    body = (
      <ul className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {rows.map((t) => {
          const st = templateStats(t);
          return (
            <li key={t.id} className="flex flex-col overflow-hidden rounded-xl border border-line bg-surface-1 transition-colors hover:border-line-2">
              <button type="button" onClick={() => setPreview(t)} aria-label={`Preview ${t.name || "template"}`} className="h-40 bg-surface-2 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50">
                <TemplateThumb blocks={t.blocks} />
              </button>
              <div className="flex flex-1 flex-col gap-2 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[13.5px] font-medium text-ink">{t.name || "Untitled template"}</p>
                    <p className="truncate text-[12px] text-ink-3">
                      {KIND_LABEL[t.kind] || "Other"} · {st.fields} field{st.fields === 1 ? "" : "s"}{st.roles.length ? ` · ${st.roles.join(", ")} sign${st.roles.length === 1 ? "s" : ""}` : ""}
                    </p>
                  </div>
                  <RowMenu
                    label={`Actions for ${t.name || "template"}`}
                    items={[
                      { label: canEdit ? "Edit" : "Open", icon: canEdit ? Pencil : Eye, onSelect: () => onEdit(t) },
                      { label: "Preview", icon: Eye, onSelect: () => setPreview(t) },
                      { label: "Duplicate", icon: Copy, hidden: !canEdit, onSelect: () => duplicate(t) },
                      { separator: true },
                      { label: "Delete", icon: Trash2, danger: true, locked: !canEdit && "Delete templates", onSelect: () => remove(t) },
                    ]}
                  />
                </div>
                <p className="text-[11.5px] text-ink-4">Updated {fmtRelative(t.updated_at || t.created_at) || "recently"}</p>
                <div className="mt-auto flex gap-2 pt-1">
                  {canCreate && <Button size="sm" className="flex-1" onClick={() => onUse(t)}>Use template</Button>}
                  <Button size="sm" variant="outline" className={canCreate ? "" : "flex-1"} onClick={() => onEdit(t)}>{canEdit ? "Edit" : "Open"}</Button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <section className="panel overflow-hidden" aria-label="Templates">
      <Toolbar className="border-b border-line px-4 py-3">
        <SearchInput value={q} onChange={setQ} placeholder="Search templates…" className="min-w-[200px] flex-1 sm:max-w-sm" />
        <p className="text-[12.5px] tabular-nums text-ink-3" aria-live="polite">{loading ? "" : `${rows.length} template${rows.length === 1 ? "" : "s"}`}</p>
        {canEdit && live.length > 0 && (
          <Button size="sm" variant="outline" className="ml-auto h-8" onClick={newTemplate} disabled={busy}><Plus aria-hidden="true" /> New template</Button>
        )}
        {!canEdit && live.length > 0 && (
          <LockedButton size="sm" className="ml-auto h-8" icon={Plus} label="Create templates" requestKey="payments" accountId={accountId} reason="Viewers can look but not change anything.">New template</LockedButton>
        )}
      </Toolbar>
      {body}
      <PreviewDialog
        open={Boolean(preview)}
        onOpenChange={(v) => { if (!v) setPreview(null); }}
        title={preview?.name || "Template preview"}
        description="Merge tags like {{contact.name}} are filled in when the document is sent."
        doc={preview ? { ...preview, status: "draft", recipients: [] } : null}
      />
    </section>
  );
}
