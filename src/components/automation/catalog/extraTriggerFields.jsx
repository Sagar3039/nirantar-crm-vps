import { useId } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { NativeSelect, TextInput } from "../ui";
import { DocumentTemplateField } from "../actionFields/ActionExtras";
import { MAX_SCHEDULE_CONTACTS, SCHEDULE_AUDIENCES, SCHEDULE_FREQUENCY_OPTIONS, WEEKDAY_OPTIONS } from "./extraTriggers";
import { useCourseLessons, useFormQuestions, useScopedList } from "./useScopedLookups";
import { LeadAdsFormField, LeadAdsPageField } from "./leadAdsTriggerFields";

/**
 * Renderers for trigger field kinds that panels.jsx TriggerField doesn't know: { [kind]: Component }.
 * Each component gets { def, value, onChange(value, extraPatch?), lookups, config }.
 * Composite kinds (schedule, audience, form_answer, webhook_mapping) write their other config keys through extraPatch.
 */

const hint = "mt-1 block text-xs text-ink-3";

/** Keeps a saved id that is no longer in the list visible (and selected) instead of silently showing "Any". */
function Missing({ value, items, label = "no longer exists" }) {
  if (!value || items.some((x) => x.id === value)) return null;
  return <option value={value}>{`Deleted (${label})`}</option>;
}

function TimeField({ value, onChange, lookups }) {
  return (
    <>
      <TextInput type="time" value={value || "09:00"} onChange={(e) => onChange(e.target.value || "09:00")} aria-label="Time of day" />
      <span className={hint}>In your sub-account's time zone{lookups?.timezone ? ` (${lookups.timezone})` : ""}.</span>
    </>
  );
}

function KeywordsField({ value, onChange }) {
  return (
    <>
      <TextInput placeholder="e.g. price, quote, book a call" value={value || ""} onChange={(e) => onChange(e.target.value)} />
      <span className={hint}>Separate keywords with commas. Matches whole words, upper or lower case. Leave empty for any.</span>
    </>
  );
}

function ToggleField({ def, value, onChange }) {
  return (
    <span className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2">
      <span className="text-[13px] text-ink-2">{value === true ? "On" : "Off"}</span>
      <Switch checked={value === true} onCheckedChange={(v) => onChange(Boolean(v))} aria-label={def.label} />
    </span>
  );
}

function ListSelect({ kind, value, onChange, anyLabel, emptyHint }) {
  const { items, loading } = useScopedList(kind);
  return (
    <>
      <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">{loading ? "Loading…" : anyLabel}</option>
        <Missing value={value} items={items} />
        {items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </NativeSelect>
      {!loading && !items.length && emptyHint && <span className={hint}>{emptyHint}</span>}
    </>
  );
}

const CalendarField = (p) => <ListSelect kind="calendars" anyLabel="Any calendar" emptyHint="No booking calendars yet - create one under Settings → Calendars." {...p} />;
const OfferField = (p) => <ListSelect kind="offers" anyLabel="Any offer" emptyHint="No membership offers yet." {...p} />;
const ProductField = (p) => <ListSelect kind="products" anyLabel="Any product" {...p} />;

/** Membership course (sub-account's Courses). Changing it clears a lesson picked from the old course. */
function CourseField({ value, onChange, config }) {
  const { items, loading } = useScopedList("courses");
  return (
    <>
      <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value, config?.lesson_id ? { lesson_id: "" } : undefined)}>
        <option value="">{loading ? "Loading…" : "Any course"}</option>
        <Missing value={value} items={items} label="course no longer exists" />
        {items.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status === "draft" ? " (draft)" : ""}</option>)}
      </NativeSelect>
      {!loading && !items.length && <span className={hint}>No courses yet - create one under Memberships → Courses.</span>}
    </>
  );
}

/** One lesson of the chosen course (empty = any lesson). */
function LessonField({ value, onChange, config }) {
  const courseId = config?.course_id || "";
  const { items, loading } = useCourseLessons(courseId);
  if (!courseId) return <span className="block text-xs text-ink-3">Any lesson of any course. Choose a course first to pick one lesson.</span>;
  const modules = Array.from(new Set(items.map((l) => l.module)));
  const grouped = modules.length > 1 || (modules.length === 1 && modules[0]);
  return (
    <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
      <option value="">{loading ? "Loading lessons…" : "Any lesson in this course"}</option>
      {!loading && <Missing value={value} items={items} label="lesson no longer exists" />}
      {grouped
        ? modules.map((mod) => (
          <optgroup key={mod || "_other"} label={mod || "More lessons"}>
            {items.filter((l) => l.module === mod).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </optgroup>
        ))
        : items.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </NativeSelect>
  );
}

function WorkflowField({ value, onChange, lookups }) {
  const items = lookups?.workflows || [];
  return (
    <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
      <option value="">Any workflow</option>
      <Missing value={value} items={items} />
      {items.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
    </NativeSelect>
  );
}

/** Date of birth or a contact custom field (date custom fields first). */
function DateFieldPicker({ value, onChange }) {
  const { items } = useScopedList("customFieldTypes");
  const dates = items.filter((f) => f.type === "date");
  const others = items.filter((f) => f.type !== "date");
  const known = value === "date_of_birth" || items.some((f) => `custom_fields.${f.id}` === value);
  return (
    <>
      <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">Select a date field…</option>
        <option value="date_of_birth">Date of birth</option>
        {value && !known && <option value={value}>Deleted custom field</option>}
        {dates.length > 0 && <optgroup label="Date custom fields">{dates.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>{f.name}</option>)}</optgroup>}
        {others.length > 0 && <optgroup label="Other custom fields (must hold a date)">{others.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>{f.name}</option>)}</optgroup>}
      </NativeSelect>
      <span className={hint}>Dates like 2026-03-14 are read as calendar days in your time zone.</span>
    </>
  );
}

const ANSWER_OPERATORS = [
  { value: "equals", label: "is" },
  { value: "not_equals", label: "is not" },
  { value: "contains", label: "contains" },
  { value: "is_not_empty", label: "was answered" },
  { value: "is_empty", label: "was left empty" },
];

/** Form / survey "only when an answer is": question (answer_field) + check (answer_operator) + answer (answer_value). */
function FormAnswerField({ value, onChange, config }) {
  const { items, loading } = useFormQuestions(config.form_id);
  if (!config.form_id) return <span className="block text-xs text-ink-3">Choose a form first to filter by one of its answers.</span>;
  const question = items.find((q) => q.id === value);
  const op = config.answer_operator || "equals";
  const needsValue = !["is_empty", "is_not_empty"].includes(op);
  return (
    <span className="block space-y-2">
      <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value, e.target.value ? {} : { answer_operator: "", answer_value: "" })} aria-label="Question">
        <option value="">{loading ? "Loading questions…" : "Any answers"}</option>
        {value && !question && !loading && <option value={value}>Deleted question</option>}
        {items.map((q) => <option key={q.id} value={q.id}>{q.label}</option>)}
      </NativeSelect>
      {value && (
        <span className="flex gap-2">
          <NativeSelect className="!w-40" value={op} onChange={(e) => onChange(value, { answer_operator: e.target.value })} aria-label="Check">
            {ANSWER_OPERATORS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </NativeSelect>
          {needsValue && (question?.options?.length && op !== "contains" ? (
            <NativeSelect value={config.answer_value || ""} onChange={(e) => onChange(value, { answer_value: e.target.value })} aria-label="Answer">
              <option value="">Select…</option>
              {question.options.map((o) => <option key={o} value={o}>{o}</option>)}
            </NativeSelect>
          ) : (
            <TextInput placeholder="Answer" value={config.answer_value || ""} onChange={(e) => onChange(value, { answer_value: e.target.value })} aria-label="Answer" />
          ))}
        </span>
      )}
    </span>
  );
}

/** Scheduler: how often (frequency) + which days + time of day. */
function ScheduleField({ value, onChange, config, lookups }) {
  const days = Array.isArray(config.weekdays) ? config.weekdays.map(Number) : [];
  const toggleDay = (d) => onChange(value, { weekdays: days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort() });
  return (
    <span className="block space-y-2">
      <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value, e.target.value === "weekly" && !days.length ? { weekdays: [1] } : e.target.value === "monthly" && !config.month_day ? { month_day: 1 } : {})}>
        <option value="">Choose…</option>
        {SCHEDULE_FREQUENCY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </NativeSelect>
      {value === "weekly" && (
        <span className="flex flex-wrap gap-1.5" role="group" aria-label="Days of the week">
          {WEEKDAY_OPTIONS.map((d) => (
            <button key={d.value} type="button" aria-pressed={days.includes(d.value)} onClick={() => toggleDay(d.value)}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium ${days.includes(d.value) ? "border-blue-500/60 bg-blue-500/15 text-blue-300" : "border-line-2 text-ink-3 hover:text-ink"}`}>
              {d.label}
            </button>
          ))}
        </span>
      )}
      {value === "monthly" && (
        <span className="flex items-center gap-2 text-[13px] text-ink-2">
          On day
          <TextInput type="number" min={1} max={31} className="!w-24" value={config.month_day ?? ""} onChange={(e) => onChange(value, { month_day: e.target.value === "" ? "" : Number(e.target.value) })} aria-label="Day of the month" />
          <span className="text-xs text-ink-3">(the last day in shorter months)</span>
        </span>
      )}
      <span className="flex items-center gap-2 text-[13px] text-ink-2">
        At
        <TextInput type="time" className="!w-32" value={config.time || "09:00"} onChange={(e) => onChange(value, { time: e.target.value || "09:00" })} aria-label="Time of day" />
      </span>
      <span className={hint}>In your sub-account's time zone{lookups?.timezone ? ` (${lookups.timezone})` : ""}. Runs that were missed while the system was down are not replayed.</span>
    </span>
  );
}

/** Scheduler audience: a tag or a saved smart list, plus the most contacts one run enrolls. */
function AudienceField({ value, onChange, config, lookups }) {
  const listId = useId();
  const audience = value || "tag";
  const lists = useScopedList("smartLists", { enabled: audience === "smart_list" });
  return (
    <span className="block space-y-2">
      <NativeSelect value={audience} onChange={(e) => onChange(e.target.value)}>
        {SCHEDULE_AUDIENCES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </NativeSelect>
      {audience === "smart_list" ? (
        <NativeSelect value={config.smart_list_id || ""} onChange={(e) => onChange(audience, { smart_list_id: e.target.value })} aria-label="Smart list">
          <option value="">{lists.loading ? "Loading…" : "Select a smart list…"}</option>
          <Missing value={config.smart_list_id} items={lists.items} />
          {lists.items.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </NativeSelect>
      ) : (
        <>
          <TextInput list={listId} placeholder="Tag" value={config.tag || ""} onChange={(e) => onChange(audience, { tag: e.target.value })} aria-label="Tag" />
          <datalist id={listId}>{(lookups?.tags || []).map((t) => <option key={t} value={t} />)}</datalist>
        </>
      )}
      <span className="flex items-center gap-2 text-[13px] text-ink-2">
        At most
        <TextInput type="number" min={1} max={MAX_SCHEDULE_CONTACTS} className="!w-28" value={config.max_contacts ?? 500} onChange={(e) => onChange(audience, { max_contacts: e.target.value === "" ? "" : Number(e.target.value) })} aria-label="Most contacts per run" />
        contacts per run
      </span>
      <span className={hint}>Each run enrolls the contacts who match at that moment. Re-entry settings still apply.</span>
    </span>
  );
}

const MAPPABLE_FIELDS = [
  { value: "first_name", label: "First name" }, { value: "last_name", label: "Last name" }, { value: "email", label: "Email" },
  { value: "phone", label: "Phone" }, { value: "company", label: "Company" }, { value: "job_title", label: "Job title" },
  { value: "source", label: "Lead source" }, { value: "address", label: "Street address" }, { value: "city", label: "City" },
  { value: "state", label: "State / region" }, { value: "postal_code", label: "Postal code" }, { value: "country", label: "Country" },
  { value: "website", label: "Website" }, { value: "date_of_birth", label: "Date of birth" }, { value: "tags", label: "Tags (added)" },
];

function ContactFieldSelect({ value, onChange, customFields, allowTags = true, ...rest }) {
  const known = MAPPABLE_FIELDS.some((f) => f.value === value) || customFields.some((f) => `custom_fields.${f.id}` === value);
  return (
    <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)} {...rest}>
      <option value="">Contact field…</option>
      {value && !known && <option value={value}>Deleted custom field</option>}
      <optgroup label="Contact">{MAPPABLE_FIELDS.filter((f) => allowTags || f.value !== "tags").map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}</optgroup>
      {customFields.length > 0 && <optgroup label="Custom fields">{customFields.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>{f.name}</option>)}</optgroup>}
    </NativeSelect>
  );
}

/**
 * Inbound webhook field mapping: posted key (dots for nested values, e.g. lead.email) -> contact field, each
 * "overwrite" or "only if empty"; plus an optional external id (posted key + the contact field it is kept in) that
 * finds the contact when the post has no email or phone.
 */
function WebhookMappingField({ value, onChange, config, lookups }) {
  const rows = Array.isArray(value) ? value : [];
  const customFields = lookups?.customFields || [];
  const set = (i, patch) => onChange(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  return (
    <span className="block space-y-2">
      {rows.length === 0 && <span className="block text-xs text-ink-3">Fields named email, phone, first_name, last_name, name, company, source and tags are picked up automatically. Map anything else here.</span>}
      {rows.map((r, i) => (
        <span key={i} className="block rounded-lg border border-line bg-surface-2/60 p-2.5">
          <span className="flex gap-2">
            <TextInput placeholder="Posted key, e.g. lead.email" value={r.key || ""} onChange={(e) => set(i, { key: e.target.value })} aria-label="Posted key" />
            <button type="button" aria-label="Remove mapping" onClick={() => onChange(rows.filter((_, idx) => idx !== i))} className="shrink-0 rounded-md p-2 text-ink-3 hover:bg-red-500/10 hover:text-red-400">
              <Trash2 aria-hidden="true" className="h-4 w-4" />
            </button>
          </span>
          <span className="mt-2 flex gap-2">
            <ContactFieldSelect value={r.field} onChange={(v) => set(i, { field: v })} customFields={customFields} aria-label="Contact field" />
            <NativeSelect className="!w-40" value={r.mode === "if_empty" ? "if_empty" : "overwrite"} onChange={(e) => set(i, { mode: e.target.value })} aria-label="When the contact already has a value" disabled={r.field === "tags"}>
              <option value="overwrite">Overwrite</option>
              <option value="if_empty">Only if empty</option>
            </NativeSelect>
          </span>
        </span>
      ))}
      <button type="button" onClick={() => onChange([...rows, { key: "", field: "", mode: "overwrite" }])} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300">
        <Plus aria-hidden="true" className="h-4 w-4" /> Map a field
      </button>
      <span className="block border-t border-line pt-3">
        <span className="mb-1.5 block text-[13px] font-medium text-ink-2">External id (optional)</span>
        <span className="flex gap-2">
          <TextInput placeholder="Posted key, e.g. customer.id" value={config.match_key || ""} onChange={(e) => onChange(rows, { match_key: e.target.value })} aria-label="External id key" />
          <ContactFieldSelect value={config.match_field || ""} onChange={(v) => onChange(rows, { match_field: v })} customFields={customFields} allowTags={false} aria-label="Saved in contact field" />
        </span>
        <span className={hint}>Finds the contact by this id first - then email or phone are not needed. New contacts get the id saved in that field.</span>
      </span>
      <span className={hint}>Use {"{{trigger.body.<key>}}"} in messages to show any posted value, e.g. {"{{trigger.body.lead.source}}"}.</span>
    </span>
  );
}

export const EXTRA_FIELD_KINDS = {
  document_template: DocumentTemplateField,
  time: TimeField,
  keywords: KeywordsField,
  toggle: ToggleField,
  calendar: CalendarField,
  offer: OfferField,
  course: CourseField,
  lesson: LessonField,
  pay_product: ProductField,
  workflow: WorkflowField,
  date_field: DateFieldPicker,
  form_answer: FormAnswerField,
  schedule: ScheduleField,
  audience: AudienceField,
  webhook_mapping: WebhookMappingField,
  lead_ads_page: LeadAdsPageField,
  lead_ads_form: LeadAdsFormField,
};
