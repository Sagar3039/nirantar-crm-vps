/**
 * Wait step settings: a time span, a date, a time of day, an event (with a timeout), before / after an appointment or
 * a contact date, a reply or a trigger-link click. Same config the backend runs (engine.computeResumeAt,
 * runner.computeEventWait, actions/flow.js).
 */
import { WAIT_UNITS, WAIT_EVENTS, WEEKDAY_LABELS, REPLY_CHANNEL_OPTIONS, isoToZonedLocal, zonedLocalToIso } from "../workflowModel";
import { Field, NativeSelect, TagField, TextInput } from "../ui";
import ConditionsEditor from "../ConditionsEditor";
import { Group } from "./shared";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";

/** Short weekday name, 0 = Sunday (2023-01-01 was a Sunday). */
const dayName = (i) => formatDate(Date.UTC(2023, 0, 1 + i), { weekday: "short", timeZone: "UTC" });

/** Wait modes; labels: automation:actions.wait.mode.<mode>. */
const MODES = [
  "duration",
  "until",
  "time_of_day",
  "event",
  "event_time",
  "reply",
  "click",
];

/** Defaults when switching to a mode (keeps what the other modes share). */
function switchMode(mode, config) {
  if (mode === "event_time") return { mode, anchor: config.anchor || "appointment", direction: config.direction || "before", unit: config.unit || "hours", amount: config.amount ?? 1, if_cancelled: config.if_cancelled || "stop" };
  if (mode === "time_of_day") return { mode, time: config.time || "09:00", days: Array.isArray(config.days) ? config.days : [] };
  if (mode === "event") return { mode, event: config.event || "tag_added", amount: Number(config.amount) > 0 ? config.amount : 1, unit: config.unit || "days", on_timeout: config.on_timeout || "continue" };
  return { mode };
}

function Timeout({ config, setConfig, label }) {
  const { t } = useTranslation("automation");
  return (
    <Field label={label}>
      <div className="flex gap-2">
        <TextInput type="number" min="1" step="1" className="w-28" aria-label={t("actions.wait.amount")} value={config.amount ?? ""} onChange={(e) => setConfig({ amount: e.target.value === "" ? "" : Number(e.target.value) })} />
        <NativeSelect aria-label={t("actions.wait.unitLabel")} value={config.unit || "days"} onChange={(e) => setConfig({ unit: e.target.value })}>
          {WAIT_UNITS.map((u) => <option key={u} value={u}>{t(`actions.wait.unit.${u}`, { defaultValue: u })}</option>)}
        </NativeSelect>
      </div>
    </Field>
  );
}

function EventWait({ step, config, setConfig, lookups, allSteps }) {
  const { t } = useTranslation("automation");
  const targets = allSteps.filter((x) => x.id !== step.id);
  return (
    <>
      <Field label={t("actions.wait.continueWhen")}>
        <NativeSelect value={config.event || ""} onChange={(e) => setConfig({ event: e.target.value })}>
          <option value="">{t("actions.common.select")}</option>
          {WAIT_EVENTS.map((ev) => <option key={ev.value} value={ev.value}>{ev.label}</option>)}
        </NativeSelect>
      </Field>
      {config.event === "tag_added" && (
        <Field label={t("actions.wait.tag")} hint={t("actions.wait.tagHint")}>
          <TagField aria-label={t("actions.wait.tag")} placeholder={t("actions.wait.anyTag")} value={config.tag} onChange={(tag) => setConfig({ tag })} tags={lookups.tags} />
        </Field>
      )}
      {(config.event === "email_opened" || config.event === "email_clicked") && (
        <Field label={t("actions.wait.whichEmail")}>
          <NativeSelect value={config.scope === "any" ? "any" : "this_workflow"} onChange={(e) => setConfig({ scope: e.target.value })}>
            <option value="this_workflow">{t("actions.wait.thisWorkflowEmail")}</option>
            <option value="any">{t("actions.wait.anyEmail")}</option>
          </NativeSelect>
        </Field>
      )}
      {config.event === "replied" && (
        <Field label={t("actions.wait.replyBy")}>
          <NativeSelect value={config.channel || ""} onChange={(e) => setConfig({ channel: e.target.value })}>
            <option value="">{t("actions.wait.anyChannel")}</option>
            {REPLY_CHANNEL_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </NativeSelect>
        </Field>
      )}
      {config.event === "condition" && (
        <Group label={t("actions.wait.conditions")} hint={t("actions.wait.conditionsHint")}>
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
      <Timeout config={config} setConfig={setConfig} label={t("actions.wait.stopAfter")} />
      <Field label={t("actions.wait.ifTimeout")}>
        <NativeSelect value={config.on_timeout || "continue"} onChange={(e) => setConfig({ on_timeout: e.target.value })}>
          <option value="continue">{t("actions.wait.continueNext")}</option>
          <option value="goto">{t("actions.wait.gotoOther")}</option>
          <option value="end">{t("actions.wait.endWorkflow")}</option>
        </NativeSelect>
      </Field>
      {config.on_timeout === "goto" && (
        <Field label={t("actions.wait.goTo")}>
          <NativeSelect value={config.timeout_step_id || ""} onChange={(e) => setConfig({ timeout_step_id: e.target.value })}>
            <option value="">{t("actions.wait.selectStep")}</option>
            {config.timeout_step_id && !targets.some((x) => x.id === config.timeout_step_id) && <option value={config.timeout_step_id}>{t("actions.wait.deletedStep")}</option>}
            {targets.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </NativeSelect>
        </Field>
      )}
    </>
  );
}

function TimeOfDay({ config, setConfig, tz }) {
  const { t } = useTranslation("automation");
  const days = Array.isArray(config.days) ? config.days.map(Number) : [];
  const toggle = (d) => setConfig({ days: days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort() });
  return (
    <>
      <Field label={t("actions.wait.continueAt")} hint={tz ? t("actions.wait.inZone", { tz }) : t("actions.wait.inZoneUtc")}>
        <TextInput type="time" className="w-36" value={config.time || ""} onChange={(e) => setConfig({ time: e.target.value })} />
      </Field>
      <Group label={t("actions.wait.on")} hint={days.length ? t("actions.wait.onDays") : t("actions.wait.anyDay")}>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("actions.wait.days")}>
          {WEEKDAY_LABELS.map((label, d) => (
            <button
              key={label}
              type="button"
              aria-pressed={days.includes(d)}
              onClick={() => toggle(d)}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${days.includes(d) ? "border-primary/60 bg-primary/15 text-ink" : "border-line-2 text-ink-3 hover:bg-surface-2"}`}
            >
              {dayName(d)}
            </button>
          ))}
        </div>
      </Group>
    </>
  );
}

/** Modes with their own help text (automation:actions.wait.help.<mode>); the rest use "default". */
const HELP_MODES = new Set(["reply", "click", "event_time", "event", "time_of_day"]);

export default function WaitFields({ step, config, setConfig, lookups, allSteps = [], tz = "" }) {
  const { t } = useTranslation("automation");
  const mode = config.mode || "duration";
  return (
    <div className="space-y-4">
      <Field label={t("actions.wait.type")}>
        <NativeSelect value={mode} onChange={(e) => setConfig(switchMode(e.target.value, config))}>
          {MODES.map((m) => <option key={m} value={m}>{t(`actions.wait.mode.${m}`)}</option>)}
        </NativeSelect>
      </Field>
      {mode === "event_time" && (
        <>
          <Field label={t("actions.wait.relativeTo")}>
            <NativeSelect value={config.anchor || "appointment"} onChange={(e) => setConfig({ anchor: e.target.value })}>
              <option value="appointment">{t("actions.wait.apptStart")}</option>
              <option value="contact_field">{t("actions.wait.contactDate")}</option>
            </NativeSelect>
          </Field>
          {config.anchor === "contact_field" && (
            <Field label={t("actions.wait.dateField")}>
              <NativeSelect value={config.field || ""} onChange={(e) => setConfig({ field: e.target.value })}>
                <option value="">{t("actions.wait.selectField")}</option>
                <option value="date_of_birth">{t("actions.wait.dob")}</option>
                {lookups.customFields.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>{t("actions.wait.customField", { name: f.name })}</option>)}
              </NativeSelect>
            </Field>
          )}
          <Field label={t("actions.wait.when")}>
            <div className="flex gap-2">
              <TextInput type="number" min="0" step="1" className="w-24" aria-label={t("actions.wait.amount")} value={config.amount ?? ""} onChange={(e) => setConfig({ amount: e.target.value === "" ? "" : Number(e.target.value) })} />
              <NativeSelect aria-label={t("actions.wait.unitLabel")} value={config.unit || "hours"} onChange={(e) => setConfig({ unit: e.target.value })}>
                {WAIT_UNITS.map((u) => <option key={u} value={u}>{t(`actions.wait.unit.${u}`, { defaultValue: u })}</option>)}
              </NativeSelect>
              <NativeSelect aria-label={t("actions.wait.beforeAfter")} value={config.direction || "before"} onChange={(e) => setConfig({ direction: e.target.value })}>
                <option value="before">{t("actions.wait.before")}</option>
                <option value="after">{t("actions.wait.after")}</option>
              </NativeSelect>
            </div>
          </Field>
          {(config.anchor || "appointment") === "appointment" && (
            <Field label={t("actions.wait.ifCancelled")} hint={t("actions.wait.ifCancelledHint")}>
              <NativeSelect value={config.if_cancelled === "continue" ? "continue" : "stop"} onChange={(e) => setConfig({ if_cancelled: e.target.value })}>
                <option value="stop">{t("actions.wait.removeContact")}</option>
                <option value="continue">{t("actions.wait.continueAtOnce")}</option>
              </NativeSelect>
            </Field>
          )}
        </>
      )}
      {mode === "click" && (
        <Field label={t("actions.wait.triggerLink")}>
          <NativeSelect value={config.link_id || ""} onChange={(e) => setConfig({ link_id: e.target.value })}>
            <option value="">{t("actions.wait.selectLink")}</option>
            {lookups.triggerLinks.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </NativeSelect>
        </Field>
      )}
      {mode === "time_of_day" && <TimeOfDay config={config} setConfig={setConfig} tz={tz} />}
      {mode === "event" && <EventWait step={step} config={config} setConfig={setConfig} lookups={lookups} allSteps={allSteps} />}
      {mode === "until" && (
        <Field label={t("actions.wait.continueAt")} hint={`${tz ? t("actions.wait.inZoneShort", { tz }) : t("actions.wait.browserZone")}. ${t("actions.wait.untilHint", { max: 365 })}`}>
          <DateTimePicker aria-label={t("actions.wait.continueAt")} value={isoToZonedLocal(config.until, tz)} timeZone={tz || undefined} onChange={(v) => setConfig({ until: v ? zonedLocalToIso(v, tz) : "" })} />
        </Field>
      )}
      {(mode === "duration" || mode === "reply" || mode === "click") && (
        <Timeout config={config} setConfig={setConfig} label={mode === "reply" || mode === "click" ? t("actions.wait.giveUpAfter") : t("actions.wait.waitFor")} />
      )}
      <p className="text-xs text-ink-3">{t(`actions.wait.help.${HELP_MODES.has(mode) ? mode : "default"}`)}</p>
    </div>
  );
}
