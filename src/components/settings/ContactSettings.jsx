/**
 * Settings > Contacts (GoHighLevel "Objects > Contact" parity):
 *   - Prevent duplicate contacts: allow duplicates, match by, then by (deduplication_settings; the server follows it
 *     for Add Contact, forms, chat, the API and CSV imports: server/src/lib/contactMatch.js matchOrderOf)
 *   - Customize the Add Contact form: which fields show, their order, which are required
 *     (contact_settings.add_form; src/lib/addContactFormModel.js)
 *   - Contact views: how the contact page is laid out, for whom (ContactViews.jsx)
 */
import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, GripVertical, Lock } from "lucide-react";
import { toast } from "sonner";
import { readSubAccount, writeSubAccount } from "@/lib/tenancyWrites";
import { listSchemaRecords } from "@/lib/customSchema";
import { addFormLayout, addFormToSave, LOCKED_ADD_FIELDS, moveAddField } from "@/lib/addContactFormModel";
import { Button } from "@/components/ui/button";
import { SkeletonForm, SkeletonTable } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Section } from "@/components/app/kit";
import ContactViews from "./ContactViews";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";

const SELECT = "w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60";
const DEDUPE_DEFAULTS = { allow_duplicates: false, primary_preference: "Email", secondary_preference: "Phone" };

export default function ContactSettings({ accountId, canEdit = true }) {
  const { t } = useTranslation("settings");
  const [loading, setLoading] = useState(true);
  const [dedupe, setDedupe] = useState(DEDUPE_DEFAULTS);
  const [customFields, setCustomFields] = useState([]);
  const [folders, setFolders] = useState([]);
  const [account, setAccount] = useState(null);
  const [savedForm, setSavedForm] = useState(null);
  const [layout, setLayout] = useState([]);
  const [drag, setDrag] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([readSubAccount(accountId).catch(() => null), listSchemaRecords(accountId).catch(() => ({ fields: [] }))])
      .then(([doc, { fields, folders: list }]) => {
        if (!alive) return;
        const contactFields = (fields || []).filter((f) => (!f.object_type || f.object_type === "Contact") && (!f.sub_account_id || f.sub_account_id === accountId));
        setDedupe({ ...DEDUPE_DEFAULTS, ...(doc?.deduplication_settings || {}) });
        setCustomFields(contactFields);
        setFolders(list || []);
        setAccount(doc);
        const saved = doc?.contact_settings?.add_form || null;
        setSavedForm(saved);
        setLayout(addFormLayout(saved, contactFields));
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [accountId]);

  const fieldName = (key) => {
    if (key.startsWith("custom.")) {
      const cf = customFields.find((f) => `custom.${f.id}` === key);
      return cf?.field_name || cf?.name || cf?.label || key.slice(7);
    }
    return t(`contactSettings.fields.${key}`);
  };

  const saveDedupe = async (key, value) => {
    const prev = dedupe;
    const next = { ...dedupe, [key]: value };
    setDedupe(next);
    try {
      await writeSubAccount(accountId, { deduplication_settings: next }, { label: t("contactSettings.dedupe.title") });
      toast.success(t("contactSettings.dedupe.saved"));
    } catch (e) {
      setDedupe(prev);
      toast.error(e?.message || t("contactSettings.save_failed"));
    }
  };

  const dirty = useMemo(() => JSON.stringify(addFormToSave(layout)) !== JSON.stringify(addFormToSave(addFormLayout(savedForm, customFields))), [layout, savedForm, customFields]);
  const setEntry = (key, patch) => setLayout((list) => list.map((e) => (e.key === key ? { ...e, ...patch } : e)));
  const saveForm = async () => {
    setSaving(true);
    try {
      const add_form = addFormToSave(layout);
      const doc = await readSubAccount(accountId).catch(() => null);
      await writeSubAccount(accountId, { contact_settings: { ...(doc?.contact_settings || {}), add_form } }, { label: t("contactSettings.form.title") });
      setSavedForm(add_form);
      toast.success(t("contactSettings.form.saved"));
    } catch (e) {
      toast.error(e?.message || t("contactSettings.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <Section title={t("contactSettings.dedupe.title")} description={t("contactSettings.dedupe.description")}>
          <SkeletonForm fields={2} cols={2} button={false} label={t("contactSettings.loading")} />
        </Section>
        <Section flush title={t("contactSettings.form.title")} description={t("contactSettings.form.description")}>
          <SkeletonTable rows={8} cols={4} label={t("contactSettings.loading")} />
        </Section>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Section title={t("contactSettings.dedupe.title")} description={t("contactSettings.dedupe.description")}>
        <fieldset disabled={!canEdit} className="space-y-4">
          <label className="flex items-center gap-3">
            <Switch
              aria-label={t("contactSettings.dedupe.allow")}
              checked={dedupe.allow_duplicates === true}
              onCheckedChange={(v) => saveDedupe("allow_duplicates", v)}
              disabled={!canEdit}
            />
            <span className="text-[12.5px] font-medium text-ink-2">{t("contactSettings.dedupe.allow")}</span>
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="cs-primary" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{t("contactSettings.dedupe.match_by")}</label>
              <select id="cs-primary" className={SELECT} value={dedupe.primary_preference} disabled={dedupe.allow_duplicates === true} onChange={(e) => saveDedupe("primary_preference", e.target.value)}>
                <option value="Email">{t("contactSettings.dedupe.email")}</option>
                <option value="Phone">{t("contactSettings.dedupe.phone")}</option>
                <option value="Email or Phone">{t("contactSettings.dedupe.email_or_phone")}</option>
              </select>
            </div>
            <div>
              <label htmlFor="cs-secondary" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{t("contactSettings.dedupe.then_by")}</label>
              <select id="cs-secondary" className={SELECT} value={dedupe.secondary_preference} disabled={dedupe.allow_duplicates === true || dedupe.primary_preference === "Email or Phone"} onChange={(e) => saveDedupe("secondary_preference", e.target.value)}>
                <option value="Phone">{t("contactSettings.dedupe.phone")}</option>
                <option value="Email">{t("contactSettings.dedupe.email")}</option>
                <option value="None">{t("contactSettings.dedupe.none")}</option>
              </select>
            </div>
          </div>
          <p className="text-[12px] text-ink-4">{t("contactSettings.dedupe.where")}</p>
        </fieldset>
      </Section>

      <Section
        title={t("contactSettings.form.title")}
        description={t("contactSettings.form.description")}
        actions={canEdit && (
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" disabled={!dirty || saving} onClick={() => setLayout(addFormLayout(savedForm, customFields))}>{t("contactSettings.form.discard")}</Button>
            <Button variant="ghost" size="sm" disabled={saving} onClick={() => setLayout(addFormLayout(null, customFields))}>{t("contactSettings.form.reset")}</Button>
            <Button size="sm" disabled={!dirty || saving} onClick={saveForm}>{saving ? t("contactSettings.saving") : t("contactSettings.form.save")}</Button>
          </div>
        )}
      >
        <table className="w-full text-left text-[13px]">
          <thead className="text-[11.5px] uppercase tracking-wide text-ink-4">
            <tr>
              <th scope="col" className="w-8 py-1.5"><span className="sr-only">{t("contactSettings.form.order")}</span></th>
              <th scope="col" className="py-1.5 font-medium">{t("contactSettings.form.field")}</th>
              <th scope="col" className="w-20 py-1.5 text-center font-medium">{t("contactSettings.form.show")}</th>
              <th scope="col" className="w-20 py-1.5 text-center font-medium">{t("contactSettings.form.required")}</th>
              <th scope="col" className="w-16 py-1.5"><span className="sr-only">{t("contactSettings.form.move")}</span></th>
            </tr>
          </thead>
          <tbody>
            {layout.map((e, i) => {
              const locked = LOCKED_ADD_FIELDS.has(e.key);
              const name = fieldName(e.key);
              return (
                <tr
                  key={e.key}
                  draggable={canEdit}
                  onDragStart={() => setDrag(e.key)}
                  onDragOver={(ev) => { if (drag) ev.preventDefault(); }}
                  onDrop={(ev) => { ev.preventDefault(); if (drag) setLayout((l) => moveAddField(l, drag, e.key)); setDrag(null); }}
                  onDragEnd={() => setDrag(null)}
                  className={cn("border-t border-line/60", drag === e.key && "opacity-50", !e.visible && "text-ink-4")}
                >
                  <td className="py-1.5"><GripVertical aria-hidden="true" className={cn("h-3.5 w-3.5", canEdit ? "cursor-grab text-ink-4" : "text-transparent")} /></td>
                  <td className="py-1.5">
                    <span className="inline-flex items-center gap-1.5">
                      {name}
                      {e.key.startsWith("custom.") && <span className="rounded bg-surface-3 px-1 text-[10.5px] text-ink-3">{t("contactSettings.form.custom")}</span>}
                      {locked && <Lock aria-label={t("contactSettings.form.always")} className="h-3 w-3 text-ink-4" />}
                    </span>
                  </td>
                  <td className="py-1.5 text-center">
                    <input type="checkbox" aria-label={t("contactSettings.form.show_field", { name })} checked={e.visible} disabled={!canEdit || locked} onChange={(ev) => setEntry(e.key, { visible: ev.target.checked, ...(ev.target.checked ? {} : { required: false }) })} />
                  </td>
                  <td className="py-1.5 text-center">
                    <input type="checkbox" aria-label={t("contactSettings.form.require_field", { name })} checked={e.required} disabled={!canEdit || locked || !e.visible} onChange={(ev) => setEntry(e.key, { required: ev.target.checked })} />
                  </td>
                  <td className="py-1.5">
                    {canEdit && (
                      <span className="flex justify-end gap-0.5">
                        <button type="button" disabled={i === 0} aria-label={t("contactSettings.form.move_up", { name })} onClick={() => setLayout((l) => moveAddField(l, e.key, l[i - 1].key))} className="grid h-6 w-6 place-items-center rounded text-ink-4 hover:text-ink disabled:opacity-30"><ArrowUp aria-hidden="true" className="h-3 w-3" /></button>
                        <button type="button" disabled={i === layout.length - 1} aria-label={t("contactSettings.form.move_down", { name })} onClick={() => setLayout((l) => moveAddField(l, e.key, l[i + 1].key))} className="grid h-6 w-6 place-items-center rounded text-ink-4 hover:text-ink disabled:opacity-30"><ArrowDown aria-hidden="true" className="h-3 w-3" /></button>
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-2 text-[12px] text-ink-4">{t("contactSettings.form.order_note")}</p>
      </Section>

      <ContactViews accountId={accountId} canEdit={canEdit} subAccount={account} customFields={customFields} folders={folders} />
    </div>
  );
}
