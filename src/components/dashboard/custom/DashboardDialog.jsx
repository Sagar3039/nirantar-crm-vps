/** A new dashboard, or the name and sharing of one. */
import { useState } from "react";
import { Field, FormDialog, NativeSelect } from "@/components/app/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/i18n/react";

/**
 * `dashboard` null = a new one. `team`: [{ id, name, email }], the person themself left out.
 * onSave({ name, visibility, shared_with, starter }) -> promise; it stays open with the message when that fails.
 */
export default function DashboardDialog({ dashboard, team, onSave, onClose }) {
  const { t } = useTranslation("dashboard");
  const [name, setName] = useState(dashboard?.name || "");
  const [visibility, setVisibility] = useState(dashboard?.visibility || "private");
  const [shared, setShared] = useState(dashboard?.shared_with || []);
  const [starter, setStarter] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const toggle = (id, on) => setShared((cur) => (on ? [...cur, id] : cur.filter((x) => x !== id)));
  const save = async () => {
    setSaving(true);
    setError("");
    try {
      // someone who left the sub-account since it was shared cannot be sent back
      const people = team.length ? shared.filter((id) => team.some((u) => u.id === id)) : shared;
      await onSave({ name: name.trim(), visibility, shared_with: people, starter });
    } catch (err) {
      setError(err?.message || t("custom.save_failed"));
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={dashboard ? t("custom.dialog.edit_title") : t("custom.dialog.new_title")}
      submitText={dashboard ? t("common:actions.save") : t("custom.dialog.create")}
      submitting={saving}
      submitDisabled={!name.trim() || (visibility === "people" && !shared.length)}
      onSubmit={save}
    >
      <div className="space-y-4">
        <Field label={t("custom.dialog.name")} required>
          <Input autoFocus value={name} maxLength={80} placeholder={t("custom.dialog.name_example")} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t("custom.dialog.visibility")} hint={t(`custom.visibility_hint.${visibility}`)}>
          <NativeSelect value={visibility} onChange={(e) => setVisibility(e.target.value)} aria-label={t("custom.dialog.visibility")}>
            {(!dashboard || dashboard.mine) && <option value="private">{t("custom.visibility.private")}</option>}
            <option value="people">{t("custom.visibility.people")}</option>
            <option value="everyone">{t("custom.visibility.everyone")}</option>
          </NativeSelect>
        </Field>
        {visibility === "people" && (
          <fieldset>
            <legend className="text-[12.5px] font-medium text-ink-2">{t("custom.dialog.people")}</legend>
            {team.length ? (
              <ul className="mt-1.5 max-h-48 space-y-0.5 overflow-y-auto rounded-lg border border-line p-1.5">
                {team.map((u) => (
                  <li key={u.id}>
                    <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] text-ink-2 hover:bg-surface-2">
                      <Checkbox checked={shared.includes(u.id)} onCheckedChange={(on) => toggle(u.id, on === true)} />
                      <span className="min-w-0 truncate">{u.name || u.email}</span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-1.5 text-[12.5px] text-ink-3">{t("custom.dialog.no_people")}</p>}
          </fieldset>
        )}
        {!dashboard && (
          <label className="flex cursor-pointer items-center gap-2.5 text-[13px] text-ink-2">
            <Checkbox checked={starter} onCheckedChange={(on) => setStarter(on === true)} />
            {t("custom.dialog.starter")}
          </label>
        )}
        {error && <p role="alert" className="text-[12.5px] text-red-300">{error}</p>}
      </div>
    </FormDialog>
  );
}
