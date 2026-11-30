/**
 * Settings panels of the GoHighLevel-parity actions (and the richer versions of Update contact field, Create task,
 * Assign to user, Internal notification and Webhook). The backend for each lives in functions/src/automation/actions/.
 */
import { useEffect, useMemo, useState } from "react";
import { Copy, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { doc, getDoc } from "firebase/firestore";
import { scopedList } from "@/lib/accountDocs";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { Segmented } from "@/components/app/kit";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import {
  CONTACT_OWNER, CONTACT_STATUSES, DRIP_UNITS, TASK_TYPES, UPDATABLE_FIELDS, WEBHOOK_METHODS, jsonTemplateValid, resolveStaffMember,
} from "../workflowModel";
import { Field, NativeSelect, TextInput } from "../ui";
import { Check, Group, KeyValueRows, Note, TaggedInput, TaggedTextArea, TriggerTagsHint, useAccountId, useExtraLookups } from "./shared";

const TIME_ZONES = (() => {
  try { return typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []; } catch { return []; }
})();

function StaffPicker({ value, onChange, lookups, emptyLabel, allowContactOwner = false }) {
  const known = lookups.staff.some((m) => m.id === value);
  return (
    <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {allowContactOwner && <option value={CONTACT_OWNER}>The contact's assigned user</option>}
      {value && value !== CONTACT_OWNER && !known && <option value={value}>Former team member</option>}
      {lookups.staff.map((m) => <option key={m.id} value={m.id}>{m.label || m.name}</option>)}
    </NativeSelect>
  );
}

function StaffChecks({ value, onChange, lookups, by = "id" }) {
  const list = Array.isArray(value) ? value : [];
  const keyOf = (m) => (by === "email" ? m.email : m.id);
  const toggle = (k) => onChange(list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);
  return (
    <div role="group" className="max-h-44 space-y-1 overflow-y-auto rounded-md border border-line p-2">
      {lookups.staff.length === 0 && <p className="px-1 py-2 text-sm text-ink-3">No team members found.</p>}
      {lookups.staff.map((m) => (
        <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-surface-2">
          <input type="checkbox" checked={list.includes(keyOf(m))} onChange={() => toggle(keyOf(m))} /> {m.label || m.name}
          {by === "email" && <span className="truncate text-xs text-ink-3">{m.email}</span>}
        </label>
      ))}
      {list.filter((k) => !lookups.staff.some((m) => keyOf(m) === k)).map((k) => (
        <label key={k} className="flex items-center gap-2 px-1 py-1 text-sm text-amber-300"><input type="checkbox" checked onChange={() => toggle(k)} /> {by === "email" ? `${k} (not on this team)` : "Former team member"}</label>
      ))}
    </div>
  );
}

/** Contact field options: standard fields, then custom fields. */
function FieldOptions({ lookups }) {
  return (
    <>
      <optgroup label="Contact fields">
        {UPDATABLE_FIELDS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
      </optgroup>
      {lookups.customFields.length > 0 && (
        <optgroup label="Custom fields">
          {lookups.customFields.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>{f.name}</option>)}
        </optgroup>
      )}
    </>
  );
}

function CustomFieldSelect({ value, onChange, lookups, emptyLabel }) {
  return (
    <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {value && !lookups.customFields.some((f) => `custom_fields.${f.id}` === value) && <option value={value}>Deleted custom field</option>}
      {lookups.customFields.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>{f.name}</option>)}
    </NativeSelect>
  );
}

// ---- Update contact field ----------------------------------------------------------------

function UpdateFieldFields({ config, setConfig, lookups }) {
  const field = config.field || "";
  const clear = Boolean(config.clear) && field !== "status";
  return (
    <div className="space-y-4">
      <Field label="Field">
        <NativeSelect value={field} onChange={(e) => setConfig({ field: e.target.value, value: "", clear: false })}>
          <option value="">Select a field…</option>
          <FieldOptions lookups={lookups} />
        </NativeSelect>
      </Field>
      {field && field !== "status" && <Check checked={clear} onChange={(v) => setConfig({ clear: v, value: v ? "" : config.value || "" })} label="Clear this field" hint="Empties the field instead of setting a value." />}
      {field && !clear && (
        <Group label="New value" hint={field === "date_of_birth" ? "A date (YYYY-MM-DD) or a merge tag." : field === "timezone" ? "A time zone such as America/New_York." : "Merge tags work, e.g. {{trigger.answers.company}}."}>
          {field === "status" ? (
            <NativeSelect value={config.value || ""} onChange={(e) => setConfig({ value: e.target.value })}>
              <option value="">Select…</option>
              {CONTACT_STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
            </NativeSelect>
          ) : field === "timezone" && TIME_ZONES.length ? (
            <>
              <TextInput list="wf-timezones" value={config.value || ""} placeholder="America/New_York" onChange={(e) => setConfig({ value: e.target.value })} />
              <datalist id="wf-timezones">{TIME_ZONES.map((tz) => <option key={tz} value={tz} />)}</datalist>
            </>
          ) : (
            <TaggedInput value={config.value} onChange={(v) => setConfig({ value: v })} customFields={lookups.customFields} placeholder={field === "date_of_birth" ? "1990-05-21" : "New value"} ariaLabel="New value" />
          )}
        </Group>
      )}
    </div>
  );
}

// ---- Create task ------------------------------------------------------------------------

function CreateTaskFields({ config, setConfig, lookups }) {
  // Steps saved before hours / assignee existed have due_in_days.
  const legacyDays = config.due_unit === undefined && config.due_in_days !== undefined;
  const amount = legacyDays ? config.due_in_days : config.due_amount;
  const unit = legacyDays ? "days" : config.due_unit || "days";
  const setDue = (patch) => setConfig({ due_amount: amount ?? 0, due_unit: unit, due_in_days: null, ...patch });
  const manual = config.task_type === "call" || config.task_type === "sms";
  return (
    <div className="space-y-4">
      <Field label="Type">
        <NativeSelect value={config.task_type || "task"} onChange={(e) => setConfig({ task_type: e.target.value })}>
          {TASK_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </NativeSelect>
      </Field>
      <Group label="Title" hint={manual ? "Optional - empty: “Call / SMS” and the contact's name." : "Merge tags such as {{first_name}} work here."}>
        <TaggedInput value={config.title} onChange={(v) => setConfig({ title: v })} customFields={lookups.customFields} placeholder={manual ? "Follow up with {{full_name}}" : "Call {{first_name}}"} ariaLabel="Title" maxLength={300} />
      </Group>
      <Group label="Description">
        <TaggedTextArea value={config.description} onChange={(v) => setConfig({ description: v })} customFields={lookups.customFields} rows={3} ariaLabel="Description" />
      </Group>
      <Field label="Assign to">
        <StaffPicker value={config.assignee} onChange={(v) => setConfig({ assignee: v })} lookups={lookups} emptyLabel="Nobody (unassigned)" allowContactOwner />
      </Field>
      <Field label="Due in" hint="0 = no due date.">
        <div className="flex gap-2">
          <TextInput type="number" min="0" step="1" className="w-24" aria-label="Due amount" value={amount ?? 0} onChange={(e) => setDue({ due_amount: e.target.value === "" ? "" : Number(e.target.value) })} />
          <NativeSelect aria-label="Due unit" value={unit} onChange={(e) => setDue({ due_unit: e.target.value })}>
            <option value="hours">hours</option>
            <option value="days">days</option>
          </NativeSelect>
        </div>
      </Field>
      {manual && <Note>Manual {config.task_type === "call" ? "call" : "SMS"} tasks appear in Conversations → Manual Actions for the assignee, besides the Tasks list.</Note>}
    </div>
  );
}

// ---- Assign to user ------------------------------------------------------------------------

function AssignUserFields({ config, setConfig, lookups }) {
  const rr = config.mode === "round_robin";
  const member = resolveStaffMember(config.user, lookups.staff);
  const value = member?.id || config.user || "";
  return (
    <div className="space-y-4">
      <Segmented aria-label="Assignment" items={[{ key: "single", label: "One team member" }, { key: "round_robin", label: "Round robin" }]} value={rr ? "round_robin" : "single"} onChange={(k) => setConfig({ mode: k })} />
      {rr ? (
        <Group label="Rotate between" hint="Each new contact goes to the next person on the list, in order. People who left the team are skipped.">
          <StaffChecks value={config.users} onChange={(users) => setConfig({ users })} lookups={lookups} />
        </Group>
      ) : (
        <Field label="Team member" hint={lookups.staff.length ? "The contact's “Assigned to” becomes this team member." : "No team members found for this sub-account."}>
          <NativeSelect value={value} onChange={(e) => setConfig({ user: e.target.value })}>
            <option value="">Select a team member…</option>
            {config.user && !member && <option value={config.user}>{config.user} (no longer on the team)</option>}
            {lookups.staff.map((m) => <option key={m.id} value={m.id}>{m.label || m.name}{m.email && m.email !== (m.label || m.name) ? ` (${m.email})` : ""}</option>)}
          </NativeSelect>
        </Field>
      )}
      <Check checked={config.only_unassigned} onChange={(v) => setConfig({ only_unassigned: v })} label="Only if the contact has no assigned user" hint="On: contacts that already have someone keep them." />
    </div>
  );
}

// ---- Internal notification -------------------------------------------------------------------

function NotificationFields({ config, setConfig, lookups }) {
  const channels = config.channels || { email: true, sms: false, in_app: false };
  const setChannel = (k, v) => setConfig({ channels: { ...channels, [k]: v } });
  return (
    <div className="space-y-4">
      <Group label="Send to" hint="Only members of this sub-account can be notified.">
        <StaffChecks value={config.recipients} onChange={(recipients) => setConfig({ recipients })} lookups={lookups} by="email" />
        <div className="mt-2"><Check checked={config.include_assigned_user} onChange={(v) => setConfig({ include_assigned_user: v })} label="The contact's assigned user" /></div>
      </Group>
      <Group label="Notify by">
        <div className="flex flex-wrap gap-4">
          <Check checked={channels.email} onChange={(v) => setChannel("email", v)} label="Email" />
          <Check checked={channels.sms} onChange={(v) => setChannel("sms", v)} label="SMS" />
          <Check checked={channels.in_app} onChange={(v) => setChannel("in_app", v)} label="In-app (bell)" />
        </div>
      </Group>
      <Group label="Subject"><TaggedInput value={config.subject} onChange={(v) => setConfig({ subject: v })} customFields={lookups.customFields} placeholder="New lead: {{first_name}} {{last_name}}" ariaLabel="Subject" maxLength={300} /></Group>
      <Group label="Message"><TaggedTextArea value={config.body} onChange={(v) => setConfig({ body: v })} customFields={lookups.customFields} ariaLabel="Message" /></Group>
      <p className="text-xs text-ink-3">Email comes from the workflow owner's connected mailbox (else the sub-account's sender). SMS goes to the mobile number in each person's profile, from this sub-account's number. In-app shows in the top-bar bell with a link to the contact.</p>
    </div>
  );
}

// ---- Webhook ------------------------------------------------------------------------------

function ResponseMap({ rows, onChange, lookups }) {
  const { customValues } = useExtraLookups(["customValues"]);
  const list = Array.isArray(rows) ? rows : [];
  const set = (i, patch) => onChange(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div>
      {list.map((r, i) => (
        <div key={i} className="mb-2 flex gap-2">
          <TextInput aria-label={`Response path ${i + 1}`} placeholder="data.id" className="font-mono text-xs" value={r.path || ""} onChange={(e) => set(i, { path: e.target.value })} />
          <NativeSelect aria-label={`Save to ${i + 1}`} value={r.target || ""} onChange={(e) => set(i, { target: e.target.value })}>
            <option value="">Save to…</option>
            <FieldOptions lookups={lookups} />
            {customValues.length > 0 && (
              <optgroup label="Custom values">
                {customValues.map((v) => <option key={v.id} value={`custom_values.${v.id}`}>{v.name}</option>)}
              </optgroup>
            )}
          </NativeSelect>
          <button type="button" aria-label="Remove mapping" onClick={() => onChange(list.filter((_, j) => j !== i))} className="shrink-0 rounded-md p-2 text-ink-3 hover:bg-red-500/10 hover:text-red-400"><Trash2 aria-hidden="true" className="h-4 w-4" /></button>
        </div>
      ))}
      {list.length < 20 && <button type="button" onClick={() => onChange([...list, { path: "", target: "" }])} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300"><Plus aria-hidden="true" className="h-4 w-4" /> Save a value from the response</button>}
    </div>
  );
}

function WebhookFields({ config, setConfig, lookups }) {
  const method = String(config.method || "POST").toUpperCase();
  const auth = config.auth || { type: "none" };
  const bodyType = config.body_type || "default";
  const jsonOk = bodyType !== "json" || jsonTemplateValid(config.body);
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <Field label="Method" className="w-28">
          <NativeSelect value={method} onChange={(e) => setConfig({ method: e.target.value })}>
            {WEBHOOK_METHODS.map((m) => <option key={m}>{m}</option>)}
          </NativeSelect>
        </Field>
        <Field label="URL" className="min-w-0 flex-1">
          <TextInput placeholder="https://example.com/hook" spellCheck={false} value={config.url || ""} onChange={(e) => setConfig({ url: e.target.value })} />
        </Field>
      </div>
      <Group label="Query parameters" hint="Added to the URL. Merge tags work in values.">
        <KeyValueRows rows={config.query} onChange={(query) => setConfig({ query })} keyPlaceholder="Name" valuePlaceholder="{{email}}" addLabel="Add parameter" label="Query parameter" />
      </Group>
      <Group label="Headers">
        <KeyValueRows rows={config.headers} onChange={(headers) => setConfig({ headers })} keyPlaceholder="Name" valuePlaceholder="Value" addLabel="Add header" label="Header" />
      </Group>
      <Field label="Authentication">
        <NativeSelect value={auth.type || "none"} onChange={(e) => setConfig({ auth: { ...auth, type: e.target.value } })}>
          <option value="none">None</option>
          <option value="bearer">Bearer token</option>
          <option value="basic">Basic (user name + password)</option>
        </NativeSelect>
      </Field>
      {auth.type === "bearer" && (
        <Field label="Token"><TextInput type="password" autoComplete="off" spellCheck={false} value={auth.token || ""} onChange={(e) => setConfig({ auth: { ...auth, token: e.target.value } })} /></Field>
      )}
      {auth.type === "basic" && (
        <div className="flex gap-2">
          <Field label="User name" className="flex-1"><TextInput autoComplete="off" value={auth.username || ""} onChange={(e) => setConfig({ auth: { ...auth, username: e.target.value } })} /></Field>
          <Field label="Password" className="flex-1"><TextInput type="password" autoComplete="off" value={auth.password || ""} onChange={(e) => setConfig({ auth: { ...auth, password: e.target.value } })} /></Field>
        </div>
      )}
      {auth.type && auth.type !== "none" && <Note tone="warn">Anyone who can open this workflow can see these credentials. Use a key made only for this webhook.</Note>}
      {method !== "GET" && (
        <Field label="Body">
          <NativeSelect value={bodyType} onChange={(e) => setConfig({ body_type: e.target.value })}>
            <option value="default">Standard (workflow, contact and trigger as JSON)</option>
            <option value="json">Custom JSON</option>
            <option value="form">Form fields</option>
            <option value="none">No body</option>
          </NativeSelect>
        </Field>
      )}
      {method !== "GET" && bodyType === "json" && (
        <Group label="JSON" hint={jsonOk ? "Merge tags are filled in as JSON text, e.g. { \"email\": \"{{email}}\" }." : undefined}>
          <TaggedTextArea value={config.body} onChange={(v) => setConfig({ body: v })} customFields={lookups.customFields} rows={6} className="font-mono text-xs" ariaLabel="JSON body" placeholder={'{\n  "email": "{{email}}",\n  "name": "{{full_name}}"\n}'} />
          {!jsonOk && <p className="mt-1 text-xs text-red-300">This is not valid JSON yet (check quotes, commas and braces).</p>}
        </Group>
      )}
      {method !== "GET" && bodyType === "form" && (
        <Group label="Form fields"><KeyValueRows rows={config.form} onChange={(form) => setConfig({ form })} keyPlaceholder="Name" valuePlaceholder="{{first_name}}" addLabel="Add field" label="Form field" /></Group>
      )}
      <Group label="Save values from the response" hint="A path into the JSON answer (data.id, items[0].name) and where to keep it. Later steps can use the field.">
        <ResponseMap rows={config.response_map} onChange={(response_map) => setConfig({ response_map })} lookups={lookups} />
      </Group>
      <p className="text-xs text-ink-3">Public http(s) addresses only; no redirects; the call times out after 10 seconds. Busy or failing servers (HTTP 429 / 5xx) are retried later.</p>
    </div>
  );
}

// ---- AI --------------------------------------------------------------------------------

function AiFields({ config, setConfig, lookups }) {
  return (
    <div className="space-y-4">
      <Group label="What should the AI write?" hint="Describe the text and give it the facts it needs - merge tags fill in the contact's details.">
        <TaggedTextArea value={config.prompt} onChange={(v) => setConfig({ prompt: v })} customFields={lookups.customFields} rows={5} ariaLabel="Prompt" placeholder="Write a friendly two-sentence follow-up to {{first_name}} who asked about {{trigger.answers.service}}." />
      </Group>
      <Group label="Tone and rules (optional)">
        <TaggedTextArea value={config.instructions} onChange={(v) => setConfig({ instructions: v })} customFields={lookups.customFields} rows={2} ariaLabel="Instructions" placeholder="Warm, no emojis, sign as {{user.first_name}}." />
      </Group>
      <Field label="Length">
        <NativeSelect value={config.length || "medium"} onChange={(e) => setConfig({ length: e.target.value })}>
          <option value="short">Short (up to ~60 words)</option>
          <option value="medium">Medium (up to ~200 words)</option>
          <option value="long">Long (up to ~600 words)</option>
        </NativeSelect>
      </Field>
      <Field label="Also save it to (optional)">
        <CustomFieldSelect value={config.save_to} onChange={(v) => setConfig({ save_to: v })} lookups={lookups} emptyLabel="Don't save - only use {{ai.output}}" />
      </Field>
      <Note tone="info">Use the text in the next steps with <code>{"{{ai.output}}"}</code> (it is kept while the contact waits). Needs AI to be set up for your account; otherwise the step fails and says so.</Note>
    </div>
  );
}

// ---- Slack, Google Sheets ----------------------------------------------------------------

function SlackFields({ config, setConfig, lookups }) {
  return (
    <div className="space-y-4">
      <Field label="Slack webhook URL" hint="In Slack: Apps → Incoming Webhooks → Add to a channel, then copy the URL.">
        <TextInput placeholder="https://hooks.slack.com/services/..." spellCheck={false} value={config.webhook_url || ""} onChange={(e) => setConfig({ webhook_url: e.target.value.trim() })} />
      </Field>
      <Group label="Message" hint="Slack formatting works: *bold*, _italic_, <https://link|text>.">
        <TaggedTextArea value={config.text} onChange={(v) => setConfig({ text: v })} customFields={lookups.customFields} ariaLabel="Slack message" placeholder="New lead: {{full_name}} ({{email}})" />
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
  const [showHow, setShowHow] = useState(!config.script_url);
  const copy = async () => {
    try { await navigator.clipboard.writeText(APPS_SCRIPT); toast.success("Script copied"); } catch { toast.error("Could not copy - select and copy it manually."); }
  };
  return (
    <div className="space-y-4">
      <Field label="Apps Script web app URL">
        <TextInput placeholder="https://script.google.com/macros/s/.../exec" spellCheck={false} value={config.script_url || ""} onChange={(e) => setConfig({ script_url: e.target.value.trim() })} />
      </Field>
      <Group label="Columns" hint="Column name (the sheet's first row) and what goes in it. New columns are added to the sheet automatically.">
        <KeyValueRows rows={config.columns} onChange={(columns) => setConfig({ columns })} keyPlaceholder="Column" valuePlaceholder="{{email}}" addLabel="Add column" label="Column" max={50} />
        <div className="mt-1"><TriggerTagsHint /></div>
      </Group>
      <div className="rounded-lg border border-line bg-surface-2 p-3 text-xs text-ink-2">
        <button type="button" onClick={() => setShowHow((v) => !v)} className="font-medium text-blue-400 hover:text-blue-300">{showHow ? "Hide" : "How do I get this URL?"}</button>
        {showHow && (
          <ol className="mt-2 list-decimal space-y-1 pl-4">
            <li>Open your Google Sheet, then Extensions → Apps Script.</li>
            <li>Replace the code with this script <button type="button" onClick={copy} className="inline-flex items-center gap-1 font-medium text-blue-400 hover:text-blue-300"><Copy aria-hidden="true" className="h-3 w-3" /> Copy script</button>, then save.</li>
            <li>Deploy → New deployment → type “Web app”; Execute as “Me”, Who has access “Anyone”. Approve the permissions.</li>
            <li>Copy the web app URL (ends in /exec) and paste it above.</li>
          </ol>
        )}
      </div>
    </div>
  );
}

// ---- One-time code -------------------------------------------------------------------------

function OtpFields({ config, setConfig, lookups }) {
  const channel = config.channel || "sms";
  return (
    <div className="space-y-4">
      <Field label="Save the code in" hint="A contact custom field - compare it later (e.g. If / Else, a form) to check what the contact typed.">
        <CustomFieldSelect value={config.save_to} onChange={(v) => setConfig({ save_to: v })} lookups={lookups} emptyLabel="Select a custom field…" />
      </Field>
      <div className="flex gap-2">
        <Field label="Digits" className="w-28">
          <NativeSelect value={String(config.length || 6)} onChange={(e) => setConfig({ length: Number(e.target.value) })}>
            {[4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Send by" className="flex-1">
          <NativeSelect value={channel} onChange={(e) => setConfig({ channel: e.target.value })}>
            <option value="sms">SMS</option>
            <option value="email">Email</option>
            <option value="none">Don't send (only save it)</option>
          </NativeSelect>
        </Field>
      </div>
      {channel === "email" && <Group label="Subject"><TaggedInput value={config.subject} onChange={(v) => setConfig({ subject: v })} customFields={lookups.customFields} ariaLabel="Subject" /></Group>}
      {channel !== "none" && (
        <Group label="Message" hint="{{otp.code}} is replaced by the code.">
          <TaggedTextArea value={config.message} onChange={(v) => setConfig({ message: v })} customFields={lookups.customFields} extra={[{ tag: "otp.code", label: "The one-time code" }]} rows={3} ariaLabel="Message" />
        </Group>
      )}
      <p className="text-xs text-ink-3">A new random code every time. The code is not shown in the run log or the conversation.</p>
    </div>
  );
}

// ---- Membership, invoice -----------------------------------------------------------------

function MembershipFields({ config, setConfig }) {
  const { offers, loading } = useExtraLookups(["offers"]);
  const revoke = config.action === "revoke";
  return (
    <div className="space-y-4">
      <Segmented aria-label="Access" items={[{ key: "grant", label: "Give access" }, { key: "revoke", label: "Remove access" }]} value={revoke ? "revoke" : "grant"} onChange={(k) => setConfig({ action: k })} />
      <Field label="Offer" hint={!loading && !offers.length ? "No offers yet - create one under Memberships." : undefined}>
        <NativeSelect value={config.offer_id || ""} onChange={(e) => setConfig({ offer_id: e.target.value })}>
          <option value="">{revoke ? "All offers (the whole membership)" : "Select an offer…"}</option>
          {config.offer_id && config.offer_id !== "all" && !offers.some((o) => o.id === config.offer_id) && !loading && <option value={config.offer_id}>Deleted offer</option>}
          {offers.map((o) => <option key={o.id} value={o.id}>{o.name}{o.status && o.status !== "active" ? ` (${o.status})` : ""}</option>)}
        </NativeSelect>
      </Field>
      {!revoke && <Check checked={config.send_welcome !== false} onChange={(v) => setConfig({ send_welcome: v })} label="Send the welcome email with the login link" hint="Only for new access - giving the same offer again sends nothing." />}
      <p className="text-xs text-ink-3">Members sign in with the contact's email address; contacts without one fail this step.</p>
    </div>
  );
}

function InvoiceFields({ config, setConfig, lookups }) {
  const items = Array.isArray(config.items) && config.items.length ? config.items : [{ name: "", qty: 1, price: "" }];
  const setItem = (i, patch) => setConfig({ items: items.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const total = useMemo(() => items.reduce((n, i) => n + (Number(i.price) || 0) * (Number(i.qty) || 1), 0), [items]);
  const channels = config.channels || { email: true, sms: false };
  return (
    <div className="space-y-4">
      <Group label="Title"><TaggedInput value={config.title} onChange={(v) => setConfig({ title: v })} customFields={lookups.customFields} placeholder="Invoice for {{full_name}}" ariaLabel="Title" maxLength={120} /></Group>
      <Group label="Items">
        {items.map((it, i) => (
          <div key={i} className="mb-2 flex gap-2">
            <TextInput aria-label={`Item ${i + 1} name`} placeholder="Item" value={it.name || ""} onChange={(e) => setItem(i, { name: e.target.value })} />
            <TextInput aria-label={`Item ${i + 1} quantity`} type="number" min="1" className="w-16" value={it.qty ?? 1} onChange={(e) => setItem(i, { qty: e.target.value === "" ? "" : Number(e.target.value) })} />
            <TextInput aria-label={`Item ${i + 1} price`} type="number" min="0" step="0.01" className="w-24" placeholder="Price" value={it.price ?? ""} onChange={(e) => setItem(i, { price: e.target.value })} />
            <button type="button" aria-label="Remove item" disabled={items.length <= 1} onClick={() => setConfig({ items: items.filter((_, j) => j !== i) })} className="shrink-0 rounded-md p-2 text-ink-3 hover:bg-red-500/10 hover:text-red-400 disabled:opacity-30"><Trash2 aria-hidden="true" className="h-4 w-4" /></button>
          </div>
        ))}
        <div className="flex items-center justify-between">
          {items.length < 50 && <button type="button" onClick={() => setConfig({ items: [...items, { name: "", qty: 1, price: "" }] })} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300"><Plus aria-hidden="true" className="h-4 w-4" /> Add item</button>}
          <span className="text-sm tabular-nums text-ink-2">Total {total.toFixed(2)}</span>
        </div>
      </Group>
      <Field label="Due in (days)" hint="0 = due on receipt. Tax and currency come from Payments → Settings.">
        <TextInput type="number" min="0" max="365" className="w-28" value={config.due_days ?? 7} onChange={(e) => setConfig({ due_days: e.target.value === "" ? "" : Number(e.target.value) })} />
      </Field>
      <Group label="Send the payment link by">
        <div className="flex flex-wrap gap-4">
          <Check checked={channels.email} onChange={(v) => setConfig({ channels: { ...channels, email: v } })} label="Email" />
          <Check checked={channels.sms} onChange={(v) => setConfig({ channels: { ...channels, sms: v } })} label="SMS (text-to-pay)" />
        </div>
      </Group>
      <p className="text-xs text-ink-3">One invoice per contact each time the step runs. Paying it fires the “Invoice paid” trigger. Do Not Disturb is respected for each channel.</p>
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
  return (
    <>
      <option value="">{loading ? "Loading…" : emptyLabel}</option>
      {value && !loading && !templates.some((t) => t.id === value) && <option value={value}>Deleted template</option>}
      {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
    </>
  );
}

/**
 * Trigger filter "Template" of the Documents & Contracts triggers (field kind "document_template"). Register it in
 * catalog/extraTriggerFields.jsx EXTRA_FIELD_KINDS: `document_template: DocumentTemplateField`.
 */
export function DocumentTemplateField({ def, value, onChange }) {
  const { templates, loading } = useDocumentTemplates();
  return (
    <>
      <NativeSelect aria-label={def?.label || "Template"} value={value || ""} onChange={(e) => onChange(e.target.value)}>
        <TemplateOptions value={value} templates={templates} loading={loading} emptyLabel="Any template" />
      </NativeSelect>
      {!loading && !templates.length && <span className="mt-1 block text-xs text-ink-3">No templates yet - create one under Documents → Templates.</span>}
    </>
  );
}

const DOCUMENT_CHANNELS = [{ key: "email", label: "Email" }, { key: "sms", label: "SMS" }, { key: "both", label: "Both" }];

function SendDocumentFields({ config, setConfig, lookups }) {
  const { templates, loading } = useDocumentTemplates();
  return (
    <div className="space-y-4">
      <Field label="Template" hint={!loading && !templates.length ? "No templates yet - create one under Documents → Templates." : "Merge tags in the template are filled in for each contact."}>
        <NativeSelect value={config.template_id || ""} onChange={(e) => setConfig({ template_id: e.target.value })}>
          <TemplateOptions value={config.template_id} templates={templates} loading={loading} emptyLabel="Select a template…" />
        </NativeSelect>
      </Field>
      <Group label="Send the signing link by">
        <Segmented aria-label="Send the signing link by" items={DOCUMENT_CHANNELS} value={config.channel || "email"} onChange={(k) => setConfig({ channel: k })} />
      </Group>
      <Field label="Signs for your company (optional)" hint="Fills the template's “Company” role. Leave empty when only the contact signs.">
        <StaffPicker value={config.company_signer} onChange={(v) => setConfig({ company_signer: v })} lookups={lookups} emptyLabel="Nobody - only the contact signs" />
      </Field>
      <Field label="Expires after (days)" hint="0 = never expires.">
        <TextInput type="number" min="0" max="365" className="w-28" value={config.expires_days ?? 30} onChange={(e) => setConfig({ expires_days: e.target.value === "" ? "" : Number(e.target.value) })} />
      </Field>
      <Note>The contact fills the template's “Client” role. Signing order, reminders and payment after signing come from the template. One document per contact each time this step runs; “Document signed” and “Document completed” triggers fire as they sign.</Note>
    </div>
  );
}

// ---- Drip, end, copy contact, custom value -----------------------------------------------

function DripFields({ config, setConfig }) {
  return (
    <div className="space-y-4">
      <Field label="Contacts per batch">
        <TextInput type="number" min="1" max="10000" className="w-32" value={config.batch_size ?? ""} onChange={(e) => setConfig({ batch_size: e.target.value === "" ? "" : Number(e.target.value) })} />
      </Field>
      <Field label="One batch every">
        <div className="flex gap-2">
          <TextInput type="number" min="1" className="w-24" aria-label="Interval" value={config.interval_amount ?? ""} onChange={(e) => setConfig({ interval_amount: e.target.value === "" ? "" : Number(e.target.value) })} />
          <NativeSelect aria-label="Interval unit" value={config.interval_unit || "hours"} onChange={(e) => setConfig({ interval_unit: e.target.value })}>
            {DRIP_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
          </NativeSelect>
        </div>
      </Field>
      <p className="text-xs text-ink-3">The first batch goes through at once; the next contacts wait for the following batch, in the order they arrived. Useful after a big import so your team (or your sending limits) aren't flooded.</p>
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
    getDoc(doc(db, "SubAccount", targetId))
      .then((s) => { if (alive) setNames((m) => ({ ...m, [targetId]: s.exists() ? s.data()?.name || s.data()?.business_name || null : null })); })
      .catch(() => { if (alive) setNames((m) => ({ ...m, [targetId]: null })); });
    return () => { alive = false; };
  }, [readable, targetId, names]);
  return readable ? names[targetId] || null : null;
}

function CopyContactFields({ config, setConfig }) {
  const accountId = useAccountId();
  const { subAccounts, loading, subAccountsAllowed } = useExtraLookups(["subAccounts"]);
  const savedTarget = config.sub_account_id || "";
  const savedTargetName = useSavedTargetName(savedTarget, !subAccountsAllowed);
  return (
    <div className="space-y-4">
      {subAccountsAllowed ? (
        <Field label="Copy to sub-account" hint={!loading && !subAccounts.length ? "No other sub-accounts in your agency." : undefined}>
          <NativeSelect value={savedTarget} onChange={(e) => setConfig({ sub_account_id: e.target.value })}>
            <option value="">Select a sub-account…</option>
            {savedTarget && !loading && !subAccounts.some((s) => s.id === savedTarget) && <option value={savedTarget}>Sub-account you can't see</option>}
            {subAccounts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </NativeSelect>
        </Field>
      ) : (
        <Group label="Copy to sub-account">
          {savedTarget && (
            <p className="mb-2 truncate rounded-lg border border-line-2 bg-surface-2 px-3 py-2 text-[13.5px] text-ink-2" title={savedTarget}>
              {savedTargetName || savedTarget}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2">
            <p className="text-xs leading-relaxed text-ink-3">Only the agency owner can pick the target sub-account for this step.</p>
            <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId || null} kind="role" requestKey="automation:copy_contact_target" label="Copy contact to another sub-account" note="A workflow's “Copy contact to sub-account” step needs its target sub-account picked. Only the agency owner can choose it (open the workflow and pick it in that step)." />
          </div>
        </Group>
      )}
      <Field label="If the contact is already there (same email or phone)">
        <NativeSelect value={config.if_exists === "skip" ? "skip" : "update"} onChange={(e) => setConfig({ if_exists: e.target.value })}>
          <option value="update">Fill in their empty fields and add the tags</option>
          <option value="skip">Leave them as they are</option>
        </NativeSelect>
      </Field>
      <Check checked={config.copy_tags !== false} onChange={(v) => setConfig({ copy_tags: v })} label="Copy the contact's tags" />
      <Check checked={config.copy_custom_fields !== false} onChange={(v) => setConfig({ copy_custom_fields: v })} label="Copy custom fields that have the same name there" />
      <Field label="Also add tags (optional)" hint="Comma separated.">
        <TextInput placeholder="from-main-office" value={config.add_tags || ""} onChange={(e) => setConfig({ add_tags: e.target.value })} />
      </Field>
      <Note tone="warn">Works only while this workflow is owned by the agency owner. The copy triggers that sub-account's own workflows.</Note>
    </div>
  );
}

function CustomValueFields({ config, setConfig, lookups }) {
  const { customValues, loading } = useExtraLookups(["customValues"]);
  const picked = customValues.find((v) => v.id === config.custom_value_id);
  return (
    <div className="space-y-4">
      <Field label="Custom value" hint={!loading && !customValues.length ? "No custom values yet - add them in Settings → Custom Values." : picked ? `Now: ${String(picked.value ?? "").slice(0, 120) || "(empty)"}` : undefined}>
        <NativeSelect value={config.custom_value_id || ""} onChange={(e) => setConfig({ custom_value_id: e.target.value })}>
          <option value="">Select a custom value…</option>
          {config.custom_value_id && !loading && !picked && <option value={config.custom_value_id}>Deleted custom value</option>}
          {customValues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </NativeSelect>
      </Field>
      <Group label="New value" hint="Merge tags work. The value is shared by the whole sub-account - every message that uses it changes.">
        <TaggedInput value={config.value} onChange={(v) => setConfig({ value: v })} customFields={lookups.customFields} ariaLabel="New value" />
      </Group>
    </div>
  );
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
  update_custom_value: CustomValueFields,
  end_workflow: () => <p className="text-sm text-ink-2">The contact leaves this workflow here - nothing after this step runs for them. Nothing to configure.</p>,
};
