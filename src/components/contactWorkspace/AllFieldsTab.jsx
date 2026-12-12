/**
 * "All fields" of the contact panel (GHL Conversations > Contact Details): a search over fields and folders, a filter
 * (only fields with a value), then collapsible sections: Contact, General info, and EVERY custom-field folder of the
 * sub-account with all its Contact fields (empty folders too), the same folders and field types as the contact page.
 * Every value edits in place (InlineField) and saves on its own through useContactRecord.saveFields.
 */
import { useMemo, useState } from "react";
import { ChevronDown, Plus, Search, SlidersHorizontal, Star, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import CustomFieldControl from "@/components/customFields/CustomFieldControl";
import { customValueText } from "@/lib/customFieldTypes";
import PhoneInput from "@/components/ui/phone-input";
import { SkeletonForm } from "@/components/ui/skeleton";
import { CONTACT_COUNTRY_OPTIONS, CONTACT_TIMEZONE_OPTIONS, withValue } from "@/lib/contactLocationOptions";
import { countryName, effectiveContactLocation } from "@/lib/contactLocation";
import { ADDITIONAL_IMPORT_LIMIT } from "@/lib/contactAdditional";
import { subAccountPhoneCountry } from "@/lib/phoneDefault";
import { pgVerifyContactEmail } from "@/lib/contactsApi";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";
import InlineField from "./InlineField";
import {
  FIELD_SECTIONS, PHONE_TYPES, customFieldPatch, customValueOf, fieldError, fieldPatch, fieldValue, folderSections, matchesSearch,
} from "./panelModel";
import { arrangeSections, sectionIdOfFolder } from "@/lib/contactViewModel";

const VERIFICATION = ["valid", "invalid", "risky", "unknown"];

/** A collapsible section: a header button (aria-expanded) and its fields. */
export function PanelSection({ id, title, count, open, onToggle, children, empty }) {
  const bodyId = `panel-section-${id}`;
  return (
    <section className="rounded-xl border border-line bg-surface-1" data-section={id}>
      <h3 className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
          className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
        >
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {count !== undefined && <span className="text-[11.5px] font-normal tabular-nums text-ink-4">{count}</span>}
          <ChevronDown aria-hidden="true" className={cn("h-3.5 w-3.5 shrink-0 text-ink-4 transition-transform", open ? "rotate-180" : "")} />
        </button>
      </h3>
      {open && (
        <div id={bodyId} className="space-y-3 border-t border-line px-3 pb-3 pt-2.5">
          {children}
          {empty}
        </div>
      )}
    </section>
  );
}

const hasValue = (v) => !(v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length) || (typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length));

/** sections: the contact view's [{ id, visible }] (src/lib/contactViewModel.js), or null for every section. */
export default function AllFieldsTab({ accountId, record, members = [], sections = null }) {
  const { t } = useTranslation("conversations");
  const { contact, saveFields, mergeLocal, schema, subAccount } = record;
  const [query, setQuery] = useState("");
  const [onlyFilled, setOnlyFilled] = useState(false);
  const [closed, setClosed] = useState({}); // section id -> true when collapsed
  const [verifying, setVerifying] = useState(false);
  const [newExtra, setNewExtra] = useState(null); // "email" | "phone": an empty additional row being typed
  const phoneCountry = subAccountPhoneCountry(subAccount) || undefined;

  const folders = useMemo(() => folderSections(schema.fields, schema.folders, contact), [schema.fields, schema.folders, contact]);
  // A contact with no country / time zone shows the one it is treated as (its state, its phone, else the
  // SUB-ACCOUNT's, never the viewer's browser) with where it comes from. Shown only: nothing is saved until picked.
  const location = useMemo(() => (subAccount ? effectiveContactLocation(contact, subAccount) : null), [contact, subAccount]);
  const inherited = (key, value) => {
    if (value || !location) return null;
    const shown = key === "country" ? location.country : location.timezone;
    const source = key === "country" ? location.countrySource : location.timezoneSource;
    if (!shown || !source || source === "contact") return null;
    return {
      display: shown,
      hint: <p data-testid={`contact-${key}-hint`} className="px-2.5 text-[11.5px] text-ink-4">{t(`panel.location_hint.${source}`)}</p>,
    };
  };
  const searching = Boolean(query.trim());

  const save = async (patch, opts) => {
    const r = await saveFields(patch, opts);
    if (!r.ok) {
      const message = r.error === "duplicate" ? r.message || t("panel.errors.duplicate") : t("panel.inline.save_failed");
      if (r.error !== "duplicate") toast.error(message);
      return { ok: false, message };
    }
    return r;
  };

  const errorText = (code) => (code ? t(`panel.errors.${code}`) : "");
  const validator = (key) => (v) => errorText(fieldError(key, v, contact));

  const optionLabel = (field, value) => {
    if (!value) return "";
    if (field.type === "country") return countryName(value) || value;
    if (field.type === "select") return t(`panel.options.${field.key}.${value}`, { defaultValue: value });
    return value;
  };

  const builtInLabel = (key) => t(`panel.fields.${key}`);

  // force: the section's title matched the search, so every field of it shows
  const fieldVisible = (label, english, value, force = false) => (force || matchesSearch(query, label, english)) && (!onlyFilled || hasValue(value));

  /* ---------------------------------------------------------------------------------------- one built-in field -- */
  const renderBuiltIn = (field, force = false) => {
    const label = builtInLabel(field.key);
    const value = fieldValue(contact, field.key);
    if (field.key === "email") return renderEmail(label, value, force);
    if (field.key === "phone") return renderPhone(label, value, force);
    if (!fieldVisible(label, field.search, value, force)) return null;
    const common = {
      testId: field.key,
      label,
      value,
      required: field.required,
      autoComplete: field.autoComplete,
      validate: validator(field.key),
      onSave: (v) => save(fieldPatch(field.key, typeof v === "string" ? v.trim() : v)),
    };
    if (field.type === "select") {
      return <InlineField key={field.key} {...common} editor="select" display={optionLabel(field, value)} options={field.options.map((o) => ({ value: o, label: optionLabel(field, o) }))} />;
    }
    if (field.type === "country") {
      const from = inherited("country", value);
      return <InlineField key={field.key} {...common} editor="select" display={from?.display ?? optionLabel(field, value)} hint={from?.hint} options={withValue(CONTACT_COUNTRY_OPTIONS, value).map((v) => ({ value: v, label: v }))} />;
    }
    if (field.type === "timezone") {
      const from = inherited("timezone", value);
      return <InlineField key={field.key} {...common} editor="select" display={from?.display} hint={from?.hint} options={withValue(CONTACT_TIMEZONE_OPTIONS, value).map((v) => ({ value: v, label: v }))} />;
    }
    if (field.type === "date") {
      return <InlineField key={field.key} {...common} editor="date" display={value ? formatDate(value, { dateStyle: "medium", timeZone: "UTC" }) : ""} />;
    }
    return <InlineField key={field.key} {...common} editor={field.type === "url" ? "url" : "text"} placeholder={field.type === "url" ? "https://" : ""} />;
  };

  /* ------------------------------------------------------------------------------------- additional values -- */
  const extrasOf = (kind) => {
    const list = contact?.[kind === "email" ? "additional_emails" : "additional_phones"];
    return Array.isArray(list) ? list.filter((x) => typeof x === "string" && x.trim()) : [];
  };
  const extrasKey = (kind) => (kind === "email" ? "additional_emails" : "additional_phones");
  const saveExtras = (kind, list) => {
    const clean = list.map((x) => String(x || "").trim()).filter(Boolean);
    const problem = fieldError(extrasKey(kind), clean);
    if (problem) return Promise.resolve({ ok: false, message: errorText(problem) });
    return save(fieldPatch(extrasKey(kind), clean));
  };
  // Make an additional value the default: it swaps places with the primary one.
  const makeDefault = (kind, idx) => {
    const extras = extrasOf(kind);
    const primary = fieldValue(contact, kind);
    const next = [...extras];
    const chosen = next.splice(idx, 1)[0];
    if (primary) next.unshift(primary);
    return save({ [kind]: chosen, ...fieldPatch(extrasKey(kind), next) }, { checkDuplicate: { [kind]: chosen } });
  };

  const addButton = (kind, label) => {
    const full = extrasOf(kind).length >= ADDITIONAL_IMPORT_LIMIT;
    return (
      <button
        type="button"
        onClick={() => setNewExtra(kind)}
        disabled={full}
        aria-label={label}
        title={full ? t("panel.extra.max", { max: ADDITIONAL_IMPORT_LIMIT }) : label}
        className="grid h-5 w-5 place-items-center rounded text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-40"
      >
        <Plus aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    );
  };

  const extraRows = (kind) => {
    const extras = extrasOf(kind);
    const rows = extras.map((item, idx) => (
      <div key={`${item}-${idx}`} className="flex items-start gap-1" data-testid={`additional-${kind}`}>
        <div className="min-w-0 flex-1">
          <InlineField
            label={t(`panel.extra.${kind}_n`, { n: idx + 1 })}
            value={item}
            editor={kind === "email" ? "email" : "custom"}
            renderEditor={kind === "phone" ? phoneEditor : undefined}
            onSave={(v) => saveExtras(kind, extras.map((x, i) => (i === idx ? v : x)))}
          />
        </div>
        <button type="button" onClick={() => makeDefault(kind, idx)} aria-label={t(`panel.extra.make_default_${kind}`)} title={t(`panel.extra.make_default_${kind}`)} className="mt-6 grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-4 hover:bg-amber-500/10 hover:text-amber-300">
          <Star aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
        <button type="button" onClick={() => saveExtras(kind, extras.filter((_, i) => i !== idx))} aria-label={t(`panel.extra.remove_${kind}`)} title={t(`panel.extra.remove_${kind}`)} className="mt-6 grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-4 hover:bg-surface-3 hover:text-red-400">
          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>
    ));
    if (newExtra === kind) {
      rows.push(
        <NewExtra
          key="new"
          kind={kind}
          label={t(`panel.extra.${kind}_n`, { n: extras.length + 1 })}
          phoneCountry={phoneCountry}
          onDone={async (v) => {
            setNewExtra(null);
            if (!String(v || "").trim()) return { ok: true };
            return saveExtras(kind, [...extras, v]);
          }}
        />,
      );
    }
    return rows;
  };

  const phoneEditor = ({ value, onDraft, id }) => (
    <PhoneInput id={id} value={value || ""} defaultCountry={phoneCountry} onChange={(e) => onDraft(e?.target ? e.target.value : e)} />
  );

  /* ---------------------------------------------------------------------------------------- email and phone -- */
  const renderEmail = (label, value, force) => {
    const extras = extrasOf("email");
    if (!fieldVisible(label, "email", value || extras.length ? "x" : "", force)) return null;
    const verification = contact?.email_verification && String(contact.email_verification.email || "").toLowerCase() === String(value || "").trim().toLowerCase()
      ? contact.email_verification : null;
    const excluded = contact?.email_verification_excluded === true;
    const verify = async () => {
      setVerifying(true);
      try {
        const r = await pgVerifyContactEmail(accountId, contact.id);
        mergeLocal({ email_verification: r.verification });
        if (r.verification?.status === "valid") toast.success(t("panel.verification.verified"));
        else toast.warning(r.verification?.reason || t("panel.verification.may_fail"));
      } catch (err) {
        toast.error(err?.message || t("panel.verification.failed"));
      } finally {
        setVerifying(false);
      }
    };
    return (
      <div key="email" className="space-y-2">
        <InlineField
          testId="email"
          label={label}
          value={value}
          editor="email"
          autoComplete="email"
          validate={validator("email")}
          onSave={(v) => save(fieldPatch("email", v.trim()), { checkDuplicate: { email: v.trim() } })}
          action={
            <span className="flex items-center gap-1">
              {extras.length > 0 && <Star aria-label={t("panel.extra.default")} className="h-3 w-3 fill-amber-400 text-amber-400" />}
              {addButton("email", t("panel.extra.add_email"))}
            </span>
          }
          hint={
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[11.5px]" data-testid="email-verification">
              {verification ? (
                <span title={verification.reason || ""} className={cn("inline-flex items-center rounded px-1.5 py-0.5 font-medium",
                  verification.status === "valid" ? "bg-emerald-500/10 text-emerald-300" : verification.status === "invalid" ? "bg-red-500/10 text-red-300" : "bg-amber-500/10 text-amber-300")}
                >
                  {VERIFICATION.includes(verification.status) ? t(`panel.verification.${verification.status}`) : t("panel.verification.not_verified")}
                </span>
              ) : (
                <span className="text-ink-4">{excluded ? t("panel.verification.excluded") : t("panel.verification.not_verified")}</span>
              )}
              {!excluded && value && (
                <button type="button" onClick={verify} disabled={verifying} className="rounded px-1 font-medium text-blue-400 hover:text-blue-300 disabled:opacity-60">
                  {verifying ? t("panel.verification.verifying") : verification ? t("panel.verification.verify_again") : t("panel.verification.verify")}
                </button>
              )}
              <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-ink-3">
                <input type="checkbox" checked={excluded} onChange={(e) => save({ email_verification_excluded: e.target.checked })} className="h-3 w-3 accent-[#2563eb]" />
                {t("panel.verification.exclude")}
              </label>
            </div>
          }
        />
        {extraRows("email")}
      </div>
    );
  };

  const phoneTypeSelect = (number, label) => {
    const labels = contact?.phone_labels && typeof contact.phone_labels === "object" && !Array.isArray(contact.phone_labels) ? contact.phone_labels : {};
    if (!number) return null;
    return (
      <select
        aria-label={t("panel.phone_type_of", { label })}
        value={labels[number] || ""}
        onChange={(e) => save({ phone_labels: { ...labels, [number]: e.target.value } })}
        className="h-7 rounded-md border border-line-2 bg-surface-1 px-1.5 text-[12px] text-ink-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      >
        <option value="">{t("panel.phone_types.none")}</option>
        {PHONE_TYPES.map((p) => <option key={p} value={p}>{t(`panel.phone_types.${p}`)}</option>)}
      </select>
    );
  };

  const renderPhone = (label, value, force) => {
    const extras = extrasOf("phone");
    if (!fieldVisible(label, "phone", value || extras.length ? "x" : "", force)) return null;
    return (
      <div key="phone" className="space-y-2">
        <InlineField
          testId="phone"
          label={label}
          value={value}
          editor="custom"
          renderEditor={phoneEditor}
          validate={validator("phone")}
          onSave={(v) => save(fieldPatch("phone", String(v || "").trim()), { checkDuplicate: { phone: String(v || "").trim() } })}
          action={
            <span className="flex items-center gap-1">
              {phoneTypeSelect(value, label)}
              {extras.length > 0 && <Star aria-label={t("panel.extra.default")} className="h-3 w-3 fill-amber-400 text-amber-400" />}
              {addButton("phone", t("panel.extra.add_phone"))}
            </span>
          }
        />
        {extraRows("phone")}
      </div>
    );
  };

  /* ------------------------------------------------------------------------------------------- custom fields -- */
  const renderCustom = (cf) => {
    const label = cf.field_name || cf.name || cf.label || "";
    const value = customValueOf(contact, cf);
    return (
      <InlineField
        key={cf.id || label}
        testId={`cf-${cf.id || label}`}
        label={label}
        value={value}
        display={value === true ? t("panel.yes") : value === false ? t("panel.no") : customValueText(value)}
        editor="custom"
        renderEditor={({ id, value: v, onDraft, onCommit, inputClassName }) => (
          <CustomFieldControl cf={cf} id={id} value={v} members={members} onDraft={onDraft} onCommit={onCommit} inputClassName={inputClassName} />
        )}
        onSave={(v) => save(customFieldPatch(contact, cf, v))}
      />
    );
  };

  const toggle = (id) => setClosed((c) => ({ ...c, [id]: !c[id] }));
  const isOpen = (id) => searching || !closed[id];

  const builtIn = FIELD_SECTIONS.map((section) => {
    const title = t(`panel.sections.${section.id}`);
    const sectionHit = matchesSearch(query, title);
    const rendered = section.fields.map((f) => renderBuiltIn(f, searching && sectionHit)).filter(Boolean);
    if (searching && !rendered.length) return null;
    return { id: section.id, el: (
      <PanelSection key={section.id} id={section.id} title={title} open={isOpen(section.id)} onToggle={() => toggle(section.id)}>
        {rendered.length ? rendered : <p className="text-[12px] text-ink-4">{t("panel.no_filled")}</p>}
      </PanelSection>
    ) };
  });

  const custom = folders.map((folder) => {
    const title = folder.name || t("panel.sections.other");
    const folderHit = matchesSearch(query, title);
    const fields = folder.fields.filter((cf) => {
      const label = cf.field_name || cf.name || cf.label || "";
      return (folderHit || matchesSearch(query, label)) && (!onlyFilled || hasValue(customValueOf(contact, cf)));
    });
    if (searching && !folderHit && !fields.length) return null;
    const id = sectionIdOfFolder(folder);
    return { id, el: (
      <PanelSection key={id} id={id} title={title} count={folder.fields.length} open={isOpen(id)} onToggle={() => toggle(id)}>
        {fields.length ? fields.map(renderCustom) : (
          <p className="text-[12px] text-ink-4">{folder.fields.length ? t("panel.no_filled") : t("panel.empty_folder")}</p>
        )}
      </PanelSection>
    ) };
  });

  const shown = arrangeSections([...builtIn, ...custom].filter(Boolean), sections);
  const nothing = searching && !shown.length;

  return (
    <div className="space-y-3" data-testid="panel-all-fields">
      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t("panel.search_fields")}
            placeholder={t("panel.search_fields")}
            autoComplete="off"
            className="h-8 w-full rounded-lg border border-line-2 bg-surface-1 pl-8 pr-2.5 text-[13px] text-ink placeholder:text-ink-4 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
          />
        </div>
        <button
          type="button"
          aria-pressed={onlyFilled}
          onClick={() => setOnlyFilled((v) => !v)}
          aria-label={t("panel.only_filled")}
          title={t("panel.only_filled")}
          className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30",
            onlyFilled ? "border-primary/60 bg-primary/10 text-primary" : "border-line-2 text-ink-3 hover:bg-surface-3 hover:text-ink")}
        >
          <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>
      {schema.error && <p className="text-[12px] text-red-400" role="alert">{t("panel.fields_failed")}</p>}
      {shown.map((s) => s.el)}
      {schema.loading && <SkeletonForm fields={3} button={false} label={t("panel.loading_fields")} />}
      {nothing && <p className="py-4 text-center text-[12px] text-ink-4">{t("panel.no_match", { query: query.trim() })}</p>}
    </div>
  );
}

/** A new additional email / phone: open for typing at once; Enter or leaving saves, Esc or empty adds nothing. */
function NewExtra({ kind, label, phoneCountry, onDone }) {
  const { t } = useTranslation("conversations");
  const [value, setValue] = useState("");
  const done = () => onDone(value);
  const keys = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onDone(""); }
    if (e.key === "Enter") { e.preventDefault(); done(); }
  };
  return (
    <div className="space-y-1" data-testid={`new-${kind}`}>
      <span className="text-[12px] font-medium text-ink-3">{label}</span>
      {kind === "email" ? (
        <input autoFocus type="email" aria-label={label} placeholder={t("panel.extra.email_placeholder")} value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={keys} onBlur={done}
          className="h-8 w-full rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25" />
      ) : (
        <div onKeyDown={keys} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) done(); }}>
          <PhoneInput value={value} defaultCountry={phoneCountry} onChange={(e) => setValue(e?.target ? e.target.value : e)} />
        </div>
      )}
    </div>
  );
}
