import { useEffect, useMemo, useState } from "react";
import { Copy, Loader2, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";
import {
  ACTION_CATALOG, TRIGGER_CATALOG, TRIGGER_BY_TYPE, STEP_BY_TYPE, UPDATABLE_FIELDS, WAIT_UNITS,
  buildWebhookUrl, newWebhookSecret, newId, CONTACT_STATUSES, STANDARD_CONTACT_FIELDS, DND_CHANNELS, SETTABLE_APPOINTMENT_STATUSES,
  FORMATTER_OPERATIONS, OPPORTUNITY_STATUSES, OPPORTUNITY_CHANGE_FIELDS, CONTACT_OWNER, upgradeOpportunityConfig,
  countSteps, isValidTimeZone, isoToZonedLocal, resolveStaffMember, zonedLocalToIso,
} from "./workflowModel";
import { Field, NativeSelect, StepIcon, TextArea, TextInput } from "./ui";
import ConditionsEditor from "./ConditionsEditor";
import { EXTRA_FIELD_KINDS } from "./catalog/extraTriggerFields";
import { confirmAction } from "@/components/app/confirm";
import { Field as KitField, NativeSelect as KitSelect, Segmented, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";

/**
 * Right-hand side panel of the builder. Below 768px it covers the canvas (full width). readOnly: every control inside
 * is disabled (a <fieldset disabled>) and the footer (delete) is hidden.
 */
export function PanelShell({ title, subtitle, onClose, children, footer, readOnly = false }) {
  return (
    <aside className="flex h-full w-full shrink-0 flex-col border-l border-line bg-surface-1 max-md:absolute max-md:inset-0 max-md:z-40 max-md:border-l-0 md:w-[420px] md:max-w-full">
      <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 className="truncate text-[14px] font-semibold text-ink">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-ink-3">{subtitle}</p>}
        </div>
        <button type="button" onClick={onClose} aria-label="Close panel" className="rounded-md p-1.5 text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink">
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {readOnly && <p className="mb-4 rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-ink-3">View only. You don't have permission to change this workflow.</p>}
        <fieldset disabled={readOnly} className="m-0 min-w-0 border-0 p-0">{children}</fieldset>
      </div>
      {footer && !readOnly && <footer className="border-t border-line px-5 py-3">{footer}</footer>}
    </aside>
  );
}

function CatalogList({ catalog, onPick, placeholder, dragApi }) {
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return catalog
      .map((g) => ({ ...g, items: g.items.filter((i) => !needle || i.label.toLowerCase().includes(needle) || i.desc.toLowerCase().includes(needle)) }))
      .filter((g) => g.items.length);
  }, [catalog, q]);

  return (
    <div>
      <div className="relative mb-4">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
        <TextInput className="pl-9" placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      </div>
      {groups.length === 0 && <p className="py-8 text-center text-sm text-ink-3">Nothing matches “{q}”.</p>}
      {groups.map((g) => (
        <section key={g.group} className="mb-5">
          <h3 className="mb-2 text-sm font-semibold text-ink">{g.group}</h3>
          <ul className="overflow-hidden rounded-lg border border-line">
            {g.items.map((item) => (
              <li key={item.type} className="border-b border-line last:border-b-0">
                <button type="button" onClick={() => { if (!dragApi?.wasDragged()) onPick(item.type); }} onPointerDown={dragApi ? (e) => dragApi.start(e, item.type, item.label, item.icon) : undefined} title={dragApi ? "Click to add here, or drag onto the canvas" : undefined} className={`flex w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-surface-2 focus:bg-surface-2 focus:outline-none ${dragApi ? "cursor-grab active:cursor-grabbing" : ""}`}>
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-3 text-ink-2">
                    <StepIcon name={item.icon} className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-ink">{item.label}</span>
                    <span className="block text-xs leading-snug text-ink-3">{item.desc}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function TriggerPicker({ onPick, onClose }) {
  return (
    <PanelShell title="Add trigger" subtitle="Choose the event that enrolls contacts in this workflow." onClose={onClose}>
      <CatalogList catalog={TRIGGER_CATALOG} onPick={onPick} placeholder="Search triggers" />
    </PanelShell>
  );
}

export function StepPicker({ onPick, onClose, dragApi }) {
  return (
    <PanelShell title="Add action" subtitle="Click an action to add it, or drag it onto a + on the canvas." onClose={onClose}>
      <CatalogList catalog={ACTION_CATALOG} onPick={onPick} placeholder="Search actions" dragApi={dragApi} />
    </PanelShell>
  );
}

// ---- Trigger config --------------------------------------------------------

function TriggerField({ def, value, onChange, lookups, config }) {
  switch (def.kind) {
    case "select":
      return (
        <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
          {def.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </NativeSelect>
      );
    case "contact_field":
      return (
        <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">Select a field…</option>
          {STANDARD_CONTACT_FIELDS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          {lookups.customFields.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>Custom: {f.name}</option>)}
        </NativeSelect>
      );
    case "tag":
      return (
        <>
          <TextInput list="wf-trigger-tags" placeholder="Any tag" value={value || ""} onChange={(e) => onChange(e.target.value)} />
          <datalist id="wf-trigger-tags">{lookups.tags.map((t) => <option key={t} value={t} />)}</datalist>
        </>
      );
    case "trigger_link":
      return (
        <>
          <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
            <option value="">Select a trigger link…</option>
            {lookups.triggerLinks.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </NativeSelect>
          {lookups.triggerLinks.length === 0 && <p className="mt-1 text-xs text-amber-300">No trigger links yet - create one under Marketing → Trigger Links.</p>}
        </>
      );
    case "form":
      return (
        <>
          <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
            <option value="">Any form</option>
            {(lookups.forms || []).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </NativeSelect>
          {(lookups.forms || []).length === 0 && <p className="mt-1 text-xs text-ink-3">No forms yet - build one under Sites → Forms.</p>}
        </>
      );
    case "campaign":
      return (
        <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">Any campaign or bulk email</option>
          {(lookups.campaigns || []).filter((c) => c.type === "email").map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </NativeSelect>
      );
    case "number":
      return <TextInput type="number" inputMode="decimal" min={def.min ?? 0} placeholder={def.placeholder || "No minimum"} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />;
    case "opportunity_field":
      return (
        <KitSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
          {OPPORTUNITY_CHANGE_FIELDS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          {(lookups.opportunityCustomFields || []).map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>Custom field: {f.name}</option>)}
          {String(value || "").startsWith("custom_fields.") && !(lookups.opportunityCustomFields || []).some((f) => `custom_fields.${f.id}` === value) && <option value={value}>Deleted custom field</option>}
        </KitSelect>
      );
    case "staff":
      return (
        <KitSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">Anyone</option>
          {value && !lookups.staff.some((m) => m.id === value) && <option value={value}>Former team member</option>}
          {lookups.staff.map((m) => <option key={m.id} value={m.id}>{m.label || m.name}</option>)}
        </KitSelect>
      );
    case "pipeline":
      return (
        <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">Any pipeline</option>
          {lookups.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </NativeSelect>
      );
    case "stage": {
      // config.stage (name) + config.stage_id; "Moved from stage" uses from_stage + from_stage_id (def.idKey).
      const idKey = def.idKey || "stage_id";
      const pipeline = config.pipeline_id ? lookups.pipelines.find((p) => p.id === config.pipeline_id) : null;
      if (pipeline) {
        // One pipeline: its own stages, saved as name + id (the id keeps matching after a rename).
        const stages = pipeline.stages || [];
        const optValue = (s) => (s.id ? `id:${s.id}` : `name:${s.name}`);
        const current = stages.find((s) => config[idKey] && s.id === config[idKey]) || stages.find((s) => s.name === value);
        return (
          <NativeSelect value={current ? optValue(current) : ""} onChange={(e) => {
            const picked = stages.find((s) => optValue(s) === e.target.value);
            onChange(picked ? picked.name : "", { [idKey]: picked?.id || "" });
          }}>
            <option value="">Any stage</option>
            {stages.map((s) => <option key={optValue(s)} value={optValue(s)}>{s.name}</option>)}
          </NativeSelect>
        );
      }
      // Any pipeline: stage names (ids differ per pipeline, so only the name is saved).
      const names = Array.from(new Set(lookups.pipelines.flatMap((p) => p.stages.map((s) => s.name))));
      return (
        <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value, { [idKey]: "" })}>
          <option value="">Any stage</option>
          {names.map((s) => <option key={s} value={s}>{s}</option>)}
        </NativeSelect>
      );
    }
    default: {
      const Extra = EXTRA_FIELD_KINDS[def.kind];
      if (Extra) return <Extra def={def} value={value} onChange={onChange} lookups={lookups} config={config} />;
      return <TextInput value={value || ""} onChange={(e) => onChange(e.target.value)} />;
    }
  }
}

/**
 * readOnly: view only. webhook: { accountId, canSee, notLiveYet, beforeFetch, onRotated } for the inbound webhook URL
 * (issued by the server; people who can't edit the workflow never see it).
 */
export function TriggerConfig({ trigger, workflowId, lookups, functionsBaseUrl, onChange, onDelete, onClose, readOnly = false, webhook = {} }) {
  const def = TRIGGER_BY_TYPE[trigger.type];
  const config = trigger.config || {};
  const setConfig = (patch) => onChange({ ...trigger, config: { ...config, ...patch } });

  return (
    <PanelShell
      title={def.label}
      subtitle={def.desc}
      onClose={onClose}
      readOnly={readOnly}
      footer={
        <button type="button" onClick={onDelete} className="inline-flex items-center gap-1.5 text-sm font-medium text-red-400 hover:text-red-300">
          <Trash2 className="h-4 w-4" /> Delete trigger
        </button>
      }
    >
      <div className="space-y-5">
        {def.fields.map((f) => (
          <Field key={f.key} label={f.label}>
            <TriggerField def={f} value={config[f.key]} config={config} lookups={lookups} onChange={(v, extra) => setConfig({ [f.key]: v, ...(extra || {}), ...(f.kind === "pipeline" ? { stage: "", stage_id: "", from_stage: "", from_stage_id: "" } : {}) })} />
          </Field>
        ))}

        {def.special === "webhook" && (
          <WebhookInfo
            accountId={webhook.accountId}
            workflowId={workflowId}
            canSee={Boolean(webhook.canSee)}
            notLiveYet={Boolean(webhook.notLiveYet)}
            beforeFetch={webhook.beforeFetch}
            onRotated={webhook.onRotated}
            secret={config.webhook_secret}
            baseUrl={functionsBaseUrl}
            onRotateLocal={() => setConfig({ webhook_secret: newWebhookSecret(), webhook_secret_rotated_at: new Date().toISOString() })}
          />
        )}

        <div className="border-t border-line pt-4">
          <h3 className="text-sm font-semibold text-ink">Workflow trigger filters</h3>
          <p className="mb-3 mt-0.5 text-xs text-ink-3">Only contacts that pass these filters are enrolled. Leave empty to enroll everyone this trigger fires for.</p>
          <ConditionsEditor
            conditions={trigger.conditions || []}
            match={trigger.condition_match}
            tags={lookups.tags}
            customFields={lookups.customFields}
            pipelines={lookups.pipelines}
            staff={lookups.staff}
            addLabel="Add filter"
            onChange={(conditions) => onChange({ ...trigger, conditions })}
            onMatchChange={(m) => onChange({ ...trigger, condition_match: m })}
          />
        </div>
      </div>
    </PanelShell>
  );
}

/** Callable errors that mean "this callable is not deployed yet" rather than a real answer. */
const notDeployed = (err) => ["functions/not-found", "functions/unimplemented", "functions/internal"].includes(err?.code) && !/workflow/i.test(err?.message || "");

/**
 * The inbound webhook URL. The secret in it is issued and kept by the server (getWorkflowWebhookUrl), so the URL is
 * fetched - only for people who may edit the workflow - and rotated there. Until that callable is deployed the URL is
 * built from the trigger's own secret, as before.
 */
function WebhookInfo({ accountId, workflowId, canSee, notLiveYet, beforeFetch, onRotated, secret, baseUrl, onRotateLocal }) {
  const [state, setState] = useState({ loading: canSee, url: "", error: "", local: false });
  const [rotating, setRotating] = useState(false);

  useEffect(() => {
    if (!canSee) return undefined;
    let cancelled = false;
    setState((st) => ({ ...st, loading: true, error: "" }));
    (async () => {
      try {
        if (beforeFetch) await beforeFetch(); // a trigger added a moment ago must be saved before the server can see it
        const res = await httpsCallable(functions, "getWorkflowWebhookUrl")({ accountId, automationId: workflowId });
        if (!cancelled) setState({ loading: false, url: res.data?.url || "", error: res.data?.url ? "" : "No URL was returned. Try again.", local: false });
      } catch (err) {
        if (cancelled) return;
        if (notDeployed(err) && secret) setState({ loading: false, url: "", error: "", local: true });
        else setState({ loading: false, url: "", error: err?.code === "functions/permission-denied" ? "You don't have permission to see this URL." : err?.message || "Could not load the URL.", local: false });
      }
    })();
    return () => { cancelled = true; };
    // The URL belongs to the workflow: it is fetched again only for another workflow.
  }, [canSee, accountId, workflowId]);

  if (!canSee) {
    return <p className="rounded-lg border border-line bg-surface-2 p-3 text-xs text-ink-3">Only people who can edit this workflow can see its webhook URL.</p>;
  }

  // Fallback (callable not deployed): built from the trigger's own secret, so a rotation here shows at once.
  const url = state.local ? buildWebhookUrl(baseUrl, workflowId, secret || "") : state.url;
  const sample = `curl -X POST '${url}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"first_name":"Asha","last_name":"Roy","email":"asha@example.com","phone":"+919800000000","tags":["web-lead"]}'`;
  const copy = async (text, label) => {
    try { await navigator.clipboard.writeText(text); toast.success(`${label} copied`); } catch { toast.error("Could not copy - select and copy manually."); }
  };
  const rotate = async () => {
    if (!(await confirmAction({ title: "Generate a new URL?", description: "The old URL stops working immediately. Update every system that posts to it.", confirmText: "Generate New URL" }))) return;
    if (state.local) { onRotateLocal(); toast.success("New URL generated."); return; }
    setRotating(true);
    try {
      const res = await httpsCallable(functions, "getWorkflowWebhookUrl")({ accountId, automationId: workflowId, rotate: true });
      setState({ loading: false, url: res.data?.url || "", error: "", local: false });
      onRotated?.();
      toast.success("New URL generated. The old one no longer works.");
    } catch (err) {
      toast.error(err?.code === "functions/permission-denied" ? "You don't have permission to change this URL." : err?.message || "Could not generate a new URL.");
    } finally {
      setRotating(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-blue-500/30 bg-blue-500/5 p-3">
      <Field label="Webhook URL" hint="POST JSON or form fields here. Needs an email or phone; the contact is created, or matched by email/phone, then enrolled.">
        {state.loading ? (
          <span className="flex h-9 items-center gap-2 text-xs text-ink-3"><Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> Loading the URL…</span>
        ) : state.error ? (
          <span className="block text-xs text-red-300">{state.error}</span>
        ) : (
          <span className="flex gap-2">
            <TextInput readOnly value={url} onFocus={(e) => e.target.select()} className="font-mono text-xs" aria-label="Webhook URL" />
            <button type="button" aria-label="Copy URL" title="Copy URL" onClick={() => copy(url, "URL")} className="shrink-0 rounded-md border border-line-2 bg-surface-1 p-2 text-ink-2 hover:bg-surface-2"><Copy aria-hidden="true" className="h-4 w-4" /></button>
          </span>
        )}
      </Field>
      {notLiveYet && <p className="text-xs text-amber-300">This trigger is part of your unpublished changes: the URL starts enrolling contacts once you publish them.</p>}
      <p className="text-xs text-amber-300">The workflow must be Published for the URL to accept requests. Anyone with this URL can enroll contacts - treat it like a password.</p>
      {!state.loading && !state.error && url && (
        <div className="flex flex-wrap gap-3 text-sm font-medium">
          <button type="button" onClick={() => copy(sample, "Example")} className="text-blue-400 hover:text-blue-300">Copy cURL example</button>
          <button type="button" disabled={rotating} onClick={rotate} className="inline-flex items-center gap-1 text-ink-2 hover:text-ink disabled:opacity-50">
            <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${rotating ? "animate-spin" : ""}`} /> {rotating ? "Generating…" : "Rotate URL"}
          </button>
        </div>
      )}
    </div>
  );
}

// ---- Step config -----------------------------------------------------------

export function StepConfig({ step, lookups, workflowId, allSteps = [], onChange, onDelete, onClose, readOnly = false }) {
  const def = STEP_BY_TYPE[step.type || step.kind];
  const config = step.config || {};
  const setConfig = (patch) => onChange({ ...step, config: { ...config, ...patch } });
  const tz = lookups.timezone && isValidTimeZone(lookups.timezone) ? lookups.timezone : "";

  let body = null;
  if (step.kind === "wait") {
    const mode = config.mode || "duration";
    body = (
      <div className="space-y-4">
        <Field label="Wait type">
          <NativeSelect value={mode} onChange={(e) => setConfig(e.target.value === "event_time"
            ? { mode: "event_time", anchor: config.anchor || "appointment", direction: config.direction || "before", unit: config.unit || "hours", amount: config.amount ?? 1 }
            : { mode: e.target.value })}>
            <option value="duration">Wait for a time span</option>
            <option value="until">Wait until a date and time</option>
            <option value="event_time">Before / after an appointment or contact date</option>
            <option value="reply">Wait for the contact to reply</option>
            <option value="click">Wait for a trigger link click</option>
          </NativeSelect>
        </Field>
        {mode === "event_time" && (
          <>
            <Field label="Relative to">
              <NativeSelect value={config.anchor || "appointment"} onChange={(e) => setConfig({ anchor: e.target.value })}>
                <option value="appointment">Appointment start time</option>
                <option value="contact_field">A contact date field</option>
              </NativeSelect>
            </Field>
            {config.anchor === "contact_field" && (
              <Field label="Date field">
                <NativeSelect value={config.field || ""} onChange={(e) => setConfig({ field: e.target.value })}>
                  <option value="">Select a field…</option>
                  <option value="date_of_birth">Date of birth</option>
                  {lookups.customFields.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>Custom: {f.name}</option>)}
                </NativeSelect>
              </Field>
            )}
            <Field label="When">
              <div className="flex gap-2">
                <TextInput type="number" min="0" step="1" className="w-24" aria-label="Amount" value={config.amount ?? ""} onChange={(e) => setConfig({ amount: e.target.value === "" ? "" : Number(e.target.value) })} />
                <NativeSelect aria-label="Unit" value={config.unit || "hours"} onChange={(e) => setConfig({ unit: e.target.value })}>
                  {WAIT_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                </NativeSelect>
                <NativeSelect aria-label="Before or after" value={config.direction || "before"} onChange={(e) => setConfig({ direction: e.target.value })}>
                  <option value="before">before</option>
                  <option value="after">after</option>
                </NativeSelect>
              </div>
            </Field>
          </>
        )}
        {mode === "click" && (
          <Field label="Trigger link">
            <NativeSelect value={config.link_id || ""} onChange={(e) => setConfig({ link_id: e.target.value })}>
              <option value="">Select a trigger link…</option>
              {lookups.triggerLinks.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </NativeSelect>
          </Field>
        )}
        {mode === "until" ? (
          <Field label="Continue at" hint={`${tz ? `In the sub-account's time zone (${tz})` : "In your browser's time zone"}. A date in the past continues immediately. Up to 365 days ahead.`}>
            <TextInput type="datetime-local" value={isoToZonedLocal(config.until, tz)} onChange={(e) => setConfig({ until: e.target.value ? zonedLocalToIso(e.target.value, tz) : "" })} />
          </Field>
        ) : mode === "event_time" ? null : (
          <Field label={mode === "reply" || mode === "click" ? "Give up waiting after" : "Wait for"}>
            <div className="flex gap-2">
              <TextInput type="number" min="1" step="1" className="w-28" value={config.amount ?? ""} onChange={(e) => setConfig({ amount: e.target.value === "" ? "" : Number(e.target.value) })} />
              <NativeSelect value={config.unit || "days"} onChange={(e) => setConfig({ unit: e.target.value })}>
                {WAIT_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
              </NativeSelect>
            </div>
          </Field>
        )}
        <p className="text-xs text-ink-3">
          {mode === "reply"
            ? "The contact continues as soon as they send a text, WhatsApp or email reply, or when the time runs out. Follow it with an If / Else on “Result of last Wait (reply / click)” to treat the two cases differently."
            : mode === "click"
            ? "The contact continues as soon as they click the trigger link (sent to them personally), or when the time runs out. Follow it with an If / Else on “Result of last Wait (reply / click)”."
            : mode === "event_time"
            ? "Uses the appointment that started the workflow (else the contact's next appointment), or the chosen date field. If that time has already passed, or there is no appointment / date, the contact continues immediately. Date-only fields count from midnight in the account's time zone."
            : "The contact stays in the workflow and continues automatically (checked every minute). Up to 365 days."}
        </p>
      </div>
    );
  } else if (step.kind === "go_to") {
    const options = allSteps.filter((x) => x.id !== step.id);
    body = (
      <div className="space-y-3">
        <Field label="Jump to step">
          <NativeSelect value={config.target_step_id || ""} onChange={(e) => setConfig({ target_step_id: e.target.value })}>
            <option value="">Select a step…</option>
            {options.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </NativeSelect>
        </Field>
        <p className="text-xs text-ink-3">The contact continues from the chosen step. To prevent endless loops a contact can jump at most 10 times; after that the run stops with an error.</p>
      </div>
    );
  } else if (step.kind === "if_else") {
    body = <IfElseConfig step={step} lookups={lookups} onChange={onChange} />;
  } else {
    body = <ActionFields step={step} config={config} setConfig={setConfig} lookups={lookups} workflowId={workflowId} />;
  }

  return (
    <PanelShell
      title={def?.label || "Step"}
      subtitle={def?.desc}
      onClose={onClose}
      readOnly={readOnly}
      footer={
        <button type="button" onClick={onDelete} className="inline-flex items-center gap-1.5 text-sm font-medium text-red-400 hover:text-red-300">
          <Trash2 className="h-4 w-4" /> Delete step
        </button>
      }
    >
      <div className="space-y-5">
        <Field label="Step name" hint="Shown on the canvas and in execution logs. Optional.">
          <TextInput value={step.name || ""} placeholder={def?.label} onChange={(e) => onChange({ ...step, name: e.target.value })} />
        </Field>
        {body}
      </div>
    </PanelShell>
  );
}

function ActionFields({ step, config, setConfig, lookups, workflowId }) {
  switch (step.type) {
    case "send_sms": {
      const picked = lookups.smsTemplates.find((t) => t.id === config.template_id);
      return (
        <div className="space-y-3">
          <Field label="Message" hint={lookups.smsTemplates.length ? "Merge tags like {{first_name}} are filled in per contact." : "No SMS snippets yet. Create one under Conversations → Snippets or Marketing → Templates."}>
            <NativeSelect value={config.template_id || ""} onChange={(e) => setConfig({ template_id: e.target.value })}>
              <option value="">Select a message…</option>
              {lookups.smsTemplates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </NativeSelect>
          </Field>
          {picked && <p className="whitespace-pre-wrap rounded-md bg-surface-2 p-3 text-xs text-ink-2">{picked.body || "(empty message)"}</p>}
          <p className="text-xs text-ink-3">Skipped for contacts with SMS Do Not Disturb turned on.</p>
        </div>
      );
    }
    case "send_email": {
      const picked = lookups.emailTemplates.find((t) => t.id === config.template_id);
      return (
        <div className="space-y-3">
          <Field label="Email template" hint={lookups.emailTemplates.length ? "Sent from the workflow owner's connected Gmail / Outlook mailbox; without one, through the sub-account's (or agency's) email service." : "No email templates yet. Create one under Marketing → Templates."}>
            <NativeSelect value={config.template_id || ""} onChange={(e) => setConfig({ template_id: e.target.value })}>
              <option value="">Select a template…</option>
              {lookups.emailTemplates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </NativeSelect>
          </Field>
          {picked?.subject && <p className="rounded-md bg-surface-2 p-3 text-xs text-ink-2">Subject: {picked.subject}</p>}
          <Field label="From name (optional)" hint="Blank: the sub-account's sender name from Email Settings, else the agency default.">
            <TextInput maxLength={100} placeholder="e.g. Acme Support" value={config.from_name || ""} onChange={(e) => setConfig({ from_name: e.target.value })} />
          </Field>
          <Field label="From email (optional)" hint="Used when the email goes through the sub-account's email service (no connected mailbox). Must be on the verified sending domain.">
            <TextInput type="email" spellCheck={false} maxLength={200} placeholder="e.g. hello@yourdomain.com" value={config.from_email || ""} onChange={(e) => setConfig({ from_email: e.target.value.trim() })} />
          </Field>
          <p className="text-xs text-ink-3">Skipped for contacts with email Do Not Disturb turned on.</p>
        </div>
      );
    }
    case "add_tag":
    case "remove_tag":
      return (
        <Field label="Tag">
          <TextInput list="wf-step-tags" placeholder="Tag name" value={config.tag || ""} onChange={(e) => setConfig({ tag: e.target.value })} />
          <datalist id="wf-step-tags">{lookups.tags.map((t) => <option key={t} value={t} />)}</datalist>
        </Field>
      );
    case "update_contact_field": {
      const isCustom = String(config.field || "").startsWith("custom_fields.");
      return (
        <div className="space-y-4">
          <Field label="Field">
            <NativeSelect value={config.field || ""} onChange={(e) => setConfig({ field: e.target.value, value: "" })}>
              <option value="">Select a field…</option>
              {UPDATABLE_FIELDS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
              {lookups.customFields.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>Custom: {f.name}</option>)}
            </NativeSelect>
          </Field>
          <Field label="New value">
            {config.field === "status" ? (
              <NativeSelect value={config.value || ""} onChange={(e) => setConfig({ value: e.target.value })}>
                <option value="">Select…</option>
                {CONTACT_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </NativeSelect>
            ) : (
              <TextInput value={config.value || ""} placeholder={isCustom ? "Value" : "New value"} onChange={(e) => setConfig({ value: e.target.value })} />
            )}
          </Field>
        </div>
      );
    }
    case "create_task":
      return (
        <div className="space-y-4">
          <Field label="Title" hint="Merge tags such as {{first_name}} work here."><TextInput value={config.title || ""} placeholder="Call {{first_name}}" onChange={(e) => setConfig({ title: e.target.value })} /></Field>
          <Field label="Description"><TextArea value={config.description || ""} onChange={(e) => setConfig({ description: e.target.value })} /></Field>
          <Field label="Due in (days)" hint="Leave 0 for no due date.">
            <TextInput type="number" min="0" className="w-28" value={config.due_in_days ?? 0} onChange={(e) => setConfig({ due_in_days: Number(e.target.value) })} />
          </Field>
        </div>
      );
    case "add_note":
      return (
        <Field label="Note" hint="Appears on the contact's timeline as an internal note. Merge tags like {{first_name}} work.">
          <TextArea value={config.body || ""} onChange={(e) => setConfig({ body: e.target.value })} />
        </Field>
      );
    case "assign_user": {
      // Saved as the member's uid. Steps saved before stored the name (or email): shown as that member, upgraded on change.
      const member = resolveStaffMember(config.user, lookups.staff);
      const value = member?.id || config.user || "";
      return (
        <Field label="Team member" hint={lookups.staff.length ? "The contact's “Assigned to” becomes this team member." : "No team members found for this sub-account."}>
          <NativeSelect value={value} onChange={(e) => setConfig({ user: e.target.value })}>
            <option value="">Select a team member…</option>
            {config.user && !member && <option value={config.user}>{config.user} (no longer on the team)</option>}
            {lookups.staff.map((m) => <option key={m.id} value={m.id}>{m.label || m.name}{m.email && m.email !== (m.label || m.name) ? ` (${m.email})` : ""}</option>)}
          </NativeSelect>
        </Field>
      );
    }
    case "remove_assigned_user":
      return <p className="text-sm text-ink-2">Clears the “Assigned to” field on the contact. Nothing to configure.</p>;
    case "set_dnd":
      return (
        <div className="space-y-4">
          <Field label="Channel">
            <NativeSelect value={config.channel || ""} onChange={(e) => setConfig({ channel: e.target.value })}>
              {DND_CHANNELS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Set to">
            <NativeSelect value={config.enabled === false ? "off" : "on"} onChange={(e) => setConfig({ enabled: e.target.value === "on" })}>
              <option value="on">Do Not Disturb ON (stop messages)</option>
              <option value="off">Do Not Disturb OFF (allow messages)</option>
            </NativeSelect>
          </Field>
        </div>
      );
    case "internal_notification": {
      const recipients = config.recipients || [];
      const toggle = (email) => setConfig({ recipients: recipients.includes(email) ? recipients.filter((e) => e !== email) : [...recipients, email] });
      return (
        <div className="space-y-4">
          <Field label="Send to" hint="Only members of this sub-account can be notified. Sent from the workflow owner's connected mailbox.">
            <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-line p-2">
              {lookups.staff.length === 0 && <p className="px-1 py-2 text-sm text-ink-3">No team members found.</p>}
              {lookups.staff.map((m) => (
                <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-surface-2">
                  <input type="checkbox" checked={recipients.includes(m.email)} onChange={() => toggle(m.email)} /> {m.name} <span className="text-xs text-ink-3">{m.email}</span>
                </label>
              ))}
              {recipients.filter((e) => !lookups.staff.some((m) => m.email === e)).map((e) => (
                <label key={e} className="flex items-center gap-2 px-1 py-1 text-sm text-amber-300"><input type="checkbox" checked onChange={() => toggle(e)} /> {e} (not on this team)</label>
              ))}
            </div>
          </Field>
          <Field label="Subject"><TextInput value={config.subject || ""} placeholder="New lead: {{first_name}} {{last_name}}" onChange={(e) => setConfig({ subject: e.target.value })} /></Field>
          <Field label="Message" hint="Merge tags: {{first_name}}, {{last_name}}, {{email}}, {{phone}}, {{company}}"><TextArea value={config.body || ""} onChange={(e) => setConfig({ body: e.target.value })} /></Field>
        </div>
      );
    }
    case "create_update_opportunity":
      return <OpportunityUpsertFields config={config} setConfig={setConfig} lookups={lookups} />;
    case "remove_opportunity":
      return (
        <div className="space-y-3">
          <KitField label="Remove the contact's opportunities in">
            <KitSelect value={config.pipeline_id || ""} onChange={(e) => setConfig({ pipeline_id: e.target.value })}>
              <option value="">Select a pipeline…</option>
              <option value="all">Every pipeline</option>
              {config.pipeline_id && config.pipeline_id !== "all" && !lookups.pipelines.some((p) => p.id === config.pipeline_id) && <option value={config.pipeline_id}>Deleted pipeline</option>}
              {lookups.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </KitSelect>
          </KitField>
          <p className="text-xs text-amber-300">The opportunities are deleted for good - open, won or lost. The contact itself is not touched.</p>
        </div>
      );
    case "assign_opportunity_user":
      return (
        <div className="space-y-4">
          <KitField label="New owner" hint={lookups.staff.length ? undefined : "No team members found for this sub-account."}>
            <StaffSelect value={config.user} onChange={(v) => setConfig({ user: v })} lookups={lookups} emptyLabel="Select a team member…" allowContactOwner />
          </KitField>
          <OpportunityScope value={config.pipeline_id} onChange={(v) => setConfig({ pipeline_id: v })} lookups={lookups} />
          <label className="flex items-start gap-2 text-sm text-ink-2">
            <input type="checkbox" className="mt-1" checked={Boolean(config.only_unassigned)} onChange={(e) => setConfig({ only_unassigned: e.target.checked })} />
            <span>Only opportunities without an owner<span className="block text-xs text-ink-3">On: opportunities that already have an owner keep them.</span></span>
          </label>
        </div>
      );
    case "add_opportunity_followers":
    case "remove_opportunity_followers": {
      const add = step.type === "add_opportunity_followers";
      return (
        <div className="space-y-4">
          <KitField label={add ? "Team members to add as followers" : "Team members to remove as followers"} hint="Followers see the opportunity even when they may only see their own records.">
            <StaffChecklist value={config.users || []} onChange={(users) => setConfig({ users })} lookups={lookups} />
          </KitField>
          <OpportunityScope value={config.pipeline_id} onChange={(v) => setConfig({ pipeline_id: v })} lookups={lookups} />
        </div>
      );
    }
    case "update_appointment_status":
      return (
        <div className="space-y-3">
          <Field label="Set status to">
            <NativeSelect value={config.status || ""} onChange={(e) => setConfig({ status: e.target.value })}>
              {SETTABLE_APPOINTMENT_STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
            </NativeSelect>
          </Field>
          <p className="text-xs text-ink-3">Updates the appointment that triggered the workflow; otherwise the contact's most recent appointment.</p>
        </div>
      );
    case "add_to_workflow":
    case "remove_from_workflow": {
      const remove = step.type === "remove_from_workflow";
      return (
        <div className="space-y-3">
          <Field label="Workflow">
            <NativeSelect value={config.workflow_id || ""} onChange={(e) => setConfig({ workflow_id: e.target.value })}>
              <option value="">Select a workflow…</option>
              {remove && <option value="all">All other workflows</option>}
              {lookups.workflows.filter((w) => w.id !== workflowId && (remove || w.published)).map((w) => <option key={w.id} value={w.id}>{w.name}{w.published ? "" : " (draft)"}</option>)}
            </NativeSelect>
          </Field>
          <p className="text-xs text-ink-3">{remove ? "Only contacts currently waiting in a Wait step can be removed. This workflow's own run is never removed." : "Only published workflows are listed. Contacts already inside, or blocked by re-entry, are skipped."}</p>
        </div>
      );
    }
    case "custom_webhook":
      return <WebhookFields config={config} setConfig={setConfig} />;
    case "send_review_request":
      return (
        <div className="space-y-3">
          <Field label="Send by">
            <NativeSelect value={config.channel || ""} onChange={(e) => setConfig({ channel: e.target.value })}>
              <option value="">Select a channel…</option>
              <option value="sms">SMS</option>
              <option value="email">Email</option>
            </NativeSelect>
          </Field>
          <p className="text-xs text-ink-3">Uses the review link and message templates from Reputation → Settings. Contacts with Do Not Disturb on for the channel are skipped and the step is marked failed. Every request is logged under Reputation → Requests.</p>
        </div>
      );
    case "formatter":
      return <FormatterFields config={config} setConfig={setConfig} lookups={lookups} />;
    case "goal_event":
      return (
        <div className="space-y-4">
          <p className="text-xs text-ink-3">The goal is reached when the contact matches these conditions. Contacts waiting earlier in this workflow who already match skip ahead to this step when their wait ends.</p>
          <ConditionsEditor
            scope="ifelse"
            conditions={config.conditions || []}
            match={config.match}
            tags={lookups.tags}
            customFields={lookups.customFields}
            pipelines={lookups.pipelines}
            staff={lookups.staff}
            onChange={(conditions) => setConfig({ conditions })}
            onMatchChange={(match) => setConfig({ match })}
          />
          <Field label="If the goal is not met when the contact gets here">
            <NativeSelect value={config.if_not_met || "continue"} onChange={(e) => setConfig({ if_not_met: e.target.value })}>
              <option value="continue">Continue to the next step</option>
              <option value="end">End the workflow for this contact</option>
            </NativeSelect>
          </Field>
        </div>
      );
    case "add_to_campaign": {
      const campaign = (lookups.campaigns || []).find((c) => c.id === config.campaign_id);
      const sent = campaign && (campaign.status === "completed" || campaign.status === "active");
      return (
        <div className="space-y-3">
          <Field label="Campaign">
            <NativeSelect value={config.campaign_id || ""} onChange={(e) => setConfig({ campaign_id: e.target.value })}>
              <option value="">Select a campaign…</option>
              {(lookups.campaigns || []).map((c) => <option key={c.id} value={c.id}>{c.name} ({c.type.toUpperCase()}, {c.status})</option>)}
            </NativeSelect>
          </Field>
          {(lookups.campaigns || []).length === 0 && <p className="text-xs text-ink-3">No email or SMS campaigns yet - create one under Marketing → Campaigns.</p>}
          {campaign && (
            <p className="text-xs text-ink-3">
              {sent
                ? "This campaign has already been sent, so the contact gets it right away (once)."
                : campaign.targetMode === "ids"
                  ? "The contact is added to the campaign's recipient list and gets it when the campaign is sent."
                  : campaign.targetMode === "all"
                    ? "This campaign already goes to every contact - nothing to add."
                    : "This campaign targets a tag. Add that tag to the contact instead; this step will fail."}
            </p>
          )}
        </div>
      );
    }
    default:
      return <p className="text-sm text-red-400">Unknown step type “{step.type}”.</p>;
  }
}

/** Team member picker of the opportunity steps: value = uid ("contact_owner" = the contact's assigned user). */
function StaffSelect({ value, onChange, lookups, emptyLabel, allowContactOwner = false, id }) {
  const known = lookups.staff.some((m) => m.id === value);
  return (
    <KitSelect id={id} value={value || ""} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {allowContactOwner && <option value={CONTACT_OWNER}>The contact's assigned user</option>}
      {value && value !== CONTACT_OWNER && !known && <option value={value}>Former team member</option>}
      {lookups.staff.map((m) => <option key={m.id} value={m.id}>{m.label || m.name}</option>)}
    </KitSelect>
  );
}

/** Checkbox list of team members (values = uids). */
function StaffChecklist({ value, onChange, lookups, id }) {
  const toggle = (uid) => onChange(value.includes(uid) ? value.filter((x) => x !== uid) : [...value, uid]);
  return (
    <div id={id} role="group" className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-line p-2">
      {lookups.staff.length === 0 && <p className="px-1 py-2 text-sm text-ink-3">No team members found.</p>}
      {lookups.staff.map((m) => (
        <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-surface-2">
          <input type="checkbox" checked={value.includes(m.id)} onChange={() => toggle(m.id)} /> {m.label || m.name}
        </label>
      ))}
      {value.filter((uid) => !lookups.staff.some((m) => m.id === uid)).map((uid) => (
        <label key={uid} className="flex items-center gap-2 px-1 py-1 text-sm text-amber-300"><input type="checkbox" checked onChange={() => toggle(uid)} /> Former team member</label>
      ))}
    </div>
  );
}

/** Which opportunities an assign / follower step changes. */
function OpportunityScope({ value, onChange, lookups }) {
  return (
    <KitField label="Which opportunity" hint="The opportunity that started this workflow (or that a Create / update opportunity step made). Without one: the contact's open opportunities in this pipeline.">
      <KitSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">Any pipeline</option>
        {value && value !== "all" && !lookups.pipelines.some((p) => p.id === value) && <option value={value}>Deleted pipeline</option>}
        {lookups.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </KitSelect>
    </KitField>
  );
}

const capitalize = (st) => st.replace(/^./, (c) => c.toUpperCase());

/**
 * Create / update opportunity. Steps saved before the newer options (no `v: 2`) keep their old behaviour until they
 * are edited here; the first edit converts them (upgradeOpportunityConfig) without changing what they did.
 */
function OpportunityUpsertFields({ config, setConfig, lookups }) {
  const legacy = !(Number(config.v) >= 2);
  const set = (patch) => setConfig(legacy ? { ...upgradeOpportunityConfig(config, lookups.pipelines), ...patch } : patch);
  const pipeline = lookups.pipelines.find((p) => p.id === config.pipeline_id);
  const stages = pipeline?.stages || [];
  const optValue = (st) => (st.id ? `id:${st.id}` : `name:${st.name}`);
  const currentStage = stages.find((st) => config.stage_id && st.id === config.stage_id) || stages.find((st) => st.name === config.stage);
  const reasonText = (r) => (typeof r === "string" ? r : r?.name || r?.label || "");
  const lostReasons = Array.from(new Set((pipeline?.lost_reasons?.length ? pipeline.lost_reasons : lookups.lostReasons || []).map(reasonText).filter(Boolean)));
  return (
    <div className="space-y-4">
      {legacy && (
        <p className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-300">
          This step was set up before the newer options. Until you change something here it works as before: only an open opportunity is updated, and its name is kept.
        </p>
      )}
      <Field label="Pipeline">
        <NativeSelect value={config.pipeline_id || ""} onChange={(e) => set({ pipeline_id: e.target.value, stage: "", stage_id: "" })}>
          <option value="">Select a pipeline…</option>
          {lookups.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </NativeSelect>
      </Field>
      <Field label="Stage" hint="Not set: a new opportunity starts in the first stage and an existing one stays where it is.">
        <NativeSelect value={currentStage ? optValue(currentStage) : ""} disabled={!pipeline} onChange={(e) => {
          const picked = stages.find((st) => optValue(st) === e.target.value);
          set({ stage: picked?.name || "", stage_id: picked?.id || "" });
        }}>
          <option value="">{legacy ? "First stage" : "Not set"}</option>
          {stages.map((st) => <option key={optValue(st)} value={optValue(st)}>{st.name}</option>)}
        </NativeSelect>
      </Field>
      <Field label="Opportunity name" hint="Merge tags work, e.g. {{full_name}} - Website. Empty: a new opportunity is named after the contact and an existing one keeps its name.">
        <TextInput value={config.title ?? ""} placeholder="{{full_name}}" onChange={(e) => set({ title: e.target.value })} />
      </Field>
      <div className="flex gap-3">
        <Field label="Value" className="w-1/2"><TextInput type="number" min="0" value={config.value ?? ""} placeholder="Not set" onChange={(e) => set({ value: e.target.value })} /></Field>
        <Field label="Status" className="w-1/2">
          <NativeSelect value={config.status || ""} onChange={(e) => set({ status: e.target.value })}>
            <option value="">{legacy ? "Open" : "Not set (new: open)"}</option>
            {OPPORTUNITY_STATUSES.map((st) => <option key={st} value={st}>{capitalize(st)}</option>)}
          </NativeSelect>
        </Field>
      </div>
      {config.status === "lost" && (
        <KitField label="Lost reason" hint="Optional.">
          <input className={cn(fieldClass, "h-9")} list="wf-lost-reasons" maxLength={200} placeholder="e.g. Went with a competitor" value={config.lost_reason || ""} onChange={(e) => set({ lost_reason: e.target.value })} />
        </KitField>
      )}
      <datalist id="wf-lost-reasons">{lostReasons.map((r) => <option key={r} value={r} />)}</datalist>
      <KitField label="Source" hint="Optional. Merge tags work, e.g. {{contact.source}}.">
        <input className={cn(fieldClass, "h-9")} maxLength={200} placeholder="e.g. Website form" value={config.source || ""} onChange={(e) => set({ source: e.target.value })} />
      </KitField>
      <KitField label="Owner">
        <StaffSelect value={config.owner} onChange={(v) => set({ owner: v })} lookups={lookups} emptyLabel="Not set (keep the current owner)" allowContactOwner />
      </KitField>
      <KitField label="Moving back to an earlier stage" hint="Not allowed: an opportunity that is already further along stays in its stage (its other fields are still updated).">
        <Segmented
          aria-label="Moving back to an earlier stage"
          items={[{ key: "yes", label: "Allowed" }, { key: "no", label: "Not allowed" }]}
          value={config.allow_backward === false ? "no" : "yes"}
          onChange={(k) => set({ allow_backward: k === "yes" })}
        />
      </KitField>
      <label className="flex items-start gap-2 text-sm text-ink-2">
        <input type="checkbox" className="mt-1" checked={Boolean(config.allow_duplicate)} onChange={(e) => set({ allow_duplicate: e.target.checked })} />
        <span>Always create a new opportunity<span className="block text-xs text-ink-3">{legacy ? "Off: if the contact already has an open opportunity in this pipeline, it is moved to the stage instead." : "Off: the contact's opportunity in this pipeline (open, won or lost) is updated instead."}</span></span>
      </label>
    </div>
  );
}

function WebhookFields({ config, setConfig }) {
  const headers = config.headers || [];
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <Field label="Method" className="w-28">
          <NativeSelect value={config.method || "POST"} onChange={(e) => setConfig({ method: e.target.value })}>
            {["POST", "PUT", "PATCH", "GET"].map((m) => <option key={m}>{m}</option>)}
          </NativeSelect>
        </Field>
        <Field label="URL" className="flex-1">
          <TextInput placeholder="https://example.com/hook" value={config.url || ""} onChange={(e) => setConfig({ url: e.target.value })} />
        </Field>
      </div>
      <div>
        <span className="mb-1.5 block text-[13px] font-medium text-ink-2">Headers</span>
        {headers.map((h, i) => (
          <div key={i} className="mb-2 flex gap-2">
            <TextInput placeholder="Name" value={h.key || ""} onChange={(e) => setConfig({ headers: headers.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)) })} />
            <TextInput placeholder="Value" value={h.value || ""} onChange={(e) => setConfig({ headers: headers.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
            <button type="button" aria-label="Remove header" onClick={() => setConfig({ headers: headers.filter((_, j) => j !== i) })} className="shrink-0 rounded-md p-2 text-ink-3 hover:bg-red-500/10 hover:text-red-400"><Trash2 aria-hidden="true" className="h-4 w-4" /></button>
          </div>
        ))}
        <button type="button" onClick={() => setConfig({ headers: [...headers, { key: "", value: "" }] })} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300"><Plus aria-hidden="true" className="h-4 w-4" /> Add header</button>
      </div>
      <p className="text-xs text-ink-3">The request body is JSON with the workflow, the contact (name, email, phone, company, status, tags) and the trigger. Public http(s) addresses only; the call times out after 10 seconds.</p>
    </div>
  );
}

function FormatterFields({ config, setConfig, lookups }) {
  const op = FORMATTER_OPERATIONS.find((o) => o.value === config.operation) || FORMATTER_OPERATIONS[0];
  const groups = Array.from(new Set(FORMATTER_OPERATIONS.map((o) => o.group)));
  return (
    <div className="space-y-4">
      <Field label="Operation">
        <NativeSelect value={config.operation || ""} onChange={(e) => setConfig({ operation: e.target.value, operand: "" })}>
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {FORMATTER_OPERATIONS.filter((o) => o.group === g).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </optgroup>
          ))}
        </NativeSelect>
      </Field>
      <Field label={op.inputOptional ? "Input (leave empty for today)" : "Input"} hint="A value or merge tag, e.g. {{custom_fields.FIELD_ID}} or {{first_name}}.">
        <TextInput value={config.input || ""} placeholder="{{custom_fields.score}}" onChange={(e) => setConfig({ input: e.target.value })} />
      </Field>
      {op.needsOperand && (
        <Field label={op.operandLabel}>
          {op.operandOptions ? (
            <NativeSelect value={config.operand || ""} onChange={(e) => setConfig({ operand: e.target.value })}>
              <option value="">Select…</option>
              {op.operandOptions.map((o) => <option key={o} value={o}>{o === "iso" ? "ISO 8601 (with time)" : o}</option>)}
            </NativeSelect>
          ) : (
            <TextInput value={config.operand || ""} onChange={(e) => setConfig({ operand: e.target.value })} />
          )}
        </Field>
      )}
      {op.value === "text_replace" && (
        <Field label="Replace with">
          <TextInput value={config.replacement || ""} onChange={(e) => setConfig({ replacement: e.target.value })} />
        </Field>
      )}
      {op.group === "Number" && (
        <Field label="Decimal places">
          <TextInput type="number" min="0" max="10" value={config.decimals ?? 2} onChange={(e) => setConfig({ decimals: e.target.value === "" ? "" : Number(e.target.value) })} />
        </Field>
      )}
      <Field label="Save result to">
        <NativeSelect value={config.output_field || ""} onChange={(e) => setConfig({ output_field: e.target.value })}>
          <option value="">Select a field…</option>
          {lookups.customFields.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>Custom: {f.name}</option>)}
          {UPDATABLE_FIELDS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
        </NativeSelect>
      </Field>
      <p className="text-xs text-ink-3">The result is saved on the contact, so later steps and If / Else conditions can use it.</p>
    </div>
  );
}

/** Ask before deleting a branch / path (with the steps inside it). Undo still works afterwards. */
async function confirmRemoveBranch(b, noun) {
  const n = countSteps(b.steps || []);
  return confirmAction({
    title: `Delete ${noun} “${b.name || noun}”?`,
    description: `${n ? `The ${n} step${n === 1 ? "" : "s"} inside it ${n === 1 ? "is" : "are"} deleted too. ` : ""}You can undo this with Ctrl+Z.`,
    confirmText: noun === "path" ? "Delete Path" : "Delete Branch",
  });
}

function SplitConfig({ step: rawStep, onChange }) {
  const step = { ...rawStep, branches: rawStep.branches || [] };
  const setBranch = (id, patch) => onChange({ ...step, branches: step.branches.map((b) => (b.id === id ? { ...b, ...patch } : b)) });
  const removePath = async (b) => { if (await confirmRemoveBranch(b, "path")) onChange({ ...step, branches: step.branches.filter((x) => x.id !== b.id) }); };
  const used = step.branches.reduce((a, b) => a + (Number(b.percent) || 0), 0);
  const remainder = Math.max(0, 100 - used);
  return (
    <div className="space-y-4">
      <p className="text-xs text-ink-3">Each contact is sent down one path at random, in these proportions. Whatever is left goes down <strong>Remainder</strong>. All paths then continue below the split.</p>
      {step.branches.map((b) => (
        <div key={b.id} className="flex items-end gap-2">
          <Field label="Path name" className="flex-1">
            <TextInput value={b.name} onChange={(e) => setBranch(b.id, { name: e.target.value })} />
          </Field>
          <Field label="Share %" className="w-24">
            <TextInput type="number" min="1" max="100" placeholder="50" value={b.percent ?? ""} onChange={(e) => setBranch(b.id, { percent: e.target.value === "" ? "" : Number(e.target.value) })} />
          </Field>
          <button type="button" disabled={step.branches.length <= 1} aria-label={`Delete path ${b.name}`} onClick={() => removePath(b)} className="mb-1 shrink-0 rounded-md p-2 text-ink-3 hover:bg-red-500/10 hover:text-red-400 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-ink-3">
            <Trash2 aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
      ))}
      <p className={`text-sm tabular-nums ${used > 100 ? "text-red-400" : "text-ink-2"}`}>Remainder: {remainder}%{used > 100 ? " - the paths add up to more than 100%." : ""}</p>
      <button type="button" disabled={step.branches.length >= 4} onClick={() => onChange({ ...step, branches: [...step.branches, { id: newId("brn"), name: `Path ${String.fromCharCode(65 + step.branches.length)}`, percent: Math.min(remainder, 25) || 10, match: "all", conditions: [], steps: [] }] })} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300 disabled:opacity-40">
        <Plus aria-hidden="true" className="h-4 w-4" /> Add path
      </button>
    </div>
  );
}

function IfElseConfig({ step: rawStep, lookups, onChange }) {
  if (rawStep.split) return <SplitConfig step={rawStep} onChange={onChange} />;
  const step = { ...rawStep, branches: rawStep.branches || [] };
  const setBranch = (id, patch) => onChange({ ...step, branches: step.branches.map((b) => (b.id === id ? { ...b, ...patch } : b)) });
  const removeBranch = async (b) => { if (await confirmRemoveBranch(b, "branch")) onChange({ ...step, branches: step.branches.filter((x) => x.id !== b.id) }); };
  return (
    <div className="space-y-5">
      <p className="text-xs text-ink-3">Branches are checked top to bottom. The contact follows the first branch they match; if none match they follow <strong>Else</strong>. All paths then continue below the If / Else.</p>
      {step.branches.map((b, i) => (
        <section key={b.id} className="rounded-lg border border-line p-3">
          <div className="mb-3 flex items-center gap-2">
            <TextInput aria-label="Branch name" value={b.name} onChange={(e) => setBranch(b.id, { name: e.target.value })} />
            <button type="button" disabled={step.branches.length <= 1} aria-label="Delete branch" title={step.branches.length <= 1 ? "An If / Else needs at least one branch" : "Delete branch"} onClick={() => removeBranch(b)} className="shrink-0 rounded-md p-2 text-ink-3 hover:bg-red-500/10 hover:text-red-400 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-ink-3">
              <Trash2 aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
          <ConditionsEditor
            scope="ifelse"
            conditions={b.conditions || []}
            match={b.match}
            tags={lookups.tags}
            customFields={lookups.customFields}
            pipelines={lookups.pipelines}
            staff={lookups.staff}
            onChange={(conditions) => setBranch(b.id, { conditions })}
            onMatchChange={(match) => setBranch(b.id, { match })}
          />
          {i === 0 && step.branches.length === 1 && <p className="mt-2 text-xs text-ink-3">Add more branches to split contacts further.</p>}
        </section>
      ))}
      <button type="button" onClick={() => onChange({ ...step, branches: [...step.branches, { id: newId("brn"), name: `Branch ${step.branches.length + 1}`, match: "all", conditions: [{ field: "contact.tags", operator: "has_tag", value: "" }], steps: [] }] })} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300">
        <Plus aria-hidden="true" className="h-4 w-4" /> Add branch
      </button>
    </div>
  );
}
