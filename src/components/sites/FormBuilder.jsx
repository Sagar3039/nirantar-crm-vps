/**
 * Form & survey builder: fields, steps, conditional logic, contact mapping, styling, after-submit,
 * notifications, share/embed and submissions. Saves the `Form` doc; the public page renders it via submitForm's
 * stored definition (the server re-validates everything).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import * as sitesPg from "@/lib/sitesApi";
import { ArrowDown, ArrowLeft, ArrowUp, Copy, ExternalLink, GripVertical, Loader2, Plus, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, PageTabs, Section, Segmented, Field, NativeSelect, StatusPill, EmptyState } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { confirmAction } from "@/components/app/confirm";
import { cn } from "@/lib/utils";
import FormRenderer from "./FormRenderer";
import FormSubmissions from "./FormSubmissions";
import { FIELD_TYPES, OPTION_TYPES, STANDARD_MAP, embedSnippet, fieldsBefore, fieldsBeforeStep, mappableCustomFields, newField, newStep, uid } from "./formModel";
import { ColorInput, TextArea, TextInput, Toggle, copyText, inputCls, areaCls } from "./editorControls";
import { useTranslation, Trans } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const typeLabel = (type) => FIELD_TYPES.find((x) => x.type === type)?.label || type;
const clone = (v) => JSON.parse(JSON.stringify(v));

function ConditionEditor({ id, rule, sources, onChange }) {
  const { t } = useTranslation("sites");
  const src = sources.find((f) => f.id === rule?.field_id);
  return (
    <div className="space-y-2">
      <NativeSelect id={id} value={rule?.field_id || ""} onChange={(e) => onChange(e.target.value ? { field_id: e.target.value, equals: "" } : null)}>
        <option value="">{t("builder.condition.always")}</option>
        {sources.map((f) => <option key={f.id} value={f.id}>{t("builder.condition.show_when", { label: f.label })}</option>)}
      </NativeSelect>
      {rule?.field_id ? (
        src && (OPTION_TYPES.has(src.type) || src.type === "consent") ? (
          <NativeSelect aria-label={t("builder.condition.answer")} value={rule.equals || ""} onChange={(e) => onChange({ ...rule, equals: e.target.value })}>
            <option value="">{t("builder.condition.choose_answer")}</option>
            {src.type === "consent"
              ? [["Yes", t("common:actions.yes")], ["No", t("common:actions.no")]].map(([v, label]) => <option key={v} value={v}>{label}</option>)
              : (src.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
          </NativeSelect>
        ) : (
          <TextInput aria-label={t("builder.condition.equals")} placeholder={t("builder.condition.equals_placeholder")} value={rule.equals} onChange={(v) => onChange({ ...rule, equals: v })} />
        )
      ) : null}
      {sources.length === 0 ? <p className="text-[12px] text-ink-3">{t("builder.condition.no_sources")}</p> : null}
    </div>
  );
}

function FieldInspector({ form, field, customFields: allCustomFields, onChange, onRemove }) {
  const { t } = useTranslation("sites");
  const set = (patch) => onChange({ ...field, ...patch });
  const customFields = mappableCustomFields(allCustomFields, field.map_to);
  const fid = `ff-${field.id}`;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <StatusPill tone="neutral" dot={false}>{typeLabel(field.type)}</StatusPill>
        <Button type="button" variant="ghost" size="sm" className="hover:text-red-300" onClick={onRemove}><Trash2 aria-hidden="true" />{t("common:actions.remove")}</Button>
      </div>
      <Field label={field.type === "consent" ? t("builder.field.consent_text") : t("builder.field.label")}>
        {field.type === "consent" ? <TextArea id={`${fid}-label`} value={field.label} onChange={(v) => set({ label: v })} /> : <TextInput id={`${fid}-label`} value={field.label} onChange={(v) => set({ label: v })} />}
      </Field>
      {field.type === "hidden" ? (
        <>
          <Field label={t("builder.field.param")} hint={t("builder.field.param_hint")}>
            <TextInput id={`${fid}-param`} spellCheck={false} value={field.param} onChange={(v) => set({ param: v.replace(/[^A-Za-z0-9_-]/g, "") })} placeholder="utm_source" />
          </Field>
          <Field label={t("builder.field.default_value")} hint={t("builder.field.default_value_hint")}>
            <TextInput id={`${fid}-def`} value={field.default_value} onChange={(v) => set({ default_value: v })} />
          </Field>
        </>
      ) : (
        <>
          {!["consent", "radio", "checkboxes", "file", "signature", "captcha"].includes(field.type) && (
            <Field label={t("builder.field.placeholder")}>
              <TextInput id={`${fid}-ph`} value={field.placeholder} onChange={(v) => set({ placeholder: v })} />
            </Field>
          )}
          {!["consent", "captcha"].includes(field.type) && (
            <Field label={t("builder.field.help")}>
              <TextInput id={`${fid}-help`} value={field.help} onChange={(v) => set({ help: v })} />
            </Field>
          )}
          {field.type !== "captcha" && (
            <Toggle id={`${fid}-req`} checked={field.required} onChange={(v) => set({ required: v })} label={t("common:status.required")} />
          )}
        </>
      )}
      {OPTION_TYPES.has(field.type) && (
        <Field label={t("builder.field.options")} hint={t("builder.field.options_hint")}>
          <TextArea
            id={`${fid}-opts`}
            rows={5}
            value={(field.options || []).join("\n")}
            onChange={(v) => set({ options: v.split("\n").map((x) => x.trimStart()).slice(0, 100) })}
            onBlur={() => set({ options: (field.options || []).map((x) => x.trim()).filter(Boolean) })}
          />
        </Field>
      )}
      {field.type === "number" && (
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("builder.field.min")}><input id={`${fid}-min`} type="number" className={inputCls} value={field.min ?? ""} onChange={(e) => set({ min: e.target.value })} /></Field>
          <Field label={t("builder.field.max")}><input id={`${fid}-max`} type="number" className={inputCls} value={field.max ?? ""} onChange={(e) => set({ max: e.target.value })} /></Field>
        </div>
      )}
      {field.type !== "consent" && (
        <Field label={t("builder.field.map_to")} hint={t("builder.field.map_to_hint")}>
          <NativeSelect id={`${fid}-map`} value={field.map_to || ""} onChange={(e) => {
            // A custom field brings its settings: required, placeholder, its options (Settings > Custom Fields).
            const cf = e.target.value.startsWith("cf:") ? customFields.find((c) => `cf:${c.id}` === e.target.value) : null;
            const opts = cf && Array.isArray(cf.options) ? cf.options.map((o) => (o && typeof o === "object" ? String(o.value ?? o.label ?? "") : String(o))).filter(Boolean) : [];
            set({
              map_to: e.target.value,
              ...(cf?.required ? { required: true } : {}),
              ...(cf?.placeholder && !field.placeholder ? { placeholder: cf.placeholder } : {}),
              ...(opts.length && !(field.options || []).some((o) => String(o).trim()) ? { options: opts } : {}),
            });
          }}>
            <option value="">{t("builder.field.map_none")}</option>
            <optgroup label={t("builder.field.standard_fields")}>
              {STANDARD_MAP.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
            </optgroup>
            {customFields.length ? (
              <optgroup label={t("builder.field.custom_fields")}>
                {customFields.map((cf) => <option key={cf.id} value={`cf:${cf.id}`}>{cf.field_name}</option>)}
              </optgroup>
            ) : null}
          </NativeSelect>
        </Field>
      )}
      {field.type !== "hidden" && (
        <Field label={t("builder.field.condition")}>
          <ConditionEditor id={`${fid}-cond`} rule={field.show_if} sources={fieldsBefore(form, field.id)} onChange={(r) => set({ show_if: r })} />
        </Field>
      )}
    </div>
  );
}

function StepInspector({ form, step, index, onChange }) {
  const { t } = useTranslation("sites");
  return (
    <div className="space-y-4">
      <Field label={t("builder.step.title")} hint={form.steps.length > 1 ? t("builder.step.title_hint_multi") : t("builder.step.title_hint_single")}>
        <TextInput id={`st-${step.id}-title`} value={step.title} onChange={(v) => onChange({ ...step, title: v })} placeholder={t("builder.step.default_title", { n: index + 1 })} />
      </Field>
      {index > 0 && (
        <Field label={t("builder.step.show_if")}>
          <ConditionEditor id={`st-${step.id}-cond`} rule={step.show_if} sources={fieldsBeforeStep(form, step.id)} onChange={(r) => onChange({ ...step, show_if: r })} />
        </Field>
      )}
    </div>
  );
}

export default function FormBuilder({ accountId, formId, onBack }) {
  const { t } = useTranslation("sites");
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(null);
  const [missing, setMissing] = useState(false);
  const [tab, setTab] = useState("build");
  const [view, setView] = useState("structure");
  const [sel, setSel] = useState(null); // { stepId, fieldId? }
  const [customFields, setCustomFields] = useState([]);
  const [saving, setSaving] = useState(false);
  const [drag, setDrag] = useState(null);
  const [tagInput, setTagInput] = useState("");

  useEffect(() => {
    let off = false;
    (async () => {
      try {
        const data = await sitesPg.getForm(accountId, formId).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
        if (off) return;
        if (!data) { setMissing(true); return; }
        data.steps = Array.isArray(data.steps) && data.steps.length ? data.steps : [newStep("")];
        data.settings = data.settings || {};
        setSaved(data);
        setDraft(clone(data));
        setSel({ stepId: data.steps[0].id, fieldId: data.steps[0].fields?.[0]?.id });
      } catch (err) {
        console.error(err);
        if (!off) setMissing(true);
      }
    })();
    sitesPg.customFields(accountId)
      .then((list) => !off && setCustomFields(list.filter((f) => !f.object_type || f.object_type === "Contact")))
      .catch(() => {});
    return () => { off = true; };
  }, [accountId, formId]);

  const dirty = useMemo(() => saved && draft && JSON.stringify(stripMeta(saved)) !== JSON.stringify(stripMeta(draft)), [saved, draft]);

  useEffect(() => {
    if (!dirty) return undefined;
    const h = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const mutate = useCallback((fn) => setDraft((d) => { const n = clone(d); fn(n); return n; }), []);
  const setSettings = (patch) => mutate((d) => { d.settings = { ...d.settings, ...patch }; });
  const setTheme = (patch) => mutate((d) => { d.settings.theme = { ...(d.settings.theme || {}), ...patch }; });

  const save = async () => {
    const problems = validateDraft(draft, t);
    if (problems) { toast.error(problems); return false; }
    setSaving(true);
    try {
      const payload = { name: draft.name.trim(), status: draft.status || "active", steps: draft.steps, settings: draft.settings, updated_at: new Date().toISOString() };
      await sitesPg.saveForm(accountId, formId, payload);
      const next = { ...draft, ...payload };
      setSaved(clone(next));
      setDraft(next);
      toast.success(t("builder.toasts.saved"));
      return true;
    } catch (err) {
      console.error(err);
      toast.error(err?.code === "permission-denied" ? t("builder.toasts.save_no_permission") : t("builder.toasts.save_failed"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const back = async () => {
    if (dirty && !(await confirmAction({ title: t("builder.confirm.leave.title"), description: t("builder.confirm.leave.body"), confirmText: t("builder.confirm.leave.confirm"), tone: "danger" }))) return;
    onBack();
  };

  if (missing) {
    return (
      <Page>
        <EmptyState title={t("builder.not_found.title")} body={t("builder.not_found.body")} action={<Button variant="outline" size="sm" onClick={onBack}>{t("builder.not_found.back")}</Button>} />
      </Page>
    );
  }
  if (!draft) {
    return (
      <Page width="wide">
        <SkeletonGroup label={t("builder.loading")} className="flex flex-col gap-6">
          <div className="flex items-end justify-between gap-6">
            <div className="space-y-2.5"><Skeleton className="h-2.5 w-24" /><Skeleton className="h-6 w-56" /><Skeleton className="h-2.5 w-40 opacity-60" /></div>
            <Skeleton className="h-8 w-28 rounded-lg" />
          </div>
          <div className="grid gap-4 lg:grid-cols-[200px_minmax(0,1fr)_320px]">
            <div className="panel space-y-3 p-4">{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <Skeleton key={i} className="h-7 w-full rounded-lg" />)}</div>
            <div className="panel space-y-5 p-5">{[0, 1, 2, 3].map((i) => <div key={i} className="space-y-2"><Skeleton className="h-2.5 w-24" /><Skeleton className="h-10 w-full rounded-lg" /></div>)}</div>
            <div className="panel space-y-5 p-5">{[0, 1, 2].map((i) => <div key={i} className="space-y-2"><Skeleton className="h-2.5 w-20" /><Skeleton className="h-9 w-full rounded-lg" /></div>)}</div>
          </div>
        </SkeletonGroup>
      </Page>
    );
  }

  const findStep = (id) => draft.steps.find((s) => s.id === id);
  const selStep = findStep(sel?.stepId) || draft.steps[0];
  const selField = sel?.fieldId ? selStep.fields.find((f) => f.id === sel.fieldId) : null;

  const addField = (type) => {
    const f = newField(type);
    mutate((d) => {
      const st = d.steps.find((s) => s.id === selStep.id) || d.steps[0];
      const at = sel?.fieldId ? st.fields.findIndex((x) => x.id === sel.fieldId) + 1 : st.fields.length;
      st.fields.splice(at > 0 ? at : st.fields.length, 0, f);
    });
    setSel({ stepId: selStep.id, fieldId: f.id });
  };
  const updateField = (stepId, field) => mutate((d) => { const st = d.steps.find((s) => s.id === stepId); st.fields = st.fields.map((x) => (x.id === field.id ? field : x)); });
  const removeField = (stepId, fieldId) => {
    mutate((d) => {
      const st = d.steps.find((s) => s.id === stepId);
      st.fields = st.fields.filter((x) => x.id !== fieldId);
      // Conditions that pointed at the removed field would never match again: clear them.
      for (const s of d.steps) {
        if (s.show_if?.field_id === fieldId) s.show_if = null;
        for (const f of s.fields) if (f.show_if?.field_id === fieldId) f.show_if = null;
      }
    });
    setSel({ stepId });
  };
  const moveField = (stepId, fieldId, delta) => mutate((d) => {
    const st = d.steps.find((s) => s.id === stepId);
    const i = st.fields.findIndex((x) => x.id === fieldId);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= st.fields.length) return;
    const [x] = st.fields.splice(i, 1);
    st.fields.splice(j, 0, x);
  });
  const duplicateField = (stepId, fieldId) => {
    const nid = uid("f");
    mutate((d) => {
      const st = d.steps.find((s) => s.id === stepId);
      const i = st.fields.findIndex((x) => x.id === fieldId);
      // The copy's label is saved into the form (shown to visitors): i18n-ignore
      st.fields.splice(i + 1, 0, { ...clone(st.fields[i]), id: nid, label: `${st.fields[i].label} (copy)` });
    });
    setSel({ stepId, fieldId: nid });
  };
  const dropField = (toStepId, beforeFieldId) => {
    if (!drag) return;
    mutate((d) => {
      const from = d.steps.find((s) => s.id === drag.stepId);
      const i = from.fields.findIndex((x) => x.id === drag.fieldId);
      if (i < 0) return;
      const [x] = from.fields.splice(i, 1);
      const to = d.steps.find((s) => s.id === toStepId);
      const j = beforeFieldId ? to.fields.findIndex((f) => f.id === beforeFieldId) : to.fields.length;
      to.fields.splice(j < 0 ? to.fields.length : j, 0, x);
    });
    setSel({ stepId: toStepId, fieldId: drag.fieldId });
    setDrag(null);
  };
  const addStep = () => {
    const st = newStep(`Step ${draft.steps.length + 1}`); // i18n-ignore: saved step title, shown to visitors
    mutate((d) => { d.steps.push(st); });
    setSel({ stepId: st.id });
  };
  const removeStep = async (stepId) => {
    const st = findStep(stepId);
    if (st.fields.length && !(await confirmAction({ title: st.title ? t("builder.confirm.delete_step.title", { name: st.title }) : t("builder.confirm.delete_step.title_untitled"), description: t("builder.confirm.delete_step.body", { count: st.fields.length }), confirmText: t("builder.confirm.delete_step.confirm"), tone: "danger" }))) return;
    mutate((d) => { d.steps = d.steps.filter((s) => s.id !== stepId); });
    setSel({ stepId: draft.steps.find((s) => s.id !== stepId)?.id });
  };
  const moveStep = (stepId, delta) => mutate((d) => {
    const i = d.steps.findIndex((s) => s.id === stepId);
    const j = i + delta;
    if (j < 0 || j >= d.steps.length) return;
    const [x] = d.steps.splice(i, 1);
    d.steps.splice(j, 0, x);
  });

  const origin = window.location.origin;
  const publicUrl = `${origin}/f/${accountId}/${formId}`;
  const s = draft.settings || {};
  const theme = { primary: "#2563eb", background: "#ffffff", text: "#0f172a", button_text_color: "#ffffff", ...(s.theme || {}) };
  const onSubmit = s.on_submit || { type: "message", message: "" };
  const tags = s.tags || [];
  const addTag = () => {
    const tag = tagInput.trim();
    if (!tag) return;
    if (!tags.some((x) => x.toLowerCase() === tag.toLowerCase())) setSettings({ tags: [...tags, tag].slice(0, 20) });
    setTagInput("");
  };

  return (
    <Page width="wide">
      <PageHeader
        eyebrow={<button type="button" onClick={back} className="inline-flex items-center gap-1 text-ink-3 transition-colors hover:text-ink"><ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />{t("builder.header.back")}</button>}
        title={draft.name || t("builder.header.untitled")}
        description={`${draft.steps.length > 1 ? t("builder.header.survey", { steps: draft.steps.length }) : t("builder.header.single")} · ${t("builder.header.submissions", { count: saved.submission_count || 0, n: formatNumber(saved.submission_count || 0) })}`}
        actions={
          <>
            <StatusPill tone={draft.status === "draft" ? "amber" : "green"}>{draft.status === "draft" ? t("builder.status.draft") : t("builder.status.active")}</StatusPill>
            <Button variant="outline" size="sm" asChild>
              <a href={publicUrl} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" />{t("builder.header.open_form")}</a>
            </Button>
            <Button size="sm" onClick={save} disabled={saving || !dirty}>
              {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Save aria-hidden="true" />}
              {saving ? t("common:status.saving") : dirty ? t("builder.header.save") : t("common:status.saved")}
            </Button>
          </>
        }
      >
        <PageTabs
          value={tab}
          onChange={setTab}
          items={[
            { key: "build", label: t("builder.tabs.build") },
            { key: "settings", label: t("builder.tabs.settings") },
            { key: "share", label: t("builder.tabs.share") },
            { key: "submissions", label: t("builder.tabs.submissions"), count: saved.submission_count || 0 },
          ]}
        />
      </PageHeader>

      {tab === "build" && (
        <div className="grid gap-4 lg:grid-cols-[200px_minmax(0,1fr)_320px]">
          <Section title={t("builder.add_field")} bodyClassName="px-3 pb-3">
            <ul className="grid grid-cols-2 gap-1.5 lg:grid-cols-1">
              {FIELD_TYPES.map((ft) => (
                <li key={ft.type}>
                  <button type="button" onClick={() => addField(ft.type)} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink">
                    <Plus aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                    {ft.label}
                  </button>
                </li>
              ))}
            </ul>
          </Section>

          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <Segmented aria-label={t("builder.view.label")} value={view} onChange={setView} items={[{ key: "structure", label: t("builder.view.questions") }, { key: "preview", label: t("builder.view.preview") }]} />
              {view === "structure" && <Button variant="outline" size="sm" onClick={addStep}><Plus aria-hidden="true" />{t("builder.add_step")}</Button>}
            </div>
            {view === "preview" ? (
              <div className="rounded-xl border border-line bg-[#f1f5f9] p-6">
                <div className="mx-auto max-w-xl"><FormRenderer key={JSON.stringify(draft.steps).length} form={draft} formId={formId} accountId={accountId} preview /></div>
              </div>
            ) : (
              draft.steps.map((st, si) => (
                <section key={st.id} className={cn("panel", selStep.id === st.id && !selField && "border-primary/50")}>
                  <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
                    <button type="button" onClick={() => setSel({ stepId: st.id })} className="min-w-0 flex-1 truncate text-left text-[13.5px] font-semibold text-ink hover:text-blue-300">
                      {draft.steps.length > 1 ? `${si + 1}. ` : ""}{st.title || (draft.steps.length > 1 ? t("builder.step.default_title", { n: si + 1 }) : t("builder.view.questions"))}
                      {st.show_if?.field_id ? <span className="ml-2 text-[12px] font-normal text-ink-3">{t("builder.list.conditional")}</span> : null}
                    </button>
                    {draft.steps.length > 1 && (
                      <span className="flex items-center">
                        <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t("builder.list.move_step_up", { n: si + 1 })} disabled={si === 0} onClick={() => moveStep(st.id, -1)}><ArrowUp aria-hidden="true" /></Button>
                        <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t("builder.list.move_step_down", { n: si + 1 })} disabled={si === draft.steps.length - 1} onClick={() => moveStep(st.id, 1)}><ArrowDown aria-hidden="true" /></Button>
                        <Button variant="ghost" size="icon" className="h-7 w-7 hover:text-red-300" aria-label={t("builder.list.delete_step", { n: si + 1 })} onClick={() => removeStep(st.id)}><Trash2 aria-hidden="true" /></Button>
                      </span>
                    )}
                  </div>
                  <ul className="divide-y divide-line" onDragOver={(e) => drag && e.preventDefault()} onDrop={(e) => { e.preventDefault(); dropField(st.id, null); }}>
                    {st.fields.length === 0 && <li className="px-4 py-6 text-center text-[13px] text-ink-3">{t("builder.list.empty_step")}</li>}
                    {st.fields.map((f, fi) => {
                      const active = sel?.fieldId === f.id;
                      return (
                        <li
                          key={f.id}
                          draggable
                          onDragStart={(e) => { setDrag({ stepId: st.id, fieldId: f.id }); e.dataTransfer.effectAllowed = "move"; }}
                          onDragEnd={() => setDrag(null)}
                          onDragOver={(e) => { if (drag) { e.preventDefault(); e.stopPropagation(); } }}
                          onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropField(st.id, f.id); }}
                          className={cn("group flex items-center gap-2 px-2 py-2 transition-colors", active ? "bg-surface-3" : "hover:bg-surface-2", drag?.fieldId === f.id && "opacity-50")}
                        >
                          <GripVertical aria-hidden="true" className="h-4 w-4 shrink-0 cursor-grab text-ink-4" />
                          <button type="button" onClick={() => setSel({ stepId: st.id, fieldId: f.id })} className="min-w-0 flex-1 text-left">
                            <span className="block truncate text-[13.5px] text-ink">{f.label || t("builder.list.untitled")}{f.required ? <span className="text-red-400"> *</span> : null}</span>
                            <span className="block truncate text-[12px] text-ink-3">
                              {typeLabel(f.type)}
                              {f.map_to ? ` · ${t("builder.list.saves_to", { field: f.map_to.startsWith("cf:") ? customFields.find((c) => `cf:${c.id}` === f.map_to)?.field_name || t("builder.list.custom_field") : STANDARD_MAP.find((m) => m.key === f.map_to)?.label })}` : ""}
                              {f.show_if?.field_id ? ` · ${t("builder.list.conditional")}` : ""}
                            </span>
                          </button>
                          <span className="flex items-center opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t("builder.list.move_up", { name: f.label })} disabled={fi === 0} onClick={() => moveField(st.id, f.id, -1)}><ArrowUp aria-hidden="true" /></Button>
                            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t("builder.list.move_down", { name: f.label })} disabled={fi === st.fields.length - 1} onClick={() => moveField(st.id, f.id, 1)}><ArrowDown aria-hidden="true" /></Button>
                            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t("builder.list.duplicate", { name: f.label })} onClick={() => duplicateField(st.id, f.id)}><Copy aria-hidden="true" /></Button>
                            <Button variant="ghost" size="icon" className="h-7 w-7 hover:text-red-300" aria-label={t("builder.list.remove", { name: f.label })} onClick={() => removeField(st.id, f.id)}><Trash2 aria-hidden="true" /></Button>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))
            )}
          </div>

          <Section title={selField ? t("builder.inspector.field") : t("builder.inspector.step")}>
            {selField ? (
              <FieldInspector form={draft} field={selField} customFields={customFields} onChange={(f) => updateField(selStep.id, f)} onRemove={() => removeField(selStep.id, selField.id)} />
            ) : (
              <StepInspector form={draft} step={selStep} index={draft.steps.findIndex((x) => x.id === selStep.id)} onChange={(st) => mutate((d) => { d.steps = d.steps.map((x) => (x.id === st.id ? st : x)); })} />
            )}
          </Section>
        </div>
      )}

      {tab === "settings" && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
          <div className="flex flex-col gap-4">
            <Section title={t("builder.settings.general")} bodyClassName="px-5 pb-2">
              <div className="divide-y divide-line">
                <Field layout="row" label={t("builder.settings.name")} required><TextInput value={draft.name} onChange={(v) => mutate((d) => { d.name = v; })} /></Field>
                <Field layout="row" label={t("builder.settings.status")} hint={t("builder.settings.status_hint")}>
                  <NativeSelect value={draft.status || "active"} onChange={(e) => mutate((d) => { d.status = e.target.value; })}>
                    <option value="active">{t("builder.status.active")}</option>
                    <option value="draft">{t("builder.status.draft")}</option>
                  </NativeSelect>
                </Field>
                {/* i18n-ignore: the placeholder shows the English default visitors get (the public form is English for now) */}
                <Field layout="row" label={t("builder.settings.submit_text")}><TextInput value={s.submit_text} onChange={(v) => setSettings({ submit_text: v })} placeholder="Submit" /></Field>
                {/* i18n-ignore: the placeholder shows the English default visitors get */}
                {draft.steps.length > 1 && <Field layout="row" label={t("builder.settings.next_text")}><TextInput value={s.next_text} onChange={(v) => setSettings({ next_text: v })} placeholder="Next" /></Field>}
              </div>
            </Section>
            <Section title={t("builder.after_submit.title")} bodyClassName="px-5 pb-5 space-y-4">
              <Segmented aria-label={t("builder.after_submit.label")} value={onSubmit.type || "message"} onChange={(v) => setSettings({ on_submit: { ...onSubmit, type: v } })} items={[{ key: "message", label: t("builder.after_submit.message") }, { key: "redirect", label: t("builder.after_submit.redirect") }]} />
              {onSubmit.type === "redirect" ? (
                <Field label={t("builder.after_submit.redirect_url")} hint={t("builder.after_submit.redirect_url_hint")}>
                  <input type="url" className={inputCls} value={onSubmit.url || ""} onChange={(e) => setSettings({ on_submit: { ...onSubmit, url: e.target.value.trim() } })} placeholder="https://example.com/thank-you" />
                </Field>
              ) : (
                <Field label={t("builder.after_submit.thank_you")}><textarea className={areaCls} rows={3} value={onSubmit.message || ""} onChange={(e) => setSettings({ on_submit: { ...onSubmit, message: e.target.value } })} /></Field>
              )}
            </Section>
            <Section title={t("builder.contacts.title")} bodyClassName="px-5 pb-2">
              <div className="divide-y divide-line">
                <Field layout="row" label={t("builder.contacts.tags")} hint={t("builder.contacts.tags_hint")}>
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <input type="text" className={inputCls} value={tagInput} onChange={(e) => setTagInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTag(); } }} placeholder={t("builder.contacts.tag_placeholder")} aria-label={t("builder.contacts.new_tag")} />
                      <Button type="button" variant="outline" size="sm" className="h-9" onClick={addTag}>{t("common:actions.add")}</Button>
                    </div>
                    {tags.length ? (
                      <div className="flex flex-wrap gap-1.5">
                        {tags.map((tag) => (
                          <span key={tag} className="inline-flex items-center gap-1 rounded-full border border-line-2 bg-surface-3 py-0.5 pl-2.5 pr-1 text-[12px] text-ink-2">
                            {tag}
                            <button type="button" aria-label={t("builder.contacts.remove_tag", { tag })} onClick={() => setSettings({ tags: tags.filter((x) => x !== tag) })} className="grid h-4 w-4 place-items-center rounded-full text-ink-4 hover:bg-surface-4 hover:text-ink">×</button>
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </Field>
                <Field layout="row" label={t("builder.contacts.notify")} hint={t("builder.contacts.notify_hint")}>
                  <input
                    type="text"
                    className={inputCls}
                    spellCheck={false}
                    value={(s.notify_emails || []).join(", ")}
                    onChange={(e) => setSettings({ notify_emails: e.target.value.split(",").map((x) => x.trim()).filter((x, i, a) => x || i === a.length - 1).slice(0, 10) })}
                    onBlur={() => setSettings({ notify_emails: (s.notify_emails || []).map((x) => x.trim()).filter(Boolean) })}
                    placeholder="sales@yourbusiness.com"
                  />
                </Field>
                <Field layout="row" label={t("builder.contacts.utm")} hint={t("builder.contacts.utm_hint")}>
                  <Toggle id="capture-utm" checked={s.capture_utm !== false} onChange={(v) => setSettings({ capture_utm: v })} label={t("builder.contacts.capture")} />
                </Field>
              </div>
            </Section>
          </div>
          <div className="flex flex-col gap-4">
            <Section title={t("builder.style.title")} bodyClassName="px-5 pb-5 space-y-3">
              <Field label={t("builder.style.button")}><ColorInput value={theme.primary} onChange={(v) => setTheme({ primary: v })} /></Field>
              <Field label={t("builder.style.button_text")}><ColorInput value={theme.button_text_color} onChange={(v) => setTheme({ button_text_color: v })} /></Field>
              <Field label={t("builder.style.background")}><ColorInput value={theme.background} onChange={(v) => setTheme({ background: v })} /></Field>
              <Field label={t("builder.style.text")}><ColorInput value={theme.text} onChange={(v) => setTheme({ text: v })} /></Field>
            </Section>
            <div className="rounded-xl border border-line bg-[#f1f5f9] p-4">
              <FormRenderer key={JSON.stringify(theme)} form={draft} formId={formId} accountId={accountId} preview />
            </div>
          </div>
        </div>
      )}

      {tab === "share" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Section title={t("builder.share.link_title")} description={t("builder.share.link_description")}>
            <div className="flex gap-2">
              <input readOnly aria-label={t("builder.share.link_label")} className={cn(inputCls, "font-mono text-[12.5px]")} value={publicUrl} onFocus={(e) => e.target.select()} />
              <Button variant="outline" size="sm" className="h-9" onClick={() => copyText(publicUrl, t("builder.share.link_copied"))}><Copy aria-hidden="true" />{t("common:actions.copy")}</Button>
            </div>
            {draft.status === "draft" ? <p className="mt-3 text-[12.5px] text-amber-300">{t("builder.share.draft_warning")}</p> : null}
            {dirty ? <p className="mt-3 text-[12.5px] text-amber-300">{t("builder.share.unsaved_warning")}</p> : null}
          </Section>
          <Section title={t("builder.share.embed_title")} description={t("builder.share.embed_description")}>
            <textarea readOnly aria-label={t("builder.share.embed_label")} rows={8} className={cn(areaCls, "font-mono text-[12px]")} value={embedSnippet({ origin, accountId, formId })} onFocus={(e) => e.target.select()} />
            <div className="mt-3 flex items-center justify-between gap-3">
              <p className="text-[12.5px] text-ink-3"><Trans t={t} i18nKey="builder.share.embed_note" components={{ b: <span className="text-ink-2" /> }} /></p>
              <Button variant="outline" size="sm" onClick={() => copyText(embedSnippet({ origin, accountId, formId }), t("builder.share.embed_copied"))}><Copy aria-hidden="true" />{t("builder.share.copy_code")}</Button>
            </div>
          </Section>
          <Section title={t("builder.share.automations_title")} description={t("builder.share.automations_description")}>
            <Button variant="outline" size="sm" asChild><Link to={`/account/${accountId}/automation`}>{t("builder.share.open_automations")}</Link></Button>
          </Section>
        </div>
      )}

      {tab === "submissions" && <FormSubmissions accountId={accountId} form={saved} />}
    </Page>
  );
}

function stripMeta(f) {
  const { name, status, steps, settings } = f || {};
  return { name, status, steps, settings };
}

function validateDraft(d, t) {
  if (!d.name?.trim()) return t("builder.validation.name");
  const fields = d.steps.flatMap((s) => s.fields);
  if (!fields.length) return t("builder.validation.no_fields");
  for (const f of fields) {
    if (!String(f.label || "").trim()) return t("builder.validation.label");
    if (OPTION_TYPES.has(f.type) && !(f.options || []).filter((o) => o.trim()).length) return t("builder.validation.options", { label: f.label });
    if (f.type === "hidden" && !f.param && !f.default_value) return t("builder.validation.hidden", { label: f.label });
  }
  const r = d.settings?.on_submit;
  if (r?.type === "redirect" && !/^https?:\/\/[^\s]+\.[^\s]+/.test(r.url || "")) return t("builder.validation.redirect");
  const bad = (d.settings?.notify_emails || []).find((e) => e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  if (bad) return t("builder.validation.email", { email: bad });
  return null;
}
