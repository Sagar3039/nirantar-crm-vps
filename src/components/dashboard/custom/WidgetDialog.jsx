/** Add a widget, or change one: what it shows, how, for which pipeline / person, its title and size. */
import { useState } from "react";
import { Field, FormDialog, NativeSelect } from "@/components/app/kit";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/i18n/react";
import { GROUPS, HEIGHTS, METRICS, newWidget, WIDTHS } from "./widgetCatalog";

/** `widget` null = a new one. onSave(widget). */
export default function WidgetDialog({ widget, pipelines, team, onSave, onClose }) {
  const { t } = useTranslation("dashboard");
  const [w, setW] = useState(() => widget || newWidget("opportunity_status"));
  const set = (patch) => setW((cur) => ({ ...cur, ...patch }));
  const spec = METRICS[w.metric];
  const has = (option) => spec.options.includes(option);

  /** Another metric keeps the title the person typed; the settings of the old one go. */
  const pick = (metric) => setW((cur) => ({ ...newWidget(metric), id: cur.id, title: cur.title }));
  const save = () => {
    const out = { id: w.id, metric: w.metric, chart: w.chart, title: w.title.trim(), width: w.width, height: w.height };
    if (has("pipeline") && w.pipeline_id) out.pipeline_id = w.pipeline_id;
    if (has("owner") && w.owner_id) out.owner_id = w.owner_id;
    if (has("measure")) out.measure = w.measure || "count";
    if (has("text")) out.text = (w.text || "").trim();
    onSave(out);
  };

  return (
    <FormDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={widget ? t("custom.widget.edit_title") : t("custom.widget.add_title")}
      submitText={widget ? t("custom.widget.apply") : t("custom.widget.add")}
      submitDisabled={has("text") && !(w.text || "").trim()}
      onSubmit={save}
    >
      <div className="space-y-4">
        <Field label={t("custom.widget.metric")} hint={t(`custom.about.${w.metric}`)}>
          <NativeSelect value={w.metric} onChange={(e) => pick(e.target.value)} aria-label={t("custom.widget.metric")}>
            {GROUPS.map((g) => (
              <optgroup key={g} label={t(`custom.group.${g}`)}>
                {Object.entries(METRICS).filter(([, m]) => m.group === g).map(([key]) => <option key={key} value={key}>{t(`custom.metric.${key}`)}</option>)}
              </optgroup>
            ))}
          </NativeSelect>
        </Field>
        {spec.charts.length > 1 && (
          <Field label={t("custom.widget.chart")}>
            <NativeSelect value={w.chart} onChange={(e) => set({ chart: e.target.value })} aria-label={t("custom.widget.chart")}>
              {spec.charts.map((c) => <option key={c} value={c}>{t(`custom.chart.${c}`)}</option>)}
            </NativeSelect>
          </Field>
        )}
        {has("text") && (
          <Field label={t("custom.widget.text")}>
            <Textarea rows={5} maxLength={2000} value={w.text || ""} onChange={(e) => set({ text: e.target.value })} />
          </Field>
        )}
        {has("measure") && (
          <Field label={t("custom.widget.measure")}>
            <NativeSelect value={w.measure || "count"} onChange={(e) => set({ measure: e.target.value })} aria-label={t("custom.widget.measure")}>
              <option value="count">{t("custom.measure.count")}</option>
              <option value="value">{t("custom.measure.value")}</option>
            </NativeSelect>
          </Field>
        )}
        {has("pipeline") && (
          <Field label={t("custom.widget.pipeline")}>
            <NativeSelect value={w.pipeline_id || ""} onChange={(e) => set({ pipeline_id: e.target.value })} aria-label={t("custom.widget.pipeline")}>
              <option value="">{["funnel", "stage_distribution"].includes(w.metric) ? t("custom.widget.default_pipeline") : t("custom.widget.all_pipelines")}</option>
              {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name || t("funnel.untitled")}</option>)}
              {w.pipeline_id && !pipelines.some((p) => p.id === w.pipeline_id) && <option value={w.pipeline_id}>{t("custom.widget.unknown_pipeline")}</option>}
            </NativeSelect>
          </Field>
        )}
        {has("owner") && (
          <Field label={t("custom.widget.owner")}>
            <NativeSelect value={w.owner_id || ""} onChange={(e) => set({ owner_id: e.target.value })} aria-label={t("custom.widget.owner")}>
              <option value="">{t("custom.widget.everyone")}</option>
              {team.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
              {w.owner_id && !team.some((u) => u.id === w.owner_id) && <option value={w.owner_id}>{t("custom.widget.unknown_person")}</option>}
            </NativeSelect>
          </Field>
        )}
        <Field label={t("custom.widget.title")} hint={t("custom.widget.title_hint")}>
          <Input value={w.title} maxLength={80} placeholder={t(`custom.metric.${w.metric}`)} onChange={(e) => set({ title: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("custom.widget.width")}>
            <NativeSelect value={w.width} onChange={(e) => set({ width: Number(e.target.value) })} aria-label={t("custom.widget.width")}>
              {WIDTHS.map((n) => <option key={n} value={n}>{t(`custom.width.${n}`)}</option>)}
            </NativeSelect>
          </Field>
          <Field label={t("custom.widget.height")}>
            <NativeSelect value={w.height} onChange={(e) => set({ height: e.target.value })} aria-label={t("custom.widget.height")}>
              {HEIGHTS.map((h) => <option key={h} value={h}>{t(`custom.height.${h}`)}</option>)}
            </NativeSelect>
          </Field>
        </div>
      </div>
    </FormDialog>
  );
}
