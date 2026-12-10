/**
 * Settings > Contacts > Contact views (GoHighLevel "Customize contact view"): the list of views and the editor. The
 * editor's three boxes stand where the parts are on the contact page: details folders | centre | side panels.
 * Saved on the sub-account (contact_settings.views); src/lib/contactViewModel.js has the rules.
 */
import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Copy, GripVertical, Lock, Pencil, Plus, Redo2, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { readSubAccount, writeSubAccount } from "@/lib/tenancyWrites";
import { pgListAssignees } from "@/lib/contactsApi";
import { FIELD_SECTIONS, folderSections } from "@/components/contactWorkspace/panelModel";
import { forgetSubAccount } from "@/components/contactWorkspace/useContactRecord";
import { LOCKED_CENTRE, MAX_VIEWS, change, history, moveEntry, normalizeView, putView, redo, savedViews, sectionIdOfFolder, undo } from "@/lib/contactViewModel";
import { confirmAction } from "@/components/app/confirm";
import { Button } from "@/components/ui/button";
import { Section, Segmented } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";

const INPUT = "h-9 w-full rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60";
const ICON = "grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const newId = () => `view_${globalThis.crypto?.randomUUID?.() || `${Date.now()}`}`;

/** One box of the editor: show / hide and order. */
function Entries({ title, hint, entries, labelOf, locked, onChange }) {
  const { t } = useTranslation("settings");
  const [drag, setDrag] = useState(null);
  return (
    <section className="rounded-xl border border-line bg-surface-1 p-3" aria-label={title}>
      <h4 className="text-[13px] font-semibold text-ink">{title}</h4>
      <p className="mb-2 mt-0.5 text-[12px] text-ink-4">{hint}</p>
      <ul>
        {entries.map((e, i) => {
          const name = labelOf(e.id);
          const fixed = e.id === locked;
          return (
            <li key={e.id} draggable onDragStart={() => setDrag(e.id)} onDragEnd={() => setDrag(null)}
              onDragOver={(ev) => { if (drag) ev.preventDefault(); }}
              onDrop={(ev) => { ev.preventDefault(); if (drag) onChange(moveEntry(entries, drag, e.id)); setDrag(null); }}
              className={cn("flex items-center gap-2 border-t border-line/60 py-1.5 text-[13px]", drag === e.id && "opacity-50", e.visible ? "text-ink" : "text-ink-4")}>
              <GripVertical aria-hidden="true" className="h-3.5 w-3.5 shrink-0 cursor-grab text-ink-4" />
              <label className="flex min-w-0 flex-1 items-center gap-2">
                <input type="checkbox" checked={e.visible} disabled={fixed} onChange={(ev) => onChange(entries.map((x) => (x.id === e.id ? { ...x, visible: ev.target.checked } : x)))} aria-label={t("contactSettings.form.show_field", { name })} />
                <span className="truncate">{name}</span>
                {fixed && <Lock aria-label={t("contactSettings.views.always")} className="h-3 w-3 shrink-0 text-ink-4" />}
              </label>
              <button type="button" className={cn(ICON, "h-6 w-6")} disabled={i === 0} aria-label={t("contactSettings.form.move_up", { name })} onClick={() => onChange(moveEntry(entries, e.id, entries[i - 1].id))}><ArrowUp aria-hidden="true" className="h-3 w-3" /></button>
              <button type="button" className={cn(ICON, "h-6 w-6")} disabled={i === entries.length - 1} aria-label={t("contactSettings.form.move_down", { name })} onClick={() => onChange(moveEntry(entries, e.id, entries[i + 1].id))}><ArrowDown aria-hidden="true" className="h-3 w-3" /></button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default function ContactViews({ accountId, canEdit = true, subAccount, customFields = [], folders = [] }) {
  const { t } = useTranslation(["settings", "conversations", "contacts"]);
  const [views, setViews] = useState(() => savedViews(subAccount));
  const [members, setMembers] = useState([]);
  const [edit, setEdit] = useState(null); // the editor's undo history, or null
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    pgListAssignees(accountId).then((r) => { if (alive) setMembers(r || []); }).catch(() => {});
    return () => { alive = false; };
  }, [accountId]);

  const sections = useMemo(() => [
    ...FIELD_SECTIONS.map((s) => ({ id: s.id, name: t(`conversations:panel.sections.${s.id}`) })),
    ...folderSections(customFields, folders).map((f) => ({ id: sectionIdOfFolder(f), name: f.name || t("conversations:panel.sections.other") })),
  ], [customFields, folders, t]);
  const sectionIds = sections.map((s) => s.id);
  const railName = (id) => t(`conversations:panel.rail.${id}`);
  const centreName = (id) => t(`contacts:detail.page.tabs.${id.toLowerCase()}`);
  const memberName = (uid) => { const m = members.find((x) => x.id === uid); return m?.name || m?.email || t("contactSettings.views.former_member"); };

  const open = (v) => setEdit(history(normalizeView(v, sectionIds)));
  const add = () => open({ id: newId(), name: t("contactSettings.views.new_name", { n: views.length + 1 }) });

  // The list is read again before every write, so another admin's change is kept.
  const persist = async (make, done) => {
    setSaving(true);
    try {
      const doc = await readSubAccount(accountId);
      if (!doc) throw new Error(t("contactSettings.save_failed"));
      const next = make(savedViews(doc));
      await writeSubAccount(accountId, { contact_settings: { ...(doc?.contact_settings || {}), views: next } }, { label: t("contactSettings.views.title") });
      forgetSubAccount(accountId);
      setViews(next);
      setEdit(null);
      toast.success(done);
    } catch (e) {
      toast.error(e?.message || t("contactSettings.save_failed"));
    } finally {
      setSaving(false);
    }
  };
  const save = (v) => {
    if (!v.name.trim()) { toast.error(t("contactSettings.views.need_name")); return; }
    persist((list) => {
      if (!list.some((x) => x.id === v.id) && list.length >= MAX_VIEWS) throw new Error(t("contactSettings.views.limit", { max: MAX_VIEWS }));
      return putView(list, { ...v, name: v.name.trim() });
    }, t("contactSettings.views.saved"));
  };
  const remove = async (v) => {
    const ok = await confirmAction({ title: t("contactSettings.views.delete_title", { name: v.name }), description: t("contactSettings.views.delete_body"), confirmText: t("common:actions.delete"), tone: "danger" });
    if (ok) persist((list) => list.filter((x) => x.id !== v.id), t("contactSettings.views.deleted"));
  };

  if (edit) {
    const v = edit.present;
    const set = (patch) => setEdit((h) => change(h, { ...h.present, ...patch }));
    return (
      <Section
        title={t("contactSettings.views.editor")}
        description={t("contactSettings.views.editor_hint")}
        actions={(
          <div className="flex items-center gap-1.5">
            <button type="button" className={ICON} disabled={!edit.past.length} aria-label={t("contactSettings.views.undo")} title={t("contactSettings.views.undo")} onClick={() => setEdit(undo)}><Undo2 aria-hidden="true" className="h-3.5 w-3.5" /></button>
            <button type="button" className={ICON} disabled={!edit.future.length} aria-label={t("contactSettings.views.redo")} title={t("contactSettings.views.redo")} onClick={() => setEdit(redo)}><Redo2 aria-hidden="true" className="h-3.5 w-3.5" /></button>
            <Button variant="ghost" size="sm" disabled={saving} onClick={() => setEdit((h) => change(h, normalizeView({ id: v.id, name: v.name, users: v.users, everyone: v.everyone }, sectionIds)))}>{t("contactSettings.form.reset")}</Button>
            <Button variant="outline" size="sm" disabled={saving} onClick={() => setEdit(null)}>{t("common:actions.cancel")}</Button>
            <Button size="sm" disabled={saving} onClick={() => save(v)}>{saving ? t("contactSettings.saving") : t("common:actions.save")}</Button>
          </div>
        )}
      >
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block"><span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{t("contactSettings.views.name")}</span>
              <input className={INPUT} value={v.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} />
            </label>
            <div className="flex flex-wrap items-end gap-3">
              <Segmented aria-label={t("contactSettings.views.columns")} value={String(v.columns)} onChange={(k) => set({ columns: Number(k) })}
                items={[{ key: "3", label: t("contactSettings.views.columns_3") }, { key: "2", label: t("contactSettings.views.columns_2") }]} />
              <Segmented aria-label={t("contactSettings.views.centre_style")} value={v.centre_style} onChange={(k) => set({ centre_style: k })}
                items={[{ key: "tabs", label: t("contactSettings.views.tabs") }, { key: "dropdown", label: t("contactSettings.views.dropdown") }]} />
            </div>
          </div>
          <fieldset>
            <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("contactSettings.views.who")}</legend>
            <div className="flex max-h-40 flex-wrap gap-x-5 gap-y-1.5 overflow-y-auto text-[13px] text-ink">
              <label className="flex items-center gap-2"><input type="checkbox" checked={v.everyone} onChange={(e) => set({ everyone: e.target.checked })} /> {t("contactSettings.views.everyone")}</label>
              {members.map((m) => (
                <label key={m.id} className="flex items-center gap-2">
                  <input type="checkbox" checked={v.users.includes(m.id)} onChange={(e) => set({ users: e.target.checked ? [...v.users, m.id] : v.users.filter((u) => u !== m.id) })} /> {m.name || m.email}
                </label>
              ))}
            </div>
            <p className="mt-1.5 text-[12px] text-ink-4">{t("contactSettings.views.who_hint")}</p>
          </fieldset>
          <div className="grid items-start gap-3 lg:grid-cols-3">
            <Entries title={t("contactSettings.views.details")} hint={t("contactSettings.views.details_hint")} entries={v.sections} labelOf={(id) => sections.find((s) => s.id === id)?.name || id} onChange={(list) => set({ sections: list })} />
            <Entries title={t("contactSettings.views.centre")} hint={t("contactSettings.views.centre_hint")} entries={v.centre} labelOf={centreName} locked={LOCKED_CENTRE} onChange={(list) => set({ centre: list })} />
            <Entries title={t("contactSettings.views.side")} hint={v.columns === 2 ? t("contactSettings.views.side_hint_2") : t("contactSettings.views.side_hint")} entries={v.rail} labelOf={railName} onChange={(list) => set({ rail: list })} />
          </div>
        </div>
      </Section>
    );
  }

  return (
    <Section
      title={t("contactSettings.views.title")}
      description={t("contactSettings.views.description", { max: MAX_VIEWS })}
      actions={canEdit && <Button size="sm" disabled={saving || views.length >= MAX_VIEWS} onClick={add}><Plus aria-hidden="true" /> {t("contactSettings.views.add")}</Button>}
    >
      {views.length === 0 ? <p className="text-[13px] text-ink-3">{t("contactSettings.views.empty")}</p> : (
        <ul className="divide-y divide-line">
          {views.map((v) => {
            const who = [...(v.users || []).map(memberName), v.everyone ? t("contactSettings.views.everyone") : null].filter(Boolean).join(", ");
            return (
              <li key={v.id} className="flex items-center gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-ink">{v.name}</p>
                  <p className="truncate text-[12px] text-ink-3">{who || t("contactSettings.views.nobody")}</p>
                </div>
                {canEdit && (
                  <>
                    <button type="button" className={ICON} disabled={saving} aria-label={t("contactSettings.views.edit_named", { name: v.name })} onClick={() => open(v)}><Pencil aria-hidden="true" className="h-3.5 w-3.5" /></button>
                    <button type="button" className={ICON} disabled={saving || views.length >= MAX_VIEWS} aria-label={t("contactSettings.views.copy_named", { name: v.name })} onClick={() => open({ ...v, id: newId(), name: t("contactSettings.views.copy_name", { name: v.name }), users: [], everyone: false })}><Copy aria-hidden="true" className="h-3.5 w-3.5" /></button>
                    <button type="button" className={ICON} disabled={saving} aria-label={t("contactSettings.views.delete_named", { name: v.name })} onClick={() => remove(v)}><Trash2 aria-hidden="true" className="h-3.5 w-3.5" /></button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
