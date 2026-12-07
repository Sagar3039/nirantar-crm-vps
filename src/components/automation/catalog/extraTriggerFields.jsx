import { Plus, Trash2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { NativeSelect, TagField, TextInput } from "../ui";
import { DocumentTemplateField } from "../actionFields/ActionExtras";
import { MAX_SCHEDULE_CONTACTS, SCHEDULE_AUDIENCES, SCHEDULE_FREQUENCY_OPTIONS, WEEKDAY_OPTIONS } from "./extraTriggers";
import { useCourseLessons, useFormQuestions, useScopedList } from "./useScopedLookups";
import { LeadAdsFormField, LeadAdsPageField } from "./leadAdsTriggerFields";
import { useTranslation } from "@/i18n/react";

/**
 * Renderers for trigger field kinds that panels.jsx TriggerField doesn't know: { [kind]: Component }.
 * Each component gets { def, value, onChange(value, extraPatch?), lookups, config }.
 * Composite kinds (schedule, audience, form_answer, webhook_mapping) write their other config keys through extraPatch.
 */

const hint = "mt-1 block text-xs text-ink-3";

/** "In your sub-account's time zone (Asia/Kolkata)." */
const tzHint = (t, lookups) => (lookups?.timezone ? t("builder.extra.tzNamed", { tz: lookups.timezone }) : t("builder.extra.tz"));

/** Keeps a saved id that is no longer in the list visible (and selected) instead of silently showing "Any". */
function Missing({ value, items, what }) {
  const { t } = useTranslation("automation");
  if (!value || items.some((x) => x.id === value)) return null;
  const reason = what === "course" ? t("builder.extra.courseGone") : what === "lesson" ? t("builder.extra.lessonGone") : t("builder.extra.gone");
  return <option value={value}>{t("builder.extra.deleted", { reason })}</option>;
}

function TimeField({ value, onChange, lookups }) {
  const { t } = useTranslation("automation");
  return (
    <>
      <TextInput type="time" value={value || "09:00"} onChange={(e) => onChange(e.target.value || "09:00")} aria-label={t("builder.extra.timeOfDay")} />
      <span className={hint}>{tzHint(t, lookups)}</span>
    </>
  );
}

function KeywordsField({ value, onChange }) {
  const { t } = useTranslation("automation");
  return (
    <>
      <TextInput placeholder={t("builder.extra.keywordsPlaceholder")} value={value || ""} onChange={(e) => onChange(e.target.value)} />
      <span className={hint}>{t("builder.extra.keywordsHint")}</span>
    </>
  );
}

function ToggleField({ def, value, onChange }) {
  const { t } = useTranslation("automation");
  return (
    <span className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2">
      <span className="text-[13px] text-ink-2">{value === true ? t("builder.extra.on") : t("builder.extra.off")}</span>
      <Switch checked={value === true} onCheckedChange={(v) => onChange(Boolean(v))} aria-label={def.label} />
    </span>
  );
}

function ListSelect({ kind, value, onChange, anyLabel, emptyHint }) {
  const { t } = useTranslation("automation");
  const { items, loading } = useScopedList(kind);
  return (
    <>
      <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">{loading ? t("builder.extra.loading") : anyLabel}</option>
        <Missing value={value} items={items} />
        {items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </NativeSelect>
      {!loading && !items.length && emptyHint && <span className={hint}>{emptyHint}</span>}
    </>
  );
}

function CalendarField(p) {
  const { t } = useTranslation("automation");
  return <ListSelect kind="calendars" anyLabel={t("builder.extra.anyCalendar")} emptyHint={t("builder.extra.noCalendars")} {...p} />;
}
function OfferField(p) {
  const { t } = useTranslation("automation");
  return <ListSelect kind="offers" anyLabel={t("builder.extra.anyOffer")} emptyHint={t("builder.extra.noOffers")} {...p} />;
}
function ProductField(p) {
  const { t } = useTranslation("automation");
  return <ListSelect kind="products" anyLabel={t("builder.extra.anyProduct")} {...p} />;
}

/** Membership course (sub-account's Courses). Changing it clears a lesson picked from the old course. */
function CourseField({ value, onChange, config }) {
  const { t } = useTranslation("automation");
  const { items, loading } = useScopedList("courses");
  return (
    <>
      <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value, config?.lesson_id ? { lesson_id: "" } : undefined)}>
        <option value="">{loading ? t("builder.extra.loading") : t("builder.extra.anyCourse")}</option>
        <Missing value={value} items={items} what="course" />
        {items.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status === "draft" ? ` (${t("builder.extra.draft")})` : ""}</option>)}
      </NativeSelect>
      {!loading && !items.length && <span className={hint}>{t("builder.extra.noCourses")}</span>}
    </>
  );
}

/** One lesson of the chosen course (empty = any lesson). */
function LessonField({ value, onChange, config }) {
  const { t } = useTranslation("automation");
  const courseId = config?.course_id || "";
  const { items, loading } = useCourseLessons(courseId);
  if (!courseId) return <span className="block text-xs text-ink-3">{t("builder.extra.lessonNeedsCourse")}</span>;
  const modules = Array.from(new Set(items.map((l) => l.module)));
  const grouped = modules.length > 1 || (modules.length === 1 && modules[0]);
  return (
    <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
      <option value="">{loading ? t("builder.extra.loadingLessons") : t("builder.extra.anyLesson")}</option>
      {!loading && <Missing value={value} items={items} what="lesson" />}
      {grouped
        ? modules.map((mod) => (
          <optgroup key={mod || "_other"} label={mod || t("builder.extra.moreLessons")}>
            {items.filter((l) => l.module === mod).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </optgroup>
        ))
        : items.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </NativeSelect>
  );
}

function WorkflowField({ value, onChange, lookups }) {
  const { t } = useTranslation("automation");
  const items = lookups?.workflows || [];
  return (
    <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("builder.extra.anyWorkflow")}</option>
      <Missing value={value} items={items} />
      {items.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
    </NativeSelect>
  );
}

/** Date of birth or a contact custom field (date custom fields first). */
function DateFieldPicker({ value, onChange }) {
  const { t } = useTranslation("automation");
  const { items } = useScopedList("customFieldTypes");
  const dates = items.filter((f) => f.type === "date");
  const others = items.filter((f) => f.type !== "date");
  const known = value === "date_of_birth" || items.some((f) => `custom_fields.${f.id}` === value);
  return (
    <>
      <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t("builder.extra.pickDateField")}</option>
        <option value="date_of_birth">{t("builder.extra.dateOfBirth")}</option>
        {value && !known && <option value={value}>{t("builder.extra.deletedField")}</option>}
        {dates.length > 0 && <optgroup label={t("builder.extra.dateCustomFields")}>{dates.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>{f.name}</option>)}</optgroup>}
        {others.length > 0 && <optgroup label={t("builder.extra.otherCustomFields")}>{others.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>{f.name}</option>)}</optgroup>}
      </NativeSelect>
      <span className={hint}>{t("builder.extra.datesHint")}</span>
    </>
  );
}

const answerOperators = (t) => [
  { value: "equals", label: t("builder.extra.op.is") },
  { value: "not_equals", label: t("builder.extra.op.isNot") },
  { value: "contains", label: t("builder.extra.op.contains") },
  { value: "is_not_empty", label: t("builder.extra.op.answered") },
  { value: "is_empty", label: t("builder.extra.op.empty") },
];

/** Form / survey "only when an answer is": question (answer_field) + check (answer_operator) + answer (answer_value). */
function FormAnswerField({ value, onChange, config }) {
  const { t } = useTranslation("automation");
  const { items, loading } = useFormQuestions(config.form_id);
  if (!config.form_id) return <span className="block text-xs text-ink-3">{t("builder.extra.formFirst")}</span>;
  const question = items.find((q) => q.id === value);
  const op = config.answer_operator || "equals";
  const needsValue = !["is_empty", "is_not_empty"].includes(op);
  return (
    <span className="block space-y-2">
      <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value, e.target.value ? {} : { answer_operator: "", answer_value: "" })} aria-label={t("builder.extra.question")}>
        <option value="">{loading ? t("builder.extra.loadingQuestions") : t("builder.extra.anyAnswers")}</option>
        {value && !question && !loading && <option value={value}>{t("builder.extra.deletedQuestion")}</option>}
        {items.map((q) => <option key={q.id} value={q.id}>{q.label}</option>)}
      </NativeSelect>
      {value && (
        <span className="flex gap-2">
          <NativeSelect className="!w-40" value={op} onChange={(e) => onChange(value, { answer_operator: e.target.value })} aria-label={t("builder.extra.check")}>
            {answerOperators(t).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </NativeSelect>
          {needsValue && (question?.options?.length && op !== "contains" ? (
            <NativeSelect value={config.answer_value || ""} onChange={(e) => onChange(value, { answer_value: e.target.value })} aria-label={t("builder.extra.answer")}>
              <option value="">{t("builder.extra.select")}</option>
              {question.options.map((o) => <option key={o} value={o}>{o}</option>)}
            </NativeSelect>
          ) : (
            <TextInput placeholder={t("builder.extra.answer")} value={config.answer_value || ""} onChange={(e) => onChange(value, { answer_value: e.target.value })} aria-label={t("builder.extra.answer")} />
          ))}
        </span>
      )}
    </span>
  );
}

/** Scheduler: how often (frequency) + which days + time of day. */
function ScheduleField({ value, onChange, config, lookups }) {
  const { t } = useTranslation("automation");
  const days = Array.isArray(config.weekdays) ? config.weekdays.map(Number) : [];
  const toggleDay = (d) => onChange(value, { weekdays: days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort() });
  return (
    <span className="block space-y-2">
      <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value, e.target.value === "weekly" && !days.length ? { weekdays: [1] } : e.target.value === "monthly" && !config.month_day ? { month_day: 1 } : {})}>
        <option value="">{t("builder.extra.choose")}</option>
        {SCHEDULE_FREQUENCY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </NativeSelect>
      {value === "weekly" && (
        <span className="flex flex-wrap gap-1.5" role="group" aria-label={t("builder.extra.weekdays")}>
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
          {t("builder.extra.onDay")}
          <TextInput type="number" min={1} max={31} className="!w-24" value={config.month_day ?? ""} onChange={(e) => onChange(value, { month_day: e.target.value === "" ? "" : Number(e.target.value) })} aria-label={t("builder.extra.monthDay")} />
          <span className="text-xs text-ink-3">{t("builder.extra.lastDay")}</span>
        </span>
      )}
      <span className="flex items-center gap-2 text-[13px] text-ink-2">
        {t("builder.extra.at")}
        <TextInput type="time" className="!w-32" value={config.time || "09:00"} onChange={(e) => onChange(value, { time: e.target.value || "09:00" })} aria-label={t("builder.extra.timeOfDay")} />
      </span>
      <span className={hint}>{tzHint(t, lookups)} {t("builder.extra.notReplayed")}</span>
    </span>
  );
}

/** Scheduler audience: a tag or a saved smart list, plus the most contacts one run enrolls. */
function AudienceField({ value, onChange, config, lookups }) {
  const { t } = useTranslation("automation");
  const audience = value || "tag";
  const lists = useScopedList("smartLists", { enabled: audience === "smart_list" });
  return (
    <span className="block space-y-2">
      <NativeSelect value={audience} onChange={(e) => onChange(e.target.value)}>
        {SCHEDULE_AUDIENCES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </NativeSelect>
      {audience === "smart_list" ? (
        <NativeSelect value={config.smart_list_id || ""} onChange={(e) => onChange(audience, { smart_list_id: e.target.value })} aria-label={t("builder.extra.smartList")}>
          <option value="">{lists.loading ? t("builder.extra.loading") : t("builder.extra.pickSmartList")}</option>
          <Missing value={config.smart_list_id} items={lists.items} />
          {lists.items.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </NativeSelect>
      ) : (
        <TagField aria-label={t("builder.extra.tag")} placeholder={t("builder.extra.tag")} value={config.tag} onChange={(tag) => onChange(audience, { tag })} tags={lookups?.tags || []} />
      )}
      <span className="flex items-center gap-2 text-[13px] text-ink-2">
        {t("builder.extra.atMost")}
        <TextInput type="number" min={1} max={MAX_SCHEDULE_CONTACTS} className="!w-28" value={config.max_contacts ?? 500} onChange={(e) => onChange(audience, { max_contacts: e.target.value === "" ? "" : Number(e.target.value) })} aria-label={t("builder.extra.maxPerRun")} />
        {t("builder.extra.contactsPerRun")}
      </span>
      <span className={hint}>{t("builder.extra.audienceHint")}</span>
    </span>
  );
}

const mappableFields = (t) => [
  { value: "first_name", label: t("builder.extra.f.firstName") }, { value: "last_name", label: t("builder.extra.f.lastName") }, { value: "email", label: t("builder.extra.f.email") },
  { value: "phone", label: t("builder.extra.f.phone") }, { value: "company", label: t("builder.extra.f.company") }, { value: "job_title", label: t("builder.extra.f.jobTitle") },
  { value: "source", label: t("builder.extra.f.source") }, { value: "address", label: t("builder.extra.f.address") }, { value: "city", label: t("builder.extra.f.city") },
  { value: "state", label: t("builder.extra.f.state") }, { value: "postal_code", label: t("builder.extra.f.postalCode") }, { value: "country", label: t("builder.extra.f.country") },
  { value: "website", label: t("builder.extra.f.website") }, { value: "date_of_birth", label: t("builder.extra.dateOfBirth") }, { value: "tags", label: t("builder.extra.f.tags") },
];

function ContactFieldSelect({ value, onChange, customFields, allowTags = true, ...rest }) {
  const { t } = useTranslation("automation");
  const fields = mappableFields(t);
  const known = fields.some((f) => f.value === value) || customFields.some((f) => `custom_fields.${f.id}` === value);
  return (
    <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)} {...rest}>
      <option value="">{t("builder.extra.contactFieldPick")}</option>
      {value && !known && <option value={value}>{t("builder.extra.deletedField")}</option>}
      <optgroup label={t("builder.extra.contact")}>{fields.filter((f) => allowTags || f.value !== "tags").map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}</optgroup>
      {customFields.length > 0 && <optgroup label={t("builder.extra.customFields")}>{customFields.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>{f.name}</option>)}</optgroup>}
    </NativeSelect>
  );
}

/**
 * Inbound webhook field mapping: posted key (dots for nested values, e.g. lead.email) -> contact field, each
 * "overwrite" or "only if empty"; plus an optional external id (posted key + the contact field it is kept in) that
 * finds the contact when the post has no email or phone.
 */
function WebhookMappingField({ value, onChange, config, lookups }) {
  const { t } = useTranslation("automation");
  const rows = Array.isArray(value) ? value : [];
  const customFields = lookups?.customFields || [];
  const set = (i, patch) => onChange(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  return (
    <span className="block space-y-2">
      {rows.length === 0 && <span className="block text-xs text-ink-3">{t("builder.extra.autoFields")}</span>}
      {rows.map((r, i) => (
        <span key={i} className="block rounded-lg border border-line bg-surface-2/60 p-2.5">
          <span className="flex gap-2">
            <TextInput placeholder={t("builder.extra.postedKeyPh", { example: "lead.email" })} value={r.key || ""} onChange={(e) => set(i, { key: e.target.value })} aria-label={t("builder.extra.postedKey")} />
            <button type="button" aria-label={t("builder.extra.removeMapping")} onClick={() => onChange(rows.filter((_, idx) => idx !== i))} className="shrink-0 rounded-md p-2 text-ink-3 hover:bg-red-500/10 hover:text-red-400">
              <Trash2 aria-hidden="true" className="h-4 w-4" />
            </button>
          </span>
          <span className="mt-2 flex gap-2">
            <ContactFieldSelect value={r.field} onChange={(v) => set(i, { field: v })} customFields={customFields} aria-label={t("builder.extra.contactField")} />
            <NativeSelect className="!w-40" value={r.mode === "if_empty" ? "if_empty" : "overwrite"} onChange={(e) => set(i, { mode: e.target.value })} aria-label={t("builder.extra.whenHasValue")} disabled={r.field === "tags"}>
              <option value="overwrite">{t("builder.extra.overwrite")}</option>
              <option value="if_empty">{t("builder.extra.ifEmpty")}</option>
            </NativeSelect>
          </span>
        </span>
      ))}
      <button type="button" onClick={() => onChange([...rows, { key: "", field: "", mode: "overwrite" }])} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300">
        <Plus aria-hidden="true" className="h-4 w-4" /> {t("builder.extra.mapField")}
      </button>
      <span className="block border-t border-line pt-3">
        <span className="mb-1.5 block text-[13px] font-medium text-ink-2">{t("builder.extra.externalId")}</span>
        <span className="flex gap-2">
          <TextInput placeholder={t("builder.extra.postedKeyPh", { example: "customer.id" })} value={config.match_key || ""} onChange={(e) => onChange(rows, { match_key: e.target.value })} aria-label={t("builder.extra.externalIdKey")} />
          <ContactFieldSelect value={config.match_field || ""} onChange={(v) => onChange(rows, { match_field: v })} customFields={customFields} allowTags={false} aria-label={t("builder.extra.savedIn")} />
        </span>
        <span className={hint}>{t("builder.extra.externalIdHint")}</span>
      </span>
      <span className={hint}>{t("builder.extra.bodyHint", { tag: "{{trigger.body.<key>}}", example: "{{trigger.body.lead.source}}" })}</span>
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
