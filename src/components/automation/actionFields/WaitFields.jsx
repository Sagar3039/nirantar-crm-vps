/**
 * Wait step settings: a time span, a date, a time of day, an event (with a timeout), before / after an appointment or
 * a contact date, a reply or a trigger-link click. Same config the backend runs (engine.computeResumeAt,
 * runner.computeEventWait, actions/flow.js).
 */
import { WAIT_UNITS, WAIT_EVENTS, WEEKDAY_LABELS, REPLY_CHANNEL_OPTIONS, isoToZonedLocal, zonedLocalToIso } from "../workflowModel";
import { Field, NativeSelect, TextInput } from "../ui";
import ConditionsEditor from "../ConditionsEditor";
import { Group } from "./shared";
import { DateTimePicker } from "@/components/ui/date-time-picker";

const MODES = [
  { value: "duration", label: "Wait for a time span" },
  { value: "until", label: "Wait until a date and time" },
  { value: "time_of_day", label: "Wait until a time of day" },
  { value: "event", label: "Wait until something happens" },
  { value: "event_time", label: "Before / after an appointment or contact date" },
  { value: "reply", label: "Wait for the contact to reply" },
  { value: "click", label: "Wait for a trigger link click" },
];

/** Defaults when switching to a mode (keeps what the other modes share). */
function switchMode(mode, config) {
  if (mode === "event_time") return { mode, anchor: config.anchor || "appointment", direction: config.direction || "before", unit: config.unit || "hours", amount: config.amount ?? 1, if_cancelled: config.if_cancelled || "stop" };
  if (mode === "time_of_day") return { mode, time: config.time || "09:00", days: Array.isArray(config.days) ? config.days : [] };
  if (mode === "event") return { mode, event: config.event || "tag_added", amount: Number(config.amount) > 0 ? config.amount : 1, unit: config.unit || "days", on_timeout: config.on_timeout || "continue" };
  return { mode };
}

function Timeout({ config, setConfig, label }) {
  return (
    <Field label={label}>
      <div className="flex gap-2">
        <TextInput type="number" min="1" step="1" className="w-28" aria-label="Amount" value={config.amount ?? ""} onChange={(e) => setConfig({ amount: e.target.value === "" ? "" : Number(e.target.value) })} />
        <NativeSelect aria-label="Unit" value={config.unit || "days"} onChange={(e) => setConfig({ unit: e.target.value })}>
          {WAIT_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
        </NativeSelect>
      </div>
    </Field>
  );
}

function EventWait({ step, config, setConfig, lookups, allSteps }) {
  const targets = allSteps.filter((x) => x.id !== step.id);
  return (
    <>
      <Field label="Continue when">
        <NativeSelect value={config.event || ""} onChange={(e) => setConfig({ event: e.target.value })}>
          <option value="">Select…</option>
          {WAIT_EVENTS.map((ev) => <option key={ev.value} value={ev.value}>{ev.label}</option>)}
        </NativeSelect>
      </Field>
      {config.event === "tag_added" && (
        <Field label="Tag" hint="Leave empty for any tag. If the contact already has this tag, they continue at once.">
          <TextInput list="wf-wait-tags" placeholder="Any tag" value={config.tag || ""} onChange={(e) => setConfig({ tag: e.target.value })} />
          <datalist id="wf-wait-tags">{lookups.tags.map((t) => <option key={t} value={t} />)}</datalist>
        </Field>
      )}
      {(config.event === "email_opened" || config.event === "email_clicked") && (
        <Field label="Which email">
          <NativeSelect value={config.scope === "any" ? "any" : "this_workflow"} onChange={(e) => setConfig({ scope: e.target.value })}>
            <option value="this_workflow">An email sent by this workflow</option>
            <option value="any">Any email (campaigns and other workflows too)</option>
          </NativeSelect>
        </Field>
      )}
      {config.event === "replied" && (
        <Field label="Reply by">
          <NativeSelect value={config.channel || ""} onChange={(e) => setConfig({ channel: e.target.value })}>
            <option value="">Any channel</option>
            {REPLY_CHANNEL_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </NativeSelect>
        </Field>
      )}
      {config.event === "condition" && (
        <Group label="Conditions" hint="Checked every time the contact (or their opportunity) changes. If they are already true, the contact continues at once.">
          <ConditionsEditor
            scope="ifelse"
            conditions={config.conditions || []}
            match={config.match}
            tags={lookups.tags}
            customFields={lookups.customFields}
            pipelines={lookups.pipelines}
            staff={lookups.staff}
            workflows={lookups.workflows}
            onChange={(conditions) => setConfig({ conditions })}
            onMatchChange={(match) => setConfig({ match })}
          />
        </Group>
      )}
      <Timeout config={config} setConfig={setConfig} label="Stop waiting after" />
      <Field label="If time runs out">
        <NativeSelect value={config.on_timeout || "continue"} onChange={(e) => setConfig({ on_timeout: e.target.value })}>
          <option value="continue">Continue to the next step</option>
          <option value="goto">Go to another step</option>
          <option value="end">End the workflow for this contact</option>
        </NativeSelect>
      </Field>
      {config.on_timeout === "goto" && (
        <Field label="Go to">
          <NativeSelect value={config.timeout_step_id || ""} onChange={(e) => setConfig({ timeout_step_id: e.target.value })}>
            <option value="">Select a step…</option>
            {config.timeout_step_id && !targets.some((x) => x.id === config.timeout_step_id) && <option value={config.timeout_step_id}>Deleted step</option>}
            {targets.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </NativeSelect>
        </Field>
      )}
    </>
  );
}

function TimeOfDay({ config, setConfig, tz }) {
  const days = Array.isArray(config.days) ? config.days.map(Number) : [];
  const toggle = (d) => setConfig({ days: days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort() });
  return (
    <>
      <Field label="Continue at" hint={tz ? `In the sub-account's time zone (${tz}).` : "In the sub-account's time zone (UTC when it has none)."}>
        <TextInput type="time" className="w-36" value={config.time || ""} onChange={(e) => setConfig({ time: e.target.value })} />
      </Field>
      <Group label="On" hint={days.length ? "The next of these days at that time." : "Any day: the next time the clock shows that time."}>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
          {WEEKDAY_LABELS.map((label, d) => (
            <button
              key={label}
              type="button"
              aria-pressed={days.includes(d)}
              onClick={() => toggle(d)}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${days.includes(d) ? "border-primary/60 bg-primary/15 text-ink" : "border-line-2 text-ink-3 hover:bg-surface-2"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </Group>
    </>
  );
}

const HELP = {
  reply: "The contact continues as soon as they reply (text, WhatsApp, email, website chat, Facebook or Instagram), or when the time runs out. Follow it with an If / Else on “Result of last Wait (reply / click)” to treat the two cases differently.",
  click: "The contact continues as soon as they click the trigger link (sent to them personally), or when the time runs out. Follow it with an If / Else on “Result of last Wait (reply / click)”.",
  event_time: "Uses the appointment that started the workflow (else the contact's next appointment), or the chosen date field. If that time has already passed, or there is no appointment / date, the contact continues immediately. Date-only fields count from midnight in the account's time zone.",
  event: "The contact continues the moment it happens. An If / Else on “Result of last Wait” sees “timeout” when the time ran out. A Goal step further down is also checked the moment something happens.",
  time_of_day: "Good for sending at a friendly hour. The contact continues automatically at that time.",
  default: "The contact stays in the workflow and continues automatically (checked every minute). Up to 365 days. A Goal step further down is checked the moment something happens.",
};

export default function WaitFields({ step, config, setConfig, lookups, allSteps = [], tz = "" }) {
  const mode = config.mode || "duration";
  return (
    <div className="space-y-4">
      <Field label="Wait type">
        <NativeSelect value={mode} onChange={(e) => setConfig(switchMode(e.target.value, config))}>
          {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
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
          {(config.anchor || "appointment") === "appointment" && (
            <Field label="If the appointment is cancelled or deleted" hint="A rescheduled appointment moves the wait with it.">
              <NativeSelect value={config.if_cancelled === "continue" ? "continue" : "stop"} onChange={(e) => setConfig({ if_cancelled: e.target.value })}>
                <option value="stop">Remove the contact from the workflow</option>
                <option value="continue">Continue to the next step at once</option>
              </NativeSelect>
            </Field>
          )}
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
      {mode === "time_of_day" && <TimeOfDay config={config} setConfig={setConfig} tz={tz} />}
      {mode === "event" && <EventWait step={step} config={config} setConfig={setConfig} lookups={lookups} allSteps={allSteps} />}
      {mode === "until" && (
        <Field label="Continue at" hint={`${tz ? `In the sub-account's time zone (${tz})` : "In your browser's time zone"}. A date in the past continues immediately. Up to 365 days ahead.`}>
          <DateTimePicker aria-label="Continue at" value={isoToZonedLocal(config.until, tz)} timeZone={tz || undefined} onChange={(v) => setConfig({ until: v ? zonedLocalToIso(v, tz) : "" })} />
        </Field>
      )}
      {(mode === "duration" || mode === "reply" || mode === "click") && (
        <Timeout config={config} setConfig={setConfig} label={mode === "reply" || mode === "click" ? "Give up waiting after" : "Wait for"} />
      )}
      <p className="text-xs text-ink-3">{HELP[mode] || HELP.default}</p>
    </div>
  );
}
