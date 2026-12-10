/**
 * "Import from HubSpot" (Contacts > Import and Settings > Import data): connect the sub-account's HubSpot with a
 * private app access token, choose what to import, map its properties to our fields, and start. The import runs on
 * the server (server/src/hubspot) and shows its progress under Bulk Actions.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Building2, CircleDollarSign, Loader2, Plus, Users, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FormDialog, NativeSelect, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import FieldPicker from "@/components/import/FieldPicker";
import TagSuggestInput from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import { scopedList } from "@/lib/accountDocs";
import { contactImportFields } from "@/lib/contactImportModel";
import { customFieldLabel, customFieldObject, customFieldTypeLabel } from "@/lib/customFieldValues";
import { saveCustomField } from "@/lib/customSchema";
import { userErrorMessage } from "@/lib/errorMessage";
import {
  connectHubspot, customFieldTypeFor, defaultStages, disconnectHubspot, hubspotOverview, hubspotStatus, listedProperties, startHubspotImport,
} from "@/lib/hubspotImportModel";
import { pgListPipelines } from "@/lib/opportunitiesApi";
import { addTagsCaseInsensitive } from "@/utils/validation";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const OBJECTS = [
  { id: "contacts", icon: Users, cf: "Contact" },
  { id: "companies", icon: Building2, cf: "Business" },
  { id: "deals", icon: CircleDollarSign, cf: "Opportunity" },
];
const SCOPES = "crm.objects.contacts.read, crm.objects.companies.read, crm.objects.deals.read, crm.schemas.contacts.read, crm.schemas.companies.read, crm.schemas.deals.read"; // i18n-ignore: HubSpot's names
const STEPS = ["objects", "map", "options"];

function Check({ checked, onChange, disabled, children, hint }) {
  return (
    <label className={`flex items-start gap-2.5 text-[13px] text-ink-2 ${disabled ? "opacity-60" : "cursor-pointer"}`}>
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-primary" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {children}
        {hint ? <span className="block text-[12px] text-ink-3">{hint}</span> : null}
      </span>
    </label>
  );
}

export default function HubSpotImport({ accountId, open, onOpenChange, onStarted }) {
  const { t } = useTranslation("contacts");
  const [status, setStatus] = useState(null); // { connected, portal_id, can_connect }
  const [overview, setOverview] = useState(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState("");
  const [step, setStep] = useState("objects");

  const [picked, setPicked] = useState({ contacts: true, companies: false, deals: false });
  const [links, setLinks] = useState(true);
  const [mapping, setMapping] = useState({});
  const [tab, setTab] = useState("contacts");
  const [query, setQuery] = useState("");
  const [customFields, setCustomFields] = useState([]);
  const [pipelines, setPipelines] = useState([]);
  const [pipelineId, setPipelineId] = useState("");
  const [stages, setStages] = useState({});
  const [mode, setMode] = useState("create_update");
  const [tags, setTags] = useState([]);
  const [tagText, setTagText] = useState("");
  const [listOn, setListOn] = useState(false);
  const [listName, setListName] = useState("");
  const [skipWorkflows, setSkipWorkflows] = useState(true);
  const [consent, setConsent] = useState(false);
  const { tags: savedTags } = useAccountTags(open ? accountId : null);

  const loadFields = useCallback(() => scopedList("CustomField", accountId).then(setCustomFields).catch(() => {}), [accountId]);

  const loadOverview = useCallback(async () => {
    setProblem("");
    setOverview(null);
    try {
      const o = await hubspotOverview(accountId);
      setOverview(o);
      setMapping(Object.fromEntries(OBJECTS.map(({ id }) => [id, { ...(o.objects[id]?.mapping || {}) }])));
      setPicked((p) => Object.fromEntries(OBJECTS.map(({ id }) => [id, p[id] && !o.objects[id]?.missing_scope])));
    } catch (e) {
      setProblem(userErrorMessage(e) || t("hubspot.load_failed"));
    }
  }, [accountId, t]);

  useEffect(() => {
    if (!open || !accountId) return;
    setStep("objects");
    setStatus(null);
    setProblem("");
    setConsent(false);
    hubspotStatus(accountId)
      .then((s) => {
        setStatus(s);
        if (s.connected) loadOverview();
      })
      .catch((e) => setProblem(userErrorMessage(e) || t("hubspot.load_failed")));
    loadFields();
  }, [open, accountId, loadOverview, loadFields, t]);

  // The sub-account's pipelines, once deals are to be imported.
  useEffect(() => {
    if (!open || !picked.deals || pipelines.length) return;
    pgListPipelines(accountId).then((list) => {
      setPipelines(list);
      setPipelineId((id) => id || list.find((p) => p.is_default)?.id || list[0]?.id || "");
    }).catch((e) => toast.error(userErrorMessage(e)));
  }, [open, picked.deals, pipelines.length, accountId]);
  const pipeline = pipelines.find((p) => p.id === pipelineId);
  useEffect(() => {
    if (pipeline && overview) setStages(defaultStages(overview.pipelines, pipeline.stages || []));
  }, [pipeline, overview]);

  const chosen = OBJECTS.filter(({ id }) => picked[id]).map(({ id }) => id);
  const active = chosen.includes(tab) ? tab : chosen[0];

  // Where the properties of the object on screen can go.
  const fields = useMemo(() => {
    const keys = new Set(overview?.objects[active]?.fields || []);
    if (active === "contacts") return contactImportFields(customFields).filter((f) => f.custom || keys.has(f.key));
    const cfObject = OBJECTS.find((o) => o.id === active)?.cf;
    return [
      ...[...keys].map((key) => ({ key, label: t(`hubspot.fields.${active}.${key}`), group: t("hubspot.standard_fields"), typeLabel: "" })),
      ...customFields.filter((cf) => customFieldObject(cf) === cfObject).map((cf) => ({ key: `cf:${cf.id}`, label: customFieldLabel(cf), group: t("hubspot.custom_fields"), typeLabel: customFieldTypeLabel(cf), custom: cf })),
    ];
  }, [overview, active, customFields, t]);
  const properties = useMemo(() => overview?.objects[active]?.properties || [], [overview, active]);
  const map = useMemo(() => mapping[active] || {}, [mapping, active]);
  const usedBy = useMemo(() => new Map(Object.entries(map).filter(([, to]) => to).map(([name, to]) => [to, properties.find((p) => p.name === name)?.label || name])), [map, properties]);
  const listed = useMemo(() => listedProperties(properties, map, query), [properties, map, query]);
  const setTarget = (name, to) => setMapping((m) => ({ ...m, [active]: { ...m[active], [name]: to } }));

  const work = async (fn) => {
    setBusy(true);
    try {
      return await fn();
    } catch (e) {
      toast.error(userErrorMessage(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const createField = (property) => work(async () => {
    const record = await saveCustomField({
      accountId,
      data: { field_name: property.label, object_type: OBJECTS.find((o) => o.id === active).cf, folder: "", field_type: customFieldTypeFor(property), options: property.options || [] },
    });
    await loadFields();
    if (record?.id) setTarget(property.name, `cf:${record.id}`);
    toast.success(t("hubspot.field_created", { name: property.label }));
  });

  const connect = () => work(async () => {
    const s = await connectHubspot(accountId, token.trim());
    setToken("");
    setStatus((old) => ({ ...old, ...s }));
    loadOverview();
  });

  const disconnect = async () => {
    if (!(await confirmAction({ title: t("hubspot.disconnect_title"), description: t("hubspot.disconnect_body"), confirmText: t("hubspot.disconnect"), danger: true }))) return;
    await work(async () => {
      await disconnectHubspot(accountId);
      setStatus((s) => ({ can_connect: s?.can_connect, connected: false }));
      setOverview(null);
      setStep("objects");
    });
  };

  const start = () => work(async () => {
    const r = await startHubspotImport(accountId, {
      objects: chosen, mapping, mode, links: links && picked.contacts, tags, skip_workflows: skipWorkflows,
      smart_list: listOn && picked.contacts ? listName.trim() : "", ...(picked.deals ? { pipeline_id: pipelineId, stages } : {}),
    });
    toast.success(t("hubspot.started"));
    onOpenChange(false);
    onStarted?.(r);
  });

  const connecting = status && !status.connected;
  const at = STEPS.indexOf(step);
  const submit = () => {
    if (connecting) connect();
    else if (step === "options") start();
    else setStep(STEPS[at + 1]);
  };
  const ready = connecting ? status.can_connect && token.trim()
    : overview && chosen.length > 0 && (step !== "map" || !picked.deals || (pipelineId && Object.values(stages).some(Boolean)))
      && (step !== "options" || (consent && (!listOn || listName.trim())));

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="xl"
      title={t("hubspot.title")}
      description={status?.connected ? t(`hubspot.steps.${step}`, { n: at + 1, total: STEPS.length }) : t("hubspot.description")}
      onSubmit={submit}
      submitText={connecting ? t("hubspot.connect") : step === "options" ? t("hubspot.start") : t("hubspot.next")}
      submitting={busy}
      submitDisabled={!ready}
      footerStart={status?.connected && at > 0 ? <Button type="button" variant="ghost" onClick={() => setStep(STEPS[at - 1])}>{t("hubspot.back")}</Button> : null}
    >
      {problem ? (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2 text-[13px] text-red-300">
          <span className="flex-1">{problem}</span>
          {status?.connected ? <Button type="button" size="sm" variant="outline" onClick={loadOverview}>{t("hubspot.retry")}</Button> : null}
        </div>
      ) : null}

      {!status && !problem ? <Loading text={t("hubspot.loading")} /> : null}

      {connecting ? (
        status.can_connect ? (
          <div className="space-y-4">
            <ol className="list-decimal space-y-1 pl-5 text-[13px] text-ink-2">
              <li>{t("hubspot.how.app")}</li>
              <li>{t("hubspot.how.scopes")} <span className="break-words font-mono text-[12px] text-ink-3">{SCOPES}</span></li>
              <li>{t("hubspot.how.token")}</li>
            </ol>
            <Field label={t("hubspot.token")} hint={t("hubspot.token_hint")}>
              <Input type="password" autoComplete="new-password" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} />
            </Field>
          </div>
        ) : <p className="text-[13px] text-ink-2">{t("hubspot.ask_admin")}</p>
      ) : null}

      {status?.connected ? (
        <div className="mb-4 flex flex-wrap items-center gap-3 text-[12.5px] text-ink-3">
          <StatusPill tone="green">{t("hubspot.connected")}</StatusPill>
          <span>{t("hubspot.portal", { id: status.portal_id })}</span>
          {status.can_connect ? <Button type="button" size="sm" variant="ghost" className="ml-auto" disabled={busy} onClick={disconnect}>{t("hubspot.disconnect")}</Button> : null}
        </div>
      ) : null}
      {status?.connected && !overview && !problem ? <Loading text={t("hubspot.reading")} /> : null}

      {overview && step === "objects" ? (
        <div className="space-y-4">
          {OBJECTS.map(({ id, icon: Icon }) => {
            const o = overview.objects[id] || {};
            return (
              <div key={id} className="rounded-xl border border-line bg-surface-1 p-4">
                <div className="flex items-start gap-3">
                  <Check checked={Boolean(picked[id])} disabled={o.missing_scope} onChange={(on) => setPicked((p) => ({ ...p, [id]: on }))} hint={o.missing_scope ? t("hubspot.missing_scope") : t(`hubspot.objects.${id}.hint`)}>
                    <span className="font-medium text-ink">{t(`hubspot.objects.${id}.label`)}</span>
                  </Check>
                  <span className="ml-auto flex items-center gap-2 text-[12.5px] tabular-nums text-ink-3">
                    <Icon aria-hidden="true" className="h-4 w-4" />
                    {o.missing_scope ? "—" : t("hubspot.count", { count: o.count, n: formatNumber(o.count) })}
                  </span>
                </div>
                {o.sample?.length ? <Sample object={o} label={t("hubspot.sample", { name: t(`hubspot.objects.${id}.label`) })} /> : null}
              </div>
            );
          })}
          <Check checked={links && Boolean(picked.contacts)} disabled={!picked.contacts} onChange={setLinks} hint={t("hubspot.links_hint")}>{t("hubspot.links")}</Check>
        </div>
      ) : null}

      {overview && step === "map" && active ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {chosen.length > 1 ? chosen.map((id) => (
              <Button key={id} type="button" size="sm" variant={id === active ? "default" : "outline"} aria-pressed={id === active} onClick={() => { setTab(id); setQuery(""); }}>{t(`hubspot.objects.${id}.label`)}</Button>
            )) : null}
            <Input className="ml-auto h-8 w-60" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("hubspot.search")} aria-label={t("hubspot.search")} />
          </div>
          {active === "deals" ? (
            <PipelineMap t={t} pipelines={pipelines} pipelineId={pipelineId} onPipeline={setPipelineId} pipeline={pipeline} hubspot={overview.pipelines} stages={stages} onStage={(k, v) => setStages((s) => ({ ...s, [k]: v }))} />
          ) : null}
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-line text-[12px] text-ink-3">
              <tr>
                <th scope="col" className="py-2 pr-3 font-medium">{t("hubspot.property")}</th>
                <th scope="col" className="w-[280px] py-2 font-medium">{t("hubspot.goes_to")}</th>
              </tr>
            </thead>
            <tbody>
              {listed.rows.map((p) => (
                <tr key={p.name} className="border-b border-line/60 last:border-0">
                  <td className="py-2 pr-3">
                    <span className="block text-ink">{p.label}</span>
                    <span className="block font-mono text-[11px] text-ink-4">{p.name}</span>
                  </td>
                  <td className="py-2">
                    <FieldPicker
                      ariaLabel={t("hubspot.field_for", { name: p.label })}
                      value={map[p.name] || ""}
                      onChange={(to) => setTarget(p.name, to)}
                      fields={fields}
                      usedBy={usedBy}
                      noneLabel={t("hubspot.do_not_import")}
                      placeholder={t("hubspot.do_not_import")}
                      footer={(
                        <button type="button" disabled={busy} onClick={() => createField(p)} className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-[12.5px] text-blue-400 hover:underline">
                          <Plus aria-hidden="true" className="h-3.5 w-3.5" /> {t("hubspot.create_field", { name: p.label })}
                        </button>
                      )}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {listed.more ? <p className="text-[12px] text-ink-3">{t("hubspot.more_properties", { count: listed.more })}</p> : null}
        </div>
      ) : null}

      {overview && step === "options" ? (
        <div className="space-y-4">
          <Field label={t("hubspot.mode")} hint={t(`import.wizard.duplicate_rule.${mode}`)}>
            <NativeSelect value={mode} onChange={(e) => setMode(e.target.value)}>
              {["create_update", "create"].map((m) => <option key={m} value={m}>{t(`hubspot.modes.${m}`)}</option>)}
            </NativeSelect>
          </Field>
          <p className="text-[12.5px] text-ink-3">{t("hubspot.again")}</p>
          <div className="space-y-1.5">
            <span className="block text-[12.5px] font-medium text-ink-2">{t("hubspot.tags")}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {tags.map((tag) => (
                <span key={tag} className="inline-flex items-center gap-1 rounded-md bg-surface-3 px-2 py-1 text-[12px] text-ink-2">
                  {tag}
                  <button type="button" aria-label={t("hubspot.remove_tag", { tag })} onClick={() => setTags(tags.filter((x) => x !== tag))} className="text-ink-4 hover:text-ink"><X aria-hidden="true" className="h-3 w-3" /></button>
                </span>
              ))}
              <TagSuggestInput
                as={Input}
                className="min-w-[200px] flex-1"
                aria-label={t("hubspot.tags")}
                placeholder={t("hubspot.add_tag")}
                value={tagText}
                onChange={setTagText}
                onCommit={(text) => { setTags(addTagsCaseInsensitive(text, tags)); setTagText(""); }}
                suggestions={savedTags}
                exclude={tags}
                accountId={accountId}
                onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
              />
            </div>
          </div>
          {picked.contacts ? (
            <div className="space-y-2">
              <Check checked={listOn} onChange={(on) => { setListOn(on); if (on && !listName) setListName("HubSpot"); }}>{t("import.wizard.verify.create_smartlist")}</Check>
              {listOn ? <Field label={t("import.wizard.verify.smartlist_name")}><Input value={listName} maxLength={120} onChange={(e) => setListName(e.target.value)} /></Field> : null}
            </div>
          ) : null}
          <Check checked={skipWorkflows} onChange={setSkipWorkflows} hint={t("hubspot.skip_workflows_hint")}>{t("hubspot.skip_workflows")}</Check>
          {picked.contacts ? <p className="text-[12.5px] text-ink-3">{t("hubspot.opt_outs")}</p> : null}
          <Check checked={consent} onChange={setConsent}>{t("import.wizard.footer.consent")}</Check>
        </div>
      ) : null}
    </FormDialog>
  );
}

function Loading({ text }) {
  return (
    <p role="status" className="flex items-center gap-2 py-6 text-[13px] text-ink-3">
      <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> {text}
    </p>
  );
}

/** A few of HubSpot's records, with the first properties that have a value. */
function Sample({ object, label }) {
  const names = Object.keys(object.mapping).filter((n) => object.sample.some((r) => r[n])).slice(0, 5);
  const title = (n) => object.properties.find((p) => p.name === n)?.label || n;
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full text-left text-[12px]" aria-label={label}>
        <thead className="text-ink-4"><tr>{names.map((n) => <th key={n} scope="col" className="whitespace-nowrap py-1 pr-4 font-medium">{title(n)}</th>)}</tr></thead>
        <tbody className="text-ink-2">
          {object.sample.map((r, i) => <tr key={i}>{names.map((n) => <td key={n} className="max-w-[180px] truncate py-1 pr-4">{r[n]}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

/** Which of our pipelines HubSpot's deals go to, and the stage of each HubSpot stage. */
function PipelineMap({ t, pipelines, pipelineId, onPipeline, pipeline, hubspot, stages, onStage }) {
  return (
    <div className="space-y-3 rounded-xl border border-line p-4">
      <Field label={t("hubspot.pipeline")}>
        <NativeSelect value={pipelineId} onChange={(e) => onPipeline(e.target.value)}>
          {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </NativeSelect>
      </Field>
      {hubspot.map((hp) => (
        <div key={hp.id} className="space-y-2">
          <p className="text-[12.5px] font-medium text-ink-2">{hp.label}</p>
          {hp.stages.map((s) => {
            const key = `${hp.id}:${s.id}`;
            return (
              <div key={key} className="grid items-center gap-2 sm:grid-cols-2">
                <span className="text-[13px] text-ink">{s.label} {s.status !== "open" ? <StatusPill tone={s.status === "won" ? "green" : "red"} dot={false}>{t(`hubspot.${s.status}`)}</StatusPill> : null}</span>
                <NativeSelect size="sm" aria-label={t("hubspot.stage_for", { name: s.label })} value={stages[key] || ""} onChange={(e) => onStage(key, e.target.value)}>
                  <option value="">{t("hubspot.do_not_import")}</option>
                  {(pipeline?.stages || []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </NativeSelect>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
