import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { collection, getDocs, query, where } from "firebase/firestore";
import { AlertTriangle, Download, Loader2 } from "lucide-react";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FormDialog, NativeSelect } from "@/components/app/kit";
import { callLeadAds } from "./leadAdsApi";
import { MAX_IMPORT_DAYS, clampDays, duplicateTargets, importSummary, isMissingTarget, savePayload, targetGroups } from "./leadAdsModel";

/**
 * One lead form: where each answer is saved, tags, an optional opportunity, on / off, and the import of past leads.
 * Questions come live from Facebook (leadAds "form"); custom fields and pipelines are the sub-account's own.
 */

const scoped = (coll, accountId) => getDocs(query(collection(db, coll), where("sub_account_id", "==", accountId))).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() })));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default function LeadAdsFormDialog({ open, accountId, page, form, onClose, onSaved }) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [warning, setWarning] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [targets, setTargets] = useState({});
  const [tagsText, setTagsText] = useState("");
  const [pipelineId, setPipelineId] = useState("");
  const [stageId, setStageId] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [customFields, setCustomFields] = useState([]);
  const [pipelines, setPipelines] = useState([]);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [days, setDays] = useState(String(MAX_IMPORT_DAYS));
  const [runWorkflows, setRunWorkflows] = useState(false);
  const [importing, setImporting] = useState(false);
  const [imp, setImp] = useState(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setLoadError(null);
    Promise.all([
      callLeadAds("form", { accountId, pageId: page.page_id, formId: form.form_id }),
      scoped("CustomField", accountId).catch(() => []),
      scoped("Pipeline", accountId).catch(() => []),
    ])
      .then(([detail, cfs, pls]) => {
        if (!alive.current) return;
        const s = detail.settings || {};
        setQuestions(detail.form?.questions || []);
        setTargets(detail.targets || {});
        setTagsText((s.tags || []).join(", "));
        setPipelineId(s.pipeline_id || "");
        setStageId(s.stage_id || "");
        setEnabled(s.enabled !== false);
        setConfigured(Boolean(s.configured));
        setImp(s.import || null);
        setWarning(detail.warning || null);
        setCustomFields(cfs.filter((f) => (f.object_type || "Contact") === "Contact").map((f) => ({ id: f.id, name: f.field_name || f.name || f.id })).sort((a, b) => a.name.localeCompare(b.name)));
        setPipelines(pls.filter((p) => !p.deleted_at).map((p) => ({ id: p.id, name: p.name || "Pipeline", stages: (p.stages || []).filter((st) => st && st.id).map((st) => ({ id: st.id, name: st.name || "Stage" })) })));
        setDirty(false);
      })
      .catch((err) => alive.current && setLoadError(err?.message || "Couldn't load this form."))
      .finally(() => alive.current && setLoading(false));
  }, [open, accountId, page.page_id, form.form_id]);

  const groups = useMemo(() => targetGroups(customFields), [customFields]);
  const dups = useMemo(() => new Set(duplicateTargets(questions, targets)), [questions, targets]);
  const pipeline = pipelines.find((p) => p.id === pipelineId) || null;
  const change = (fn) => (...args) => { setDirty(true); fn(...args); };

  const save = async () => {
    setSaving(true);
    try {
      const res = await callLeadAds("saveForm", { accountId, pageId: page.page_id, formId: form.form_id, ...savePayload({ questions, targets, tagsText, pipelineId, stageId, enabled }) });
      toast.success(`Saved. New leads from "${form.form_name}" use these settings.`);
      setDirty(false);
      setConfigured(Boolean(res?.settings?.configured));
      onSaved?.();
    } catch (err) {
      toast.error(err?.message || "Couldn't save the form settings.");
    } finally {
      setSaving(false);
    }
  };

  const runImport = async () => {
    setImporting(true);
    try {
      let res = await callLeadAds("import", { accountId, pageId: page.page_id, formId: form.form_id, days: clampDays(days), runWorkflows });
      if (alive.current) setImp(res.import);
      // Each call works for up to ~45 seconds; keep asking while this window is open (the server carries on otherwise).
      for (let i = 0; i < 40 && alive.current && res?.import?.status === "running"; i++) {
        await sleep(1500);
        res = await callLeadAds("import", { accountId, pageId: page.page_id, formId: form.form_id, continue: true });
        if (alive.current) setImp(res.import);
      }
      const st = res?.import;
      if (st?.status === "done") toast.success(`Import finished: ${st.imported} new lead${st.imported === 1 ? "" : "s"} saved.`);
      else if (st?.status === "error") toast.error(st.error || "The import stopped.");
      onSaved?.();
    } catch (err) {
      toast.error(err?.message || "Couldn't import the leads.");
    } finally {
      if (alive.current) setImporting(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!v && !saving) onClose?.(); }}
      title={form.form_name}
      description={`Lead form on ${page.page_name}. Leads from Facebook and Instagram ads using this form follow these settings.`}
      size="lg"
      onSubmit={save}
      submitText="Save"
      submitting={saving}
      submitDisabled={loading || Boolean(loadError)}
    >
      {loading ? (
        <p className="flex items-center gap-2 text-[13px] text-ink-3" role="status"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading the form from Facebook…</p>
      ) : loadError ? (
        <p role="alert" className="text-[13px] text-red-300">{loadError}</p>
      ) : (
        <div className="space-y-5">
          {warning && <p className="flex items-start gap-1.5 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200"><AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />{warning}</p>}

          <label className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
            <span>
              <span className="block text-[13px] font-medium text-ink">Save leads from this form</span>
              <span className="block text-[12px] text-ink-3">Turn off to ignore this form's leads (they're listed as skipped).</span>
            </span>
            <Switch checked={enabled} onCheckedChange={change((v) => setEnabled(Boolean(v)))} aria-label="Save leads from this form" />
          </label>

          <fieldset className="space-y-2">
            <legend className="text-[13px] font-semibold text-ink">Where each answer goes</legend>
            {!questions.length ? (
              <p className="text-[12.5px] text-ink-3">Facebook didn't return this form's questions. Leads still come in with the standard fields.</p>
            ) : (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {questions.map((q) => {
                  const value = targets[q.key] ?? "";
                  const id = `la-q-${q.key.replace(/[^A-Za-z0-9_-]/g, "_")}`;
                  return (
                    <li key={q.key} className="grid gap-2 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:items-center">
                      <label htmlFor={id} className="min-w-0">
                        <span className="block truncate text-[13px] text-ink" title={q.label}>{q.label}</span>
                        <span className="block truncate font-mono text-[11px] text-ink-4" title={q.key}>{q.key}</span>
                      </label>
                      <div>
                        <NativeSelect id={id} size="sm" value={value} onChange={change((e) => setTargets((t) => ({ ...t, [q.key]: e.target.value })))}>
                          {isMissingTarget(value, customFields) && <option value={value}>Deleted custom field</option>}
                          {groups.map((g) => (g.label ? (
                            <optgroup key={g.label} label={g.label}>{g.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>
                          ) : g.options.map((o) => <option key={o.value || "none"} value={o.value}>{o.label}</option>)))}
                        </NativeSelect>
                        {dups.has(q.key) && <p className="mt-1 text-[11.5px] text-amber-300">Another question already fills this field; the first answer wins.</p>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="text-[12px] text-ink-3">Every answer is also written to the contact's activity, and can be used in workflows as {"{{trigger.answers.<question key>}}"}. Email and phone never replace an existing contact's.</p>
          </fieldset>

          <Field label="Tags" hint="Comma separated. Added to every contact from this form.">
            <Input value={tagsText} onChange={change((e) => setTagsText(e.target.value))} placeholder="e.g. Facebook lead, Diwali offer" />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Create an opportunity in" hint="Skipped when the contact already has an open opportunity in that pipeline.">
              <NativeSelect value={pipelineId} onChange={change((e) => { setPipelineId(e.target.value); setStageId(""); })}>
                <option value="">Don't create an opportunity</option>
                {pipelineId && !pipeline && <option value={pipelineId}>Deleted pipeline</option>}
                {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </NativeSelect>
            </Field>
            {pipeline && (
              <Field label="Stage">
                <NativeSelect value={stageId} onChange={change((e) => setStageId(e.target.value))}>
                  <option value="">{pipeline.stages[0] ? `First stage (${pipeline.stages[0].name})` : "First stage"}</option>
                  {pipeline.stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
                </NativeSelect>
              </Field>
            )}
          </div>

          <section aria-labelledby="la-import" className="space-y-3 border-t border-line pt-4">
            <h3 id="la-import" className="text-[13px] font-semibold text-ink">Import past leads</h3>
            <p className="text-[12.5px] text-ink-3">
              Brings in leads this form received before it was connected (Facebook keeps them for 90 days). Leads already in the CRM are skipped, so running it again is safe.
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <Field label="From the last (days)" className="w-36">
                <Input type="number" min={1} max={MAX_IMPORT_DAYS} value={days} onChange={(e) => setDays(e.target.value)} disabled={importing} />
              </Field>
              <label className="flex items-center gap-2 pb-2 text-[12.5px] text-ink-2">
                <Checkbox checked={runWorkflows} onCheckedChange={(v) => setRunWorkflows(v === true)} disabled={importing} />
                Also start workflows for imported leads
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="outline" size="sm" onClick={runImport} disabled={importing || dirty || saving || !enabled}>
                {importing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />}
                {importing ? "Importing…" : "Import leads"}
              </Button>
              {dirty && <span className="text-[12px] text-ink-3">Save your changes first.</span>}
              {!dirty && !enabled && <span className="text-[12px] text-ink-3">Turn the form on to import its leads.</span>}
              {!dirty && enabled && !configured && !imp && <span className="text-[12px] text-ink-3">Imported leads use the settings above.</span>}
            </div>
            {imp && <p role="status" className="text-[12.5px] text-ink-2">{importSummary(imp)}</p>}
            {importing && <p className="text-[12px] text-ink-4">You can close this window: the import carries on in the background.</p>}
            {!runWorkflows && <p className="text-[12px] text-ink-4">Without workflows, new contacts from the import don't start "Contact created" or "Facebook lead form submitted" workflows, and don't notify your team one by one.</p>}
          </section>
        </div>
      )}
    </FormDialog>
  );
}
