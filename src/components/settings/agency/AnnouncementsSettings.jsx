import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Bell, Plus, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { listSubAccountDocs } from "@/lib/tenancyApi";
import { useAuth } from "@/lib/AuthContext";
import { Page, PageHeader, Section, Field, EmptyState, StatusPill, FormDialog, NativeSelect, fieldClass } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { SkeletonList } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { confirmAction } from "@/components/app/confirm";
import { newId } from "@/lib/agencyApi";
import useAgencyField from "./useAgencyField";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";

const EMPTY = { title: "", body: "", tone: "info", active: true, audienceMode: "all", audience_ids: [] };

/**
 * Agency.announcements = [{ id, title, body, tone, active, created_at, created_by, audience: "all" | sub_account_id[] }].
 * Active ones show as a dismissible banner to users inside the chosen sub-accounts.
 */
export default function AnnouncementsSettings({ agencyId }) {
  const { t } = useTranslation("settings");
  const { user } = useAuth();
  const f = useAgencyField(agencyId, "announcements", []);
  const list = Array.isArray(f.saved) ? f.saved : [];
  const [subAccounts, setSubAccounts] = useState([]);
  const [editing, setEditing] = useState(null); // null | { id?, ...form }
  const [errors, setErrors] = useState({});

  useEffect(() => {
    if (!agencyId) return;
    listSubAccountDocs({ agencyId })
      .then((list) => setSubAccounts(list.map((d) => ({ id: d.id, name: d.name || d.id })).sort((a, b) => a.name.localeCompare(b.name))))
      .catch((err) => console.warn("Could not load sub-accounts:", err?.message));
  }, [agencyId]);

  const persist = async (next, msg) => {
    try {
      await f.save(next);
      toast.success(msg);
      return true;
    } catch (err) {
      toast.error(err.message || t("announcements.save_failed"));
      return false;
    }
  };

  const openNew = () => { setErrors({}); setEditing({ ...EMPTY }); };
  const openEdit = (a) => {
    setErrors({});
    setEditing({
      id: a.id, title: a.title || "", body: a.body || "", tone: a.tone || "info", active: a.active !== false,
      audienceMode: Array.isArray(a.audience) ? "some" : "all", audience_ids: Array.isArray(a.audience) ? a.audience : [],
    });
  };

  const submit = async () => {
    const e = {};
    if (!editing.title.trim()) e.title = t("announcements.title_required");
    if (!editing.body.trim()) e.body = t("announcements.body_required");
    if (editing.audienceMode === "some" && editing.audience_ids.length === 0) e.audience = t("announcements.audience_required");
    setErrors(e);
    if (Object.keys(e).length) return;
    const item = {
      id: editing.id || newId(),
      title: editing.title.trim(),
      body: editing.body.trim(),
      tone: editing.tone === "warning" ? "warning" : "info",
      active: Boolean(editing.active),
      audience: editing.audienceMode === "all" ? "all" : editing.audience_ids,
      created_at: list.find((x) => x.id === editing.id)?.created_at || new Date().toISOString(),
      created_by: list.find((x) => x.id === editing.id)?.created_by || user?.email || null,
      updated_at: new Date().toISOString(),
    };
    const next = editing.id ? list.map((x) => (x.id === editing.id ? item : x)) : [item, ...list];
    if (await persist(next, editing.id ? t("announcements.updated") : t("announcements.published"))) setEditing(null);
  };

  const toggleActive = (a) => persist(list.map((x) => (x.id === a.id ? { ...x, active: !(a.active !== false) } : x)), a.active !== false ? t("announcements.hidden_toast") : t("announcements.shown_toast"));

  const remove = async (a) => {
    const ok = await confirmAction({ title: t("announcements.delete_title", { name: a.title }), description: t("announcements.delete_body"), confirmText: t("announcements.delete_confirm"), tone: "danger" });
    if (ok) persist(list.filter((x) => x.id !== a.id), t("announcements.deleted"));
  };

  const audienceLabel = (a) => (Array.isArray(a.audience) ? t("announcements.audience_count", { count: a.audience.length }) : t("announcements.audience_all"));

  // Platform admins without an agency picked: say so instead of an empty list with no way to add one.
  if (!agencyId) {
    return (
      <Page width="narrow">
        <PageHeader title={t("announcements.title")} description={t("announcements.description_short")} />
        <EmptyState
          icon={Bell}
          title={t("announcements.no_agency_title")}
          body={t("announcements.no_agency_body")}
          action={user?.isPlatformAdmin ? <Button size="sm" variant="outline" asChild><Link to="/platform/agencies">{t("announcements.choose_agency")}</Link></Button> : null}
        />
      </Page>
    );
  }

  return (
    <Page width="narrow">
      <PageHeader
        title={t("announcements.title")}
        description={t("announcements.description")}
        actions={agencyId && <Button size="sm" onClick={openNew}><Plus aria-hidden="true" /> {t("announcements.new")}</Button>}
      />
      <Section flush>
        {f.loading ? (
          <SkeletonList rows={3} avatar={false} label={t("common:status.loading")} />
        ) : list.length === 0 ? (
          <EmptyState icon={Bell} title={t("announcements.empty_title")} body={t("announcements.empty_body")} action={agencyId && <Button size="sm" variant="outline" onClick={openNew}><Plus aria-hidden="true" /> {t("announcements.new")}</Button>} />
        ) : (
          <ul className="divide-y divide-line">
            {list.map((a) => (
              <li key={a.id} className="flex items-start gap-4 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-[13.5px] font-medium text-ink">{a.title}</p>
                    <StatusPill tone={a.active !== false ? "green" : "neutral"}>{a.active !== false ? t("announcements.showing") : t("announcements.hidden")}</StatusPill>
                    {a.tone === "warning" && <StatusPill tone="amber" dot={false}>{t("announcements.warning")}</StatusPill>}
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-[12.5px] text-ink-3">{a.body}</p>
                  <p className="mt-1 text-[11.5px] text-ink-4">{audienceLabel(a)} · {a.created_at ? formatDate(a.created_at) : ""}</p>
                </div>
                <div className="flex flex-shrink-0 items-center gap-1">
                  <Switch checked={a.active !== false} onCheckedChange={() => toggleActive(a)} aria-label={t("announcements.show_aria", { name: a.title })} disabled={f.saving} />
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("announcements.edit_aria", { name: a.title })} onClick={() => openEdit(a)}><Pencil aria-hidden="true" /></Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8 text-red-300 hover:text-red-200" aria-label={t("announcements.delete_aria", { name: a.title })} onClick={() => remove(a)}><Trash2 aria-hidden="true" /></Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <FormDialog
        open={Boolean(editing)}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing?.id ? t("announcements.edit") : t("announcements.new")}
        onSubmit={submit}
        submitting={f.saving}
        submitText={editing?.id ? t("announcements.save") : t("announcements.publish")}
      >
        {editing && (
          <div className="space-y-4">
            <Field label={t("announcements.field_title")} required error={errors.title}>
              <Input value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} maxLength={120} />
            </Field>
            <Field label={t("announcements.field_message")} required error={errors.body}>
              <textarea rows={4} maxLength={1000} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} className={`${fieldClass} py-2`} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t("announcements.field_style")}>
                <NativeSelect value={editing.tone} onChange={(e) => setEditing({ ...editing, tone: e.target.value })}>
                  <option value="info">{t("announcements.style_info")}</option>
                  <option value="warning">{t("announcements.warning")}</option>
                </NativeSelect>
              </Field>
              <Field label={t("announcements.field_show_to")}>
                <NativeSelect value={editing.audienceMode} onChange={(e) => setEditing({ ...editing, audienceMode: e.target.value })}>
                  <option value="all">{t("announcements.audience_all")}</option>
                  <option value="some">{t("announcements.audience_some")}</option>
                </NativeSelect>
              </Field>
            </div>
            {editing.audienceMode === "some" && (
              <fieldset>
                <legend className="text-[12.5px] font-medium text-ink-2">{t("announcements.subs")}</legend>
                <div className="mt-1.5 max-h-48 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
                  {subAccounts.length === 0 && <p className="text-[12.5px] text-ink-3">{t("announcements.no_subs")}</p>}
                  {subAccounts.map((s) => (
                    <label key={s.id} className="flex items-center gap-2 rounded px-1.5 py-1 text-[13px] text-ink-2 hover:bg-surface-2">
                      <input
                        type="checkbox"
                        checked={editing.audience_ids.includes(s.id)}
                        onChange={(e) => setEditing({ ...editing, audience_ids: e.target.checked ? [...editing.audience_ids, s.id] : editing.audience_ids.filter((x) => x !== s.id) })}
                      />
                      {s.name}
                    </label>
                  ))}
                </div>
                {errors.audience && <p role="alert" className="mt-1 text-[12px] text-red-400">{errors.audience}</p>}
              </fieldset>
            )}
            <label className="flex items-center gap-2 text-[13px] text-ink-2">
              <Switch checked={editing.active} onCheckedChange={(v) => setEditing({ ...editing, active: v })} /> {t("announcements.show_now")}
            </label>
          </div>
        )}
      </FormDialog>
    </Page>
  );
}
