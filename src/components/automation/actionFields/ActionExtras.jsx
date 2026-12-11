/**
 * Settings panels of the GoHighLevel-parity actions (and the richer versions of Update contact field, Create task,
 * Assign to user, Internal notification and Webhook). The backend for each lives in functions/src/automation/actions/.
 */
import { useEffect, useMemo, useState } from "react";
import { Copy, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { scopedList } from "@/lib/accountDocs";
import { getSubAccountDoc } from "@/lib/tenancyApi";
import { useAuth } from "@/lib/AuthContext";
import { Segmented } from "@/components/app/kit";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import {
  CONTACT_OWNER, CONTACT_STATUSES, DRIP_UNITS, TASK_TYPES, UPDATABLE_FIELDS, WEBHOOK_METHODS, jsonTemplateValid, resolveStaffMember,
} from "../workflowModel";
import { Field, NativeSelect, TextInput } from "../ui";
import { Check, Group, KeyValueRows, Note, TaggedInput, TaggedTextArea, TriggerTagsHint, useAccountId, useExtraLookups } from "./shared";
import { useTranslation, Trans } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const TIME_ZONES = (() => {
  try { return typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []; } catch { return []; }
})();

function StaffPicker({ value, onChange, lookups, emptyLabel, allowContactOwner = false }) {
  const { t } = useTranslation("automation");
  const known = lookups.staff.some((m) => m.id === value);
  return (
    <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {allowContactOwner && <option value={CONTACT_OWNER}>{t("actions.x.contactOwner")}</option>}
      {value && value !== CONTACT_OWNER && !known && <option value={value}>{t("actions.x.formerMember")}</option>}
      {lookups.staff.map((m) => <option key={m.id} value={m.id}>{m.label || m.name}</option>)}
    </NativeSelect>
  );
}

function StaffChecks({ value, onChange, lookups, by = "id" }) {
  const { t } = useTranslation("automation");
  const list = Array.isArray(value) ? value : [];
  const keyOf = (m) => (by === "email" ? m.email : m.id);
  const toggle = (k) => onChange(list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);
  return (
    <div role="group" className="max-h-44 space-y-1 overflow-y-auto rounded-md border border-line p-2">
      {lookups.staff.length === 0 && <p className="px-1 py-2 text-sm text-ink-3">{t("actions.x.noStaff")}</p>}
      {lookups.staff.map((m) => (
        <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-surface-2">
          <input type="checkbox" checked={list.includes(keyOf(m))} onChange={() => toggle(keyOf(m))} /> {m.label || m.name}
          {by === "email" && <span className="truncate text-xs text-ink-3">{m.email}</span>}
        </label>
      ))}
      {list.filter((k) => !lookups.staff.some((m) => keyOf(m) === k)).map((k) => (
        <label key={k} className="flex items-center gap-2 px-1 py-1 text-sm text-amber-300"><input type="checkbox" checked onChange={() => toggle(k)} /> {by === "email" ? t("actions.x.notOnTeam", { email: k }) : t("actions.x.formerMember")}</label>
      ))}
    </div>
  );
}

/** Contact field options: standard fields, then custom fields. */
function FieldOptions({ lookups }) {
  const { t } = useTranslation("automation");
  return (
    <>
      <optgroup label={t("actions.x.contactFields")}>
        {UPDATABLE_FIELDS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
      </optgroup>
      {lookups.customFields.length > 0 && (
        <optgroup label={t("actions.tags.customFields")}>
          {lookups.customFields.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>{f.name}</option>)}
        </optgroup>
      )}
    </>
  );
}

function CustomFieldSelect({ value, onChange, lookups, emptyLabel }) {
  const { t } = useTranslation("automation");
  return (
    <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {value && !lookups.customFields.some((f) => `custom_fields.${f.id}` === value) && <option value={value}>{t("actions.x.deletedField")}</option>}
      {lookups.customFields.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>{f.name}</option>)}
    </NativeSelect>
  );
}

// ---- Update contact field ----------------------------------------------------------------

function UpdateFieldFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  const field = config.field || "";
  const clear = Boolean(config.clear) && field !== "status";
  return (
    <div className="space-y-4">
      <Field label={t("actions.x.field")}>
        <NativeSelect value={field} onChange={(e) => setConfig({ field: e.target.value, value: "", clear: false })}>
          <option value="">{t("actions.wait.selectField")}</option>
          <FieldOptions lookups={lookups} />
        </NativeSelect>
      </Field>
      {field && field !== "status" && <Check checked={clear} onChange={(v) => setConfig({ clear: v, value: v ? "" : config.value || "" })} label={t("actions.x.clearField")} hint={t("actions.x.clearFieldHint")} />}
      {field && !clear && (
        <Group label={t("actions.x.newValue")} hint={field === "date_of_birth" ? t("actions.x.dateHint") : field === "timezone" ? t("actions.x.tzHint", { tz: "America/New_York" }) : t("actions.x.tagsWork", { tag: "{{trigger.answers.company}}" })}>
          {field === "status" ? (
            <NativeSelect value={config.value || ""} onChange={(e) => setConfig({ value: e.target.value })}>
              <option value="">{t("actions.common.select")}</option>
              {CONTACT_STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
            </NativeSelect>
          ) : field === "timezone" && TIME_ZONES.length ? (
            <>
              <TextInput list="wf-timezones" value={config.value || ""} placeholder="America/New_York" /* i18n-ignore: time zone id */ onChange={(e) => setConfig({ value: e.target.value })} />
              <datalist id="wf-timezones">{TIME_ZONES.map((tz) => <option key={tz} value={tz} />)}</datalist>
            </>
          ) : (
            <TaggedInput value={config.value} onChange={(v) => setConfig({ value: v })} customFields={lookups.customFields} placeholder={field === "date_of_birth" ? "1990-05-21" : t("actions.x.newValue")} ariaLabel={t("actions.x.newValue")} />
          )}
        </Group>
      )}
    </div>
  );
}

// ---- Create task ------------------------------------------------------------------------

function CreateTaskFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  // Steps saved before hours / assignee existed have due_in_days.
  const legacyDays = config.due_unit === undefined && config.due_in_days !== undefined;
  const amount = legacyDays ? config.due_in_days : config.due_amount;
  const unit = legacyDays ? "days" : config.due_unit || "days";
  const setDue = (patch) => setConfig({ due_amount: amount ?? 0, due_unit: unit, due_in_days: null, ...patch });
  const manual = config.task_type === "call" || config.task_type === "sms";
  return (
    <div className="space-y-4">
      <Field label={t("actions.x.type")}>
        <NativeSelect value={config.task_type || "task"} onChange={(e) => setConfig({ task_type: e.target.value })}>
          {TASK_TYPES.map((tt) => <option key={tt.value} value={tt.value}>{tt.label}</option>)}
        </NativeSelect>
      </Field>
      <Group label={t("actions.x.title")} hint={manual ? t("actions.x.titleManualHint") : t("actions.x.titleHint", { tag: "{{first_name}}" })}>
        <TaggedInput value={config.title} onChange={(v) => setConfig({ title: v })} customFields={lookups.customFields} placeholder={manual ? t("actions.x.titleManualPlaceholder", { tag: "{{full_name}}" }) : t("actions.x.titlePlaceholder", { tag: "{{first_name}}" })} ariaLabel={t("actions.x.title")} maxLength={300} />
      </Group>
      <Group label={t("actions.x.description")}>
        <TaggedTextArea value={config.description} onChange={(v) => setConfig({ description: v })} customFields={lookups.customFields} rows={3} ariaLabel={t("actions.x.description")} />
      </Group>
      <Field label={t("actions.x.assignTo")}>
        <StaffPicker value={config.assignee} onChange={(v) => setConfig({ assignee: v })} lookups={lookups} emptyLabel={t("actions.x.nobody")} allowContactOwner />
      </Field>
      <Field label={t("actions.x.dueIn")} hint={t("actions.x.dueInHint")}>
        <div className="flex gap-2">
          <TextInput type="number" min="0" step="1" className="w-24" aria-label={t("actions.x.dueAmount")} value={amount ?? 0} onChange={(e) => setDue({ due_amount: e.target.value === "" ? "" : Number(e.target.value) })} />
          <NativeSelect aria-label={t("actions.x.dueUnit")} value={unit} onChange={(e) => setDue({ due_unit: e.target.value })}>
            <option value="hours">{t("actions.wait.unit.hours")}</option>
            <option value="days">{t("actions.wait.unit.days")}</option>
          </NativeSelect>
        </div>
      </Field>
      {manual && <Note>{t(config.task_type === "call" ? "actions.x.manualCall" : "actions.x.manualSms")}</Note>}
    </div>
  );
}

// ---- Assign to user ------------------------------------------------------------------------

function AssignUserFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  const rr = config.mode === "round_robin";
  const member = resolveStaffMember(config.user, lookups.staff);
  const value = member?.id || config.user || "";
  return (
    <div className="space-y-4">
      <Segmented aria-label={t("actions.x.assignment")} items={[{ key: "single", label: t("actions.x.oneMember") }, { key: "round_robin", label: t("actions.x.roundRobin") }]} value={rr ? "round_robin" : "single"} onChange={(k) => setConfig({ mode: k })} />
      {rr ? (
        <Group label={t("actions.x.rotate")} hint={t("actions.x.rotateHint")}>
          <StaffChecks value={config.users} onChange={(users) => setConfig({ users })} lookups={lookups} />
        </Group>
      ) : (
        <Field label={t("actions.x.member")} hint={lookups.staff.length ? t("actions.x.memberHint") : t("actions.x.noStaffHere")}>
          <NativeSelect value={value} onChange={(e) => setConfig({ user: e.target.value })}>
            <option value="">{t("actions.x.selectMember")}</option>
            {config.user && !member && <option value={config.user}>{t("actions.x.leftTeam", { user: config.user })}</option>}
            {lookups.staff.map((m) => <option key={m.id} value={m.id}>{m.label || m.name}{m.email && m.email !== (m.label || m.name) ? ` (${m.email})` : ""}</option>)}
          </NativeSelect>
        </Field>
      )}
      <Check checked={config.only_unassigned} onChange={(v) => setConfig({ only_unassigned: v })} label={t("actions.x.onlyUnassigned")} hint={t("actions.x.onlyUnassignedHint")} />
    </div>
  );
}

// ---- Internal notification -------------------------------------------------------------------

function NotificationFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  const channels = config.channels || { email: true, sms: false, in_app: false };
  const setChannel = (k, v) => setConfig({ channels: { ...channels, [k]: v } });
  return (
    <div className="space-y-4">
      <Group label={t("actions.x.sendTo")} hint={t("actions.x.sendToHint")}>
        <StaffChecks value={config.recipients} onChange={(recipients) => setConfig({ recipients })} lookups={lookups} by="email" />
        <div className="mt-2"><Check checked={config.include_assigned_user} onChange={(v) => setConfig({ include_assigned_user: v })} label={t("actions.x.contactOwner")} /></div>
      </Group>
      <Group label={t("actions.x.notifyBy")}>
        <div className="flex flex-wrap gap-4">
          <Check checked={channels.email} onChange={(v) => setChannel("email", v)} label={t("actions.msg.email")} />
          <Check checked={channels.sms} onChange={(v) => setChannel("sms", v)} label="SMS" />
          <Check checked={channels.in_app} onChange={(v) => setChannel("in_app", v)} label={t("actions.x.inApp")} />
        </div>
      </Group>
      <Group label={t("actions.msg.subject")}><TaggedInput value={config.subject} onChange={(v) => setConfig({ subject: v })} customFields={lookups.customFields} placeholder={t("actions.x.notifySubjectPlaceholder", { first: "{{first_name}}", last: "{{last_name}}" })} ariaLabel={t("actions.msg.subject")} maxLength={300} /></Group>
      <Group label={t("actions.common.message")}><TaggedTextArea value={config.body} onChange={(v) => setConfig({ body: v })} customFields={lookups.customFields} ariaLabel={t("actions.common.message")} /></Group>
      <p className="text-xs text-ink-3">{t("actions.x.notifyNote")}</p>
    </div>
  );
}

// ---- Webhook ------------------------------------------------------------------------------

function ResponseMap({ rows, onChange, lookups }) {
  const { t } = useTranslation("automation");
  const { customValues } = useExtraLookups(["customValues"]);
  const list = Array.isArray(rows) ? rows : [];
  const set = (i, patch) => onChange(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div>
      {list.map((r, i) => (
        <div key={i} className="mb-2 flex gap-2">
          <TextInput aria-label={t("actions.x.responsePath", { n: i + 1 })} placeholder="data.id" className="font-mono text-xs" value={r.path || ""} onChange={(e) => set(i, { path: e.target.value })} />
          <NativeSelect aria-label={t("actions.x.saveToN", { n: i + 1 })} value={r.target || ""} onChange={(e) => set(i, { target: e.target.value })}>
            <option value="">{t("actions.x.saveTo")}</option>
            <FieldOptions lookups={lookups} />
            {customValues.length > 0 && (
              <optgroup label={t("actions.tags.customValues")}>
                {customValues.map((v) => <option key={v.id} value={`custom_values.${v.id}`}>{v.name}</option>)}
              </optgroup>
            )}
          </NativeSelect>
          <button type="button" aria-label={t("actions.x.removeMapping")} onClick={() => onChange(list.filter((_, j) => j !== i))} className="shrink-0 rounded-md p-2 text-ink-3 hover:bg-red-500/10 hover:text-red-400"><Trash2 aria-hidden="true" className="h-4 w-4" /></button>
        </div>
      ))}
      {list.length < 20 && <button type="button" onClick={() => onChange([...list, { path: "", target: "" }])} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300"><Plus aria-hidden="true" className="h-4 w-4" /> {t("actions.x.saveFromResponse")}</button>}
    </div>
  );
}

function WebhookFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  const method = String(config.method || "POST").toUpperCase();
  const auth = config.auth || { type: "none" };
  const bodyType = config.body_type || "default";
  const jsonOk = bodyType !== "json" || jsonTemplateValid(config.body);
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <Field label={t("actions.hook.method")} className="w-28">
          <NativeSelect value={method} onChange={(e) => setConfig({ method: e.target.value })}>
            {WEBHOOK_METHODS.map((m) => <option key={m}>{m}</option>)}
          </NativeSelect>
        </Field>
        <Field label="URL" className="min-w-0 flex-1">
          <TextInput placeholder="https://example.com/hook" spellCheck={false} value={config.url || ""} onChange={(e) => setConfig({ url: e.target.value })} />
        </Field>
      </div>
      <Group label={t("actions.hook.query")} hint={t("actions.hook.queryHint")}>
        <KeyValueRows rows={config.query} onChange={(query) => setConfig({ query })} keyPlaceholder={t("actions.kv.name")} valuePlaceholder="{{email}}" addLabel={t("actions.hook.addParam")} label={t("actions.hook.param")} />
      </Group>
      <Group label={t("actions.hook.headers")}>
        <KeyValueRows rows={config.headers} onChange={(headers) => setConfig({ headers })} keyPlaceholder={t("actions.kv.name")} valuePlaceholder={t("actions.kv.value")} addLabel={t("actions.hook.addHeader")} label={t("actions.hook.header")} />
      </Group>
      <Field label={t("actions.hook.auth")}>
        <NativeSelect value={auth.type || "none"} onChange={(e) => setConfig({ auth: { ...auth, type: e.target.value } })}>
          <option value="none">{t("actions.hook.authNone")}</option>
          <option value="bearer">{t("actions.hook.bearer")}</option>
          <option value="basic">{t("actions.hook.basic")}</option>
        </NativeSelect>
      </Field>
      {auth.type === "bearer" && (
        <Field label={t("actions.hook.token")}><TextInput type="password" autoComplete="new-password" spellCheck={false} value={auth.token || ""} onChange={(e) => setConfig({ auth: { ...auth, token: e.target.value } })} /></Field>
      )}
      {auth.type === "basic" && (
        <div className="flex gap-2">
          <Field label={t("actions.hook.user")} className="flex-1"><TextInput autoComplete="off" value={auth.username || ""} onChange={(e) => setConfig({ auth: { ...auth, username: e.target.value } })} /></Field>
          <Field label={t("actions.hook.password")} className="flex-1"><TextInput type="password" autoComplete="new-password" value={auth.password || ""} onChange={(e) => setConfig({ auth: { ...auth, password: e.target.value } })} /></Field>
        </div>
      )}
      {auth.type && auth.type !== "none" && <Note tone="warn">{t("actions.hook.credsWarn")}</Note>}
      {method !== "GET" && (
        <Field label={t("actions.hook.body")}>
          <NativeSelect value={bodyType} onChange={(e) => setConfig({ body_type: e.target.value })}>
            <option value="default">{t("actions.hook.bodyDefault")}</option>
            <option value="json">{t("actions.hook.bodyJson")}</option>
            <option value="form">{t("actions.hook.formFields")}</option>
            <option value="none">{t("actions.hook.bodyNone")}</option>
          </NativeSelect>
        </Field>
      )}
      {method !== "GET" && bodyType === "json" && (
        <Group label="JSON" hint={jsonOk ? t("actions.hook.jsonHint", { example: '{ "email": "{{email}}" }' }) : undefined}>
          <TaggedTextArea value={config.body} onChange={(v) => setConfig({ body: v })} customFields={lookups.customFields} rows={6} className="font-mono text-xs" ariaLabel={t("actions.hook.jsonBody")} /* i18n-ignore: JSON example */ placeholder={'{\n  "email": "{{email}}",\n  "name": "{{full_name}}"\n}'} />
          {!jsonOk && <p className="mt-1 text-xs text-red-300">{t("actions.hook.badJson")}</p>}
        </Group>
      )}
      {method !== "GET" && bodyType === "form" && (
        <Group label={t("actions.hook.formFields")}><KeyValueRows rows={config.form} onChange={(form) => setConfig({ form })} keyPlaceholder={t("actions.kv.name")} valuePlaceholder="{{first_name}}" addLabel={t("actions.hook.addField")} label={t("actions.hook.formField")} /></Group>
      )}
      <Group label={t("actions.hook.saveValues")} hint={t("actions.hook.saveValuesHint")}>
        <ResponseMap rows={config.response_map} onChange={(response_map) => setConfig({ response_map })} lookups={lookups} />
      </Group>
      <p className="text-xs text-ink-3">{t("actions.hook.note")}</p>
    </div>
  );
}

// ---- AI --------------------------------------------------------------------------------

function AiFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  return (
    <div className="space-y-4">
      <Group label={t("actions.ai.what")} hint={t("actions.ai.whatHint")}>
        <TaggedTextArea value={config.prompt} onChange={(v) => setConfig({ prompt: v })} customFields={lookups.customFields} rows={5} ariaLabel={t("actions.ai.prompt")} placeholder={t("actions.ai.promptPlaceholder", { name: "{{first_name}}", service: "{{trigger.answers.service}}" })} />
      </Group>
      <Group label={t("actions.ai.tone")}>
        <TaggedTextArea value={config.instructions} onChange={(v) => setConfig({ instructions: v })} customFields={lookups.customFields} rows={2} ariaLabel={t("actions.ai.instructions")} placeholder={t("actions.ai.tonePlaceholder", { name: "{{user.first_name}}" })} />
      </Group>
      <Field label={t("actions.ai.length")}>
        <NativeSelect value={config.length || "medium"} onChange={(e) => setConfig({ length: e.target.value })}>
          <option value="short">{t("actions.ai.short", { n: 60 })}</option>
          <option value="medium">{t("actions.ai.medium", { n: 200 })}</option>
          <option value="long">{t("actions.ai.long", { n: 600 })}</option>
        </NativeSelect>
      </Field>
      <Field label={t("actions.ai.saveTo")}>
        <CustomFieldSelect value={config.save_to} onChange={(v) => setConfig({ save_to: v })} lookups={lookups} emptyLabel={t("actions.ai.dontSave", { tag: "{{ai.output}}" })} />
      </Field>
      <Note tone="info"><Trans t={t} i18nKey="actions.ai.note" values={{ tag: "{{ai.output}}" }} components={{ code: <code /> }} /></Note>
    </div>
  );
}

// ---- Slack, Google Sheets ----------------------------------------------------------------

function SlackFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  return (
    <div className="space-y-4">
      <Field label={t("actions.slack.url")} hint={t("actions.slack.urlHint")}>
        <TextInput placeholder="https://hooks.slack.com/services/..." spellCheck={false} value={config.webhook_url || ""} onChange={(e) => setConfig({ webhook_url: e.target.value.trim() })} />
      </Field>
      <Group label={t("actions.common.message")} hint={t("actions.slack.formatHint")}>
        <TaggedTextArea value={config.text} onChange={(v) => setConfig({ text: v })} customFields={lookups.customFields} ariaLabel={t("actions.slack.message")} placeholder={t("actions.slack.placeholder", { name: "{{full_name}}", email: "{{email}}" })} />
      </Group>
    </div>
  );
}

const APPS_SCRIPT = `function doPost(e) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  var row = JSON.parse(e.postData.contents).row || {};
  var headers = sheet.getLastColumn() ? sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0] : [];
  Object.keys(row).forEach(function (k) {
    if (headers.indexOf(k) < 0) { headers.push(k); sheet.getRange(1, headers.length).setValue(k); }
  });
  sheet.appendRow(headers.map(function (h) { return row[h] !== undefined ? row[h] : ""; }));
  return ContentService.createTextOutput("ok");
}`;

function SheetsFields({ config, setConfig }) {
  const { t } = useTranslation("automation");
  const [showHow, setShowHow] = useState(!config.script_url);
  const copy = async () => {
    try { await navigator.clipboard.writeText(APPS_SCRIPT); toast.success(t("actions.sheets.copied")); } catch { toast.error(t("actions.sheets.copyFailed")); }
  };
  return (
    <div className="space-y-4">
      <Field label={t("actions.sheets.url")}>
        <TextInput placeholder="https://script.google.com/macros/s/.../exec" spellCheck={false} value={config.script_url || ""} onChange={(e) => setConfig({ script_url: e.target.value.trim() })} />
      </Field>
      <Group label={t("actions.sheets.columns")} hint={t("actions.sheets.columnsHint")}>
        <KeyValueRows rows={config.columns} onChange={(columns) => setConfig({ columns })} keyPlaceholder={t("actions.sheets.column")} valuePlaceholder="{{email}}" addLabel={t("actions.sheets.addColumn")} label={t("actions.sheets.column")} max={50} />
        <div className="mt-1"><TriggerTagsHint /></div>
      </Group>
      <div className="rounded-lg border border-line bg-surface-2 p-3 text-xs text-ink-2">
        <button type="button" onClick={() => setShowHow((v) => !v)} className="font-medium text-blue-400 hover:text-blue-300">{showHow ? t("actions.sheets.hide") : t("actions.sheets.how")}</button>
        {showHow && (
          <ol className="mt-2 list-decimal space-y-1 pl-4">
            <li>{t("actions.sheets.step1")}</li>
            <li><Trans t={t} i18nKey="actions.sheets.step2" components={{ copy: <button type="button" onClick={copy} className="inline-flex items-center gap-1 font-medium text-blue-400 hover:text-blue-300" />, icon: <Copy aria-hidden="true" className="h-3 w-3" /> }} /></li>
            <li>{t("actions.sheets.step3")}</li>
            <li>{t("actions.sheets.step4")}</li>
          </ol>
        )}
      </div>
    </div>
  );
}

// ---- One-time code -------------------------------------------------------------------------

function OtpFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  const channel = config.channel || "sms";
  return (
    <div className="space-y-4">
      <Field label={t("actions.otp.saveIn")} hint={t("actions.otp.saveInHint")}>
        <CustomFieldSelect value={config.save_to} onChange={(v) => setConfig({ save_to: v })} lookups={lookups} emptyLabel={t("actions.otp.selectField")} />
      </Field>
      <div className="flex gap-2">
        <Field label={t("actions.otp.digits")} className="w-28">
          <NativeSelect value={String(config.length || 6)} onChange={(e) => setConfig({ length: Number(e.target.value) })}>
            {[4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}</option>)}
          </NativeSelect>
        </Field>
        <Field label={t("actions.otp.sendBy")} className="flex-1">
          <NativeSelect value={channel} onChange={(e) => setConfig({ channel: e.target.value })}>
            <option value="sms">SMS</option>
            <option value="email">{t("actions.msg.email")}</option>
            <option value="none">{t("actions.otp.dontSend")}</option>
          </NativeSelect>
        </Field>
      </div>
      {channel === "email" && <Group label={t("actions.msg.subject")}><TaggedInput value={config.subject} onChange={(v) => setConfig({ subject: v })} customFields={lookups.customFields} ariaLabel={t("actions.msg.subject")} /></Group>}
      {channel !== "none" && (
        <Group label={t("actions.common.message")} hint={t("actions.otp.codeHint", { tag: "{{otp.code}}" })}>
          <TaggedTextArea value={config.message} onChange={(v) => setConfig({ message: v })} customFields={lookups.customFields} extra={[{ tag: "otp.code", label: t("actions.otp.code") }]} rows={3} ariaLabel={t("actions.common.message")} />
        </Group>
      )}
      <p className="text-xs text-ink-3">{t("actions.otp.note")}</p>
    </div>
  );
}

// ---- Membership, invoice -----------------------------------------------------------------

function MembershipFields({ config, setConfig }) {
  const { t } = useTranslation("automation");
  const { offers, loading } = useExtraLookups(["offers"]);
  const revoke = config.action === "revoke";
  return (
    <div className="space-y-4">
      <Segmented aria-label={t("actions.member.access")} items={[{ key: "grant", label: t("actions.member.grant") }, { key: "revoke", label: t("actions.member.revoke") }]} value={revoke ? "revoke" : "grant"} onChange={(k) => setConfig({ action: k })} />
      <Field label={t("actions.member.offer")} hint={!loading && !offers.length ? t("actions.member.noOffers") : undefined}>
        <NativeSelect value={config.offer_id || ""} onChange={(e) => setConfig({ offer_id: e.target.value })}>
          <option value="">{revoke ? t("actions.member.allOffers") : t("actions.member.selectOffer")}</option>
          {config.offer_id && config.offer_id !== "all" && !offers.some((o) => o.id === config.offer_id) && !loading && <option value={config.offer_id}>{t("actions.member.deletedOffer")}</option>}
          {offers.map((o) => <option key={o.id} value={o.id}>{o.name}{o.status && o.status !== "active" ? ` (${o.status})` : ""}</option>)}
        </NativeSelect>
      </Field>
      {!revoke && <Check checked={config.send_welcome !== false} onChange={(v) => setConfig({ send_welcome: v })} label={t("actions.member.welcome")} hint={t("actions.member.welcomeHint")} />}
      <p className="text-xs text-ink-3">{t("actions.member.note")}</p>
    </div>
  );
}

function InvoiceFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  const items = Array.isArray(config.items) && config.items.length ? config.items : [{ name: "", qty: 1, price: "" }];
  const setItem = (i, patch) => setConfig({ items: items.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const total = useMemo(() => items.reduce((n, i) => n + (Number(i.price) || 0) * (Number(i.qty) || 1), 0), [items]);
  const channels = config.channels || { email: true, sms: false };
  return (
    <div className="space-y-4">
      <Group label={t("actions.x.title")}><TaggedInput value={config.title} onChange={(v) => setConfig({ title: v })} customFields={lookups.customFields} placeholder={t("actions.inv.titlePlaceholder", { tag: "{{full_name}}" })} ariaLabel={t("actions.x.title")} maxLength={120} /></Group>
      <Group label={t("actions.inv.items")}>
        {items.map((it, i) => (
          <div key={i} className="mb-2 flex gap-2">
            <TextInput aria-label={t("actions.inv.itemName", { n: i + 1 })} placeholder={t("actions.inv.item")} value={it.name || ""} onChange={(e) => setItem(i, { name: e.target.value })} />
            <TextInput aria-label={t("actions.inv.itemQty", { n: i + 1 })} type="number" min="1" className="w-16" value={it.qty ?? 1} onChange={(e) => setItem(i, { qty: e.target.value === "" ? "" : Number(e.target.value) })} />
            <TextInput aria-label={t("actions.inv.itemPrice", { n: i + 1 })} type="number" min="0" step="0.01" className="w-24" placeholder={t("actions.inv.price")} value={it.price ?? ""} onChange={(e) => setItem(i, { price: e.target.value })} />
            <button type="button" aria-label={t("actions.inv.removeItem")} disabled={items.length <= 1} onClick={() => setConfig({ items: items.filter((_, j) => j !== i) })} className="shrink-0 rounded-md p-2 text-ink-3 hover:bg-red-500/10 hover:text-red-400 disabled:opacity-30"><Trash2 aria-hidden="true" className="h-4 w-4" /></button>
          </div>
        ))}
        <div className="flex items-center justify-between">
          {items.length < 50 && <button type="button" onClick={() => setConfig({ items: [...items, { name: "", qty: 1, price: "" }] })} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300"><Plus aria-hidden="true" className="h-4 w-4" /> {t("actions.inv.addItem")}</button>}
          <span className="text-sm tabular-nums text-ink-2">{t("actions.inv.total", { amount: formatNumber(total, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}</span>
        </div>
      </Group>
      <Field label={t("actions.inv.dueDays")} hint={t("actions.inv.dueDaysHint")}>
        <TextInput type="number" min="0" max="365" className="w-28" value={config.due_days ?? 7} onChange={(e) => setConfig({ due_days: e.target.value === "" ? "" : Number(e.target.value) })} />
      </Field>
      <Group label={t("actions.inv.sendLinkBy")}>
        <div className="flex flex-wrap gap-4">
          <Check checked={channels.email} onChange={(v) => setConfig({ channels: { ...channels, email: v } })} label={t("actions.msg.email")} />
          <Check checked={channels.sms} onChange={(v) => setConfig({ channels: { ...channels, sms: v } })} label={t("actions.inv.smsPay")} />
        </div>
      </Group>
      <p className="text-xs text-ink-3">{t("actions.inv.note")}</p>
    </div>
  );
}

// ---- Documents & contracts ---------------------------------------------------------------

const templateCache = new Map();

/** The sub-account's document templates (not deleted), loaded once per session: { templates, loading }. */
function useDocumentTemplates() {
  const accountId = useAccountId();
  const [state, setState] = useState({ templates: [], loading: Boolean(accountId) });
  useEffect(() => {
    if (!accountId) { setState({ templates: [], loading: false }); return undefined; }
    let alive = true;
    if (!templateCache.has(accountId)) {
      // Firestore, or the VPS API for a sub-account on the VPS (src/lib/accountDocs.js)
      templateCache.set(accountId, scopedList("DocumentTemplate", accountId)
        .then((list) => list.filter((t) => !t.deleted_at)
          .map((t) => ({ id: t.id, name: t.name || "Untitled template", kind: t.kind || "" }))
          .sort((a, b) => a.name.localeCompare(b.name)))
        .catch((err) => { templateCache.delete(accountId); console.warn("[workflow] document templates not loaded:", err?.message); return []; }));
    }
    templateCache.get(accountId).then((templates) => { if (alive) setState({ templates, loading: false }); });
    return () => { alive = false; };
  }, [accountId]);
  return state;
}

function TemplateOptions({ value, templates, loading, emptyLabel }) {
  const { t } = useTranslation("automation");
  return (
    <>
      <option value="">{loading ? t("actions.doc.loading") : emptyLabel}</option>
      {value && !loading && !templates.some((tpl) => tpl.id === value) && <option value={value}>{t("actions.msg.deletedTemplate")}</option>}
      {templates.map((tpl) => <option key={tpl.id} value={tpl.id}>{tpl.name}</option>)}
    </>
  );
}

/**
 * Trigger filter "Template" of the Documents & Contracts triggers (field kind "document_template"). Register it in
 * catalog/extraTriggerFields.jsx EXTRA_FIELD_KINDS: `document_template: DocumentTemplateField`.
 */
export function DocumentTemplateField({ def, value, onChange }) {
  const { t } = useTranslation("automation");
  const { templates, loading } = useDocumentTemplates();
  return (
    <>
      <NativeSelect aria-label={def?.label || t("actions.doc.template")} value={value || ""} onChange={(e) => onChange(e.target.value)}>
        <TemplateOptions value={value} templates={templates} loading={loading} emptyLabel={t("actions.doc.anyTemplate")} />
      </NativeSelect>
      {!loading && !templates.length && <span className="mt-1 block text-xs text-ink-3">{t("actions.doc.noTemplates")}</span>}
    </>
  );
}

/** Signing-link channels; labels come from automation:actions.doc.channel.<key>. */
const DOCUMENT_CHANNELS = ["email", "sms", "both"];

function SendDocumentFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  const { templates, loading } = useDocumentTemplates();
  return (
    <div className="space-y-4">
      <Field label={t("actions.doc.template")} hint={!loading && !templates.length ? t("actions.doc.noTemplates") : t("actions.msg.tagsFilled")}>
        <NativeSelect value={config.template_id || ""} onChange={(e) => setConfig({ template_id: e.target.value })}>
          <TemplateOptions value={config.template_id} templates={templates} loading={loading} emptyLabel={t("actions.msg.selectTemplate")} />
        </NativeSelect>
      </Field>
      <Group label={t("actions.doc.sendBy")}>
        <Segmented aria-label={t("actions.doc.sendBy")} items={DOCUMENT_CHANNELS.map((key) => ({ key, label: t(`actions.doc.channel.${key}`) }))} value={config.channel || "email"} onChange={(k) => setConfig({ channel: k })} />
      </Group>
      <Field label={t("actions.doc.companySigner")} hint={t("actions.doc.companySignerHint")}>
        <StaffPicker value={config.company_signer} onChange={(v) => setConfig({ company_signer: v })} lookups={lookups} emptyLabel={t("actions.doc.nobody")} />
      </Field>
      <Field label={t("actions.doc.expires")} hint={t("actions.doc.expiresHint")}>
        <TextInput type="number" min="0" max="365" className="w-28" value={config.expires_days ?? 30} onChange={(e) => setConfig({ expires_days: e.target.value === "" ? "" : Number(e.target.value) })} />
      </Field>
      <Note>{t("actions.doc.note")}</Note>
    </div>
  );
}

// ---- Drip, end, copy contact, custom value -----------------------------------------------

function DripFields({ config, setConfig }) {
  const { t } = useTranslation("automation");
  return (
    <div className="space-y-4">
      <Field label={t("actions.drip.perBatch")}>
        <TextInput type="number" min="1" max="10000" className="w-32" value={config.batch_size ?? ""} onChange={(e) => setConfig({ batch_size: e.target.value === "" ? "" : Number(e.target.value) })} />
      </Field>
      <Field label={t("actions.drip.every")}>
        <div className="flex gap-2">
          <TextInput type="number" min="1" className="w-24" aria-label={t("actions.drip.interval")} value={config.interval_amount ?? ""} onChange={(e) => setConfig({ interval_amount: e.target.value === "" ? "" : Number(e.target.value) })} />
          <NativeSelect aria-label={t("actions.drip.intervalUnit")} value={config.interval_unit || "hours"} onChange={(e) => setConfig({ interval_unit: e.target.value })}>
            {DRIP_UNITS.map((u) => <option key={u} value={u}>{t(`actions.wait.unit.${u}`, { defaultValue: u })}</option>)}
          </NativeSelect>
        </div>
      </Field>
      <p className="text-xs text-ink-3">{t("actions.drip.note")}</p>
    </div>
  );
}

/**
 * The saved target's name for people who can't list the agency's sub-accounts: only read when the target is one of
 * their own assigned sub-accounts (any other SubAccount read is refused by the rules), else null (the id is shown).
 */
function useSavedTargetName(targetId, enabled) {
  const { user } = useAuth();
  const readable = Boolean(enabled && targetId && (user?.assigned_subaccounts || []).includes(targetId));
  const [names, setNames] = useState({});
  useEffect(() => {
    if (!readable || names[targetId] !== undefined) return undefined;
    let alive = true;
    getSubAccountDoc(targetId)
      .then((s) => { if (alive) setNames((m) => ({ ...m, [targetId]: s ? s.name || s.business_name || null : null })); })
      .catch(() => { if (alive) setNames((m) => ({ ...m, [targetId]: null })); });
    return () => { alive = false; };
  }, [readable, targetId, names]);
  return readable ? names[targetId] || null : null;
}

function CopyContactFields({ config, setConfig }) {
  const { t } = useTranslation("automation");
  const accountId = useAccountId();
  const { subAccounts, loading, subAccountsAllowed } = useExtraLookups(["subAccounts"]);
  const savedTarget = config.sub_account_id || "";
  const savedTargetName = useSavedTargetName(savedTarget, !subAccountsAllowed);
  return (
    <div className="space-y-4">
      {subAccountsAllowed ? (
        <Field label={t("actions.copy.to")} hint={!loading && !subAccounts.length ? t("actions.copy.noOthers") : undefined}>
          <NativeSelect value={savedTarget} onChange={(e) => setConfig({ sub_account_id: e.target.value })}>
            <option value="">{t("actions.copy.select")}</option>
            {savedTarget && !loading && !subAccounts.some((s) => s.id === savedTarget) && <option value={savedTarget}>{t("actions.copy.hidden")}</option>}
            {subAccounts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </NativeSelect>
        </Field>
      ) : (
        <Group label={t("actions.copy.to")}>
          {savedTarget && (
            <p className="mb-2 truncate rounded-lg border border-line-2 bg-surface-2 px-3 py-2 text-[13.5px] text-ink-2" title={savedTarget}>
              {savedTargetName || savedTarget}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2">
            <p className="text-xs leading-relaxed text-ink-3">{t("actions.copy.ownerOnly")}</p>
            <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId || null} kind="role" requestKey="automation:copy_contact_target" label={t("actions.copy.requestLabel")} note={t("actions.copy.requestNote")} />
          </div>
        </Group>
      )}
      <Field label={t("actions.copy.ifExists")}>
        <NativeSelect value={config.if_exists === "skip" ? "skip" : "update"} onChange={(e) => setConfig({ if_exists: e.target.value })}>
          <option value="update">{t("actions.copy.update")}</option>
          <option value="skip">{t("actions.copy.skip")}</option>
        </NativeSelect>
      </Field>
      <Check checked={config.copy_tags !== false} onChange={(v) => setConfig({ copy_tags: v })} label={t("actions.copy.tags")} />
      <Check checked={config.copy_custom_fields !== false} onChange={(v) => setConfig({ copy_custom_fields: v })} label={t("actions.copy.fields")} />
      <Field label={t("actions.copy.addTags")} hint={t("actions.copy.commaSeparated")}>
        <TextInput placeholder={t("actions.copy.tagPlaceholder")} value={config.add_tags || ""} onChange={(e) => setConfig({ add_tags: e.target.value })} />
      </Field>
      <Note tone="warn">{t("actions.copy.warn")}</Note>
    </div>
  );
}

// ---- Create / find / delete contact -----------------------------------------------------------

/** "Run the next steps for": the contact already in the workflow, or the one this step created / found. */
function NextStepsFor({ config, setConfig, label }) {
  const { t } = useTranslation("automation");
  return (
    <Field label={t("actions.contact.nextSteps")} hint={t("actions.contact.nextStepsHint")}>
      <NativeSelect value={config.use_contact ? "new" : "same"} onChange={(e) => setConfig({ use_contact: e.target.value === "new" })}>
        <option value="same">{t("actions.contact.sameContact")}</option>
        <option value="new">{label}</option>
      </NativeSelect>
    </Field>
  );
}

function ContactInput({ name, config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  const label = t(`actions.contact.${name}`);
  return (
    <Group label={label}>
      <TaggedInput value={config[name]} onChange={(v) => setConfig({ [name]: v })} customFields={lookups.customFields} ariaLabel={label} maxLength={200} />
    </Group>
  );
}

function CreateContactFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  return (
    <div className="space-y-4">
      {["first_name", "last_name", "email", "phone"].map((name) => <ContactInput key={name} name={name} config={config} setConfig={setConfig} lookups={lookups} />)}
      <Field label={t("actions.contact.tags")} hint={t("actions.copy.commaSeparated")}>
        <TextInput placeholder={t("actions.copy.tagPlaceholder")} value={Array.isArray(config.tags) ? config.tags.join(", ") : config.tags || ""} onChange={(e) => setConfig({ tags: e.target.value })} />
      </Field>
      <NextStepsFor config={config} setConfig={setConfig} label={t("actions.contact.newContact")} />
      <Note>{t("actions.contact.duplicates")}</Note>
    </div>
  );
}

function FindContactFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  return (
    <div className="space-y-4">
      <p className="text-xs text-ink-3">{t("actions.contact.findHint")}</p>
      {["email", "phone"].map((name) => <ContactInput key={name} name={name} config={config} setConfig={setConfig} lookups={lookups} />)}
      <NextStepsFor config={config} setConfig={setConfig} label={t("actions.contact.foundContact")} />
      <Field label={t("actions.contact.notFound")}>
        <NativeSelect value={config.if_not_found === "end" ? "end" : "continue"} onChange={(e) => setConfig({ if_not_found: e.target.value })}>
          <option value="end">{t("actions.contact.notFoundEnd")}</option>
          <option value="continue">{t("actions.contact.notFoundContinue")}</option>
        </NativeSelect>
      </Field>
    </div>
  );
}

function DeleteContactFields() {
  const { t } = useTranslation("automation");
  return <Note tone="warn">{t("actions.contact.deleteNote")}</Note>;
}

function CustomValueFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  const { customValues, loading } = useExtraLookups(["customValues"]);
  const picked = customValues.find((v) => v.id === config.custom_value_id);
  return (
    <div className="space-y-4">
      <Field label={t("actions.cv.label")} hint={!loading && !customValues.length ? t("actions.cv.none") : picked ? t("actions.cv.now", { value: String(picked.value ?? "").slice(0, 120) || t("actions.cv.empty") }) : undefined}>
        <NativeSelect value={config.custom_value_id || ""} onChange={(e) => setConfig({ custom_value_id: e.target.value })}>
          <option value="">{t("actions.cv.select")}</option>
          {config.custom_value_id && !loading && !picked && <option value={config.custom_value_id}>{t("actions.cv.deleted")}</option>}
          {customValues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </NativeSelect>
      </Field>
      <Group label={t("actions.x.newValue")} hint={t("actions.cv.hint")}>
        <TaggedInput value={config.value} onChange={(v) => setConfig({ value: v })} customFields={lookups.customFields} ariaLabel={t("actions.x.newValue")} />
      </Group>
    </div>
  );
}

function EndWorkflowFields() {
  const { t } = useTranslation("automation");
  return <p className="text-sm text-ink-2">{t("actions.end.note")}</p>;
}

/** type -> panel component ({ step, config, setConfig, lookups }) for the actions handled here. */
export const EXTRA_ACTION_FIELDS = {
  update_contact_field: UpdateFieldFields,
  create_task: CreateTaskFields,
  assign_user: AssignUserFields,
  internal_notification: NotificationFields,
  custom_webhook: WebhookFields,
  ai_generate: AiFields,
  slack_message: SlackFields,
  google_sheets_row: SheetsFields,
  send_otp: OtpFields,
  membership_access: MembershipFields,
  send_invoice: InvoiceFields,
  send_document: SendDocumentFields,
  drip: DripFields,
  copy_contact: CopyContactFields,
  create_contact: CreateContactFields,
  find_contact: FindContactFields,
  delete_contact: DeleteContactFields,
  update_custom_value: CustomValueFields,
  end_workflow: EndWorkflowFields,
};
