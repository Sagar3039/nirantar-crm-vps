import { useState, useEffect } from "react";
import { X, ChevronDown, ChevronRight, Check, Tag, Plus, Trash2, Star } from "lucide-react";
import { validateContactForm, addTagsCaseInsensitive, withPendingTag } from "@/utils/validation";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { changeContactTags, updateContact } from "@/lib/contactsWrite";
import TagSuggestInput from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import { canonicalTagText } from "@/lib/tagNames";
import { phoneExampleE164 } from "@/lib/localeDefaults";
import { effectiveContactLocation, normalizeTimeZone } from "@/lib/contactLocation";
import { CONTACT_COUNTRY_OPTIONS, CONTACT_TIMEZONE_OPTIONS, withValue } from "@/lib/contactLocationOptions";
import { useTranslation } from "@/i18n/react";
import { useDialogKeys } from "@/hooks/useDialogKeys";


const TIMEZONES = CONTACT_TIMEZONE_OPTIONS;
const COUNTRIES = CONTACT_COUNTRY_OPTIONS;

const DEFAULT_DND = {
  all: false,
  email: false,
  sms: false,
  calls: false,
  inbound: false,
  whatsapp: false
};

function Section({ title, children, defaultOpen = true }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-t border-line">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between px-4 py-3 hover:bg-surface-2 transition-colors"
      >
        <span className="text-xs font-semibold text-ink-3 uppercase tracking-wide">{title}</span>
        {open ? <ChevronDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" /> : <ChevronRight aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />}
      </button>
      {open && <div className="px-4 pb-4 space-y-3">{children}</div>}
    </div>
  );
}

function Field({ label, required = false, error, children, action = null }) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label className="text-xs font-medium text-ink block">
          {label} {required && <span className="text-red-400" aria-hidden="true">*</span>}
        </label>
        {action}
      </div>
      {children}
      {error && <p className="text-[12px] text-red-400 mt-1">{error}</p>}
    </div>
  );
}

function TextInput({ value, onChange, placeholder, error, type = "text", name, autoComplete, spellCheck }) {
  return (
    <input
      type={type}
      name={name}
      autoComplete={autoComplete}
      spellCheck={spellCheck}
      value={value || ""}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder || ""}
      className={cn(
        "w-full border rounded px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1 transition-colors",
        error ? "border-red-400 focus:ring-red-400" : "border-line-2"
      )}
    />
  );
}

function SelectInput({ value, onChange, options, placeholder }) {
  const { t } = useTranslation("contacts");
  return (
    <select
      value={value || ""}
      onChange={e => onChange(e.target.value)}
      className="w-full border border-line-2 rounded px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
    >
      <option value="">{placeholder || t("detail.shared.select_option")}</option>
      {options.map(o => {
        const val = typeof o === "object" ? o.value : o;
        const lbl = typeof o === "object" ? o.label : o;
        return <option key={val} value={val}>{lbl}</option>;
      })}
    </select>
  );
}

export default function ContactDetailDrawer({ contact, onClose, onSave, accountId, customFields = [], subAccount = null }) {
  // A contact with no country / time zone shows its effective one (its state, else the sub-account's: never the
  // viewer's locale). Shown, not saved unless the person picks it (lib/contactLocation.js; imports and the backfill save it).
  const { t } = useTranslation("contacts");
  const dialogRef = useDialogKeys(onClose, { active: !!contact });
  const CONTACT_DEFAULTS = effectiveContactLocation(contact, subAccount);
  const [form, setForm] = useState({});
  const [customValues, setCustomValues] = useState({});
  const [dnd, setDnd] = useState(DEFAULT_DND);
  const [tags, setTags] = useState([]);
  const [tagInput, setTagInput] = useState("");
  const { tags: knownTags } = useAccountTags(accountId || contact?.sub_account_id);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [hideEmpty, setHideEmpty] = useState(false);
  const [activeTab, setActiveTab] = useState("Contact");

  useEffect(() => {
    if (contact) {
      setForm({
        first_name: contact.first_name || "",
        last_name: contact.last_name || "",
        email: contact.email || "",
        phone: contact.phone || "",
        additional_emails: Array.isArray(contact.additional_emails)
          ? contact.additional_emails
          : (contact.secondary_email ? [contact.secondary_email] : []),
        additional_phones: Array.isArray(contact.additional_phones)
          ? contact.additional_phones
          : (contact.secondary_phone ? [contact.secondary_phone] : []),
        date_of_birth: contact.date_of_birth || "",
        source: contact.source || "website",
        status: contact.status || "lead",
        company: contact.company || "",
        address: contact.address || "",
        city: contact.city || "",
        state: contact.state || "",
        postal_code: contact.postal_code || "",
        country: contact.country || CONTACT_DEFAULTS.country,
        website: contact.website || "",
        timezone: (contact.timezone && (normalizeTimeZone(contact.timezone) || contact.timezone)) || CONTACT_DEFAULTS.timezone,
        job_title: contact.job_title || "",
        linkedin: contact.linkedin || "",
        assigned_to: contact.assigned_to || ""
      });
      setCustomValues(contact.custom_fields || {});
      setTags(Array.isArray(contact.tags) ? contact.tags : []);
      setTagInput("");
      setDnd({
        ...DEFAULT_DND,
        ...(contact.dnd_settings || {})
      });
      setErrors({});
    }
  }, [contact]);

  const setField = (key, val) => {
    setForm(p => ({ ...p, [key]: val }));
    if (errors[key]) {
      setErrors(p => {
        const next = { ...p };
        delete next[key];
        return next;
      });
    }
  };

  const handleSetDefaultEmail = (index) => {
    const targetEmail = form.additional_emails?.[index];
    if (!targetEmail) return;
    const currentPrimary = form.email || "";
    const nextAdditionals = [...(form.additional_emails || [])];
    if (currentPrimary) {
      nextAdditionals[index] = currentPrimary;
    } else {
      nextAdditionals.splice(index, 1);
    }
    setForm(p => ({
      ...p,
      email: targetEmail,
      additional_emails: nextAdditionals
    }));
  };

  const handleSetDefaultPhone = (index) => {
    const targetPhone = form.additional_phones?.[index];
    if (!targetPhone) return;
    const currentPrimary = form.phone || "";
    const nextAdditionals = [...(form.additional_phones || [])];
    if (currentPrimary) {
      nextAdditionals[index] = currentPrimary;
    } else {
      nextAdditionals.splice(index, 1);
    }
    setForm(p => ({
      ...p,
      phone: targetPhone,
      additional_phones: nextAdditionals
    }));
  };

  // Enter / comma / picking a suggestion: TagSuggestInput hands over the tag(s) as the sub-account spells them.
  const commitTag = (text) => {
    setTags(prev => addTagsCaseInsensitive(text, prev));
    setTagInput("");
  };
  const handleAddTag = (e) => {
    if (e.key === "Backspace" && !tagInput && tags.length > 0) {
      setTags(prev => prev.slice(0, -1));
    }
  };

  const handlePasteTag = (e) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData("text");
    if (pasted) {
      const updated = addTagsCaseInsensitive(canonicalTagText(pasted, knownTags), tags);
      setTags(updated);
      setTagInput("");
    }
  };

  const removeTag = (tagToRemove) => {
    setTags(prev => prev.filter(t => t !== tagToRemove));
  };

  const toggleDndMaster = (checked) => {
    setDnd({
      all: checked,
      email: checked,
      sms: checked,
      calls: checked,
      inbound: checked,
      whatsapp: checked
    });
  };

  const toggleDndChannel = (channel, checked) => {
    setDnd(prev => {
      const next = { ...prev, [channel]: checked };
      if (!checked) {
        next.all = false;
      } else if (next.email && next.sms && next.calls && next.inbound && next.whatsapp) {
        next.all = true;
      }
      return next;
    });
  };

  const handleSave = async () => {
    const { isValid, errors: validationErrors } = validateContactForm(form);
    if (!isValid) {
      setErrors(validationErrors);
      toast.error(t("detail.drawer.fix_errors"));
      return;
    }

    setSaving(true);
    try {
      // Write only what was edited in this drawer (diff against the doc it was opened with), so
      // fields the backend changed meanwhile (DND opt-outs from a STOP reply, workflow tags,
      // owner changes) are not reverted by a stale copy.
      const same = (a, b) => JSON.stringify(a ?? "") === JSON.stringify(b ?? "");
      const initialDnd = { ...DEFAULT_DND, ...(contact.dnd_settings || {}) };
      const initialTags = Array.isArray(contact.tags) ? contact.tags : [];
      const initialCustom = contact.custom_fields || {};
      const payload = {};
      for (const [k, v] of Object.entries(form)) {
        if (!same(v, contact[k] ?? "")) payload[k] = v;
      }
      // Fields the form defaults when the doc lacks them are not "edits".
      for (const [k, def] of Object.entries({ source: "website", status: "lead", country: CONTACT_DEFAULTS.country, timezone: CONTACT_DEFAULTS.timezone })) {
        if (contact[k] == null && payload[k] === def) delete payload[k];
      }
      if (Array.isArray(form.additional_emails)) {
        payload.additional_emails = form.additional_emails.map(e => (typeof e === "string" ? e.trim() : "")).filter(Boolean);
        payload.secondary_email = payload.additional_emails[0] || "";
      }
      if (Array.isArray(form.additional_phones)) {
        payload.additional_phones = form.additional_phones.map(p => (typeof p === "string" ? p.trim() : "")).filter(Boolean);
        payload.secondary_phone = payload.additional_phones[0] || "";
      }
      for (const [ch, val] of Object.entries(dnd)) {
        if (Boolean(initialDnd[ch]) !== Boolean(val)) payload[`dnd_settings.${ch}`] = Boolean(val);
      }
      // A tag still typed in the tag box (not confirmed with Enter) is saved too.
      const finalTags = withPendingTag(tags, tagInput, knownTags);
      const added = finalTags.filter(t => !initialTags.includes(t));
      const removed = initialTags.filter(t => !finalTags.includes(t));
      for (const k of Object.keys({ ...initialCustom, ...customValues })) {
        if (!same(customValues[k], initialCustom[k])) {
          if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) payload[`custom_fields.${k}`] = customValues[k] ?? "";
          else payload.custom_fields = { ...(payload.custom_fields || initialCustom), [k]: customValues[k] ?? "" };
        }
      }

      const account = accountId || contact.sub_account_id;
      if (Object.keys(payload).length > 0) await updateContact(account, contact.id, payload);
      if (removed.length || added.length) await changeContactTags(account, contact.id, { add: added, remove: removed });
      setTags(finalTags);
      setTagInput("");
      const updated = { ...contact, ...form, custom_fields: { ...initialCustom, ...customValues }, tags: finalTags, dnd_settings: { ...initialDnd, ...dnd } };
      toast.success(t("detail.drawer.updated"));
      if (onSave) onSave(updated);
      if (onClose) onClose();
    } catch (err) {
      console.error("Save contact error:", err);
      toast.error(t("detail.drawer.update_failed"));
    } finally {
      setSaving(false);
    }
  };

  if (!contact) return null;

  // Filter custom fields to exclude standard ones
  const standardFieldKeys = [
    "first_name", "last_name", "email", "phone", "date_of_birth",
    "contact_source", "contact_type", "business_name", "street_address",
    "city", "country", "state", "postal_code", "website", "time_zone",
    "designation", "linkedin_url"
  ];
  const dynamicCustomFields = customFields.filter(cf => {
    if (cf.object_type && cf.object_type !== "Contact") return false;
    const key = (cf.field_name || cf.name || "").toLowerCase().replace(/\s+/g, "_");
    return !standardFieldKeys.includes(key);
  });

  return (
    <div className="fixed inset-0 z-50 flex animate-in fade-in duration-200">
      {/* Backdrop */}
      <div aria-hidden="true" onClick={onClose} className="flex-1 bg-black/60" />

      {/* Slide-over Drawer Panel */}
      <div role="dialog" ref={dialogRef} aria-modal="true" aria-label={t("detail.drawer.dialog_label")} className="w-full max-w-[440px] bg-surface-1 h-full flex flex-col overflow-hidden border-l border-line-2 animate-in slide-in-from-right duration-200">

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-line bg-surface-1 flex-shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-primary/10 text-primary font-semibold flex items-center justify-center text-xs">
              {(form.first_name?.[0] || "") + (form.last_name?.[0] || "")}
            </div>
            <div>
              <h2 className="text-sm font-semibold text-ink">
                {form.first_name || form.last_name ? `${form.first_name} ${form.last_name}` : t("detail.drawer.title_fallback")}
              </h2>
              <p className="text-xs text-ink-3">{form.company || form.email || t("detail.drawer.subtitle_fallback")}</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-ink-3 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={hideEmpty}
                onChange={e => setHideEmpty(e.target.checked)}
                className="rounded text-primary focus:ring-primary h-3.5 w-3.5"
              />
              {t("detail.drawer.hide_empty")}
            </label>
            <button aria-label={t("common:actions.close")} onClick={onClose} className="p-1 rounded-md text-ink-3 hover:text-ink hover:bg-surface-3">
              <X aria-hidden="true" className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-line bg-surface-1 px-5 flex-shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab("Contact")}
            className={cn(
              "px-3 py-2.5 text-xs font-semibold border-b-2 transition-colors",
              activeTab === "Contact" ? "border-primary text-primary" : "border-transparent text-ink-3 hover:text-ink"
            )}
          >
            {t("detail.drawer.tabs.contact")}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("Company")}
            className={cn(
              "px-3 py-2.5 text-xs font-semibold border-b-2 transition-colors",
              activeTab === "Company" ? "border-primary text-primary" : "border-transparent text-ink-3 hover:text-ink"
            )}
          >
            {t("detail.drawer.tabs.company")}
          </button>
        </div>

        {/* Scrollable Form Body */}
        <div className="flex-1 overflow-y-auto">

          {/* Contact Details Section */}
          <Section title={t("detail.drawer.sections.contact_info")} defaultOpen={true}>
            {(!hideEmpty || form.first_name) && (
              <Field label={t("detail.drawer.fields.first_name")} required error={errors.first_name}>
                <TextInput
                  value={form.first_name}
                  onChange={v => setField("first_name", v)}
                  placeholder={t("detail.drawer.fields.first_name")}
                  error={errors.first_name}
                />
              </Field>
            )}

            {(!hideEmpty || form.last_name) && (
              <Field label={t("detail.drawer.fields.last_name")}>
                <TextInput
                  value={form.last_name}
                  onChange={v => setField("last_name", v)}
                  placeholder={t("detail.drawer.fields.last_name")}
                />
              </Field>
            )}

            {(!hideEmpty || form.email) && (
              <Field
                label={t("detail.drawer.fields.email")}
                error={errors.email}
                action={
                  <div className="flex items-center gap-1.5">
                    {(form.additional_emails || []).length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                        <Star aria-hidden="true" className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> {t("detail.shared.default")}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setField("additional_emails", [...(form.additional_emails || []), ""])}
                      title={t("detail.shared.add_additional_email")}
                      aria-label={t("detail.shared.add_additional_email")}
                      className="grid h-5 w-5 place-items-center rounded text-ink-3 hover:bg-surface-3 hover:text-ink transition-colors"
                    >
                      <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                }
              >
                <TextInput
                  type="email"
                  name="email"
                  autoComplete="off"
                  spellCheck={false}
                  value={form.email}
                  onChange={v => setField("email", v)}
                  placeholder="name@example.com"
                  error={errors.email}
                />
                {(form.additional_emails || []).map((item, idx) => (
                  <div key={idx} className="mt-2 flex items-center gap-1.5">
                    <TextInput
                      type="email"
                      name={`additional_email_${idx}`}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={t("detail.shared.additional_email")}
                      value={item || ""}
                      onChange={v => {
                        const next = [...(form.additional_emails || [])];
                        next[idx] = v;
                        setField("additional_emails", next);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => handleSetDefaultEmail(idx)}
                      title={t("detail.shared.make_default_email")}
                      aria-label={t("detail.shared.make_default_email")}
                      className="inline-flex items-center gap-1 rounded-lg border border-line-2 bg-surface-2 px-2 py-1.5 text-[11px] font-medium text-ink-3 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300 shrink-0"
                    >
                      <Star aria-hidden="true" className="h-3 w-3" />
                      <span>{t("detail.shared.default")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = (form.additional_emails || []).filter((_, i) => i !== idx);
                        setField("additional_emails", next);
                      }}
                      title={t("detail.shared.remove_additional_email")}
                      aria-label={t("detail.shared.remove_additional_email")}
                      className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-4 hover:bg-surface-3 hover:text-red-400 transition-colors"
                    >
                      <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </Field>
            )}

            {(!hideEmpty || form.phone) && (
              <Field
                label={t("detail.drawer.fields.phone")}
                error={errors.phone}
                action={
                  <div className="flex items-center gap-1.5">
                    {(form.additional_phones || []).length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                        <Star aria-hidden="true" className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> {t("detail.shared.default")}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setField("additional_phones", [...(form.additional_phones || []), ""])}
                      title={t("detail.shared.add_additional_phone")}
                      aria-label={t("detail.shared.add_additional_phone")}
                      className="grid h-5 w-5 place-items-center rounded text-ink-3 hover:bg-surface-3 hover:text-ink transition-colors"
                    >
                      <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                }
              >
                <TextInput
                  type="tel"
                  name="phone"
                  autoComplete="off"
                  value={form.phone}
                  onChange={v => setField("phone", v)}
                  placeholder={phoneExampleE164()}
                  error={errors.phone}
                />
                {(form.additional_phones || []).map((item, idx) => (
                  <div key={idx} className="mt-2 flex items-center gap-1.5">
                    <TextInput
                      type="tel"
                      name={`additional_phone_${idx}`}
                      autoComplete="off"
                      placeholder={phoneExampleE164()}
                      value={item || ""}
                      onChange={v => {
                        const next = [...(form.additional_phones || [])];
                        next[idx] = v;
                        setField("additional_phones", next);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => handleSetDefaultPhone(idx)}
                      title={t("detail.shared.make_default_phone")}
                      aria-label={t("detail.shared.make_default_phone")}
                      className="inline-flex items-center gap-1 rounded-lg border border-line-2 bg-surface-2 px-2 py-1.5 text-[11px] font-medium text-ink-3 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300 shrink-0"
                    >
                      <Star aria-hidden="true" className="h-3 w-3" />
                      <span>{t("detail.shared.default")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = (form.additional_phones || []).filter((_, i) => i !== idx);
                        setField("additional_phones", next);
                      }}
                      title={t("detail.shared.remove_additional_phone")}
                      aria-label={t("detail.shared.remove_additional_phone")}
                      className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-4 hover:bg-surface-3 hover:text-red-400 transition-colors"
                    >
                      <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </Field>
            )}

            {(!hideEmpty || form.date_of_birth) && (
              <Field label={t("detail.drawer.fields.date_of_birth")}>
                <input
                  type="date"
                  value={form.date_of_birth || ""}
                  onChange={e => setField("date_of_birth", e.target.value)}
                  className="w-full border border-line-2 rounded px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
                />
              </Field>
            )}

            {(!hideEmpty || form.source) && (
              <Field label={t("detail.drawer.fields.source")}>
                <SelectInput
                  value={form.source}
                  onChange={v => setField("source", v)}
                  placeholder={t("detail.drawer.fields.source_placeholder")}
                  options={[
                    { value: "website", label: t("detail.drawer.sources.website") },
                    { value: "referral", label: t("detail.drawer.sources.referral") },
                    { value: "social_media", label: t("detail.drawer.sources.social_media") },
                    { value: "cold_outreach", label: t("detail.drawer.sources.cold_outreach") },
                    { value: "paid_ads", label: t("detail.drawer.sources.paid_ads") },
                    { value: "event", label: t("detail.drawer.sources.event") },
                    { value: "other", label: t("detail.drawer.sources.other") }
                  ]}
                />
              </Field>
            )}

            {(!hideEmpty || form.status) && (
              <Field label={t("detail.drawer.fields.status")}>
                <SelectInput
                  value={form.status}
                  onChange={v => setField("status", v)}
                  placeholder={t("detail.drawer.fields.status_placeholder")}
                  options={[
                    { value: "lead", label: t("detail.drawer.statuses.lead") },
                    { value: "prospect", label: t("detail.drawer.statuses.prospect") },
                    { value: "customer", label: t("detail.drawer.statuses.customer") },
                    { value: "churned", label: t("detail.drawer.statuses.churned") },
                    { value: "unqualified", label: t("detail.drawer.statuses.unqualified") }
                  ]}
                />
              </Field>
            )}
          </Section>

          {/* General & Business Info Section */}
          <Section title={t("detail.drawer.sections.general")} defaultOpen={true}>
            {(!hideEmpty || form.company) && (
              <Field label={t("detail.drawer.fields.company")}>
                <TextInput
                  value={form.company}
                  onChange={v => setField("company", v)}
                  placeholder={t("detail.drawer.fields.company_placeholder")}
                />
              </Field>
            )}

            {(!hideEmpty || form.job_title) && (
              <Field label={t("detail.drawer.fields.job_title")}>
                <TextInput
                  value={form.job_title}
                  onChange={v => setField("job_title", v)}
                  placeholder={t("detail.drawer.fields.job_title_placeholder")}
                />
              </Field>
            )}

            {(!hideEmpty || form.address) && (
              <Field label={t("detail.drawer.fields.address")}>
                <TextInput
                  value={form.address}
                  onChange={v => setField("address", v)}
                  placeholder={t("detail.drawer.fields.address_placeholder")}
                />
              </Field>
            )}

            <div className="grid grid-cols-2 gap-2">
              {(!hideEmpty || form.city) && (
                <Field label={t("detail.drawer.fields.city")}>
                  <TextInput
                    value={form.city}
                    onChange={v => setField("city", v)}
                    placeholder={t("detail.drawer.fields.city")}
                  />
                </Field>
              )}
              {(!hideEmpty || form.state) && (
                <Field label={t("detail.drawer.fields.state")}>
                  <TextInput
                    value={form.state}
                    onChange={v => setField("state", v)}
                    placeholder={t("detail.drawer.fields.state_placeholder")}
                  />
                </Field>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(!hideEmpty || form.postal_code) && (
                <Field label={t("detail.drawer.fields.postal_code")}>
                  <TextInput
                    value={form.postal_code}
                    onChange={v => setField("postal_code", v)}
                    placeholder="12345"
                  />
                </Field>
              )}
              {(!hideEmpty || form.country) && (
                <Field label={t("detail.drawer.fields.country")}>
                  <SelectInput
                    value={form.country}
                    onChange={v => setField("country", v)}
                    placeholder={t("detail.drawer.fields.country_placeholder")}
                    options={withValue(COUNTRIES, form.country)}
                  />
                </Field>
              )}
            </div>

            {(!hideEmpty || form.website) && (
              <Field label={t("detail.drawer.fields.website")}>
                <TextInput
                  value={form.website}
                  onChange={v => setField("website", v)}
                  placeholder="https://example.com"
                />
              </Field>
            )}

            {(!hideEmpty || form.timezone) && (
              <Field label={t("detail.drawer.fields.timezone")}>
                <SelectInput
                  value={form.timezone}
                  onChange={v => setField("timezone", v)}
                  placeholder={t("detail.drawer.fields.timezone_placeholder")}
                  options={withValue(TIMEZONES, form.timezone)}
                />
              </Field>
            )}

            {(!hideEmpty || form.linkedin) && (
              <Field label={t("detail.drawer.fields.linkedin")}>
                <TextInput
                  value={form.linkedin}
                  onChange={v => setField("linkedin", v)}
                  placeholder="https://linkedin.com/in/…"
                />
              </Field>
            )}
          </Section>

          {/* Dynamic Custom Fields (All 6 Types Supported) */}
          {dynamicCustomFields.length > 0 && (
            <Section title={t("detail.drawer.sections.custom")} defaultOpen={true}>
              {dynamicCustomFields.map(cf => {
                const val = customValues[cf.id] ?? customValues[cf.field_name] ?? "";
                if (hideEmpty && !val && val !== false && val !== 0) return null;

                return (
                  <Field key={cf.id} label={cf.field_name}>
                    {cf.field_type === "textarea" ? (
                      <textarea
                        value={val}
                        onChange={e => setCustomValues(p => ({ ...p, [cf.id]: e.target.value }))}
                        className="w-full border border-line-2 rounded px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 resize-none bg-surface-1"
                        rows={3}
                        placeholder={t("detail.shared.enter_field_ellipsis", { field: cf.field_name })}
                      />
                    ) : cf.field_type === "checkbox" ? (
                      <label className="flex items-center gap-2 cursor-pointer py-1">
                        <input
                          type="checkbox"
                          checked={Boolean(val)}
                          onChange={e => setCustomValues(p => ({ ...p, [cf.id]: e.target.checked }))}
                          className="rounded text-primary focus:ring-primary h-4 w-4"
                        />
                        <span className="text-sm font-medium text-ink">{cf.field_name}</span>
                      </label>
                    ) : cf.field_type === "dropdown" ? (
                      <select
                        value={val}
                        onChange={e => setCustomValues(p => ({ ...p, [cf.id]: e.target.value }))}
                        className="w-full border border-line-2 rounded px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
                      >
                        <option value="">{t("detail.shared.select_option")}</option>
                        {(cf.options || []).map(opt => (
                          <option key={opt} value={opt}>{opt}</option>
                        ))}
                      </select>
                    ) : cf.field_type === "number" ? (
                      <input
                        type="number"
                        value={val}
                        onChange={e => setCustomValues(p => ({ ...p, [cf.id]: e.target.value }))}
                        className="w-full border border-line-2 rounded px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
                        placeholder="0"
                      />
                    ) : cf.field_type === "date" ? (
                      <input
                        type="date"
                        value={val}
                        onChange={e => setCustomValues(p => ({ ...p, [cf.id]: e.target.value }))}
                        className="w-full border border-line-2 rounded px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
                      />
                    ) : (
                      <input
                        type="text"
                        value={val}
                        onChange={e => setCustomValues(p => ({ ...p, [cf.id]: e.target.value }))}
                        className="w-full border border-line-2 rounded px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
                        placeholder={t("detail.shared.enter_field", { field: cf.field_name })}
                      />
                    )}
                  </Field>
                );
              })}
            </Section>
          )}

          {/* Tags Section */}
          <Section title={t("detail.drawer.sections.tags")} defaultOpen={true}>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {tags.map(tag => (
                <span
                  key={tag}
                  className="flex items-center gap-1 text-xs bg-primary/10 text-primary font-medium px-2.5 py-1 rounded-full border border-primary/20"
                >
                  <Tag aria-hidden="true" className="w-2.5 h-2.5" />
                  {tag}
                  <button aria-label={t("detail.shared.remove_tag", { tag })}
                    type="button"
                    onClick={() => removeTag(tag)}
                    className="ml-0.5 text-primary/70 hover:text-primary rounded-full hover:bg-primary/20 p-0.5 transition-colors"
                  >
                    <X aria-hidden="true" className="w-3 h-3" />
                  </button>
                </span>
              ))}
              {tags.length === 0 && (
                <p className="text-xs text-ink-3 italic">{t("detail.drawer.no_tags")}</p>
              )}
            </div>
            <TagSuggestInput
              aria-label={t("detail.shared.add_tag")}
              value={tagInput}
              onChange={setTagInput}
              onCommit={commitTag}
              suggestions={knownTags}
              exclude={tags}
              onKeyDown={handleAddTag}
              onPaste={handlePasteTag}
              placeholder={t("detail.drawer.tag_placeholder")}
              inputClassName="w-full border border-line-2 rounded px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 bg-surface-1"
            />
          </Section>

          {/* DND (Do Not Disturb) Section */}
          <Section title={t("detail.drawer.sections.dnd")} defaultOpen={false}>
            <div className="bg-amber-500/5 border border-amber-500/30 rounded-lg p-3 space-y-2.5">
              <label className="flex items-center gap-2.5 cursor-pointer font-semibold text-xs text-amber-300 select-none">
                <input
                  type="checkbox"
                  checked={dnd.all}
                  onChange={e => toggleDndMaster(e.target.checked)}
                  className="rounded text-amber-400 focus:ring-amber-500 h-4 w-4"
                />
                {t("detail.drawer.dnd_all")}
              </label>

              <div className="pl-6 space-y-2 pt-1 border-t border-amber-500/30">
                {[
                  { key: "email", label: t("detail.drawer.dnd.email") },
                  { key: "sms", label: t("detail.drawer.dnd.sms") },
                  { key: "calls", label: t("detail.drawer.dnd.calls") },
                  { key: "inbound", label: t("detail.drawer.dnd.inbound") },
                  { key: "whatsapp", label: "WhatsApp" }
                ].map(({ key, label }) => (
                  <label key={key} className="flex items-center gap-2 cursor-pointer text-xs text-ink select-none">
                    <input
                      type="checkbox"
                      checked={dnd[key] || dnd.all}
                      onChange={e => toggleDndChannel(key, e.target.checked)}
                      className="rounded text-primary focus:ring-primary h-3.5 w-3.5"
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          </Section>

        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-line bg-surface-1 flex items-center justify-between flex-shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-ink-3 hover:text-ink hover:bg-surface-3 rounded-lg transition-colors"
          >
            {t("common:actions.cancel")}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-5 py-2 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-[#3b76f6] disabled:opacity-60 transition-colors flex items-center gap-1.5 shadow-sm"
          >
            {saving ? (
              <>
                <div className="w-3.5 h-3.5 border-2 border-line/30 border-t-line rounded-full animate-spin" />
                {t("common:status.saving")}
              </>
            ) : (
              <>
                <Check aria-hidden="true" className="w-3.5 h-3.5" /> {t("common:actions.save_changes")}
              </>
            )}
          </button>
        </div>

      </div>
    </div>
  );
}