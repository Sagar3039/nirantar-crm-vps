import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash2, Send, RotateCcw, Pencil, Workflow } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { EmptyState, Field, FormDialog, NativeSelect, Section, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { LoadError, LoadingRows } from "./parts";
import {
  CHANNEL_LABELS, CHANNEL_ORDER, MATCH_OPS, RECIPIENT_LABELS, ROLE_OPTIONS, delayLabel, emptyAction, emptyRule, fieldsOf, idList, insertField,
  joinDelay, ruleErrors, ruleToForm, splitDelay,
} from "@/lib/platformEventsModel";
import { createRule, deleteRule, getCatalogue, listRules, restoreRule, setRuleEnabled, testRule, updateRule } from "@/lib/platformEventsApi";

const errText = (err) => err?.details?.errors?.join(" ") || err?.message || "Something went wrong. Try again.";

/**
 * Platform Settings > System Workflows: WHEN a platform event happens (+ conditions) THEN email / in-app notification /
 * pop-up / highlight, with merge fields and a delay. The shipped workflows can be edited, turned off and restored;
 * your own can be deleted. "Send me a test" runs every action for you with sample data.
 */
export default function SystemWorkflowsSection({ api = null }) {
  const io = useMemo(() => api || { getCatalogue, listRules, createRule, updateRule, setRuleEnabled, restoreRule, testRule, deleteRule }, [api]);
  const [catalogue, setCatalogue] = useState(null);
  const [rules, setRules] = useState(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(null); // { id?, form }
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const [c, r] = await Promise.all([io.getCatalogue(), io.listRules()]);
      setCatalogue(c);
      setRules(r.rules || []);
    } catch (err) {
      setError(errText(err));
    }
  }, [io]);
  useEffect(() => { load(); }, [load]);

  const eventLabel = (type) => catalogue?.events?.find((e) => e.type === type)?.label || type;
  const replace = (rule) => setRules((list) => (list || []).map((r) => (r.id === rule.id ? { ...r, ...rule } : r)));

  const toggle = async (rule, on) => {
    replace({ ...rule, enabled: on });
    try {
      replace((await io.setRuleEnabled(rule.id, on)).rule);
      toast.success(on ? `"${rule.name}" is on.` : `"${rule.name}" is off.`);
    } catch (err) {
      replace(rule);
      toast.error(errText(err));
    }
  };
  const test = async (rule) => {
    setBusy(rule.id);
    try {
      const r = await io.testRule(rule.id);
      const failed = (r.sent || []).filter((x) => x.status !== "sent");
      if (failed.length) toast.error(`Test: ${failed.map((x) => `${CHANNEL_LABELS[x.channel]} ${x.status}${x.error ? ` (${x.error})` : ""}`).join("; ")}`);
      else toast.success(`Test sent to you: ${(r.sent || []).map((x) => CHANNEL_LABELS[x.channel]).join(", ")}. Pop-ups and banners show on your next page load.`);
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setBusy("");
    }
  };
  const restore = async (rule) => {
    if (!(await confirmAction({ title: "Restore this workflow?", description: `"${rule.name}" goes back to how it shipped, and is turned on. Your changes to it are lost.`, confirmText: "Restore" }))) return;
    try { replace((await io.restoreRule(rule.id)).rule); toast.success("Workflow restored."); } catch (err) { toast.error(errText(err)); }
  };
  const remove = async (rule) => {
    if (!(await confirmAction({ title: "Delete this workflow?", description: `"${rule.name}" stops right away. Messages it already sent stay in the delivery log.`, confirmText: "Delete Workflow", tone: "danger" }))) return;
    try { await io.deleteRule(rule.id); setRules((l) => l.filter((r) => r.id !== rule.id)); toast.success("Workflow deleted."); } catch (err) { toast.error(errText(err)); }
  };
  const saved = (rule, isNew) => {
    setRules((list) => (isNew ? [...(list || []), rule] : (list || []).map((r) => (r.id === rule.id ? { ...r, ...rule } : r))));
    setEditing(null);
    toast.success(isNew ? "Workflow created." : "Workflow saved.");
  };

  if (error) return <div className="panel"><LoadError message={error} onRetry={load} /></div>;
  if (!rules || !catalogue) return <div className="panel"><LoadingRows /></div>;

  return (
    <div className="space-y-4">
      <Section
        title="System Workflows"
        description="Automatic messages when something happens on the platform: invitations, disabled accounts, trials, support tickets. They run for every agency and sub-account."
        actions={<Button type="button" onClick={() => setEditing({ form: emptyRule() })}><Plus aria-hidden="true" /> New Workflow</Button>}
        flush
      >
        {rules.length === 0 ? (
          <EmptyState icon={Workflow} title="No workflows yet" body="Create one to send a message when a platform event happens." compact />
        ) : (
          <ul className="divide-y divide-line border-t border-line" aria-label="System workflows">
            {rules.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-5 py-3" data-rule={r.id}>
                <Switch checked={r.enabled} onCheckedChange={(v) => toggle(r, v)} aria-label={`${r.enabled ? "Turn off" : "Turn on"} ${r.name}`} />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-[13.5px] font-medium text-ink">
                    {r.name}
                    {r.is_default && <StatusPill tone="neutral" dot={false}>Built-in</StatusPill>}
                    {!r.enabled && <StatusPill tone="neutral">Off</StatusPill>}
                  </p>
                  <p className="mt-0.5 text-[12.5px] text-ink-3">
                    When <span className="text-ink-2">{eventLabel(r.event_type)}</span> · {delayLabel(r.delay_minutes)} · {(r.actions || []).map((a) => CHANNEL_LABELS[a.channel]).join(", ")}
                    {r.stats ? ` · ${r.stats.sent_30d} sent in 30 days${r.stats.failed_30d ? `, ${r.stats.failed_30d} failed` : ""}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <Button type="button" size="sm" variant="ghost" onClick={() => setEditing({ id: r.id, form: ruleToForm(r), isDefault: r.is_default })}><Pencil aria-hidden="true" /> Edit</Button>
                  <Button type="button" size="sm" variant="ghost" disabled={busy === r.id} onClick={() => test(r)}><Send aria-hidden="true" /> Send me a test</Button>
                  {r.is_default
                    ? <Button type="button" size="sm" variant="ghost" onClick={() => restore(r)} aria-label={`Restore ${r.name}`}><RotateCcw aria-hidden="true" /></Button>
                    : <Button type="button" size="sm" variant="ghost" onClick={() => remove(r)} aria-label={`Delete ${r.name}`}><Trash2 aria-hidden="true" /></Button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {editing && <RuleEditor key={editing.id || "new"} catalogue={catalogue} editing={editing} io={io} onClose={() => setEditing(null)} onSaved={saved} />}
    </div>
  );
}

function RuleEditor({ catalogue, editing, io, onClose, onSaved }) {
  const [form, setForm] = useState(editing.form);
  const [errors, setErrors] = useState([]);
  const [saving, setSaving] = useState(false);
  const delay = splitDelay(form.delay_minutes);
  const [delayUnit, setDelayUnit] = useState(delay.unit);
  const [delayValue, setDelayValue] = useState(String(delay.value));
  const lastField = useRef(null); // { index, key, el }
  const fields = fieldsOf(catalogue, form.event_type);
  const groups = catalogue?.groups || [];

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setCond = (patch) => setForm((f) => ({ ...f, conditions: { ...f.conditions, ...patch } }));
  const setAction = (i, patch) => setForm((f) => ({ ...f, actions: f.actions.map((a, j) => (j === i ? { ...a, ...patch } : a)) }));
  const textProps = (i, key) => ({
    value: form.actions[i][key] || "",
    onChange: (e) => setAction(i, { [key]: e.target.value }),
    onFocus: (e) => { lastField.current = { index: i, key, el: e.target }; },
  });
  const insert = (field) => {
    const at = lastField.current;
    if (!at) { toast.message("Click into a title or message first, then pick the field."); return; }
    const cur = form.actions[at.index]?.[at.key] || "";
    const { text, caret } = insertField(cur, field, at.el?.selectionStart ?? null);
    setAction(at.index, { [at.key]: text });
    requestAnimationFrame(() => { try { at.el.focus(); at.el.setSelectionRange(caret, caret); } catch { /* gone */ } });
  };

  const submit = async () => {
    const payload = { ...form, delay_minutes: joinDelay(delayValue, delayUnit), conditions: { ...form.conditions, agency_ids: form.conditions.agency_ids || [] } };
    const found = ruleErrors(payload);
    setErrors(found);
    if (found.length) return;
    setSaving(true);
    try {
      const r = editing.id ? await io.updateRule(editing.id, payload) : await io.createRule(payload);
      onSaved(r.rule, !editing.id);
    } catch (err) {
      setErrors(err?.details?.errors || [errText(err)]);
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog open onOpenChange={(o) => { if (!o) onClose(); }} size="xl" title={editing.id ? "Edit System Workflow" : "New System Workflow"}
      description="When the event happens and the conditions match, every action runs for each person it goes to." onSubmit={submit} submitting={saving} submitText="Save Workflow">
      <div className="space-y-5">
        {errors.length > 0 && (
          <div role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
            <ul className="list-disc pl-4">{errors.map((e) => <li key={e}>{e}</li>)}</ul>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" required><Input value={form.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} /></Field>
          <Field label="When this happens" required>
            <NativeSelect value={form.event_type} onChange={(e) => set({ event_type: e.target.value })}>
              {groups.map((g) => (
                <optgroup key={g.id} label={g.label}>
                  {catalogue.events.filter((e) => e.group === g.id).map((e) => <option key={e.type} value={e.type}>{e.label}{e.emitted ? "" : " (not sent yet)"}</option>)}
                </optgroup>
              ))}
            </NativeSelect>
          </Field>
        </div>
        <EventHint event={catalogue.events.find((e) => e.type === form.event_type)} />

        <fieldset className="space-y-3 rounded-lg border border-line p-4">
          <legend className="px-1 text-[12.5px] font-medium text-ink-2">Conditions (optional)</legend>
          <div>
            <p className="text-[12.5px] text-ink-3">Only send to these roles</p>
            <div className="mt-1.5 flex flex-wrap gap-3">
              {ROLE_OPTIONS.map((r) => (
                <label key={r.id} className="flex items-center gap-1.5 text-[13px] text-ink-2">
                  <input type="checkbox" checked={form.conditions.roles.includes(r.id)} onChange={(e) => setCond({ roles: e.target.checked ? [...form.conditions.roles, r.id] : form.conditions.roles.filter((x) => x !== r.id) })} />
                  {r.label}
                </label>
              ))}
            </div>
          </div>
          <Field label="Only for these agencies" hint="Agency IDs, separated by commas. Empty = every agency.">
            <Input value={(form.conditions.agency_ids || []).join(", ")} onChange={(e) => setCond({ agency_ids: idList(e.target.value) })} placeholder="All agencies" />
          </Field>
          <label className="flex items-center gap-2 text-[13px] text-ink-2">
            <input type="checkbox" checked={Boolean(form.conditions.exclude_actor)} onChange={(e) => setCond({ exclude_actor: e.target.checked })} />
            Don&apos;t send it to the person who did it
          </label>
          {form.conditions.match.map((m, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[1fr_140px_1fr_auto]">
              <NativeSelect aria-label={`Condition ${i + 1} field`} value={m.field} onChange={(e) => setCond({ match: form.conditions.match.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)) })}>
                {fields.filter((f) => !/^(recipient|brand|app_url)/.test(f)).map((f) => <option key={f} value={f}>{f}</option>)}
              </NativeSelect>
              <NativeSelect aria-label={`Condition ${i + 1} operator`} value={m.op} onChange={(e) => setCond({ match: form.conditions.match.map((x, j) => (j === i ? { ...x, op: e.target.value } : x)) })}>
                {MATCH_OPS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </NativeSelect>
              <Input aria-label={`Condition ${i + 1} value`} disabled={m.op === "exists"} value={m.value ?? ""} onChange={(e) => setCond({ match: form.conditions.match.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove condition ${i + 1}`} onClick={() => setCond({ match: form.conditions.match.filter((_, j) => j !== i) })}><Trash2 aria-hidden="true" /></Button>
            </div>
          ))}
          {form.conditions.match.length < 5 && (
            <Button type="button" variant="outline" size="sm" onClick={() => setCond({ match: [...form.conditions.match, { field: fields.find((f) => !/^(recipient|brand|app_url)/.test(f)) || "agency.name", op: "eq", value: "" }] })}>
              <Plus aria-hidden="true" /> Add Condition
            </Button>
          )}
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-[160px_160px_1fr] sm:items-end">
          <Field label="Wait before sending"><Input type="number" min={0} value={delayValue} onChange={(e) => setDelayValue(e.target.value)} /></Field>
          <Field label="Unit">
            <NativeSelect value={delayUnit} onChange={(e) => setDelayUnit(e.target.value)}>
              <option value="minutes">minutes</option><option value="hours">hours</option><option value="days">days</option>
            </NativeSelect>
          </Field>
          <p className="pb-2 text-[12.5px] text-ink-3">{delayLabel(joinDelay(delayValue, delayUnit))}</p>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[13.5px] font-semibold text-ink">Actions</h3>
            <span className="ml-auto text-[12px] text-ink-3">Insert field:</span>
            <NativeSelect aria-label="Insert a merge field" size="sm" value="" onChange={(e) => { if (e.target.value) insert(e.target.value); }} className="w-56">
              <option value="">Choose a field…</option>
              {fields.map((f) => <option key={f} value={f}>{`{{${f}}}`}</option>)}
            </NativeSelect>
          </div>
          {form.actions.map((a, i) => (
            <fieldset key={a.id} className="space-y-3 rounded-lg border border-line p-4" aria-label={`Action ${i + 1}`}>
              <div className="flex flex-wrap items-center gap-3">
                <NativeSelect aria-label={`Action ${i + 1} channel`} value={a.channel} onChange={(e) => setAction(i, { channel: e.target.value })} className="w-56">
                  {CHANNEL_ORDER.map((c) => <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>)}
                </NativeSelect>
                <div className="flex flex-wrap gap-3">
                  {Object.entries(RECIPIENT_LABELS).map(([id, label]) => (
                    <label key={id} className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
                      <input type="checkbox" checked={a.to.includes(id)} onChange={(e) => setAction(i, { to: e.target.checked ? [...a.to, id] : a.to.filter((x) => x !== id) })} />
                      {label}
                    </label>
                  ))}
                </div>
                {form.actions.length > 1 && (
                  <Button type="button" variant="ghost" size="icon" className="ml-auto" aria-label={`Remove action ${i + 1}`} onClick={() => set({ actions: form.actions.filter((_, j) => j !== i) })}><Trash2 aria-hidden="true" /></Button>
                )}
              </div>
              {a.channel === "email" && <Field label="Subject"><Input {...textProps(i, "subject")} placeholder="Same as the title" /></Field>}
              <Field label={a.channel === "highlight" ? "Banner text" : "Title"} required><Input {...textProps(i, "title")} /></Field>
              <Field label="Message" required={a.channel === "email" || a.channel === "popup"}><Textarea rows={3} {...textProps(i, "body")} /></Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Link" hint="An app path like /settings?tab=billing, an https:// address, or a field like {{ticket.link}}."><Input {...textProps(i, "link")} /></Field>
                <Field label="Button text"><Input {...textProps(i, "cta_label")} placeholder="Open" /></Field>
              </div>
              {a.channel === "popup" && (
                <Field label="Show the pop-up">
                  <NativeSelect value={a.popup_mode} onChange={(e) => setAction(i, { popup_mode: e.target.value })}>
                    <option value="once">Once</option><option value="until_dismissed">On every page load until dismissed</option>
                  </NativeSelect>
                </Field>
              )}
              {a.channel === "highlight" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Show as">
                    <NativeSelect value={a.highlight_style} onChange={(e) => setAction(i, { highlight_style: e.target.value })}>
                      <option value="banner">A banner at the top of the app</option><option value="menu">A highlighted menu item</option>
                    </NativeSelect>
                  </Field>
                  {a.highlight_style === "menu" && <Field label="Menu path" hint="The menu link to mark “New”, e.g. /settings or /conversations."><Input {...textProps(i, "menu_path")} /></Field>}
                </div>
              )}
              {(a.channel === "popup" || a.channel === "highlight") && (
                <Field label="Hide it after (hours)" hint="0 = until dismissed."><Input type="number" min={0} value={a.expires_hours || 0} onChange={(e) => setAction(i, { expires_hours: Number(e.target.value) || 0 })} /></Field>
              )}
            </fieldset>
          ))}
          {form.actions.length < 6 && (
            <Button type="button" variant="outline" size="sm" onClick={() => set({ actions: [...form.actions, emptyAction("email")] })}><Plus aria-hidden="true" /> Add Action</Button>
          )}
        </div>
      </div>
    </FormDialog>
  );
}

function EventHint({ event }) {
  if (!event) return null;
  return (
    <p className="-mt-2 text-[12.5px] text-ink-3">
      {event.description} Goes to “The person it is about” = {event.subject.toLowerCase()}.
      {event.emitted ? "" : ` ${event.note || "Not sent by the platform yet."}`}
    </p>
  );
}
