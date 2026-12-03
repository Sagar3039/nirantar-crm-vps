/**
 * Form & survey builder: fields, steps, conditional logic, contact mapping, styling, after-submit,
 * notifications, share/embed and submissions. Saves the `Form` doc; the public page renders it via submitForm's
 * stored definition (the server re-validates everything).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { collection, doc, getDoc, getDocs, query, updateDoc, where } from "firebase/firestore";
import * as sitesPg from "@/lib/sitesApi";
import { ArrowDown, ArrowLeft, ArrowUp, Copy, ExternalLink, GripVertical, Loader2, Plus, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, PageTabs, Section, Segmented, Field, NativeSelect, StatusPill, EmptyState } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { cn } from "@/lib/utils";
import FormRenderer from "./FormRenderer";
import FormSubmissions from "./FormSubmissions";
import { FIELD_TYPES, OPTION_TYPES, STANDARD_MAP, embedSnippet, fieldsBefore, fieldsBeforeStep, newField, newStep, uid } from "./formModel";
import { ColorInput, TextArea, TextInput, Toggle, copyText, inputCls, areaCls } from "./editorControls";

const typeLabel = (t) => FIELD_TYPES.find((x) => x.type === t)?.label || t;
const clone = (v) => JSON.parse(JSON.stringify(v));

function ConditionEditor({ id, rule, sources, onChange }) {
  const src = sources.find((f) => f.id === rule?.field_id);
  return (
    <div className="space-y-2">
      <NativeSelect id={id} value={rule?.field_id || ""} onChange={(e) => onChange(e.target.value ? { field_id: e.target.value, equals: "" } : null)}>
        <option value="">Always show</option>
        {sources.map((f) => <option key={f.id} value={f.id}>Show when “{f.label}” is…</option>)}
      </NativeSelect>
      {rule?.field_id ? (
        src && (OPTION_TYPES.has(src.type) || src.type === "consent") ? (
          <NativeSelect aria-label="Answer" value={rule.equals || ""} onChange={(e) => onChange({ ...rule, equals: e.target.value })}>
            <option value="">Choose an answer…</option>
            {(src.type === "consent" ? ["Yes", "No"] : src.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
          </NativeSelect>
        ) : (
          <TextInput aria-label="Answer equals" placeholder="Answer equals…" value={rule.equals} onChange={(v) => onChange({ ...rule, equals: v })} />
        )
      ) : null}
      {sources.length === 0 ? <p className="text-[12px] text-ink-3">Add a question before this one to use conditions.</p> : null}
    </div>
  );
}

function FieldInspector({ form, field, customFields, onChange, onRemove }) {
  const set = (patch) => onChange({ ...field, ...patch });
  const fid = `ff-${field.id}`;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <StatusPill tone="neutral" dot={false}>{typeLabel(field.type)}</StatusPill>
        <Button type="button" variant="ghost" size="sm" className="hover:text-red-300" onClick={onRemove}><Trash2 aria-hidden="true" />Remove</Button>
      </div>
      <Field label={field.type === "consent" ? "Consent text" : "Label"}>
        {field.type === "consent" ? <TextArea id={`${fid}-label`} value={field.label} onChange={(v) => set({ label: v })} /> : <TextInput id={`${fid}-label`} value={field.label} onChange={(v) => set({ label: v })} />}
      </Field>
      {field.type === "hidden" ? (
        <>
          <Field label="URL parameter" hint="The value is read from this query parameter on the page (or the page that embeds the form).">
            <TextInput id={`${fid}-param`} spellCheck={false} value={field.param} onChange={(v) => set({ param: v.replace(/[^A-Za-z0-9_-]/g, "") })} placeholder="utm_source" />
          </Field>
          <Field label="Default value" hint="Used when the parameter is missing.">
            <TextInput id={`${fid}-def`} value={field.default_value} onChange={(v) => set({ default_value: v })} />
          </Field>
        </>
      ) : (
        <>
          {!["consent", "radio", "checkboxes", "file", "signature", "captcha"].includes(field.type) && (
            <Field label="Placeholder">
              <TextInput id={`${fid}-ph`} value={field.placeholder} onChange={(v) => set({ placeholder: v })} />
            </Field>
          )}
          {!["consent", "captcha"].includes(field.type) && (
            <Field label="Help text">
              <TextInput id={`${fid}-help`} value={field.help} onChange={(v) => set({ help: v })} />
            </Field>
          )}
          {field.type !== "captcha" && (
            <Toggle id={`${fid}-req`} checked={field.required} onChange={(v) => set({ required: v })} label="Required" />
          )}
        </>
      )}
      {OPTION_TYPES.has(field.type) && (
        <Field label="Options" hint="One option per line.">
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
          <Field label="Minimum"><input id={`${fid}-min`} type="number" className={inputCls} value={field.min ?? ""} onChange={(e) => set({ min: e.target.value })} /></Field>
          <Field label="Maximum"><input id={`${fid}-max`} type="number" className={inputCls} value={field.max ?? ""} onChange={(e) => set({ max: e.target.value })} /></Field>
        </div>
      )}
      {field.type !== "consent" && (
        <Field label="Save answer to contact field" hint="Email and phone answers also find or create the contact.">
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
            <option value="">Don't save to the contact</option>
            <optgroup label="Standard fields">
              {STANDARD_MAP.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
            </optgroup>
            {customFields.length ? (
              <optgroup label="Custom fields">
                {customFields.map((cf) => <option key={cf.id} value={`cf:${cf.id}`}>{cf.field_name}</option>)}
              </optgroup>
            ) : null}
          </NativeSelect>
        </Field>
      )}
      {field.type !== "hidden" && (
        <Field label="Condition">
          <ConditionEditor id={`${fid}-cond`} rule={field.show_if} sources={fieldsBefore(form, field.id)} onChange={(r) => set({ show_if: r })} />
        </Field>
      )}
    </div>
  );
}

function StepInspector({ form, step, index, onChange }) {
  return (
    <div className="space-y-4">
      <Field label="Step title" hint={form.steps.length > 1 ? "Shown above the progress bar." : "Optional heading above the questions."}>
        <TextInput id={`st-${step.id}-title`} value={step.title} onChange={(v) => onChange({ ...step, title: v })} placeholder={`Step ${index + 1}`} />
      </Field>
      {index > 0 && (
        <Field label="Show this step">
          <ConditionEditor id={`st-${step.id}-cond`} rule={step.show_if} sources={fieldsBeforeStep(form, step.id)} onChange={(r) => onChange({ ...step, show_if: r })} />
        </Field>
      )}
    </div>
  );
}

export default function FormBuilder({ accountId, formId, onBack }) {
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
        let data;
        if (sitesPg.usesPgSites(accountId)) data = await sitesPg.getForm(accountId, formId).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
        else {
          const snap = await getDoc(doc(db, "Form", formId));
          data = snap.exists() && snap.data().sub_account_id === accountId ? { id: snap.id, ...snap.data() } : null;
        }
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
    (sitesPg.usesPgSites(accountId) ? sitesPg.customFields(accountId) : getDocs(query(collection(db, "CustomField"), where("sub_account_id", "==", accountId))).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))))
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
    const problems = validateDraft(draft);
    if (problems) { toast.error(problems); return false; }
    setSaving(true);
    try {
      const payload = { name: draft.name.trim(), status: draft.status || "active", steps: draft.steps, settings: draft.settings, updated_at: new Date().toISOString() };
      if (sitesPg.usesPgSites(accountId)) await sitesPg.saveForm(accountId, formId, payload);
      else await updateDoc(doc(db, "Form", formId), payload);
      const next = { ...draft, ...payload };
      setSaved(clone(next));
      setDraft(next);
      toast.success("Form saved");
      return true;
    } catch (err) {
      console.error(err);
      toast.error(err?.code === "permission-denied" ? "You do not have permission to edit forms in this sub-account." : "Could not save the form. Try again.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const back = async () => {
    if (dirty && !(await confirmAction({ title: "Leave without saving?", description: "Your changes to this form will be lost.", confirmText: "Discard Changes", tone: "danger" }))) return;
    onBack();
  };

  if (missing) {
    return (
      <Page>
        <EmptyState title="Form not found" body="It may have been deleted, or it belongs to another sub-account." action={<Button variant="outline" size="sm" onClick={onBack}>Back to Forms</Button>} />
      </Page>
    );
  }
  if (!draft) {
    return <Page><div className="h-[480px] animate-pulse rounded-xl bg-surface-1" aria-label="Loading form…" /></Page>;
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
    const st = newStep(`Step ${draft.steps.length + 1}`);
    mutate((d) => { d.steps.push(st); });
    setSel({ stepId: st.id });
  };
  const removeStep = async (stepId) => {
    const st = findStep(stepId);
    if (st.fields.length && !(await confirmAction({ title: `Delete “${st.title || "this step"}”?`, description: `Its ${st.fields.length} question${st.fields.length === 1 ? "" : "s"} are removed from the form. Past submissions keep their answers.`, confirmText: "Delete Step", tone: "danger" }))) return;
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
    const t = tagInput.trim();
    if (!t) return;
    if (!tags.some((x) => x.toLowerCase() === t.toLowerCase())) setSettings({ tags: [...tags, t].slice(0, 20) });
    setTagInput("");
  };

  return (
    <Page width="wide">
      <PageHeader
        eyebrow={<button type="button" onClick={back} className="inline-flex items-center gap-1 text-ink-3 transition-colors hover:text-ink"><ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />Forms</button>}
        title={draft.name || "Untitled form"}
        description={`${draft.steps.length > 1 ? `Survey with ${draft.steps.length} steps` : "Single-step form"} · ${saved.submission_count || 0} submission${saved.submission_count === 1 ? "" : "s"}`}
        actions={
          <>
            <StatusPill tone={draft.status === "draft" ? "amber" : "green"}>{draft.status === "draft" ? "Draft" : "Accepting submissions"}</StatusPill>
            <Button variant="outline" size="sm" asChild>
              <a href={publicUrl} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" />Open Form</a>
            </Button>
            <Button size="sm" onClick={save} disabled={saving || !dirty}>
              {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Save aria-hidden="true" />}
              {saving ? "Saving…" : dirty ? "Save Form" : "Saved"}
            </Button>
          </>
        }
      >
        <PageTabs
          value={tab}
          onChange={setTab}
          items={[
            { key: "build", label: "Build" },
            { key: "settings", label: "Settings" },
            { key: "share", label: "Share & Embed" },
            { key: "submissions", label: "Submissions", count: saved.submission_count || 0 },
          ]}
        />
      </PageHeader>

      {tab === "build" && (
        <div className="grid gap-4 lg:grid-cols-[200px_minmax(0,1fr)_320px]">
          <Section title="Add Field" bodyClassName="px-3 pb-3">
            <ul className="grid grid-cols-2 gap-1.5 lg:grid-cols-1">
              {FIELD_TYPES.map((t) => (
                <li key={t.type}>
                  <button type="button" onClick={() => addField(t.type)} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink">
                    <Plus aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                    {t.label}
                  </button>
                </li>
              ))}
            </ul>
          </Section>

          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <Segmented aria-label="Builder view" value={view} onChange={setView} items={[{ key: "structure", label: "Questions" }, { key: "preview", label: "Preview" }]} />
              {view === "structure" && <Button variant="outline" size="sm" onClick={addStep}><Plus aria-hidden="true" />Add Step</Button>}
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
                      {draft.steps.length > 1 ? `${si + 1}. ` : ""}{st.title || (draft.steps.length > 1 ? `Step ${si + 1}` : "Questions")}
                      {st.show_if?.field_id ? <span className="ml-2 text-[12px] font-normal text-ink-3">conditional</span> : null}
                    </button>
                    {draft.steps.length > 1 && (
                      <span className="flex items-center">
                        <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Move step ${si + 1} up`} disabled={si === 0} onClick={() => moveStep(st.id, -1)}><ArrowUp aria-hidden="true" /></Button>
                        <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Move step ${si + 1} down`} disabled={si === draft.steps.length - 1} onClick={() => moveStep(st.id, 1)}><ArrowDown aria-hidden="true" /></Button>
                        <Button variant="ghost" size="icon" className="h-7 w-7 hover:text-red-300" aria-label={`Delete step ${si + 1}`} onClick={() => removeStep(st.id)}><Trash2 aria-hidden="true" /></Button>
                      </span>
                    )}
                  </div>
                  <ul className="divide-y divide-line" onDragOver={(e) => drag && e.preventDefault()} onDrop={(e) => { e.preventDefault(); dropField(st.id, null); }}>
                    {st.fields.length === 0 && <li className="px-4 py-6 text-center text-[13px] text-ink-3">Add a field from the list, or drag one here.</li>}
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
                            <span className="block truncate text-[13.5px] text-ink">{f.label || "Untitled"}{f.required ? <span className="text-red-400"> *</span> : null}</span>
                            <span className="block truncate text-[12px] text-ink-3">
                              {typeLabel(f.type)}
                              {f.map_to ? ` · saves to ${f.map_to.startsWith("cf:") ? customFields.find((c) => `cf:${c.id}` === f.map_to)?.field_name || "custom field" : STANDARD_MAP.find((m) => m.key === f.map_to)?.label}` : ""}
                              {f.show_if?.field_id ? " · conditional" : ""}
                            </span>
                          </button>
                          <span className="flex items-center opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Move ${f.label} up`} disabled={fi === 0} onClick={() => moveField(st.id, f.id, -1)}><ArrowUp aria-hidden="true" /></Button>
                            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Move ${f.label} down`} disabled={fi === st.fields.length - 1} onClick={() => moveField(st.id, f.id, 1)}><ArrowDown aria-hidden="true" /></Button>
                            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Duplicate ${f.label}`} onClick={() => duplicateField(st.id, f.id)}><Copy aria-hidden="true" /></Button>
                            <Button variant="ghost" size="icon" className="h-7 w-7 hover:text-red-300" aria-label={`Remove ${f.label}`} onClick={() => removeField(st.id, f.id)}><Trash2 aria-hidden="true" /></Button>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))
            )}
          </div>

          <Section title={selField ? "Field Settings" : "Step Settings"}>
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
            <Section title="General" bodyClassName="px-5 pb-2">
              <div className="divide-y divide-line">
                <Field layout="row" label="Form name" required><TextInput value={draft.name} onChange={(v) => mutate((d) => { d.name = v; })} /></Field>
                <Field layout="row" label="Status" hint="Draft forms do not accept submissions.">
                  <NativeSelect value={draft.status || "active"} onChange={(e) => mutate((d) => { d.status = e.target.value; })}>
                    <option value="active">Accepting submissions</option>
                    <option value="draft">Draft</option>
                  </NativeSelect>
                </Field>
                <Field layout="row" label="Submit button text"><TextInput value={s.submit_text} onChange={(v) => setSettings({ submit_text: v })} placeholder="Submit" /></Field>
                {draft.steps.length > 1 && <Field layout="row" label="Next button text"><TextInput value={s.next_text} onChange={(v) => setSettings({ next_text: v })} placeholder="Next" /></Field>}
              </div>
            </Section>
            <Section title="After Submit" bodyClassName="px-5 pb-5 space-y-4">
              <Segmented aria-label="After submit" value={onSubmit.type || "message"} onChange={(v) => setSettings({ on_submit: { ...onSubmit, type: v } })} items={[{ key: "message", label: "Show a message" }, { key: "redirect", label: "Go to a URL" }]} />
              {onSubmit.type === "redirect" ? (
                <Field label="Redirect URL" hint="Must start with https://. On funnel pages you can send people to the next step instead (Form section settings).">
                  <input type="url" className={inputCls} value={onSubmit.url || ""} onChange={(e) => setSettings({ on_submit: { ...onSubmit, url: e.target.value.trim() } })} placeholder="https://example.com/thank-you" />
                </Field>
              ) : (
                <Field label="Thank-you message"><textarea className={areaCls} rows={3} value={onSubmit.message || ""} onChange={(e) => setSettings({ on_submit: { ...onSubmit, message: e.target.value } })} /></Field>
              )}
            </Section>
            <Section title="Contacts & Notifications" bodyClassName="px-5 pb-2">
              <div className="divide-y divide-line">
                <Field layout="row" label="Add tags" hint="Applied to the contact on every submission.">
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <input type="text" className={inputCls} value={tagInput} onChange={(e) => setTagInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTag(); } }} placeholder="e.g. website lead" aria-label="New tag" />
                      <Button type="button" variant="outline" size="sm" className="h-9" onClick={addTag}>Add</Button>
                    </div>
                    {tags.length ? (
                      <div className="flex flex-wrap gap-1.5">
                        {tags.map((t) => (
                          <span key={t} className="inline-flex items-center gap-1 rounded-full border border-line-2 bg-surface-3 py-0.5 pl-2.5 pr-1 text-[12px] text-ink-2">
                            {t}
                            <button type="button" aria-label={`Remove tag ${t}`} onClick={() => setSettings({ tags: tags.filter((x) => x !== t) })} className="grid h-4 w-4 place-items-center rounded-full text-ink-4 hover:bg-surface-4 hover:text-ink">×</button>
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </Field>
                <Field layout="row" label="Email staff on submission" hint="Comma-separated addresses. Sent through this sub-account's email settings.">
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
                <Field layout="row" label="Capture UTM parameters" hint="Stores utm_source, utm_campaign, gclid and similar with each submission and on new contacts.">
                  <Toggle id="capture-utm" checked={s.capture_utm !== false} onChange={(v) => setSettings({ capture_utm: v })} label="Capture" />
                </Field>
              </div>
            </Section>
          </div>
          <div className="flex flex-col gap-4">
            <Section title="Style" bodyClassName="px-5 pb-5 space-y-3">
              <Field label="Button colour"><ColorInput value={theme.primary} onChange={(v) => setTheme({ primary: v })} /></Field>
              <Field label="Button text colour"><ColorInput value={theme.button_text_color} onChange={(v) => setTheme({ button_text_color: v })} /></Field>
              <Field label="Background"><ColorInput value={theme.background} onChange={(v) => setTheme({ background: v })} /></Field>
              <Field label="Text colour"><ColorInput value={theme.text} onChange={(v) => setTheme({ text: v })} /></Field>
            </Section>
            <div className="rounded-xl border border-line bg-[#f1f5f9] p-4">
              <FormRenderer key={JSON.stringify(theme)} form={draft} formId={formId} accountId={accountId} preview />
            </div>
          </div>
        </div>
      )}

      {tab === "share" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Section title="Public Link" description="Share it anywhere. It works without signing in.">
            <div className="flex gap-2">
              <input readOnly aria-label="Public form link" className={cn(inputCls, "font-mono text-[12.5px]")} value={publicUrl} onFocus={(e) => e.target.select()} />
              <Button variant="outline" size="sm" className="h-9" onClick={() => copyText(publicUrl, "Link copied")}><Copy aria-hidden="true" />Copy</Button>
            </div>
            {draft.status === "draft" ? <p className="mt-3 text-[12.5px] text-amber-300">This form is a draft. Set it to “Accepting submissions” in Settings before sharing it.</p> : null}
            {dirty ? <p className="mt-3 text-[12.5px] text-amber-300">You have unsaved changes. Visitors see the last saved version.</p> : null}
          </Section>
          <Section title="Embed Code" description="Paste into any website. The frame resizes to fit and passes the page's UTM parameters through.">
            <textarea readOnly aria-label="Embed code" rows={8} className={cn(areaCls, "font-mono text-[12px]")} value={embedSnippet({ origin, accountId, formId })} onFocus={(e) => e.target.select()} />
            <div className="mt-3 flex items-center justify-between gap-3">
              <p className="text-[12.5px] text-ink-3">For funnels and websites built here, add a <span className="text-ink-2">Form</span> section instead.</p>
              <Button variant="outline" size="sm" onClick={() => copyText(embedSnippet({ origin, accountId, formId }), "Embed code copied")}><Copy aria-hidden="true" />Copy Code</Button>
            </div>
          </Section>
          <Section title="Automations" description="Every submission writes a FormSubmission record. Workflows with the “Form Submitted” trigger start from it.">
            <Button variant="outline" size="sm" asChild><Link to={`/account/${accountId}/automation`}>Open Automations</Link></Button>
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

function validateDraft(d) {
  if (!d.name?.trim()) return "Give the form a name in Settings.";
  const fields = d.steps.flatMap((s) => s.fields);
  if (!fields.length) return "Add at least one field.";
  for (const f of fields) {
    if (!String(f.label || "").trim()) return "Every field needs a label.";
    if (OPTION_TYPES.has(f.type) && !(f.options || []).filter((o) => o.trim()).length) return `“${f.label}” needs at least one option.`;
    if (f.type === "hidden" && !f.param && !f.default_value) return `Hidden field “${f.label}” needs a URL parameter or a default value.`;
  }
  const r = d.settings?.on_submit;
  if (r?.type === "redirect" && !/^https?:\/\/[^\s]+\.[^\s]+/.test(r.url || "")) return "Enter a full redirect URL starting with https://, or show a message instead.";
  const bad = (d.settings?.notify_emails || []).find((e) => e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  if (bad) return `“${bad}” is not a valid email address.`;
  return null;
}
