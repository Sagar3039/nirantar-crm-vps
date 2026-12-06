import { useMemo, useState } from "react";
import { ChevronDown, Plus, Search, User, Check, ExternalLink, Building2, History, Trash2, Star } from "lucide-react";
import { cn } from "@/lib/utils";
import CustomFieldControl from "@/components/customFields/CustomFieldControl";
import PhoneInput from "@/components/ui/phone-input";
import TagBadge from "@/components/common/TagBadge";
import TagSuggestInput from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import { Button } from "@/components/ui/button";
import { assigneeUid, resolveAssignee } from "@/lib/assignees";
import { CHAT_DND_TOGGLES } from "@/lib/conversationChannels";
import { normalizeTimeZone } from "@/lib/contactLocation";
import { withValue } from "@/lib/contactLocationOptions";
import { ADDITIONAL_IMPORT_LIMIT } from "@/lib/contactAdditional";
import ContactConsentHistory from "@/components/contacts/ContactConsentHistory";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";

/** Where a shown country / time zone comes from when the contact has none saved (lib/contactLocation.js). */
/** Keys under detail.panel.location_hint (contacts namespace). */
const LOCATION_HINT = ["state", "country", "phone", "sub_account"];

/** Collapsible properties group: a kit-style panel whose header toggles the body. */
function CardSection({ title, children, defaultOpen = true, count }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="panel overflow-hidden">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left transition-colors hover:bg-surface-2"
      >
        <span className="flex items-center gap-2 text-[13px] font-semibold text-ink">
          {title}
          {count != null && <span className="text-[12px] font-normal tabular-nums text-ink-3">{count}</span>}
        </span>
        <ChevronDown aria-hidden="true" className={cn("h-3.5 w-3.5 text-ink-3 transition-transform", !open && "-rotate-90")} />
      </button>
      {open && <div className="space-y-3 border-t border-line px-4 pb-4 pt-3">{children}</div>}
    </section>
  );
}

/** Label wraps the control so the two are always associated. Use asDiv for composite controls or when action button present. */
function LabeledField({ label, children, required, error, asDiv = false, action = null }) {
  const Tag = asDiv || action ? "div" : "label";
  return (
    <Tag className="block">
      <div className="mb-1 flex items-center justify-between">
        <span className="block text-[12px] font-medium text-ink-3">
          {label} {required && <span aria-hidden="true" className="text-red-400">*</span>}
        </span>
        {action}
      </div>
      {children}
      {error && <span className="mt-1 block text-[12px] text-red-400">{error}</span>}
    </Tag>
  );
}

const lineInput =
  "h-8 w-full rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] hover:border-line-3 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";

const PHONE_TYPES = ["mobile", "home", "work", "other"];
/** Keys under detail.panel.verification (contacts namespace). */
const VERIFICATION_LABEL = ["valid", "invalid", "risky", "unknown"];

export default function ContactDetailsPanel({
  contact, form, formErrors, onFieldChange, onFieldCommit, onCustomValuesCommit,
  tags, tagInput, setTagInput, onAddTag, onRemoveTag,
  tagsMeta = [],
  dnd, onToggleDndMaster, onToggleDndChannel,
  customFields, customValues, setCustomValues,
  countries, timezones, location = null,
  phoneCountry = null,
  teamMembers = [], onAuditLogs,
  onSave, saving,
  onVerifyEmail = null, verifyingEmail = false,
}) {
  const { t } = useTranslation("contacts");
  const [search, setSearch] = useState("");
  const [showTagInput, setShowTagInput] = useState(false);
  // Suggestions: the sub-account's tags (tags_meta first, with colours and parents), never read from its contacts.
  const { tags: savedTags } = useAccountTags(contact?.sub_account_id);
  const knownTags = useMemo(() => [...tagsMeta, ...savedTags], [tagsMeta, savedTags]);
  const [showFollowersMenu, setShowFollowersMenu] = useState(false);

  const text = (key, extra = "") => ({
    value: form[key] || "",
    onChange: e => onFieldChange(key, e.target.value),
    onBlur: e => onFieldCommit(key, e.target.value),
    className: cn(lineInput, extra),
  });
  const picker = (key) => ({
    value: form[key] || "",
    onChange: e => { onFieldChange(key, e.target.value); onFieldCommit(key, e.target.value); },
    className: lineInput,
  });
  const setCustom = (id, value) => {
    setCustomValues(p => {
      const next = { ...p, [id]: value };
      onCustomValuesCommit(next);
      return next;
    });
  };

  const additionalEmails = Array.isArray(form.additional_emails)
    ? form.additional_emails
    : (Array.isArray(contact?.additional_emails) ? contact.additional_emails : []);

  const additionalPhones = Array.isArray(form.additional_phones)
    ? form.additional_phones
    : (Array.isArray(contact?.additional_phones) ? contact.additional_phones : []);

  const handleAddAdditionalEmail = () => {
    const next = [...additionalEmails, ""];
    onFieldChange("additional_emails", next);
  };

  const handleUpdateAdditionalEmail = (index, value) => {
    const next = [...additionalEmails];
    next[index] = value;
    onFieldChange("additional_emails", next);
  };

  const handleCommitAdditionalEmail = (index, value) => {
    const next = [...additionalEmails];
    next[index] = value;
    onFieldCommit("additional_emails", next);
  };

  const handleRemoveAdditionalEmail = (index) => {
    const next = additionalEmails.filter((_, i) => i !== index);
    onFieldChange("additional_emails", next);
    onFieldCommit("additional_emails", next);
  };

  const handleSetDefaultEmail = (index) => {
    const targetEmail = additionalEmails[index];
    if (!targetEmail) return;
    const currentPrimary = form.email || "";
    const nextAdditionals = [...additionalEmails];
    if (currentPrimary) {
      nextAdditionals[index] = currentPrimary;
    } else {
      nextAdditionals.splice(index, 1);
    }
    onFieldChange("email", targetEmail);
    onFieldCommit("email", targetEmail);
    onFieldChange("additional_emails", nextAdditionals);
    onFieldCommit("additional_emails", nextAdditionals);
  };

  const handleAddAdditionalPhone = () => {
    const next = [...additionalPhones, ""];
    onFieldChange("additional_phones", next);
  };

  const handleUpdateAdditionalPhone = (index, value) => {
    const next = [...additionalPhones];
    next[index] = value;
    onFieldChange("additional_phones", next);
    onFieldCommit("additional_phones", next);
  };

  const handleRemoveAdditionalPhone = (index) => {
    const next = additionalPhones.filter((_, i) => i !== index);
    onFieldChange("additional_phones", next);
    onFieldCommit("additional_phones", next);
  };

  const handleSetDefaultPhone = (index) => {
    const targetPhone = additionalPhones[index];
    if (!targetPhone) return;
    const currentPrimary = form.phone || "";
    const nextAdditionals = [...additionalPhones];
    if (currentPrimary) {
      nextAdditionals[index] = currentPrimary;
    } else {
      nextAdditionals.splice(index, 1);
    }
    onFieldChange("phone", targetPhone);
    onFieldCommit("phone", targetPhone);
    onFieldChange("additional_phones", nextAdditionals);
    onFieldCommit("additional_phones", nextAdditionals);
  };

  const phoneLabels = contact?.phone_labels && typeof contact.phone_labels === "object" && !Array.isArray(contact.phone_labels) ? contact.phone_labels : {};
  const setPhoneLabel = (number, label) => {
    if (!number) return;
    onFieldCommit("phone_labels", { ...phoneLabels, [number]: label });
  };
  const phoneTypeSelect = (number, label) => (
    <select
      aria-label={t("detail.panel.phone_type_label", { label })}
      value={phoneLabels[number] || "mobile"}
      disabled={!number}
      onChange={e => setPhoneLabel(number, e.target.value)}
      className={cn(lineInput, "w-[92px] shrink-0 cursor-pointer px-1.5")}
    >
      {PHONE_TYPES.map(type => <option key={type} value={type}>{t(`detail.panel.phone_types.${type}`)}</option>)}
    </select>
  );

  // Email verification (HighLevel "Verify email"): the last check of this address, if it was this address.
  const verification = contact?.email_verification && String(contact.email_verification.email || "").toLowerCase() === String(form.email || contact?.email || "").trim().toLowerCase()
    ? contact.email_verification : null;
  const verificationExcluded = contact?.email_verification_excluded === true;

  // Country / time zone: the contact's own value, else its effective one (its state, else the sub-account's - never
  // the viewer's locale), marked as such. Picking one saves it.
  const countryShown = form.country || location?.country || "";
  const timezoneShown = (form.timezone && (normalizeTimeZone(form.timezone) || form.timezone)) || location?.timezone || "";
  const hintFor = (source) => (LOCATION_HINT.includes(source) ? t(`detail.panel.location_hint.${source}`) : "");
  const countryHint = !form.country && countryShown ? hintFor(location?.countrySource) : "";
  const timezoneHint = !form.timezone && timezoneShown ? hintFor(location?.timezoneSource) : "";

  const q = search.trim().toLowerCase();
  const show = (label) => !q || label.toLowerCase().includes(q);

  const createdBy = (() => {
    const isExplicitManual = contact.created_source === "manual";
    const isImported = !isExplicitManual && (
      contact.created_source === "import" ||
      contact.created_by_name === "CSV import" ||
      Boolean(contact.import_file) ||
      contact.source === "import" ||
      Boolean(contact.import_session_id || contact.batch_import_id) ||
      (Array.isArray(contact.tags) &&
        contact.tags.some(
          (t) =>
            typeof t === "string" &&
            (t.toLowerCase().startsWith("import_") ||
             t.toLowerCase() === "csv import" ||
             t.toLowerCase() === "imported")
        )) ||
      (!contact.created_by_id && !contact.created_by_name && !contact.created_by_email)
    );
    if (isImported) {
      return contact.import_file ? t("detail.panel.created_by_import_file", { file: contact.import_file }) : t("detail.panel.created_by_import");
    }
    return contact.created_by_name || contact.created_by_email || t("detail.panel.created_by_ui");
  })();

  const createdOn = (() => {
    const d = new Date(contact?.created_date || contact?.created_at || "");
    return Number.isNaN(d.getTime()) ? "" : formatDate(d, { year: "numeric", month: "short", day: "numeric" });
  })();

  return (
    <aside aria-label={t("detail.panel.aria_label")} className="flex h-full w-full flex-col overflow-hidden border-l border-line bg-canvas">
      <div className="flex-1 space-y-3 overflow-y-auto p-4">

        {/* Ownership and tags */}
        <section className="panel space-y-4 p-4">
          <div className="grid grid-cols-2 gap-3">
            <LabeledField label={t("detail.panel.owner")}>
              <span className="relative block">
                <User aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
                {/* Owner is stored as the member's uid; legacy email / name values resolve to the member. */}
                <select
                  value={assigneeUid(form.assigned_to, teamMembers)}
                  onChange={e => { onFieldChange("assigned_to", e.target.value); onFieldCommit("assigned_to", e.target.value); }}
                  className={cn(lineInput, "cursor-pointer pl-8")}
                >
                  <option value="">{t("detail.panel.unassigned")}</option>
                  {teamMembers.map(u => {
                    const label = u.full_name || u.name || u.email;
                    const val = u.id || u.uid || u.email;
                    return (
                      <option key={val} value={val}>
                        {label}
                      </option>
                    );
                  })}
                  {form.assigned_to && !resolveAssignee(form.assigned_to, teamMembers) && (
                    <option value={form.assigned_to}>{form.assigned_to}</option>
                  )}
                </select>
              </span>
            </LabeledField>
            <div className="relative">
              <span className="mb-1 block text-[12px] font-medium text-ink-3" id="followers-label">
                {t("detail.panel.followers")} <span className="tabular-nums">({form.followers?.length || 0})</span>
              </span>
              <button
                type="button"
                aria-labelledby="followers-label"
                aria-haspopup="true"
                aria-expanded={showFollowersMenu}
                onClick={() => setShowFollowersMenu(o => !o)}
                className={cn(lineInput, "flex items-center justify-between gap-1 text-left")}
              >
                <span className="truncate">{form.followers?.length ? t("detail.panel.following_count", { count: form.followers.length }) : t("detail.panel.no_followers")}</span>
                <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
              </button>
              {showFollowersMenu && (
                <>
                  <div aria-hidden="true" className="fixed inset-0 z-40" onClick={() => setShowFollowersMenu(false)} />
                  <div className="absolute right-0 top-full z-50 mt-1 max-h-56 w-56 overflow-y-auto rounded-xl border border-line-2 bg-surface-2 p-1 shadow-[0_12px_32px_var(--shade-45)]">
                    <p className="eyebrow px-2.5 pb-1 pt-1.5">{t("detail.panel.followers")}</p>
                    {teamMembers.length === 0 ? (
                      <p className="px-2.5 py-2 text-[12.5px] text-ink-3">{t("detail.panel.no_team_members")}</p>
                    ) : (
                      teamMembers.map(u => {
                        const uId = u.id || u.email;
                        const uName = u.full_name || u.email;
                        const isFollower = (form.followers || []).includes(uId);
                        return (
                          <label key={uId} className="flex h-8 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-[13px] text-ink-2 hover:bg-surface-4 hover:text-ink">
                            <input
                              type="checkbox"
                              checked={isFollower}
                              onChange={e => {
                                const next = e.target.checked
                                  ? [...(form.followers || []), uId]
                                  : (form.followers || []).filter(x => x !== uId);
                                onFieldChange("followers", next);
                                onFieldCommit("followers", next);
                              }}
                              className="h-3.5 w-3.5 accent-[#2563eb]"
                            />
                            <span className="truncate">{uName}</span>
                          </label>
                        );
                      })
                    )}
                  </div>
                </>
              )}
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-[12px] font-medium text-ink-3">{t("detail.panel.tags")} <span className="tabular-nums">({tags.length})</span></p>
              <button
                aria-label={t("detail.shared.add_tag")}
                aria-expanded={showTagInput}
                type="button"
                onClick={() => setShowTagInput(s => !s)}
                className="grid h-6 w-6 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
              >
                <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {tags.map(tag => (
                <TagBadge
                  key={tag}
                  tag={tag}
                  tagsMeta={tagsMeta}
                  showParent={true}
                  size="sm"
                  onRemove={onRemoveTag}
                />
              ))}
              {tags.length === 0 && !showTagInput && (
                <button type="button" onClick={() => setShowTagInput(true)} className="text-[12.5px] text-ink-4 hover:text-ink-2">{t("detail.panel.no_tags_add")}</button>
              )}
            </div>
            {showTagInput && (
              <TagSuggestInput
                className="mt-2"
                autoFocus
                aria-label={t("detail.panel.new_tag")}
                value={tagInput}
                onChange={setTagInput}
                onCommit={(tag) => onAddTag(null, tag)}
                suggestions={knownTags}
                exclude={tags}
                onKeyDown={onAddTag}
                placeholder={t("detail.panel.tag_placeholder")}
                inputClassName={lineInput}
              />
            )}
          </div>
        </section>

        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
          <input
            type="search"
            aria-label={t("detail.panel.search_fields")}
            autoComplete="off"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={t("detail.panel.search_fields_placeholder")}
            className={cn(lineInput, "pl-8")}
          />
        </div>

        <CardSection title={t("detail.panel.sections.contact")}>
          {show(t("detail.panel.search.first_name")) && (
            <LabeledField label={t("detail.panel.fields.first_name")} required error={formErrors.first_name}>
              <input autoComplete="given-name" aria-invalid={Boolean(formErrors.first_name)} {...text("first_name", formErrors.first_name && "border-red-500/60")} />
            </LabeledField>
          )}
          {show(t("detail.panel.search.last_name")) && (
            <LabeledField label={t("detail.panel.fields.last_name")}>
              <input autoComplete="family-name" {...text("last_name")} />
            </LabeledField>
          )}
          {show(t("detail.panel.search.email")) && (
            <div className="space-y-2">
              <LabeledField
                label={t("detail.panel.fields.email")}
                error={formErrors.email}
                action={
                  <div className="flex items-center gap-1.5">
                    {additionalEmails.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                        <Star aria-hidden="true" className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> {t("detail.shared.default")}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={handleAddAdditionalEmail}
                      disabled={additionalEmails.length >= ADDITIONAL_IMPORT_LIMIT}
                      title={additionalEmails.length >= ADDITIONAL_IMPORT_LIMIT ? t("detail.panel.max_additional_emails", { max: ADDITIONAL_IMPORT_LIMIT }) : t("detail.shared.add_additional_email")}
                      aria-label={t("detail.shared.add_additional_email")}
                      className="grid h-5 w-5 place-items-center rounded text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                    >
                      <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                }
              >
                <input type="email" inputMode="email" autoComplete="email" spellCheck={false} aria-invalid={Boolean(formErrors.email)} {...text("email", formErrors.email && "border-red-500/60")} />
              </LabeledField>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px]" data-testid="email-verification">
                {verification ? (
                  <span
                    title={verification.reason || ""}
                    className={cn("inline-flex items-center rounded px-1.5 py-0.5 font-medium",
                      verification.status === "valid" ? "bg-emerald-500/10 text-emerald-300"
                        : verification.status === "invalid" ? "bg-red-500/10 text-red-300"
                          : "bg-amber-500/10 text-amber-300")}
                  >
                    {VERIFICATION_LABEL.includes(verification.status) ? t(`detail.panel.verification.${verification.status}`) : t("detail.panel.verification.not_verified")}
                  </span>
                ) : (
                  <span className="text-ink-4">{verificationExcluded ? t("detail.panel.verification.excluded") : t("detail.panel.verification.not_verified")}</span>
                )}
                {onVerifyEmail && !verificationExcluded && (form.email || contact?.email) && (
                  <button type="button" onClick={onVerifyEmail} disabled={verifyingEmail} className="rounded px-1 font-medium text-blue-400 hover:text-blue-300 disabled:opacity-60">
                    {verifyingEmail ? t("detail.panel.verification.verifying") : verification ? t("detail.panel.verification.verify_again") : t("detail.panel.verification.verify")}
                  </button>
                )}
                <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-ink-3">
                  <input
                    type="checkbox"
                    checked={verificationExcluded}
                    onChange={e => onFieldCommit("email_verification_excluded", e.target.checked)}
                    className="h-3 w-3 accent-[#2563eb]"
                  />
                  {t("detail.panel.verification.exclude")}
                </label>
              </div>

              {additionalEmails.map((item, idx) => (
                <div key={idx} className="flex items-center gap-1.5">
                  <input
                    type="email"
                    inputMode="email"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={t("detail.shared.additional_email")}
                    aria-label={t("detail.panel.additional_email_n", { n: idx + 1 })}
                    data-testid="additional-email"
                    value={item || ""}
                    onChange={e => handleUpdateAdditionalEmail(idx, e.target.value)}
                    onBlur={e => handleCommitAdditionalEmail(idx, e.target.value)}
                    className={cn(lineInput, "flex-1", formErrors[`additional_email_${idx}`] && "border-red-500/60")}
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
                    onClick={() => handleRemoveAdditionalEmail(idx)}
                    title={t("detail.shared.remove_additional_email")}
                    aria-label={t("detail.shared.remove_additional_email")}
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-4 transition-colors hover:bg-surface-3 hover:text-red-400"
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {show(t("detail.panel.search.phone")) && (
            <div className="space-y-2">
              <LabeledField
                label={t("detail.panel.fields.phone")}
                asDiv
                error={formErrors.phone}
                action={
                  <div className="flex items-center gap-1.5">
                    {additionalPhones.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                        <Star aria-hidden="true" className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> {t("detail.shared.default")}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={handleAddAdditionalPhone}
                      disabled={additionalPhones.length >= ADDITIONAL_IMPORT_LIMIT}
                      title={additionalPhones.length >= ADDITIONAL_IMPORT_LIMIT ? t("detail.panel.max_additional_phones", { max: ADDITIONAL_IMPORT_LIMIT }) : t("detail.shared.add_additional_phone")}
                      aria-label={t("detail.shared.add_additional_phone")}
                      className="grid h-5 w-5 place-items-center rounded text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                    >
                      <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                }
              >
                <div className="flex items-center gap-1.5">
                  <div className="min-w-0 flex-1">
                    <PhoneInput
                      value={form.phone || ""}
                      onChange={e => {
                        const val = e?.target ? e.target.value : e;
                        onFieldChange("phone", val);
                        onFieldCommit("phone", val);
                      }}
                      error={Boolean(formErrors.phone)}
                      defaultCountry={phoneCountry || undefined}
                    />
                  </div>
                  {phoneTypeSelect(form.phone || contact?.phone || "", t("detail.panel.fields.phone"))}
                </div>
              </LabeledField>

              {additionalPhones.map((item, idx) => (
                <div key={idx} className="flex items-center gap-1.5" data-testid="additional-phone">
                  <div className="flex-1">
                    <PhoneInput
                      value={item || ""}
                      onChange={e => {
                        const val = e?.target ? e.target.value : e;
                        handleUpdateAdditionalPhone(idx, val);
                      }}
                      placeholder={t("detail.shared.additional_phone")}
                      error={Boolean(formErrors[`additional_phone_${idx}`])}
                      defaultCountry={phoneCountry || undefined}
                    />
                  </div>
                  {phoneTypeSelect(item || "", t("detail.panel.additional_phone_n", { n: idx + 1 }))}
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
                    onClick={() => handleRemoveAdditionalPhone(idx)}
                    title={t("detail.shared.remove_additional_phone")}
                    aria-label={t("detail.shared.remove_additional_phone")}
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-4 transition-colors hover:bg-surface-3 hover:text-red-400"
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {show(t("detail.panel.search.date_of_birth")) && (
            <LabeledField label={t("detail.panel.fields.date_of_birth")}>
              <input type="date" {...picker("date_of_birth")} />
            </LabeledField>
          )}
          {show(t("detail.panel.search.source")) && (
            <LabeledField label={t("detail.panel.fields.source")}>
              <select {...picker("source")}>
                <option value="">{t("detail.shared.not_set")}</option>
                {["website", "referral", "social_media", "cold_outreach", "paid_ads", "event", "other"].map(v => (
                  <option key={v} value={v}>{t(`detail.panel.sources.${v}`)}</option>
                ))}
              </select>
            </LabeledField>
          )}
          {show(t("detail.panel.search.type")) && (
            <LabeledField label={t("detail.panel.fields.type")}>
              <select {...picker("status")} value={form.status || "lead"}>
                {["lead", "prospect", "customer", "churned", "unqualified"].map(v => (
                  <option key={v} value={v}>{t(`detail.panel.statuses.${v}`)}</option>
                ))}
              </select>
            </LabeledField>
          )}
        </CardSection>

        <CardSection title={t("detail.panel.sections.business")}>
          {show(t("detail.panel.search.company")) && (
            <LabeledField label={t("detail.panel.fields.company")}>
              <div className="relative flex items-center">
                <input autoComplete="organization" {...text("company")} placeholder={t("detail.panel.fields.company_placeholder")} />
                {form.company && (
                  <span title={t("detail.panel.fields.linked_title")} className="ml-1.5 inline-flex shrink-0 items-center gap-1 rounded-md border border-line-2 bg-surface-3 px-1.5 py-0.5 text-[11px] font-medium text-ink-2">
                    <Building2 aria-hidden="true" className="h-3 w-3 text-ink-3" /> {t("detail.panel.fields.linked")}
                  </span>
                )}
              </div>
            </LabeledField>
          )}
          {show(t("detail.panel.search.job_title")) && (
            <LabeledField label={t("detail.panel.fields.job_title")}>
              <input autoComplete="organization-title" {...text("job_title")} placeholder={t("detail.panel.fields.job_title_placeholder")} />
            </LabeledField>
          )}
          {show(t("detail.panel.search.website")) && (
            <LabeledField label={t("detail.panel.fields.website")} asDiv>
              <div className="flex items-center gap-1">
                <input type="url" inputMode="url" autoComplete="url" aria-label={t("detail.panel.fields.website")} {...text("website")} placeholder="https://company.com" />
                {form.website && (
                  <a
                    href={form.website.startsWith("http") ? form.website : `https://${form.website}`}
                    target="_blank"
                    rel="noreferrer"
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                    aria-label={t("detail.panel.fields.open_website_new_tab")}
                    title={t("detail.panel.fields.open_website")}
                  >
                    <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </LabeledField>
          )}
          {show(t("detail.panel.search.address")) && (
            <LabeledField label={t("detail.panel.fields.address")}>
              <input autoComplete="street-address" {...text("address")} />
            </LabeledField>
          )}
          <div className="grid grid-cols-2 gap-3">
            <LabeledField label={t("detail.panel.fields.city")}>
              <input autoComplete="address-level2" {...text("city")} />
            </LabeledField>
            <LabeledField label={t("detail.panel.fields.state")}>
              <input autoComplete="address-level1" {...text("state")} />
            </LabeledField>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <LabeledField label={t("detail.panel.fields.postal_code")}>
              <input autoComplete="postal-code" inputMode="numeric" {...text("postal_code")} />
            </LabeledField>
            <LabeledField label={t("detail.panel.fields.country")}>
              <select {...picker("country")} value={countryShown} data-testid="contact-country" title={countryHint}>
                <option value="">{t("detail.shared.not_set")}</option>
                {withValue(countries, countryShown).map(c => <option key={c} value={c}>{c}</option>)}
              </select>
              {countryHint && <p className="mt-1 text-[11px] text-ink-4" data-testid="contact-country-hint">{countryHint}</p>}
            </LabeledField>
          </div>
          <LabeledField label={t("detail.panel.fields.timezone")}>
            <select {...picker("timezone")} value={timezoneShown} data-testid="contact-timezone" title={timezoneHint}>
              <option value="">{t("detail.shared.not_set")}</option>
              {withValue(timezones, timezoneShown).map(tz => <option key={tz} value={tz}>{tz}</option>)}
            </select>
            {timezoneHint && <p className="mt-1 text-[11px] text-ink-4" data-testid="contact-timezone-hint">{timezoneHint}</p>}
          </LabeledField>
          <LabeledField label={t("detail.panel.fields.linkedin")}>
            <input type="url" inputMode="url" autoComplete="off" {...text("linkedin")} />
          </LabeledField>
        </CardSection>

        {customFields.length > 0 && (
          <CardSection title={t("detail.panel.sections.additional")} defaultOpen={false} count={customFields.length}>
            {customFields.map(cf => {
              const val = customValues[cf.id] ?? customValues[cf.field_name] ?? "";
              if (!show(cf.field_name)) return null;
              return (
                <LabeledField key={cf.id} label={cf.field_name}>
                  <CustomFieldControl
                    cf={cf}
                    value={val}
                    members={teamMembers}
                    inputClassName={lineInput}
                    onDraft={v => setCustomValues(p => ({ ...p, [cf.id]: v }))}
                    onCommit={v => setCustom(cf.id, v)}
                  />
                </LabeledField>
              );
            })}
          </CardSection>
        )}

        <CardSection title={t("detail.panel.sections.dnd")} defaultOpen={Boolean(dnd.all)}>
          <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-medium text-ink">
            <input type="checkbox" checked={dnd.all} onChange={e => onToggleDndMaster(e.target.checked)} className="h-3.5 w-3.5 accent-[#2563eb]" />
            {t("detail.panel.dnd_all")}
          </label>
          <div className="space-y-2 border-t border-line pl-6 pt-3">
            {[
              { key: "email", label: t("detail.panel.dnd.email") },
              { key: "sms", label: t("detail.panel.dnd.sms") },
              { key: "calls", label: t("detail.panel.dnd.calls") },
              { key: "inbound", label: t("detail.panel.dnd.inbound") },
              { key: "whatsapp", label: "WhatsApp" },
              ...CHAT_DND_TOGGLES.map((x) => ({ ...x, label: t(`detail.panel.dnd.${x.key}`, { defaultValue: x.label }) })),
            ].map(({ key, label }) => (
              <label key={key} className="flex cursor-pointer items-center gap-2.5 text-[13px] text-ink-2">
                <input type="checkbox" checked={dnd[key] || dnd.all} onChange={e => onToggleDndChannel(key, e.target.checked)} className="h-3.5 w-3.5 accent-[#2563eb]" />
                {label}
              </label>
            ))}
          </div>
        </CardSection>

        {contact?.id && contact?.sub_account_id && (
          <CardSection title={t("detail.consent.title")}>
            <ContactConsentHistory
              accountId={contact.sub_account_id}
              contactId={contact.id}
              refreshKey={JSON.stringify([contact.dnd_settings?.sms ?? null, contact.dnd_settings?.whatsapp ?? null])}
              onSmsBackOn={() => onToggleDndChannel?.("sms", false)}
            />
          </CardSection>
        )}
      </div>

      {/* Footer */}
      <div className="shrink-0 space-y-2.5 border-t border-line bg-canvas px-4 py-3">
        <Button type="button" onClick={onSave} disabled={saving} className="w-full">
          {saving ? t("common:status.saving") : <><Check aria-hidden="true" /> {t("common:actions.save_changes")}</>}
        </Button>
        <div className="flex items-center justify-between gap-2 text-[12px] text-ink-3">
          <span className="min-w-0 truncate">
            {t("detail.panel.created_by")} <span className="text-ink-2">{createdBy}</span>
            {createdOn && <> · {t("detail.panel.created_on")} <span className="text-ink-2">{createdOn}</span></>}
          </span>
          <button
            type="button"
            onClick={onAuditLogs}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
          >
            <History aria-hidden="true" className="h-3 w-3" /> {t("detail.panel.audit_logs")}
          </button>
        </div>
      </div>
    </aside>
  );
}
