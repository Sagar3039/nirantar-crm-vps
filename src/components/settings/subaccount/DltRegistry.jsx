import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { FileUp, Loader2, Pencil, Plus, Trash2, CheckCircle2, AlertTriangle, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Section, Field, NativeSelect, StatusPill, Toolbar, SearchInput, Pagination, EmptyState, FormDialog } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import {
  CATEGORIES, CATEGORY_KEYS, countVariables, entityIdProblem, findTemplate, headerProblem, normalizeCategory, parseDltCsv,
  sendTiming, splitHeaders, validateTemplate,
} from "@/lib/smsDlt";
import {
  getSmsSettings, listDltTemplates, saveDltRegistry, saveDltTemplate, deleteDltTemplate, importDltCsv, refreshSmsProvider,
} from "@/lib/smsProviderApi";
import { errorText } from "./api";

const PAGE_SIZE = 20;
const MAX_CSV_BYTES = 2 * 1024 * 1024;
const categoryLabel = (c) => CATEGORIES[normalizeCategory(c)]?.label || "No category";
const EMPTY_TEMPLATE = { id: null, name: "", template_id: "", category: "", content: "", headers: "", msg91_template_id: "", msg91_vars: "", active: true };

function TemplateDialog({ open, onOpenChange, initial, onSaved, accountId }) {
  const [form, setForm] = useState(EMPTY_TEMPLATE);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setErrors({});
    setForm(initial ? {
      ...EMPTY_TEMPLATE, ...initial,
      headers: (initial.headers || []).join(", "), msg91_vars: (initial.msg91_vars || []).join(", "), active: initial.active !== false,
    } : EMPTY_TEMPLATE);
  }, [open, initial]);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const vars = countVariables(form.content);

  const submit = async () => {
    const v = validateTemplate(form);
    setErrors(v.errors);
    if (!v.ok) return;
    setSaving(true);
    try {
      await saveDltTemplate(accountId, { ...v.value, id: form.id || undefined });
      toast.success("Template saved");
      onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(errorText(err, "Could not save the template."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={form.id ? "Edit DLT Template" : "Add DLT Template"}
      description="Copy it exactly as approved on your DLT portal, with {#var#} where the text may change."
      onSubmit={submit}
      submitText="Save Template"
      submitting={saving}
      size="lg"
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Name" hint="For you only. Defaults to the start of the text.">
          <Input value={form.name} onChange={set("name")} maxLength={100} />
        </Field>
        <Field label="DLT template ID" required error={errors.template_id}>
          <Input value={form.template_id} onChange={set("template_id")} inputMode="numeric" className="font-mono" placeholder="1107…" />
        </Field>
        <Field label="Category" required error={errors.category} hint={CATEGORIES[normalizeCategory(form.category)]?.hint} className="sm:col-span-2">
          <NativeSelect value={normalizeCategory(form.category) || ""} onChange={set("category")}>
            <option value="">Choose…</option>
            {CATEGORY_KEYS.map((k) => <option key={k} value={k}>{CATEGORIES[k].label}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Approved text" required error={errors.content} className="sm:col-span-2" hint={`${vars} variable${vars === 1 ? "" : "s"}. Each {#var#} can hold up to 30 characters when you send.`}>
          <Textarea rows={4} value={form.content} onChange={set("content")} placeholder="Dear {#var#}, your appointment on {#var#} is confirmed. - INASUITCASE" />
        </Field>
        <Field label="Sender headers" error={errors.headers} hint="The 6-character headers approved for this template, comma separated.">
          <Input value={form.headers} onChange={set("headers")} className="font-mono uppercase" placeholder="NIRNTR" />
        </Field>
        <Field label="MSG91 template ID" error={errors.msg91_template_id} hint="MSG91 → SMS → Templates. Needed to send with MSG91.">
          <Input value={form.msg91_template_id} onChange={set("msg91_template_id")} className="font-mono" spellCheck={false} />
        </Field>
        <Field label="MSG91 variable names" error={errors.msg91_vars} className="sm:col-span-2" hint={vars ? `In the order the {#var#} appear. Leave empty if your MSG91 template uses ${Array.from({ length: vars }, (_, i) => `##VAR${i + 1}##`).join(", ")}.` : "This template has no variables."}>
          <Input value={form.msg91_vars} onChange={set("msg91_vars")} className="font-mono" disabled={!vars} placeholder={vars ? Array.from({ length: vars }, (_, i) => `VAR${i + 1}`).join(", ") : ""} />
        </Field>
        <label className="flex items-center gap-2 text-[13px] text-ink-2 sm:col-span-2">
          <input type="checkbox" checked={form.active} onChange={set("active")} className="h-4 w-4 accent-[#2563eb]" />
          Active (inactive templates are never used to send)
        </label>
      </div>
    </FormDialog>
  );
}

function ImportDialog({ open, onOpenChange, accountId, entityId, onDone }) {
  const [file, setFile] = useState(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setFile(null); setText(""); } }, [open]);
  const preview = useMemo(() => (text ? parseDltCsv(text) : null), [text]);

  const pick = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > MAX_CSV_BYTES) {
      toast.error("The file is larger than 2 MB. Export only the approved templates.");
      return;
    }
    setFile(f);
    setText(await f.text());
  };

  const submit = async () => {
    setBusy(true);
    try {
      const r = await importDltCsv(accountId, text);
      toast.success(`Imported: ${r.added} added, ${r.updated} updated${r.unchanged ? `, ${r.unchanged} unchanged` : ""}${r.skipped?.length ? `, ${r.skipped.length} skipped` : ""}.`);
      if (r.warning) toast.warning(r.warning, { duration: 10000 });
      onDone();
      onOpenChange(false);
    } catch (err) {
      toast.error(errorText(err, "Could not import the file."));
    } finally {
      setBusy(false);
    }
  };

  const otherEntity = preview?.entityIds?.length && entityId && !preview.entityIds.includes(entityId) ? preview.entityIds[0] : null;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Import DLT Templates"
      description="Export your approved templates from your DLT portal (Jio, Vi, Airtel, BSNL or Tata) as CSV and choose the file."
      onSubmit={submit}
      submitText={preview?.templates?.length ? `Import ${preview.templates.length} Template${preview.templates.length === 1 ? "" : "s"}` : "Import"}
      submitting={busy}
      submitDisabled={!preview?.templates?.length}
      size="lg"
    >
      <div className="space-y-4">
        <Field label="CSV file" hint="Existing templates with the same DLT ID are updated; their MSG91 link is kept unless the file has an “MSG91 Template ID” column.">
          <Input type="file" accept=".csv,text/csv" onChange={pick} />
        </Field>
        {file && preview?.error && <p role="alert" className="text-[12.5px] text-red-300">{preview.error}</p>}
        {preview && !preview.error && (
          <div className="space-y-2 text-[12.5px]">
            <p className="text-ink-2">
              {preview.templates.length} approved template{preview.templates.length === 1 ? "" : "s"} found
              {preview.skipped.length ? `, ${preview.skipped.length} row${preview.skipped.length === 1 ? "" : "s"} skipped` : ""}.
            </p>
            <p className="text-ink-3">Columns used: {Object.entries(preview.columns).map(([k, v]) => `${v} (${k.replace(/_/g, " ")})`).join(", ")}</p>
            {otherEntity && <p className="text-amber-300">This file is for entity ID {otherEntity}, but this sub-account’s entity ID is {entityId}.</p>}
            {preview.skipped.length > 0 && (
              <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-line bg-surface-2 p-2.5 text-ink-3">
                {preview.skipped.slice(0, 50).map((s) => <li key={`${s.line}-${s.reason}`}>Line {s.line}: {s.reason}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>
    </FormDialog>
  );
}

function MessageCheck({ templates }) {
  const [text, setText] = useState("");
  const r = useMemo(() => (text.trim() ? findTemplate(text, templates) : null), [text, templates]);
  const timing = r?.ok ? sendTiming(r.template.category, new Date()) : null;
  return (
    <Section title="Check a Message" description="Paste an SMS to see which approved template it matches, exactly as the send check does.">
      <Textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label="Message to check" placeholder="Dear Ravi, your appointment on 21 Nov is confirmed. - INASUITCASE" />
      {r && (
        <div role="status" className="mt-3 text-[12.5px]">
          {r.ok ? (
            <>
              <p className="flex items-center gap-1.5 text-emerald-300"><CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />Matches “{r.template.name || r.template.template_id}” ({categoryLabel(r.template.category)}, DLT ID {r.template.template_id}).</p>
              {r.values.length > 0 && <p className="mt-1 text-ink-3">Variables: {r.values.map((v, i) => `${i + 1}: “${v}”`).join(" · ")}</p>}
              {!r.template.msg91_template_id && <p className="mt-1 text-amber-300">Not linked to an MSG91 template yet, so it cannot be sent.</p>}
              {timing && !timing.now && <p className="mt-1 text-amber-300">{timing.reason}</p>}
            </>
          ) : (
            <p className="flex items-start gap-1.5 text-amber-300"><AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />{r.message}</p>
          )}
        </div>
      )}
    </Section>
  );
}

/**
 * Compliance → India (DLT): the sub-account's DLT entity (PE) ID, its registered sender headers and its approved
 * content templates (added by hand or imported from the DLT portal's CSV export). SMS sent through MSG91 must match
 * one of these templates (functions/src/sms/routing.js). Stored on the server (DltRegistry / DltTemplate) through the
 * smsSettings callable; admins only.
 */
export default function DltRegistry({ accountId, canEdit }) {
  const [status, setStatus] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [loadError, setLoadError] = useState("");
  const [entityId, setEntityId] = useState("");
  const [headers, setHeaders] = useState("");
  const [regErrors, setRegErrors] = useState({});
  const [savingReg, setSavingReg] = useState(false);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState(null); // null = closed, {} = new, template = edit
  const [importing, setImporting] = useState(false);

  const load = useCallback(async () => {
    try {
      const [s, list] = await Promise.all([
        getSmsSettings(accountId, { includeTemplates: !canEdit }),
        canEdit ? listDltTemplates(accountId) : Promise.resolve(null),
      ]);
      setStatus(s);
      setTemplates(list ? list.templates : s.templates || []);
      setEntityId(s.dlt?.entity_id || "");
      setHeaders((s.dlt?.headers || []).join(", "));
      setLoadError("");
    } catch (err) {
      setLoadError(errorText(err, "Could not load the DLT registry."));
    }
  }, [accountId, canEdit]);
  useEffect(() => { load(); }, [load]);

  const changed = () => { load(); refreshSmsProvider(accountId); };

  const saveRegistry = async (e) => {
    e.preventDefault();
    const list = splitHeaders(headers);
    const errs = {};
    const ep = entityIdProblem(entityId);
    if (ep) errs.entity = ep;
    const hp = list.map(headerProblem).find(Boolean);
    if (hp) errs.headers = hp;
    setRegErrors(errs);
    if (Object.keys(errs).length) return;
    setSavingReg(true);
    try {
      await saveDltRegistry(accountId, { entityId, headers: list });
      toast.success("DLT details saved");
      changed();
    } catch (err) {
      toast.error(errorText(err, "Could not save the DLT details."));
    } finally {
      setSavingReg(false);
    }
  };

  const remove = async (t) => {
    const ok = await confirmAction({
      title: "Delete this template?",
      description: `“${t.name || t.template_id}” is removed from this sub-account. SMS that match only this template will no longer send. It stays approved on your DLT portal; you can add it again.`,
      confirmText: "Delete Template",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deleteDltTemplate(accountId, t.id);
      toast.success("Template deleted");
      changed();
    } catch (err) {
      toast.error(errorText(err, "Could not delete the template."));
    }
  };

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? templates.filter((t) => `${t.name} ${t.template_id} ${t.content} ${(t.headers || []).join(" ")}`.toLowerCase().includes(s)) : templates;
  }, [q, templates]);
  useEffect(() => { setPage(1); }, [q]);
  const shown = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const active = useMemo(() => templates.filter((t) => t.active !== false), [templates]);

  if (loadError) {
    return (
      <Section>
        <p role="alert" className="text-[13px] text-red-300">{loadError}</p>
        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={load}>Try Again</Button>
      </Section>
    );
  }
  if (!status) return <Section><p className="text-[13px] text-ink-3">Loading…</p></Section>;
  const isMsg91 = status.provider === "msg91";
  const linked = active.filter((t) => t.msg91_template_id).length;

  return (
    <div className="space-y-6">
      <Section
        title="India SMS Registration (DLT)"
        actions={<StatusPill tone={status.dlt?.entity_id && active.length ? "green" : "amber"}>{status.dlt?.entity_id && active.length ? "Ready" : "Incomplete"}</StatusPill>}
      >
        <p className="text-[13px] text-ink-2">
          Indian carriers block business SMS that are not registered on DLT. Register your business (entity), your sender headers and
          every message template on an operator&apos;s DLT portal, then add the same details here. Each SMS sent through MSG91 is checked
          against these templates first; one that matches none is not sent.
        </p>
        <p className="mt-2 text-[12.5px] text-ink-3">
          {isMsg91 ? "This sub-account sends SMS through MSG91." : "This sub-account sends SMS through Twilio, so these templates are not used yet."}{" "}
          <Link className="text-blue-300 hover:text-blue-200" to={`/account/${accountId}/settings-account?tab=sms-provider`}>SMS Provider settings</Link>
        </p>
      </Section>

      <form onSubmit={saveRegistry}>
        <Section title="Entity and Sender Headers" description="From your DLT portal profile (Entity / PE ID) and its approved headers.">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Entity (PE) ID" required error={regErrors.entity}>
              <Input value={entityId} onChange={(e) => setEntityId(e.target.value)} inputMode="numeric" className="font-mono" placeholder="1201…" disabled={!canEdit} />
            </Field>
            <Field label="Sender headers" error={regErrors.headers} hint="6 letters for transactional and service SMS, 6 digits for promotional. Comma separated.">
              <Input value={headers} onChange={(e) => setHeaders(e.target.value)} className="font-mono uppercase" placeholder="NIRNTR, 123456" disabled={!canEdit} />
            </Field>
          </div>
          {canEdit && (
            <div className="mt-4 flex justify-end">
              <Button type="submit" size="sm" disabled={savingReg}>
                {savingReg && <Loader2 aria-hidden="true" className="animate-spin" />}
                {savingReg ? "Saving…" : "Save"}
              </Button>
            </div>
          )}
        </Section>
      </form>

      <Section
        flush
        title="Approved Templates"
        description={`${active.length} active, ${linked} linked to MSG91.`}
        actions={canEdit ? (
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => setImporting(true)}><FileUp aria-hidden="true" />Import CSV</Button>
            <Button type="button" size="sm" onClick={() => setEditing({})}><Plus aria-hidden="true" />Add Template</Button>
          </>
        ) : null}
      >
        {templates.length === 0 ? (
          <EmptyState icon={ScrollText} compact title="No templates yet" body="Import the CSV export of your approved templates from your DLT portal, or add them one by one." />
        ) : (
          <>
            <div className="border-t border-line px-5 py-3">
              <Toolbar><SearchInput value={q} onChange={(v) => setQ(v)} placeholder="Search by name, ID or text" aria-label="Search templates" className="w-full sm:w-72" /></Toolbar>
            </div>
            {shown.length === 0 ? (
              <p className="border-t border-line px-5 py-6 text-[13px] text-ink-3">No template matches your search.</p>
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {shown.map((t) => (
                  <li key={t.id} className="flex items-start gap-3 px-5 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13.5px] font-medium text-ink">{t.name || t.template_id}</span>
                        <StatusPill dot={false}>{categoryLabel(t.category)}</StatusPill>
                        {t.active === false && <StatusPill tone="neutral" dot={false}>Inactive</StatusPill>}
                        {t.msg91_template_id ? <StatusPill tone="green" dot={false}>MSG91 linked</StatusPill> : <StatusPill tone="amber" dot={false}>Not linked to MSG91</StatusPill>}
                      </div>
                      <p className="mt-0.5 font-mono text-[11.5px] text-ink-3">{t.template_id}{t.headers?.length ? ` · ${t.headers.join(", ")}` : ""}</p>
                      <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-[12.5px] text-ink-2">{t.content}</p>
                    </div>
                    {canEdit && (
                      <div className="flex shrink-0 items-center gap-1">
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={`Edit ${t.name || t.template_id}`} onClick={() => setEditing(t)}><Pencil aria-hidden="true" /></Button>
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={`Delete ${t.name || t.template_id}`} onClick={() => remove(t)}><Trash2 aria-hidden="true" /></Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {filtered.length > PAGE_SIZE && <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onPageChange={setPage} />}
          </>
        )}
      </Section>

      {active.length > 0 && <MessageCheck templates={active} />}

      <TemplateDialog open={editing !== null} onOpenChange={(v) => { if (!v) setEditing(null); }} initial={editing && editing.id ? editing : null} onSaved={changed} accountId={accountId} />
      <ImportDialog open={importing} onOpenChange={setImporting} accountId={accountId} entityId={status.dlt?.entity_id || ""} onDone={changed} />
    </div>
  );
}
