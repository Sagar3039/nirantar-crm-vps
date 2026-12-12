import { useEffect, useState } from "react";
import { Link2, Plus, Pencil, Trash2, ArrowUp, ArrowDown } from "lucide-react";
import { toast } from "sonner";
import { listSubAccountDocs } from "@/lib/tenancyApi";
import { Page, PageHeader, Section, Field, EmptyState, StatusPill, FormDialog, NativeSelect } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { SkeletonList } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { confirmAction } from "@/components/app/confirm";
import { newId } from "@/lib/agencyApi";
import useAgencyField from "./useAgencyField";
import { isSafeUrl } from "./customLinks";
import { useTranslation } from "@/i18n/react";

const EMPTY = { label: "", url: "", open_mode: "new_tab", show_in: "both", sub_account_ids: [] };
/** Where a link shows -> its label key (settings:agency.custom_links.show_in.*). The keys are what is saved. */
const SHOW_IN = { agency: "agency.custom_links.show_in.agency", sub_accounts: "agency.custom_links.show_in.sub_accounts", both: "agency.custom_links.show_in.both" };

/** Agency.custom_menu_links - rendered by the agency Layout and the sub-account layout. */
export default function CustomMenuLinksSettings({ agencyId }) {
  const { t } = useTranslation("settings");
  const f = useAgencyField(agencyId, "custom_menu_links", []);
  const list = Array.isArray(f.saved) ? f.saved : [];
  const [subAccounts, setSubAccounts] = useState([]);
  const [editing, setEditing] = useState(null);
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
      toast.error(err.message || t("agency.custom_links.save_failed"));
      return false;
    }
  };

  const submit = async () => {
    const e = {};
    let url = editing.url.trim();
    if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
    if (!editing.label.trim()) e.label = t("agency.custom_links.label_required");
    if (!isSafeUrl(url)) e.url = t("agency.custom_links.url_invalid");
    setErrors(e);
    if (Object.keys(e).length) return;
    const item = {
      id: editing.id || newId(),
      label: editing.label.trim().slice(0, 40),
      url,
      open_mode: editing.open_mode === "iframe" ? "iframe" : "new_tab",
      show_in: SHOW_IN[editing.show_in] ? editing.show_in : "both",
      sub_account_ids: editing.show_in === "agency" ? [] : editing.sub_account_ids,
    };
    const next = editing.id ? list.map((x) => (x.id === editing.id ? item : x)) : [...list, item];
    if (await persist(next, editing.id ? t("agency.custom_links.updated") : t("agency.custom_links.added"))) setEditing(null);
  };

  const move = (idx, dir) => {
    const next = [...list];
    const j = idx + dir;
    if (j < 0 || j >= next.length) return;
    [next[idx], next[j]] = [next[j], next[idx]];
    persist(next, t("agency.custom_links.order_saved"));
  };

  const remove = async (l) => {
    if (await confirmAction({ title: t("agency.custom_links.delete_title", { name: l.label }), description: t("agency.custom_links.delete_body"), confirmText: t("agency.custom_links.delete_confirm"), tone: "danger" })) {
      persist(list.filter((x) => x.id !== l.id), t("agency.custom_links.deleted"));
    }
  };

  const open = (l) => { setErrors({}); setEditing(l ? { ...EMPTY, ...l, sub_account_ids: l.sub_account_ids || [] } : { ...EMPTY }); };

  return (
    <Page width="narrow">
      <PageHeader
        title={t("agency.custom_links.title")}
        description={t("agency.custom_links.description")}
        actions={agencyId && <Button size="sm" onClick={() => open(null)}><Plus aria-hidden="true" /> {t("agency.custom_links.add")}</Button>}
      />
      <Section flush>
        {f.loading ? (
          <SkeletonList rows={3} avatar={false} label={t("common:status.loading")} />
        ) : list.length === 0 ? (
          <EmptyState icon={Link2} title={t("agency.custom_links.empty_title")} body={t("agency.custom_links.empty_body")} action={agencyId && <Button size="sm" variant="outline" onClick={() => open(null)}><Plus aria-hidden="true" /> {t("agency.custom_links.add")}</Button>} />
        ) : (
          <ul className="divide-y divide-line">
            {list.map((l, i) => (
              <li key={l.id} className="flex items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium text-ink">{l.label}</p>
                  <p className="truncate font-mono text-[11.5px] text-ink-4">{l.url}</p>
                </div>
                <StatusPill dot={false}>{l.open_mode === "iframe" ? t("agency.custom_links.inside_app") : t("agency.custom_links.new_tab")}</StatusPill>
                <span className="hidden text-[12px] text-ink-3 sm:inline">
                  {t(SHOW_IN[l.show_in] || SHOW_IN.both)}{l.show_in !== "agency" && (l.sub_account_ids || []).length ? ` (${l.sub_account_ids.length})` : ""}
                </span>
                <div className="flex items-center">
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("agency.custom_links.move_up", { name: l.label })} disabled={i === 0 || f.saving} onClick={() => move(i, -1)}><ArrowUp aria-hidden="true" /></Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("agency.custom_links.move_down", { name: l.label })} disabled={i === list.length - 1 || f.saving} onClick={() => move(i, 1)}><ArrowDown aria-hidden="true" /></Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("agency.custom_links.edit_aria", { name: l.label })} onClick={() => open(l)}><Pencil aria-hidden="true" /></Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8 text-red-300 hover:text-red-200" aria-label={t("agency.custom_links.delete_aria", { name: l.label })} onClick={() => remove(l)}><Trash2 aria-hidden="true" /></Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <FormDialog open={Boolean(editing)} onOpenChange={(o) => !o && setEditing(null)} title={editing?.id ? t("agency.custom_links.edit") : t("agency.custom_links.add")} onSubmit={submit} submitting={f.saving} submitText={editing?.id ? t("agency.custom_links.save") : t("agency.custom_links.add")}>
        {editing && (
          <div className="space-y-4">
            <Field label={t("agency.custom_links.label")} required error={errors.label}>
              <Input value={editing.label} maxLength={40} onChange={(e) => setEditing({ ...editing, label: e.target.value })} placeholder={t("agency.custom_links.label_placeholder")} />
            </Field>
            <Field label={t("agency.custom_links.url")} required error={errors.url}>
              <Input type="url" inputMode="url" spellCheck={false} value={editing.url} onChange={(e) => setEditing({ ...editing, url: e.target.value })} placeholder="https://help.youragency.com" />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t("agency.custom_links.opens")} hint={t("agency.custom_links.opens_hint")}>
                <NativeSelect value={editing.open_mode} onChange={(e) => setEditing({ ...editing, open_mode: e.target.value })}>
                  <option value="new_tab">{t("agency.custom_links.opens_new_tab")}</option>
                  <option value="iframe">{t("agency.custom_links.opens_iframe")}</option>
                </NativeSelect>
              </Field>
              <Field label={t("agency.custom_links.show_in_label")}>
                <NativeSelect value={editing.show_in} onChange={(e) => setEditing({ ...editing, show_in: e.target.value })}>
                  <option value="both">{t("agency.custom_links.show_in.both")}</option>
                  <option value="agency">{t("agency.custom_links.show_in.agency_only")}</option>
                  <option value="sub_accounts">{t("agency.custom_links.show_in.sub_accounts_only")}</option>
                </NativeSelect>
              </Field>
            </div>
            {editing.show_in !== "agency" && (
              <fieldset>
                <legend className="text-[12.5px] font-medium text-ink-2">{t("agency.custom_links.subs")}</legend>
                <p className="text-[12px] text-ink-3">{t("agency.custom_links.subs_hint")}</p>
                <div className="mt-1.5 max-h-48 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
                  {subAccounts.length === 0 && <p className="text-[12.5px] text-ink-3">{t("agency.custom_links.no_subs")}</p>}
                  {subAccounts.map((s) => (
                    <label key={s.id} className="flex items-center gap-2 rounded px-1.5 py-1 text-[13px] text-ink-2 hover:bg-surface-2">
                      <input
                        type="checkbox"
                        checked={editing.sub_account_ids.includes(s.id)}
                        onChange={(e) => setEditing({ ...editing, sub_account_ids: e.target.checked ? [...editing.sub_account_ids, s.id] : editing.sub_account_ids.filter((x) => x !== s.id) })}
                      />
                      {s.name}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </div>
        )}
      </FormDialog>
    </Page>
  );
}
