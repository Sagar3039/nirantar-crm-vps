import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { FileUp, Loader2, Pencil, Plus, Trash2, CheckCircle2, AlertTriangle, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SkeletonForm, SkeletonLines } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Section, Field, NativeSelect, StatusPill, Toolbar, SearchInput, Pagination, EmptyState, FormDialog } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import {
  CATEGORY_KEYS, countVariables, entityIdProblem, findTemplate, headerProblem, normalizeCategory, parseDltCsv,
  sendTiming, splitHeaders, validateTemplate,
} from "@/lib/smsDlt";
import {
  getSmsSettings, listDltTemplates, saveDltRegistry, saveDltTemplate, deleteDltTemplate, importDltCsv, refreshSmsProvider,
} from "@/lib/smsProviderApi";
import { dltCategoryHint, dltCategoryLabel } from "@/lib/smsDltText";
import { errorText } from "./api";
import { useTranslation } from "@/i18n/react";

const PAGE_SIZE = 20;
const MAX_CSV_BYTES = 2 * 1024 * 1024;
const categoryLabel = (c, t) => dltCategoryLabel(c) || t("dlt.no_category");
const EMPTY_TEMPLATE = { id: null, name: "", template_id: "", category: "", content: "", headers: "", msg91_template_id: "", msg91_vars: "", active: true };

function TemplateDialog({ open, onOpenChange, initial, onSaved, accountId }) {
  const { t } = useTranslation("settings");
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
      toast.success(t("dlt.template.saved"));
      onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(errorText(err, t("dlt.template.save_failed")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={form.id ? t("dlt.template.edit_title") : t("dlt.template.add_title")}
      description={t("dlt.template.description")}
      onSubmit={submit}
      submitText={t("dlt.template.save")}
      submitting={saving}
      size="lg"
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t("dlt.template.name")} hint={t("dlt.template.name_hint")}>
          <Input value={form.name} onChange={set("name")} maxLength={100} />
        </Field>
        <Field label={t("dlt.template.template_id")} required error={errors.template_id}>
          <Input value={form.template_id} onChange={set("template_id")} inputMode="numeric" className="font-mono" placeholder="1107…" />
        </Field>
        <Field label={t("dlt.template.category")} required error={errors.category} hint={dltCategoryHint(form.category) || undefined} className="sm:col-span-2">
          <NativeSelect value={normalizeCategory(form.category) || ""} onChange={set("category")}>
            <option value="">{t("dlt.template.choose")}</option>
            {CATEGORY_KEYS.map((k) => <option key={k} value={k}>{dltCategoryLabel(k)}</option>)}
          </NativeSelect>
        </Field>
        <Field label={t("dlt.template.content")} required error={errors.content} className="sm:col-span-2" hint={t("dlt.template.content_hint", { count: vars })}>
          <Textarea rows={4} value={form.content} onChange={set("content")} placeholder={t("dlt.template.content_placeholder")} />
        </Field>
        <Field label={t("dlt.template.headers")} error={errors.headers} hint={t("dlt.template.headers_hint")}>
          <Input value={form.headers} onChange={set("headers")} className="font-mono uppercase" placeholder="NIRNTR" />
        </Field>
        <Field label={t("dlt.template.msg91_id")} error={errors.msg91_template_id} hint={t("dlt.template.msg91_id_hint")}>
          <Input value={form.msg91_template_id} onChange={set("msg91_template_id")} className="font-mono" spellCheck={false} />
        </Field>
        <Field label={t("dlt.template.msg91_vars")} error={errors.msg91_vars} className="sm:col-span-2" hint={vars ? t("dlt.template.msg91_vars_hint", { vars: Array.from({ length: vars }, (_, i) => `##VAR${i + 1}##`).join(", ") }) : t("dlt.template.no_vars")}>
          <Input value={form.msg91_vars} onChange={set("msg91_vars")} className="font-mono" disabled={!vars} placeholder={vars ? Array.from({ length: vars }, (_, i) => `VAR${i + 1}`).join(", ") : ""} />
        </Field>
        <label className="flex items-center gap-2 text-[13px] text-ink-2 sm:col-span-2">
          <input type="checkbox" checked={form.active} onChange={set("active")} className="h-4 w-4 accent-[#2563eb]" />
          {t("dlt.template.active")}
        </label>
      </div>
    </FormDialog>
  );
}

function ImportDialog({ open, onOpenChange, accountId, entityId, onDone }) {
  const { t } = useTranslation("settings");
  const [file, setFile] = useState(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setFile(null); setText(""); } }, [open]);
  const preview = useMemo(() => (text ? parseDltCsv(text) : null), [text]);

  const pick = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > MAX_CSV_BYTES) {
      toast.error(t("dlt.import.too_large"));
      return;
    }
    setFile(f);
    setText(await f.text());
  };

  const submit = async () => {
    setBusy(true);
    try {
      const r = await importDltCsv(accountId, text);
      toast.success(t("dlt.import.done", {
        added: r.added,
        updated: r.updated,
        extra: `${r.unchanged ? `, ${t("dlt.import.unchanged", { n: r.unchanged })}` : ""}${r.skipped?.length ? `, ${t("dlt.import.skipped", { n: r.skipped.length })}` : ""}`,
      }));
      if (r.warning) toast.warning(r.warning, { duration: 10000 });
      onDone();
      onOpenChange(false);
    } catch (err) {
      toast.error(errorText(err, t("dlt.import.failed")));
    } finally {
      setBusy(false);
    }
  };

  const otherEntity = preview?.entityIds?.length && entityId && !preview.entityIds.includes(entityId) ? preview.entityIds[0] : null;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("dlt.import.title")}
      description={t("dlt.import.description")}
      onSubmit={submit}
      submitText={preview?.templates?.length ? t("dlt.import.submit_count", { count: preview.templates.length }) : t("dlt.import.submit")}
      submitting={busy}
      submitDisabled={!preview?.templates?.length}
      size="lg"
    >
      <div className="space-y-4">
        <Field label={t("dlt.import.file")} hint={t("dlt.import.file_hint")}>
          <Input type="file" accept=".csv,text/csv" onChange={pick} />
        </Field>
        {file && preview?.error && <p role="alert" className="text-[12.5px] text-red-300">{preview.error}</p>}
        {preview && !preview.error && (
          <div className="space-y-2 text-[12.5px]">
            <p className="text-ink-2">
              {t("dlt.import.found", { count: preview.templates.length })}
              {preview.skipped.length ? `, ${t("dlt.import.rows_skipped", { count: preview.skipped.length })}` : ""}.
            </p>
            <p className="text-ink-3">{t("dlt.import.columns", { columns: Object.entries(preview.columns).map(([k, v]) => `${v} (${k.replace(/_/g, " ")})`).join(", ") })}</p>
            {otherEntity && <p className="text-amber-300">{t("dlt.import.other_entity", { other: otherEntity, entity: entityId })}</p>}
            {preview.skipped.length > 0 && (
              <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-line bg-surface-2 p-2.5 text-ink-3">
                {preview.skipped.slice(0, 50).map((s) => <li key={`${s.line}-${s.reason}`}>{t("dlt.import.line", { line: s.line, reason: s.reason })}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>
    </FormDialog>
  );
}

function MessageCheck({ templates }) {
  const { t } = useTranslation("settings");
  const [text, setText] = useState("");
  const r = useMemo(() => (text.trim() ? findTemplate(text, templates) : null), [text, templates]);
  const timing = r?.ok ? sendTiming(r.template.category, new Date()) : null;
  return (
    <Section title={t("dlt.check.title")} description={t("dlt.check.description")}>
      <Textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label={t("dlt.check.label")} placeholder={t("dlt.check.placeholder")} />
      {r && (
        <div role="status" className="mt-3 text-[12.5px]">
          {r.ok ? (
            <>
              <p className="flex items-center gap-1.5 text-emerald-300"><CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />{t("dlt.check.matches", { name: r.template.name || r.template.template_id, category: categoryLabel(r.template.category, t), id: r.template.template_id })}</p>
              {r.values.length > 0 && <p className="mt-1 text-ink-3">{t("dlt.check.variables", { values: r.values.map((v, i) => `${i + 1}: “${v}”`).join(" · ") })}</p>}
              {!r.template.msg91_template_id && <p className="mt-1 text-amber-300">{t("dlt.check.not_linked")}</p>}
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
  const { t } = useTranslation("settings");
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
      setLoadError(errorText(err, t("dlt.load_failed")));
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
      toast.success(t("dlt.registry_saved"));
      changed();
    } catch (err) {
      toast.error(errorText(err, t("dlt.registry_save_failed")));
    } finally {
      setSavingReg(false);
    }
  };

  const remove = async (tpl) => {
    const ok = await confirmAction({
      title: t("dlt.delete_title"),
      description: t("dlt.delete_body", { name: tpl.name || tpl.template_id }),
      confirmText: t("dlt.delete"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deleteDltTemplate(accountId, tpl.id);
      toast.success(t("dlt.deleted"));
      changed();
    } catch (err) {
      toast.error(errorText(err, t("dlt.delete_failed")));
    }
  };

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? templates.filter((tpl) => `${tpl.name} ${tpl.template_id} ${tpl.content} ${(tpl.headers || []).join(" ")}`.toLowerCase().includes(s)) : templates;
  }, [q, templates]);
  useEffect(() => { setPage(1); }, [q]);
  const shown = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const active = useMemo(() => templates.filter((tpl) => tpl.active !== false), [templates]);

  if (loadError) {
    return (
      <Section>
        <p role="alert" className="text-[13px] text-red-300">{loadError}</p>
        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={load}>{t("dlt.try_again")}</Button>
      </Section>
    );
  }
  if (!status) {
    return (
      <div className="space-y-6">
        <Section title={t("dlt.title")}><SkeletonLines lines={3} label={t("common:status.loading")} /></Section>
        <Section title={t("dlt.registry_title")} description={t("dlt.registry_description")}>
          <SkeletonForm fields={2} cols={2} label={t("common:status.loading")} />
        </Section>
      </div>
    );
  }
  const isMsg91 = status.provider === "msg91";
  const linked = active.filter((tpl) => tpl.msg91_template_id).length;

  return (
    <div className="space-y-6">
      <Section
        title={t("dlt.title")}
        actions={<StatusPill tone={status.dlt?.entity_id && active.length ? "green" : "amber"}>{status.dlt?.entity_id && active.length ? t("dlt.ready") : t("dlt.incomplete")}</StatusPill>}
      >
        <p className="text-[13px] text-ink-2">
          {t("dlt.intro")}
        </p>
        <p className="mt-2 text-[12.5px] text-ink-3">
          {isMsg91 ? t("dlt.via_msg91") : t("dlt.via_twilio")}{" "}
          <Link className="text-blue-300 hover:text-blue-200" to={`/account/${accountId}/settings-account?tab=sms-provider`}>{t("dlt.provider_link")}</Link>
        </p>
      </Section>

      <form onSubmit={saveRegistry}>
        <Section title={t("dlt.registry_title")} description={t("dlt.registry_description")}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={t("dlt.entity_id")} required error={regErrors.entity}>
              <Input value={entityId} onChange={(e) => setEntityId(e.target.value)} inputMode="numeric" className="font-mono" placeholder="1201…" disabled={!canEdit} />
            </Field>
            <Field label={t("dlt.template.headers")} error={regErrors.headers} hint={t("dlt.headers_hint")}>
              {/* i18n-ignore */}
              <Input value={headers} onChange={(e) => setHeaders(e.target.value)} className="font-mono uppercase" placeholder="NIRNTR, 123456" disabled={!canEdit} />
            </Field>
          </div>
          {canEdit && (
            <div className="mt-4 flex justify-end">
              <Button type="submit" size="sm" disabled={savingReg}>
                {savingReg && <Loader2 aria-hidden="true" className="animate-spin" />}
                {savingReg ? t("common:status.saving") : t("common:actions.save")}
              </Button>
            </div>
          )}
        </Section>
      </form>

      <Section
        flush
        title={t("dlt.templates_title")}
        description={t("dlt.templates_summary", { active: active.length, linked })}
        actions={canEdit ? (
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => setImporting(true)}><FileUp aria-hidden="true" />{t("dlt.import_csv")}</Button>
            <Button type="button" size="sm" onClick={() => setEditing({})}><Plus aria-hidden="true" />{t("dlt.add_template")}</Button>
          </>
        ) : null}
      >
        {templates.length === 0 ? (
          <EmptyState icon={ScrollText} compact title={t("dlt.empty_title")} body={t("dlt.empty_body")} />
        ) : (
          <>
            <div className="border-t border-line px-5 py-3">
              <Toolbar><SearchInput value={q} onChange={(v) => setQ(v)} placeholder={t("dlt.search_placeholder")} aria-label={t("dlt.search_label")} className="w-full sm:w-72" /></Toolbar>
            </div>
            {shown.length === 0 ? (
              <p className="border-t border-line px-5 py-6 text-[13px] text-ink-3">{t("dlt.no_match")}</p>
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {shown.map((tpl) => (
                  <li key={tpl.id} className="flex items-start gap-3 px-5 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13.5px] font-medium text-ink">{tpl.name || tpl.template_id}</span>
                        <StatusPill dot={false}>{categoryLabel(tpl.category, t)}</StatusPill>
                        {tpl.active === false && <StatusPill tone="neutral" dot={false}>{t("dlt.inactive")}</StatusPill>}
                        {tpl.msg91_template_id ? <StatusPill tone="green" dot={false}>{t("dlt.linked")}</StatusPill> : <StatusPill tone="amber" dot={false}>{t("dlt.not_linked")}</StatusPill>}
                      </div>
                      <p className="mt-0.5 font-mono text-[11.5px] text-ink-3">{tpl.template_id}{tpl.headers?.length ? ` · ${tpl.headers.join(", ")}` : ""}</p>
                      <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-[12.5px] text-ink-2">{tpl.content}</p>
                    </div>
                    {canEdit && (
                      <div className="flex shrink-0 items-center gap-1">
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={t("dlt.edit_label", { name: tpl.name || tpl.template_id })} onClick={() => setEditing(tpl)}><Pencil aria-hidden="true" /></Button>
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={t("dlt.delete_label", { name: tpl.name || tpl.template_id })} onClick={() => remove(tpl)}><Trash2 aria-hidden="true" /></Button>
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
