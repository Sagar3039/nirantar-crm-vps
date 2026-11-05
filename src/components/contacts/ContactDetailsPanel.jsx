import { useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, ChevronDown, Trash2, Plus, Search, SlidersHorizontal, User, Check, ExternalLink, Phone, Mail, MessageSquare, Building2 } from "lucide-react";
import { cn } from "@/lib/utils";
import PhoneInput from "@/components/ui/phone-input";

function CardSection({ title, children, defaultOpen = true, bare = false }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={cn("rounded-xl border border-border bg-white overflow-hidden", bare && "border-0 shadow-none")}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className={cn("w-full flex items-center justify-between px-3.5 py-3", !bare && "bg-muted/40")}
      >
        <span className="text-sm font-semibold text-foreground">{title}</span>
        <ChevronDown className={cn("w-4 h-4 text-muted-foreground transition-transform", !open && "-rotate-90")} />
      </button>
      {open && <div className="px-3.5 pb-4 pt-1 space-y-4 bg-white">{children}</div>}
    </div>
  );
}

function LabeledField({ label, children, required }) {
  return (
    <div>
      <label className="block text-xs text-muted-foreground mb-1">
        {label} {required && <span className="text-red-500">*</span>}
      </label>
      {children}
    </div>
  );
}

const lineInput =
  "w-full border-0 border-b border-border/70 bg-transparent px-0 py-1 text-sm font-medium text-foreground outline-none focus:border-primary transition-colors";

import TagBadge from "@/components/common/TagBadge";

export default function ContactDetailsPanel({
  contact, form, formErrors, onFieldChange, onFieldCommit, onCustomValuesCommit,
  tags, tagInput, setTagInput, onAddTag, onRemoveTag,
  tagsMeta = [],
  dnd, onToggleDndMaster, onToggleDndChannel,
  customFields, customValues, setCustomValues,
  countries, timezones,
  teamMembers = [], onPrevContact, onNextContact, onAuditLogs,
  onSave, saving, onBack, onDelete,
  onCall, onEmail, onSms,
}) {
  const [tab, setTab] = useState("All fields");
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

  const q = search.trim().toLowerCase();
  const show = (label) => !q || label.toLowerCase().includes(q);
  const initials = `${(contact.first_name || "")[0] || ""}${(contact.last_name || "")[0] || ""}`.toUpperCase() || "?";
  const fullName = `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || "Contact";

  return (
    <div className="h-full w-full border-r border-border bg-slate-50 flex flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 bg-white border-b border-border flex-shrink-0">
        <button type="button" onClick={onBack} className="flex items-center gap-2 text-base font-semibold text-foreground hover:text-primary">
          <ArrowLeft className="w-4 h-4" /> Contact Details
        </button>
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <button
            type="button"
            onClick={onPrevContact}
            className="p-1 hover:bg-muted rounded text-muted-foreground hover:text-foreground cursor-pointer"
            title="Previous Contact"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onNextContact}
            className="p-1 hover:bg-muted rounded text-muted-foreground hover:text-foreground cursor-pointer"
            title="Next Contact"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Identity */}
      <div className="px-4 pt-3 pb-2 bg-white border-b border-border flex-shrink-0 space-y-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-full bg-emerald-100 text-emerald-700 text-xs font-bold flex items-center justify-center flex-shrink-0">
            {initials}
          </div>
          <span className="flex-1 text-sm font-semibold text-foreground truncate" title={fullName}>{fullName}</span>
          <button type="button" onClick={onDelete} className="p-1 text-muted-foreground hover:text-red-600 rounded" title="Delete contact">
            <Trash2 className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <p className="text-xs text-muted-foreground mb-1">Owner</p>
            <div className="flex items-center gap-1.5 border border-border rounded-md px-2 py-1 bg-white">
              <User className="w-3 h-3 text-muted-foreground flex-shrink-0" />
              <select
                value={form.assigned_to || ""}
                onChange={e => { onFieldChange("assigned_to", e.target.value); onFieldCommit("assigned_to", e.target.value); }}
                className="w-full text-xs outline-none bg-transparent border-0 cursor-pointer text-foreground"
              >
                <option value="">Unassigned</option>
                {teamMembers.map(u => {
                  const label = u.full_name || u.name || u.email;
                  const val = u.full_name || u.name || u.email;
                  return (
                    <option key={u.id || u.email} value={val}>
                      {label}
                    </option>
                  );
                })}
                {form.assigned_to && !teamMembers.some(u => (u.full_name === form.assigned_to || u.name === form.assigned_to || u.email === form.assigned_to)) && (
                  <option value={form.assigned_to}>{form.assigned_to}</option>
                )}
              </select>
            </div>
          </div>
          <div className="relative">
            <p className="text-xs text-muted-foreground mb-1">Followers ({form.followers?.length || 0})</p>
            <button
              type="button"
              onClick={() => setShowFollowersMenu(o => !o)}
              className="w-full flex items-center justify-between border border-border rounded-md px-2 py-1 text-xs text-foreground bg-white hover:bg-muted/40 cursor-pointer"
            >
              <span className="flex items-center gap-1 truncate">
                <User className="w-3 h-3 text-muted-foreground flex-shrink-0" />
                <span className="truncate">{form.followers?.length ? `${form.followers.length} assigned` : "None"}</span>
              </span>
              <ChevronDown className="w-3 h-3 text-muted-foreground flex-shrink-0" />
            </button>
            {showFollowersMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowFollowersMenu(false)} />
                <div className="absolute top-full left-0 mt-1 z-50 w-48 bg-white border border-border rounded-xl shadow-xl p-2 max-h-48 overflow-y-auto">
                  <p className="text-[10px] font-bold text-muted-foreground px-1 pb-1 uppercase tracking-wider">Select Followers</p>
                  {teamMembers.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground p-1">No other team members</p>
                  ) : (
                    teamMembers.map(u => {
                      const uId = u.id || u.email;
                      const uName = u.full_name || u.email;
                      const isFollower = (form.followers || []).includes(uId);
                      return (
                        <label key={uId} className="flex items-center gap-2 px-1.5 py-1 text-xs hover:bg-muted rounded cursor-pointer">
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
                            className="rounded text-primary h-3.5 w-3.5"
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
          <div className="flex items-center justify-between mb-1.5">
            <p className="text-xs text-muted-foreground font-medium">Tags ({tags.length})</p>
            <button
              type="button"
              onClick={() => setShowTagInput(s => !s)}
              className="text-primary hover:text-primary/80 p-0.5 rounded transition-colors"
              title="Add tag"
            >
              <Plus className="w-3.5 h-3.5" />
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
              <span className="text-[11px] text-muted-foreground italic">No tags</span>
            )}
          </div>
          {showTagInput && (
            <div className="relative mt-2">
              <input
                autoFocus
                value={tagInput}
                onChange={e => setTagInput(e.target.value)}
                onKeyDown={onAddTag}
                placeholder="Add tag and press Enter"
                className="w-full border border-input rounded-md px-2.5 py-1 text-xs outline-none focus:ring-1 focus:ring-primary bg-white shadow-2xs"
              />
              {tagsMeta.length > 0 && tagInput.trim() && (
                <div className="absolute top-full left-0 right-0 z-30 mt-1 max-h-40 overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-lg p-1 space-y-0.5">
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
                        className="w-full text-left px-2 py-1 hover:bg-slate-50 rounded text-xs flex items-center justify-between group"
                      >
                        <TagBadge
                          tag={m.name}
                          color={m.color}
                          parentName={m.parent_name}
                          showParent={Boolean(m.parent_name)}
                          size="xs"
                        />
                        <span className="text-[10px] text-slate-400 group-hover:text-slate-600">Add</span>
                      </button>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-3 bg-white border-b border-border flex-shrink-0">
        {["All fields", "DND", "Actions"].map(t => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={cn(
              "py-2.5 text-sm font-semibold border-b-2 transition-colors",
              tab === t ? "bg-muted/60 border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {t}
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {tab === "All fields" && (
          <>
            <div className="flex items-center gap-2 bg-white border border-border rounded-lg px-3 py-2">
              <Search className="w-4 h-4 text-muted-foreground" />
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search fields and folders"
                className="flex-1 text-sm outline-none bg-transparent"
              />
              <SlidersHorizontal className="w-4 h-4 text-muted-foreground" />
            </div>

            <CardSection title="Contact">
              {show("First name") && (
                <LabeledField label="First name" required>
                  <input {...text("first_name", formErrors.first_name && "border-red-400")} />
                </LabeledField>
              )}
              {show("Last name") && (
                <LabeledField label="Last name">
                  <input {...text("last_name")} />
                </LabeledField>
              )}
              {show("Email") && (
                <LabeledField label="Email (Primary)">
                  <input {...text("email", formErrors.email && "border-red-400")} />
                </LabeledField>
              )}
              {show("Phone") && (
                <LabeledField label="Phone">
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
              )}
              {show("Date of birth") && (
                <LabeledField label="Date of birth">
                  <input type="date" {...picker("date_of_birth")} />
                </LabeledField>
              )}
              {show("Contact source") && (
                <LabeledField label="Contact source">
                  <select {...picker("source")}>
                    <option value="">--</option>
                    {["website", "referral", "social_media", "cold_outreach", "paid_ads", "event", "other"].map(v => (
                      <option key={v} value={v}>{v.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())}</option>
                    ))}
                  </select>
                </LabeledField>
              )}
              {show("Contact type") && (
                <LabeledField label="Contact type">
                  <select {...picker("status")} value={form.status || "lead"}>
                    {["lead", "prospect", "customer", "churned", "unqualified"].map(v => (
                      <option key={v} value={v}>{v.charAt(0).toUpperCase() + v.slice(1)}</option>
                    ))}
                  </select>
                </LabeledField>
              )}
            </CardSection>

            <CardSection title="Business & General Info" defaultOpen={true}>
              {show("Business name") && (
                <LabeledField label="Business name">
                  <div className="relative flex items-center">
                    <input {...text("company")} placeholder="e.g. Acme Corporation" />
                    {form.company && (
                      <span className="text-[10px] text-primary font-bold ml-1 bg-primary/10 px-1.5 py-0.5 rounded flex items-center gap-0.5 flex-shrink-0">
                        <Building2 className="w-2.5 h-2.5" /> Linked
                      </span>
                    )}
                  </div>
                </LabeledField>
              )}
              {show("Designation") && (
                <LabeledField label="Designation / Job Title">
                  <input {...text("job_title")} placeholder="e.g. Managing Director" />
                </LabeledField>
              )}
              {show("Website") && (
                <LabeledField label="Website">
                  <div className="flex items-center gap-1">
                    <input {...text("website")} placeholder="https://company.com" />
                    {form.website && (
                      <a
                        href={form.website.startsWith("http") ? form.website : `https://${form.website}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-primary hover:opacity-80 p-0.5"
                        title="Open Website"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                </LabeledField>
              )}
              {show("Street address") && (
                <LabeledField label="Street address">
                  <input {...text("address")} />
                </LabeledField>
              )}
              <div className="grid grid-cols-2 gap-3">
                <LabeledField label="City">
                  <input {...text("city")} />
                </LabeledField>
                <LabeledField label="State">
                  <input {...text("state")} />
                </LabeledField>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <LabeledField label="Postal code">
                  <input {...text("postal_code")} />
                </LabeledField>
                <LabeledField label="Country">
                  <select {...picker("country")}>
                    <option value="">--</option>
                    {countries.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </LabeledField>
              </div>
              <LabeledField label="Time zone">
                <select {...picker("timezone")}>
                  <option value="">--</option>
                  {timezones.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </LabeledField>
              <LabeledField label="LinkedIn URL">
                <input {...text("linkedin")} />
              </LabeledField>
            </CardSection>

            {customFields.length > 0 && (
              <CardSection title="Additional Info" defaultOpen={false}>
                {customFields.map(cf => {
                  const val = customValues[cf.id] ?? customValues[cf.field_name] ?? "";
                  if (!show(cf.field_name)) return null;
                  return (
                    <LabeledField key={cf.id} label={cf.field_name}>
                      {cf.field_type === "textarea" ? (
                        <textarea value={val} rows={2} onChange={e => setCustomValues(p => ({ ...p, [cf.id]: e.target.value }))} onBlur={e => setCustom(cf.id, e.target.value)} className="w-full border border-input rounded-lg px-2.5 py-1.5 text-sm outline-none focus:ring-1 focus:ring-primary resize-none" />
                      ) : cf.field_type === "checkbox" ? (
                        <input type="checkbox" checked={Boolean(val)} onChange={e => setCustom(cf.id, e.target.checked)} className="rounded text-primary h-4 w-4" />
                      ) : cf.field_type === "dropdown" ? (
                        <select value={val} onChange={e => setCustom(cf.id, e.target.value)} className={lineInput}>
                          <option value="">--</option>
                          {(cf.options || []).map(o => <option key={o} value={o}>{o}</option>)}
                        </select>
                      ) : (
                        <input
                          type={cf.field_type === "number" ? "number" : cf.field_type === "date" ? "date" : "text"}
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
          </>
        )}

        {tab === "DND" && (
          <div className="rounded-xl border border-border bg-white p-3.5 space-y-2.5">
            <label className="flex items-center gap-2 text-sm font-semibold text-foreground cursor-pointer">
              <input type="checkbox" checked={dnd.all} onChange={e => onToggleDndMaster(e.target.checked)} className="rounded text-primary h-4 w-4" />
              DND all channels
            </label>
            <div className="pl-6 space-y-2 pt-1 border-t border-border">
              {[
                { key: "email", label: "Emails" },
                { key: "sms", label: "Text messages (SMS)" },
                { key: "calls", label: "Calls & voicemail" },
                { key: "inbound", label: "Inbound calls & SMS" },
                { key: "whatsapp", label: "WhatsApp" },
              ].map(({ key, label }) => (
                <label key={key} className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
                  <input type="checkbox" checked={dnd[key] || dnd.all} onChange={e => onToggleDndChannel(key, e.target.checked)} className="rounded text-primary h-3.5 w-3.5" />
                  {label}
                </label>
              ))}
            </div>
          </div>
        )}

        {tab === "Actions" && (
          <div className="rounded-xl border border-border bg-white divide-y divide-border">
            {[
              { label: "Call contact", icon: Phone, onClick: onCall },
              { label: "Send email", icon: Mail, onClick: onEmail },
              { label: "Send SMS", icon: MessageSquare, onClick: onSms },
            ].map(({ label, icon: Icon, onClick }) => (
              <button key={label} type="button" onClick={onClick} className="w-full flex items-center gap-3 px-3.5 py-3 text-sm font-medium text-foreground hover:bg-muted/50">
                <Icon className="w-4 h-4 text-muted-foreground" /> {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="px-4 py-3 border-t border-border bg-white flex-shrink-0 space-y-2">
        <button
          type="button"
          onClick={onSave}
          disabled={saving}
          className="w-full py-2 bg-primary text-white rounded-lg text-sm font-semibold hover:bg-primary/90 disabled:opacity-60 flex items-center justify-center gap-1.5"
        >
          {saving ? "Saving..." : <><Check className="w-4 h-4" /> Save changes</>}
        </button>
        <p className="text-[11px] text-muted-foreground">
          Created by:{" "}
          <span className="text-primary font-medium">
            {(() => {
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
            })()}
          </span>
        </p>
        <button
          type="button"
          onClick={onAuditLogs}
          className="w-full py-2 border border-border rounded-lg text-sm font-medium text-foreground hover:bg-muted flex items-center justify-center gap-1.5 cursor-pointer"
        >
          Audit logs <ExternalLink className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}