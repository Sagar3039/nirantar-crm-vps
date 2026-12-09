import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Section, Segmented, NativeSelect } from "@/components/app/kit";
import { DEFAULT_SLA, SLA_CHANNELS, SLA_UNITS } from "@/lib/inboxSla";
import { getSlaSettings, saveSlaSettings } from "@/lib/inboxApi";
import { useTranslation } from "@/i18n/react";

/**
 * Settings > "Set SLA", like GoHighLevel: one target for every channel or one per channel, the "Due Soon" and
 * "Overdue" times, whether workflow and AI agent messages count as a reply, and who may dismiss an SLA.
 * Rules: src/lib/inboxSla.js (the server checks the same: server/src/conversations/sla.js). Only admins can save.
 * Left out when the sub-account has no VPS SLA (the read fails).
 */
const copyPair = (p) => ({ due_soon: { ...p.due_soon }, overdue: { ...p.overdue } });

function DurationInput({ id, value, onChange, disabled, label }) {
  const { t } = useTranslation("conversations");
  return (
    <div className="flex items-center gap-1.5">
      <input
        id={id}
        type="number"
        min={1}
        max={999}
        aria-label={label}
        value={value.value}
        disabled={disabled}
        onChange={(e) => onChange({ ...value, value: e.target.value === "" ? "" : Number(e.target.value) })}
        className="h-8 w-20 rounded-md border border-line-2 bg-surface-2 px-2 text-[13px] text-ink tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      />
      <NativeSelect size="sm" aria-label={t("tools.sla.unit_label", { field: label })} value={value.unit} disabled={disabled} onChange={(e) => onChange({ ...value, unit: e.target.value })} className="w-28">
        {Object.keys(SLA_UNITS).map((u) => <option key={u} value={u}>{t(`tools.sla.units.${u}`)}</option>)}
      </NativeSelect>
    </div>
  );
}

function PairRow({ label, pair, onChange, disabled, idBase }) {
  const { t } = useTranslation("conversations");
  return (
    <div className="grid grid-cols-1 gap-2 border-b border-line py-2.5 last:border-b-0 sm:grid-cols-[140px_1fr_1fr] sm:items-center" data-sla-row={idBase}>
      <div className="text-[12.5px] font-medium text-ink-2">{label}</div>
      <div className="space-y-1">
        <div className="text-[11.5px] text-ink-4">{t("tools.sla.due_soon")}</div>
        <DurationInput id={`${idBase}-due`} label={`${label} ${t("tools.sla.due_soon")}`} value={pair.due_soon} disabled={disabled} onChange={(v) => onChange({ ...pair, due_soon: v })} />
      </div>
      <div className="space-y-1">
        <div className="text-[11.5px] text-ink-4">{t("tools.sla.overdue")}</div>
        <DurationInput id={`${idBase}-over`} label={`${label} ${t("tools.sla.overdue")}`} value={pair.overdue} disabled={disabled} onChange={(v) => onChange({ ...pair, overdue: v })} />
      </div>
    </div>
  );
}

export default function SlaSettingsSection({ accountId }) {
  const { t } = useTranslation("conversations");
  const [loaded, setLoaded] = useState(null); // null loading | false not available | server answer
  const [enabled, setEnabled] = useState(false);
  const [s, setS] = useState(DEFAULT_SLA);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    setLoaded(null);
    getSlaSettings(accountId)
      .then((r) => {
        if (!live) return;
        setLoaded(r);
        setEnabled(Boolean(r.enabled));
        setS({ ...DEFAULT_SLA, ...r.settings, common: copyPair(r.settings?.common || DEFAULT_SLA.common), channels: { ...(r.settings?.channels || {}) } });
      })
      .catch(() => { if (live) setLoaded(false); });
    return () => { live = false; };
  }, [accountId]);

  if (loaded === false) return null;
  const canEdit = Boolean(loaded?.can_edit);
  const off = !canEdit || saving || loaded === null;
  const channelPair = (ch) => s.channels?.[ch] || s.common;
  const setChannel = (ch, pair) => setS((p) => ({ ...p, channels: { ...p.channels, [ch]: pair } }));

  const save = async () => {
    setSaving(true);
    try {
      const settings = { ...s, channels: s.mode === "channel" ? Object.fromEntries(SLA_CHANNELS.map((ch) => [ch, channelPair(ch)])) : {} };
      const r = await saveSlaSettings(accountId, { enabled, settings });
      setLoaded(r);
      toast.success(t("tools.sla.saved"));
    } catch (err) {
      toast.error(err?.message || t("tools.sla.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Section title={t("tools.sla.title")} description={t("tools.sla.description")}>
      <div className="space-y-4" data-sla-settings="">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <label htmlFor="conv-sla-enabled" className="text-[13px] font-medium text-ink-2">{t("tools.sla.enable")}</label>
            <p id="conv-sla-enabled-hint" className="mt-0.5 text-[12px] text-ink-3">{t("tools.sla.enable_hint")}</p>
          </div>
          <Switch id="conv-sla-enabled" checked={enabled} onCheckedChange={setEnabled} disabled={off} aria-describedby="conv-sla-enabled-hint" className="mt-0.5" />
        </div>

        <div className="space-y-2">
          <div className="text-[12.5px] font-medium text-ink-2">{t("tools.sla.targets")}</div>
          <Segmented
            aria-label={t("tools.sla.targets")}
            value={s.mode}
            onChange={(mode) => !off && setS((p) => ({ ...p, mode }))}
            items={[{ key: "common", label: t("tools.sla.mode_common") }, { key: "channel", label: t("tools.sla.mode_channel") }]}
          />
          <div className="rounded-lg border border-line bg-surface-2/40 px-3">
            {s.mode === "common"
              ? <PairRow idBase="sla-common" label={t("tools.sla.all_channels")} pair={s.common} disabled={off} onChange={(common) => setS((p) => ({ ...p, common }))} />
              : SLA_CHANNELS.map((ch) => (
                <PairRow key={ch} idBase={`sla-${ch}`} label={t(`tools.sla.channels.${ch}`)} pair={channelPair(ch)} disabled={off} onChange={(pair) => setChannel(ch, pair)} />
              ))}
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="text-[12.5px] font-medium text-ink-2">{t("tools.sla.counts_as_reply")}</div>
          <label className="flex items-center justify-between gap-4 text-[12.5px] text-ink-2">
            <span>{t("tools.sla.count_workflow")}</span>
            <Switch checked={Boolean(s.count_workflow)} onCheckedChange={(v) => setS((p) => ({ ...p, count_workflow: v }))} disabled={off} aria-label={t("tools.sla.count_workflow")} />
          </label>
          <label className="flex items-center justify-between gap-4 text-[12.5px] text-ink-2">
            <span>{t("tools.sla.count_ai")}</span>
            <Switch checked={Boolean(s.count_ai)} onCheckedChange={(v) => setS((p) => ({ ...p, count_ai: v }))} disabled={off} aria-label={t("tools.sla.count_ai")} />
          </label>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="conv-sla-dismiss" className="text-[12.5px] font-medium text-ink-2">{t("tools.sla.dismiss")}</label>
          <NativeSelect id="conv-sla-dismiss" value={s.dismiss} disabled={off} onChange={(e) => setS((p) => ({ ...p, dismiss: e.target.value }))} className="max-w-xs">
            <option value="all">{t("tools.sla.dismiss_all")}</option>
            <option value="admins">{t("tools.sla.dismiss_admins")}</option>
          </NativeSelect>
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-line pt-4">
          {!canEdit && loaded && <span className="text-[12px] text-ink-4">{t("tools.sla.admins_only")}</span>}
          <Button size="sm" onClick={save} disabled={off}>{saving ? t("common:status.saving") : t("tools.sla.save")}</Button>
        </div>
      </div>
    </Section>
  );
}
