import { useState } from "react";
import { ChevronDown, Plus, Search, User, Check, ExternalLink, Building2, History, Trash2, Star } from "lucide-react";
import { cn } from "@/lib/utils";
import PhoneInput from "@/components/ui/phone-input";
import TagBadge from "@/components/common/TagBadge";
import { Button } from "@/components/ui/button";
import { assigneeUid, resolveAssignee } from "@/lib/assignees";
import { CHAT_DND_TOGGLES } from "@/lib/conversationChannels";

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
  "h-8 w-full rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] hover:border-[#3e3e44] focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";

export default function ContactDetailsPanel({
  contact, form, formErrors, onFieldChange, onFieldCommit, onCustomValuesCommit,
  tags, tagInput, setTagInput, onAddTag, onRemoveTag,
  tagsMeta = [],
  dnd, onToggleDndMaster, onToggleDndChannel,
  customFields, customValues, setCustomValues,
  countries, timezones,
  teamMembers = [], onAuditLogs,
  onSave, saving,
}) {
  const [search, setSearch] = useState("");
  const [showTagInput, setShowTagInput] = useState(false);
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
      return contact.import_file ? `CSV import (${contact.import_file})` : "CSV import";
    }
    return contact.created_by_name || contact.created_by_email || "CRM UI";
  })();

  return (
    <aside aria-label="Contact properties" className="flex h-full w-full flex-col overflow-hidden border-l border-line bg-canvas">
      <div className="flex-1 space-y-3 overflow-y-auto p-4">

        {/* Ownership and tags */}
        <section className="panel space-y-4 p-4">
          <div className="grid grid-cols-2 gap-3">
            <LabeledField label="Owner">
              <span className="relative block">
                <User aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
                {/* Owner is stored as the member's uid; legacy email / name values resolve to the member. */}
                <select
                  value={assigneeUid(form.assigned_to, teamMembers)}
                  onChange={e => { onFieldChange("assigned_to", e.target.value); onFieldCommit("assigned_to", e.target.value); }}
                  className={cn(lineInput, "cursor-pointer pl-8")}
                >
                  <option value="">Unassigned</option>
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
                Followers <span className="tabular-nums">({form.followers?.length || 0})</span>
              </span>
              <button
                type="button"
                aria-labelledby="followers-label"
                aria-haspopup="true"
                aria-expanded={showFollowersMenu}
                onClick={() => setShowFollowersMenu(o => !o)}
                className={cn(lineInput, "flex items-center justify-between gap-1 text-left")}
              >
                <span className="truncate">{form.followers?.length ? `${form.followers.length} following` : "None"}</span>
                <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
              </button>
              {showFollowersMenu && (
                <>
                  <div aria-hidden="true" className="fixed inset-0 z-40" onClick={() => setShowFollowersMenu(false)} />
                  <div className="absolute right-0 top-full z-50 mt-1 max-h-56 w-56 overflow-y-auto rounded-xl border border-line-2 bg-surface-2 p-1 shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
                    <p className="eyebrow px-2.5 pb-1 pt-1.5">Followers</p>
                    {teamMembers.length === 0 ? (
                      <p className="px-2.5 py-2 text-[12.5px] text-ink-3">No other team members yet.</p>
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
              <p className="text-[12px] font-medium text-ink-3">Tags <span className="tabular-nums">({tags.length})</span></p>
              <button
                aria-label="Add tag"
                aria-expanded={showTagInput}
                type="button"
                onClick={() => setShowTagInput(s => !s)}
                className="grid h-6 w-6 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
              >
                <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {tags.map(t => (
                <TagBadge
                  key={t}
                  tag={t}
                  tagsMeta={tagsMeta}
                  showParent={true}
                  size="sm"
                  onRemove={onRemoveTag}
                />
              ))}
              {tags.length === 0 && !showTagInput && (
                <button type="button" onClick={() => setShowTagInput(true)} className="text-[12.5px] text-ink-4 hover:text-ink-2">No tags. Add one</button>
              )}
            </div>
            {showTagInput && (
              <div className="relative mt-2">
                <input
                  autoFocus
                  aria-label="New tag"
                  autoComplete="off"
                  value={tagInput}
                  onChange={e => setTagInput(e.target.value)}
                  onKeyDown={onAddTag}
                  placeholder="Type a tag and press Enter…"
                  className={lineInput}
                />
                {tagsMeta.length > 0 && tagInput.trim() && (
                  <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-44 space-y-0.5 overflow-y-auto rounded-xl border border-line-2 bg-surface-2 p-1 shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
                    {tagsMeta
                      .filter(m =>
                        !tags.some(t => t.toLowerCase() === m.name.toLowerCase()) &&
                        (m.name.toLowerCase().includes(tagInput.toLowerCase()) ||
                         m.parent_name?.toLowerCase().includes(tagInput.toLowerCase()))
                      )
                      .slice(0, 6)
                      .map(m => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            onAddTag({ key: "Enter", preventDefault: () => {} }, m.name);
                          }}
                          className="group flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left hover:bg-surface-4"
                        >
                          <TagBadge
                            tag={m.name}
                            color={m.color}
                            parentName={m.parent_name}
                            showParent={Boolean(m.parent_name)}
                            size="xs"
                          />
                          <span className="text-[11.5px] text-ink-3 group-hover:text-ink-2">Add</span>
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
          <input
            type="search"
            aria-label="Search fields"
            autoComplete="off"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search fields…"
            className={cn(lineInput, "pl-8")}
          />
        </div>

        <CardSection title="Contact">
          {show("First name") && (
            <LabeledField label="First Name" required error={formErrors.first_name}>
              <input autoComplete="given-name" aria-invalid={Boolean(formErrors.first_name)} {...text("first_name", formErrors.first_name && "border-red-500/60")} />
            </LabeledField>
          )}
          {show("Last name") && (
            <LabeledField label="Last Name">
              <input autoComplete="family-name" {...text("last_name")} />
            </LabeledField>
          )}
          {show("Email") && (
            <div className="space-y-2">
              <LabeledField
                label="Email"
                error={formErrors.email}
                action={
                  <div className="flex items-center gap-1.5">
                    {additionalEmails.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                        <Star aria-hidden="true" className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> Default
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={handleAddAdditionalEmail}
                      title="Add additional email"
                      aria-label="Add additional email"
                      className="grid h-5 w-5 place-items-center rounded text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                    >
                      <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                }
              >
                <input type="email" inputMode="email" autoComplete="email" spellCheck={false} aria-invalid={Boolean(formErrors.email)} {...text("email", formErrors.email && "border-red-500/60")} />
              </LabeledField>

              {additionalEmails.map((item, idx) => (
                <div key={idx} className="flex items-center gap-1.5">
                  <input
                    type="email"
                    inputMode="email"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Additional email"
                    value={item || ""}
                    onChange={e => handleUpdateAdditionalEmail(idx, e.target.value)}
                    onBlur={e => handleCommitAdditionalEmail(idx, e.target.value)}
                    className={cn(lineInput, "flex-1", formErrors[`additional_email_${idx}`] && "border-red-500/60")}
                  />
                  <button
                    type="button"
                    onClick={() => handleSetDefaultEmail(idx)}
                    title="Make default email"
                    aria-label="Make default email"
                    className="inline-flex items-center gap-1 rounded-lg border border-line-2 bg-surface-2 px-2 py-1.5 text-[11px] font-medium text-ink-3 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300 shrink-0"
                  >
                    <Star aria-hidden="true" className="h-3 w-3" />
                    <span>Default</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemoveAdditionalEmail(idx)}
                    title="Remove additional email"
                    aria-label="Remove additional email"
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-4 transition-colors hover:bg-surface-3 hover:text-red-400"
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {show("Phone") && (
            <div className="space-y-2">
              <LabeledField
                label="Phone"
                asDiv
                error={formErrors.phone}
                action={
                  <div className="flex items-center gap-1.5">
                    {additionalPhones.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                        <Star aria-hidden="true" className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> Default
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={handleAddAdditionalPhone}
                      title="Add additional phone"
                      aria-label="Add additional phone"
                      className="grid h-5 w-5 place-items-center rounded text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                    >
                      <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                }
              >
                <PhoneInput
                  value={form.phone || ""}
                  onChange={e => {
                    const val = e?.target ? e.target.value : e;
                    onFieldChange("phone", val);
                    onFieldCommit("phone", val);
                  }}
                  error={Boolean(formErrors.phone)}
                />
              </LabeledField>

              {additionalPhones.map((item, idx) => (
                <div key={idx} className="flex items-center gap-1.5">
                  <div className="flex-1">
                    <PhoneInput
                      value={item || ""}
                      onChange={e => {
                        const val = e?.target ? e.target.value : e;
                        handleUpdateAdditionalPhone(idx, val);
                      }}
                      placeholder="Additional phone"
                      error={Boolean(formErrors[`additional_phone_${idx}`])}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSetDefaultPhone(idx)}
                    title="Make default phone"
                    aria-label="Make default phone"
                    className="inline-flex items-center gap-1 rounded-lg border border-line-2 bg-surface-2 px-2 py-1.5 text-[11px] font-medium text-ink-3 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300 shrink-0"
                  >
                    <Star aria-hidden="true" className="h-3 w-3" />
                    <span>Default</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemoveAdditionalPhone(idx)}
                    title="Remove additional phone"
                    aria-label="Remove additional phone"
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-4 transition-colors hover:bg-surface-3 hover:text-red-400"
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {show("Date of birth") && (
            <LabeledField label="Date of Birth">
              <input type="date" {...picker("date_of_birth")} />
            </LabeledField>
          )}
          {show("Contact source") && (
            <LabeledField label="Source">
              <select {...picker("source")}>
                <option value="">Not set</option>
                {["website", "referral", "social_media", "cold_outreach", "paid_ads", "event", "other"].map(v => (
                  <option key={v} value={v}>{v.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())}</option>
                ))}
              </select>
            </LabeledField>
          )}
          {show("Contact type") && (
            <LabeledField label="Contact Type">
              <select {...picker("status")} value={form.status || "lead"}>
                {["lead", "prospect", "customer", "churned", "unqualified"].map(v => (
                  <option key={v} value={v}>{v.charAt(0).toUpperCase() + v.slice(1)}</option>
                ))}
              </select>
            </LabeledField>
          )}
        </CardSection>

        <CardSection title="Business and Address">
          {show("Business name") && (
            <LabeledField label="Business Name">
              <div className="relative flex items-center">
                <input autoComplete="organization" {...text("company")} placeholder="Acme Corporation" />
                {form.company && (
                  <span title="Linked to a company" className="ml-1.5 inline-flex shrink-0 items-center gap-1 rounded-md border border-line-2 bg-surface-3 px-1.5 py-0.5 text-[11px] font-medium text-ink-2">
                    <Building2 aria-hidden="true" className="h-3 w-3 text-ink-3" /> Linked
                  </span>
                )}
              </div>
            </LabeledField>
          )}
          {show("Designation") && (
            <LabeledField label="Job Title">
              <input autoComplete="organization-title" {...text("job_title")} placeholder="Managing Director" />
            </LabeledField>
          )}
          {show("Website") && (
            <LabeledField label="Website" asDiv>
              <div className="flex items-center gap-1">
                <input type="url" inputMode="url" autoComplete="url" aria-label="Website" {...text("website")} placeholder="https://company.com" />
                {form.website && (
                  <a
                    href={form.website.startsWith("http") ? form.website : `https://${form.website}`}
                    target="_blank"
                    rel="noreferrer"
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                    aria-label="Open website in a new tab"
                    title="Open website"
                  >
                    <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </LabeledField>
          )}
          {show("Street address") && (
            <LabeledField label="Street Address">
              <input autoComplete="street-address" {...text("address")} />
            </LabeledField>
          )}
          <div className="grid grid-cols-2 gap-3">
            <LabeledField label="City">
              <input autoComplete="address-level2" {...text("city")} />
            </LabeledField>
            <LabeledField label="State">
              <input autoComplete="address-level1" {...text("state")} />
            </LabeledField>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <LabeledField label="Postal Code">
              <input autoComplete="postal-code" inputMode="numeric" {...text("postal_code")} />
            </LabeledField>
            <LabeledField label="Country">
              <select {...picker("country")}>
                <option value="">Not set</option>
                {countries.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </LabeledField>
          </div>
          <LabeledField label="Time Zone">
            <select {...picker("timezone")}>
              <option value="">Not set</option>
              {timezones.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </LabeledField>
          <LabeledField label="LinkedIn URL">
            <input type="url" inputMode="url" autoComplete="off" {...text("linkedin")} />
          </LabeledField>
        </CardSection>

        {customFields.length > 0 && (
          <CardSection title="Additional Info" defaultOpen={false} count={customFields.length}>
            {customFields.map(cf => {
              const val = customValues[cf.id] ?? customValues[cf.field_name] ?? "";
              if (!show(cf.field_name)) return null;
              return (
                <LabeledField key={cf.id} label={cf.field_name}>
                  {cf.field_type === "textarea" || cf.field_type === "richtext" ? (
                    <textarea value={val} rows={2} onChange={e => setCustomValues(p => ({ ...p, [cf.id]: e.target.value }))} onBlur={e => setCustom(cf.id, e.target.value)} className={cn(lineInput, "h-auto resize-none py-1.5 leading-5")} />
                  ) : cf.field_type === "checkbox" ? (
                    <input type="checkbox" checked={Boolean(val)} onChange={e => setCustom(cf.id, e.target.checked)} className="h-4 w-4 accent-[#2563eb]" />
                  ) : cf.field_type === "dropdown" || cf.field_type === "radio" ? (
                    <select value={val} onChange={e => setCustom(cf.id, e.target.value)} className={lineInput}>
                      <option value="">Not set</option>
                      {(cf.options || []).map(o => <option key={o} value={o}>{o}</option>)}
                    </select>
                  ) : (
                    <input
                      type={
                        cf.field_type === "number" || cf.field_type === "monetary"
                          ? "number"
                          : cf.field_type === "date"
                          ? "date"
                          : cf.field_type === "phone"
                          ? "tel"
                          : cf.field_type === "email"
                          ? "email"
                          : cf.field_type === "url"
                          ? "url"
                          : "text"
                      }
                      value={val}
                      onChange={e => setCustomValues(p => ({ ...p, [cf.id]: e.target.value }))}
                      onBlur={e => setCustom(cf.id, e.target.value)}
                      className={lineInput}
                    />
                  )}
                </LabeledField>
              );
            })}
          </CardSection>
        )}

        <CardSection title="Do Not Disturb" defaultOpen={Boolean(dnd.all)}>
          <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-medium text-ink">
            <input type="checkbox" checked={dnd.all} onChange={e => onToggleDndMaster(e.target.checked)} className="h-3.5 w-3.5 accent-[#2563eb]" />
            Pause all channels
          </label>
          <div className="space-y-2 border-t border-line pl-6 pt-3">
            {[
              { key: "email", label: "Emails" },
              { key: "sms", label: "Text messages (SMS)" },
              { key: "calls", label: "Calls and voicemail" },
              { key: "inbound", label: "Inbound calls and SMS" },
              { key: "whatsapp", label: "WhatsApp" },
              ...CHAT_DND_TOGGLES,
            ].map(({ key, label }) => (
              <label key={key} className="flex cursor-pointer items-center gap-2.5 text-[13px] text-ink-2">
                <input type="checkbox" checked={dnd[key] || dnd.all} onChange={e => onToggleDndChannel(key, e.target.checked)} className="h-3.5 w-3.5 accent-[#2563eb]" />
                {label}
              </label>
            ))}
          </div>
        </CardSection>
      </div>

      {/* Footer */}
      <div className="shrink-0 space-y-2.5 border-t border-line bg-canvas px-4 py-3">
        <Button type="button" onClick={onSave} disabled={saving} className="w-full">
          {saving ? "Saving…" : <><Check aria-hidden="true" /> Save Changes</>}
        </Button>
        <div className="flex items-center justify-between gap-2 text-[12px] text-ink-3">
          <span className="truncate">Created by <span className="text-ink-2">{createdBy}</span></span>
          <button
            type="button"
            onClick={onAuditLogs}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
          >
            <History aria-hidden="true" className="h-3 w-3" /> View History
          </button>
        </div>
      </div>
    </aside>
  );
}
