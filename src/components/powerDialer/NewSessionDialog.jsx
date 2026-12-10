import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FormDialog, Field, NativeSelect, Segmented, fieldClass } from "@/components/app/kit";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { SingleTagInput } from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import { listSmartLists } from "@/lib/smartListsApi";
import { canSeeSmartList } from "@/lib/smartListFilter";
import { createDialerSession } from "@/lib/powerDialerApi";
import { useAuth } from "@/lib/AuthContext";
import { useTranslation } from "@/i18n/react";
import { formatDateTime, formatNumber } from "@/i18n/format";
import { leftOutText } from "@/components/powerDialer/leftOut";

const FIRST_NAME = "{{contact.first_name}}";
const START = { auto_next: true, countdown: 5, hours_from: "08:00", hours_to: "21:00", recent_hours: 24 };
const MAX = 500;

/**
 * A new calling session. `selection` ({ contactIds, spec, total }: picked on the Contacts page), or none: then the
 * person picks a tag or a smart list here. onCreated(session) after it is made.
 */
export default function NewSessionDialog({ accountId, open, onOpenChange, selection = null, onCreated }) {
  const { t } = useTranslation("conversations");
  const { user } = useAuth();
  const [name, setName] = useState("");
  const [script, setScript] = useState("");
  const [settings, setSettings] = useState(START);
  const [source, setSource] = useState("tag");
  const [tag, setTag] = useState("");
  const [listId, setListId] = useState("");
  const [lists, setLists] = useState([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const picking = !selection;
  const { tags } = useAccountTags(open && picking ? accountId : null);
  const set = (k, v) => setSettings((s) => ({ ...s, [k]: v }));

  useEffect(() => {
    if (!open) return;
    setName(t("powerDialer.new.default_name", { date: formatDateTime(new Date(), { dateStyle: "medium", timeStyle: "short" }) }));
    setScript("");
    setSettings(START);
    setTag("");
    setListId("");
    setError("");
    if (!picking) return;
    listSmartLists(accountId).then((all) => setLists(all.filter((l) => canSeeSmartList(l, user?.uid)))).catch(() => setLists([]));
  }, [open, accountId, picking]);

  const chosen = () => {
    if (selection) return selection.spec ? { spec: selection.spec } : { contactIds: selection.contactIds };
    if (source === "tag") return tag.trim() ? { spec: { tag: tag.trim() } } : null;
    return listId ? { spec: { listId } } : null;
  };

  const submit = async () => {
    const sel = chosen();
    if (!sel) { setError(source === "tag" ? t("powerDialer.new.pick_tag") : t("powerDialer.new.pick_list")); return; }
    setSaving(true);
    setError("");
    try {
      const r = await createDialerSession(accountId, { selection: sel, name, script, settings });
      const out = leftOutText(t, r.excluded);
      const said = [t("powerDialer.new.made", { count: r.session.total }), out && t("powerDialer.new.left_out", { list: out }), r.more && t("powerDialer.new.more", { max: MAX })];
      toast.success(said.filter(Boolean).join(" "), { duration: 8000 });
      onOpenChange(false);
      onCreated?.(r.session);
    } catch (err) {
      setError(err?.message || t("powerDialer.errors.failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} title={t("powerDialer.new.title")} description={t("powerDialer.new.description")} onSubmit={submit} submitting={saving} submitText={t("powerDialer.new.create")}>
      <div className="space-y-4">
        {error && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</p>}
        {selection ? (
          <p className="text-[13px] text-ink-2">{t("powerDialer.new.selected", { count: selection.total, total: formatNumber(selection.total) })}</p>
        ) : (
          <div className="space-y-2">
            <p className="text-[12.5px] font-medium text-ink-2">{t("powerDialer.new.who")}</p>
            <Segmented aria-label={t("powerDialer.new.who")} value={source} onChange={setSource} items={[{ key: "tag", label: t("powerDialer.new.by_tag") }, { key: "list", label: t("powerDialer.new.by_list") }]} />
            {source === "tag" ? (
              <SingleTagInput value={tag} onChange={setTag} tags={tags} aria-label={t("powerDialer.new.by_tag")} placeholder={t("powerDialer.new.tag_placeholder")} inputClassName={`${fieldClass} h-9`} />
            ) : (
              <NativeSelect value={listId} onChange={(e) => setListId(e.target.value)} aria-label={t("powerDialer.new.by_list")}>
                <option value="">{lists.length ? t("powerDialer.new.choose_list") : t("powerDialer.new.no_lists")}</option>
                {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </NativeSelect>
            )}
          </div>
        )}
        <p className="text-[12px] text-ink-3">{t("powerDialer.new.rules", { max: MAX })}</p>
        <Field label={t("powerDialer.new.name")}>
          <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t("powerDialer.new.script")} hint={t("powerDialer.new.script_hint", { tag: FIRST_NAME })}>
          <Textarea rows={4} maxLength={10000} value={script} onChange={(e) => setScript(e.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex items-center gap-2.5 text-[13px] text-ink-2">
            <Switch checked={settings.auto_next} onCheckedChange={(v) => set("auto_next", v)} aria-label={t("powerDialer.new.auto_next")} />
            {t("powerDialer.new.auto_next")}
          </label>
          <Field label={t("powerDialer.new.countdown")}>
            <Input type="number" min={3} max={60} value={settings.countdown} disabled={!settings.auto_next} onChange={(e) => set("countdown", e.target.value)} />
          </Field>
          <Field label={t("powerDialer.new.hours_from")} hint={t("powerDialer.new.hours_hint")}>
            <Input type="time" required value={settings.hours_from} onChange={(e) => set("hours_from", e.target.value)} />
          </Field>
          <Field label={t("powerDialer.new.hours_to")}>
            <Input type="time" required value={settings.hours_to} onChange={(e) => set("hours_to", e.target.value)} />
          </Field>
          <Field label={t("powerDialer.new.recent")} hint={t("powerDialer.new.recent_hint")}>
            <Input type="number" min={0} max={720} value={settings.recent_hours} onChange={(e) => set("recent_hours", e.target.value)} />
          </Field>
        </div>
      </div>
    </FormDialog>
  );
}
