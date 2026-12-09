/**
 * The business of the contact (the old "Business" tab of the Conversations panel, moved here unchanged): link an
 * existing business, create one, unlink it, edit its details, and the colleagues at the same business.
 * The rail shows it as "Associations" until src/components/conversations/railPanels/AssociationsPanel.jsx exists.
 */
import { useEffect, useId, useMemo, useState } from "react";
import { Building2, CheckCircle2, ChevronDown, ExternalLink, Globe, Phone, Plus, Search, Unlink, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { createCompany, updateContact } from "@/lib/contactsWrite";
import { requestDialer } from "@/lib/dialerStore";
import PhoneInput from "@/components/ui/phone-input";
import useContactSearch from "@/components/conversations/useContactSearch";
import { contactsOfCompany } from "@/components/conversations/companyContacts";
import { phoneExampleE164 } from "@/lib/localeDefaults";
import { useTranslation } from "@/i18n/react";

function CardSection({ title, children, defaultOpen = true, count, extra }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="panel overflow-hidden">
      <div className="flex w-full items-center justify-between gap-2 px-3.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(o => !o)}
          className="flex h-10 flex-1 items-center justify-between text-left"
        >
          <span className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
            {title}
            {typeof count === "number" && (
              <span className="font-normal text-ink-4 tabular-nums">{count}</span>
            )}
          </span>
          <ChevronDown aria-hidden="true" className={cn("mr-1 h-3.5 w-3.5 text-ink-4 transition-transform", !open && "-rotate-90")} />
        </button>
        {extra}
      </div>
      {open && <div className="space-y-3 border-t border-line px-3.5 pb-3.5 pt-3">{children}</div>}
    </section>
  );
}

function InlineField({ label, value, onChange, onBlur, type = "text", placeholder, disabled = false, rightElement, required = false }) {
  const fieldId = useId();
  return (
    <div>
      <div className="flex items-center justify-between">
        <label htmlFor={fieldId} className="mb-1 block text-[12px] font-medium text-ink-3">
          {label} {required && <span className="text-red-400" aria-hidden="true">*</span>}
        </label>
        {rightElement}
      </div>
      {type === "tel" ? (
        <PhoneInput
          id={fieldId}
          value={value || ""}
          onChange={e => {
            const v = e?.target ? e.target.value : e;
            onChange(v);
            onBlur?.(v);
          }}
          disabled={disabled}
          placeholder={placeholder || label}
          size="sm"
          className="mt-1"
        />
      ) : (
        <input
          id={fieldId}
          type={type}
          disabled={disabled}
          value={value || ""}
          onChange={e => onChange(e.target.value)}
          onBlur={e => onBlur?.(e.target.value)}
          placeholder={placeholder || label}
          className="h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-line-2 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-60"
        />
      )}
    </div>
  );
}

const businessForm = (contact) => ({
  company: contact?.company || contact?.business_name || "",
  business_name: contact?.business_name || contact?.company || "",
  job_title: contact?.job_title || contact?.designation || "",
  website: contact?.website || "",
  business_phone: contact?.business_phone || "",
  business_email: contact?.business_email || "",
  industry: contact?.industry || "",
  address: contact?.address || contact?.street_address || "",
  city: contact?.city || "",
  state: contact?.state || "",
  postal_code: contact?.postal_code || "",
  country: contact?.country || "",
});

export default function BusinessPanel({ accountId, contact, onContactUpdated, allContacts = [], contactsComplete = true, onContactsFound, onSelectContact }) {
  const { t } = useTranslation("conversations");
  const [form, setForm] = useState(() => businessForm(contact));
  useEffect(() => { setForm(businessForm(contact)); setShowBusinessDialog(false); }, [contact?.id, contact?.updated_at, contact?.company, contact?.business_name]);

  const [showBusinessDialog, setShowBusinessDialog] = useState(false);
  const [businessSearchQuery, setBusinessSearchQuery] = useState("");
  const [businessMode, setBusinessMode] = useState("existing"); // "existing" | "new"
  const [newBusinessForm, setNewBusinessForm] = useState({
    name: "",
    job_title: "",
    website: "",
    phone: "",
    email: "",
    industry: "",
    address: "",
    city: "",
    state: "",
    postal_code: "",
    country: "",
  });

  const currentCompanyName = (form.company || form.business_name || "").trim();

  // A large sub-account: the businesses and colleagues to offer come from the server.
  const { results: companyHits } = useContactSearch(accountId, businessSearchQuery, { enabled: !contactsComplete && showBusinessDialog, max: 50 });
  useEffect(() => { if (companyHits.length) onContactsFound?.(companyHits); }, [companyHits, onContactsFound]);
  useEffect(() => {
    if (contactsComplete || !currentCompanyName) return undefined;
    let alive = true;
    const timer = setTimeout(() => {
      contactsOfCompany(accountId, currentCompanyName)
        .then((list) => { if (alive) onContactsFound?.(list); })
        .catch((err) => console.warn("Team at this business:", err?.code || err?.message));
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [accountId, contactsComplete, currentCompanyName, onContactsFound]);

  // List of existing companies in account
  const existingCompanies = useMemo(() => {
    if (!allContacts || allContacts.length === 0) return [];
    const map = new Map();
    allContacts.forEach((c) => {
      const bName = (c.company || c.business_name || "").trim();
      if (!bName) return;
      const key = bName.toLowerCase();
      const item = map.get(key) || {
        name: bName,
        count: 0,
        website: c.website || "",
        phone: c.business_phone || c.phone || "",
        email: c.business_email || c.email || "",
        address: c.address || c.street_address || "",
        city: c.city || "",
        state: c.state || "",
        country: c.country || "",
        industry: c.industry || "",
      };
      item.count += 1;
      if (!item.website && c.website) item.website = c.website;
      if (!item.address && c.address) item.address = c.address;
      map.set(key, item);
    });
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [allContacts]);

  // Filtered existing companies for autocomplete / search
  const filteredExistingCompanies = useMemo(() => {
    if (!businessSearchQuery.trim()) return existingCompanies;
    const q = businessSearchQuery.trim().toLowerCase();
    return existingCompanies.filter((b) => b.name.toLowerCase().includes(q));
  }, [existingCompanies, businessSearchQuery]);

  // Colleagues belonging to this same company
  const colleagues = useMemo(() => {
    if (!currentCompanyName || !allContacts || allContacts.length === 0) return [];
    const lower = currentCompanyName.toLowerCase();
    return allContacts.filter(
      (c) => c.id !== contact?.id && (c.company || c.business_name || "").trim().toLowerCase() === lower
    );
  }, [allContacts, currentCompanyName, contact?.id]);

  const persistField = async (key, value) => {
    if (!contact?.id) return;
    try {
      const updates = { [key]: value, updated_at: new Date().toISOString() };
      // Keep company & business_name aligned
      if (key === "company") updates.business_name = value;
      if (key === "business_name") updates.company = value;
      // Keep source & contact_source aligned
      if (key === "source") updates.contact_source = value;
      if (key === "contact_source") updates.source = value;
      // Keep contact_type & status aligned
      if (key === "contact_type") updates.status = value;
      if (key === "status") updates.contact_type = value;
      if (key === "additional_emails" && Array.isArray(value)) updates.secondary_email = value[0] || "";
      if (key === "additional_phones" && Array.isArray(value)) updates.secondary_phone = value[0] || "";

      await updateContact(accountId, contact.id, updates);
      onContactUpdated?.({ ...contact, ...updates });
    } catch (err) {
      console.error("Failed to update field:", err);
    }
  };

  const handleFieldChange = (key, value) => {
    setForm(prev => {
      const next = { ...prev, [key]: value };
      if (key === "company") next.business_name = value;
      if (key === "business_name") next.company = value;
      if (key === "source") next.contact_source = value;
      if (key === "contact_source") next.source = value;
      if (key === "contact_type") next.status = value;
      if (key === "status") next.contact_type = value;
      return next;
    });
  };

  const linkExistingBusiness = async (biz) => {
    if (!contact?.id) return;
    try {
      const updates = {
        company: biz.name,
        business_name: biz.name,
        website: biz.website || form.website || "",
        business_phone: biz.phone || form.business_phone || "",
        business_email: biz.email || form.business_email || "",
        address: biz.address || form.address || "",
        city: biz.city || form.city || "",
        state: biz.state || form.state || "",
        country: biz.country || form.country || "",
        industry: biz.industry || form.industry || "",
        updated_at: new Date().toISOString(),
      };

      setForm(prev => ({ ...prev, ...updates }));
      await updateContact(accountId, contact.id, updates);
      onContactUpdated?.({ ...contact, ...updates });
      setShowBusinessDialog(false);
      setBusinessSearchQuery("");
      toast.success(t("context.toasts.linked_business", { name: biz.name }));
    } catch {
      toast.error(t("context.toasts.link_business_failed"));
    }
  };

  /* ── Create New Business & Link ────────────── */

  const createAndLinkNewBusiness = async (e) => {
    e?.preventDefault();
    if (!contact?.id) return;
    const bName = newBusinessForm.name.trim();
    if (!bName) {
      toast.error(t("context.toasts.business_name_required"));
      return;
    }

    try {
      const updates = {
        company: bName,
        business_name: bName,
        job_title: newBusinessForm.job_title || form.job_title || "",
        website: newBusinessForm.website || "",
        business_phone: newBusinessForm.phone || "",
        business_email: newBusinessForm.email || "",
        industry: newBusinessForm.industry || "",
        address: newBusinessForm.address || "",
        city: newBusinessForm.city || "",
        state: newBusinessForm.state || "",
        postal_code: newBusinessForm.postal_code || "",
        country: newBusinessForm.country || "",
        updated_at: new Date().toISOString(),
      };

      setForm(prev => ({ ...prev, ...updates }));
      await updateContact(accountId, contact.id, updates);

      // Also persist to Company collection
      try {
        await createCompany(accountId, {
          name: bName,
          sub_account_id: accountId,
          ...updates,
          created_at: new Date().toISOString(),
        });
      } catch (err) {
        console.warn("Company collection save fallback:", err);
      }

      onContactUpdated?.({ ...contact, ...updates });
      setShowBusinessDialog(false);
      setNewBusinessForm({
        name: "",
        job_title: "",
        website: "",
        phone: "",
        email: "",
        industry: "",
        address: "",
        city: "",
        state: "",
        postal_code: "",
        country: "",
      });
      toast.success(t("context.toasts.business_created_linked", { name: bName }));
    } catch {
      toast.error(t("context.toasts.create_business_failed"));
    }
  };

  /* ── Unlink Business ────────────── */

  const unlinkBusiness = async () => {
    if (!contact?.id) return;
    try {
      const updates = {
        company: "",
        business_name: "",
        updated_at: new Date().toISOString(),
      };
      setForm(prev => ({ ...prev, company: "", business_name: "" }));
      await updateContact(accountId, contact.id, updates);
      onContactUpdated?.({ ...contact, ...updates });
      toast.success(t("context.toasts.business_unlinked"));
    } catch {
      toast.error(t("context.toasts.unlink_business_failed"));
    }
  };

  if (!contact) return null;
  const businessInitials = currentCompanyName ? currentCompanyName.slice(0, 2).toUpperCase() : "";

  return (
    <div className="p-3" data-testid="business-panel">
          <div className="space-y-3">
            {currentCompanyName ? (
              /* Case A: Business IS associated */
              <>
                {/* Business Banner Card */}
                <div className="p-3 rounded-xl border border-primary/20 bg-primary/5 dark:bg-primary/10 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary font-semibold text-xs flex items-center justify-center flex-shrink-0">
                        {businessInitials || <Building2 aria-hidden="true" className="w-4 h-4" />}
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-xs font-semibold text-foreground truncate">{currentCompanyName}</h4>
                        <span className="text-[10px] text-emerald-400 dark:text-emerald-400 font-semibold flex items-center gap-1">
                          <CheckCircle2 aria-hidden="true" className="w-2.5 h-2.5" /> {t("context.business.linked")}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => { setShowBusinessDialog(true); setBusinessMode("existing"); }}
                        className="px-2 py-1 bg-card hover:bg-muted text-foreground text-[10px] font-semibold border border-border rounded-lg transition-colors cursor-pointer"
                        title={t("context.business.change_linked")}
                      >
                        {t("context.business.change")}
                      </button>
                      <button aria-label={t("context.business.unlink")}
                        type="button"
                        onClick={unlinkBusiness}
                        className="p-1 hover:bg-destructive/10 text-muted-foreground hover:text-destructive rounded-lg transition-colors cursor-pointer"
                        title={t("context.business.unlink")}
                      >
                        <Unlink aria-hidden="true" className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  {form.website && (
                    <a
                      href={form.website.startsWith("http") ? form.website : `https://${form.website}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline font-medium truncate"
                    >
                      <Globe aria-hidden="true" className="w-3 h-3" />
                      {form.website.replace(/^https?:\/\//, "")}
                      <ExternalLink aria-hidden="true" className="w-2.5 h-2.5 ml-0.5 opacity-60" />
                    </a>
                  )}
                </div>

                {/* Editable Business Details Card */}
                <CardSection title={t("context.business.information")} defaultOpen={true}>
                  <InlineField
                    label={t("context.business.fields.company")}
                    value={form.company}
                    onChange={v => handleFieldChange("company", v)}
                    onBlur={v => persistField("company", v)}
                  />
                  <InlineField
                    label={t("context.business.fields.job_title")}
                    value={form.job_title}
                    onChange={v => handleFieldChange("job_title", v)}
                    onBlur={v => persistField("job_title", v)}
                    placeholder={t("context.business.job_title_placeholder")}
                  />
                  <InlineField
                    label={t("context.business.fields.website")}
                    value={form.website}
                    onChange={v => handleFieldChange("website", v)}
                    onBlur={v => persistField("website", v)}
                    placeholder="https://company.com"
                  />
                  <InlineField
                    label={t("context.business.fields.phone")}
                    value={form.business_phone}
                    onChange={v => handleFieldChange("business_phone", v)}
                    onBlur={v => persistField("business_phone", v)}
                    placeholder={phoneExampleE164()}
                    type="tel"
                    rightElement={
                      form.business_phone ? (
                        <button
                          type="button"
                          onClick={() => requestDialer(form.business_phone, true)}
                          className="text-[10px] text-emerald-400 hover:underline flex items-center gap-0.5 cursor-pointer"
                        >
                          <Phone className="w-2.5 h-2.5" /> {t("context.call")}
                        </button>
                      ) : null
                    }
                  />
                  <InlineField
                    label={t("context.business.fields.email")}
                    value={form.business_email}
                    onChange={v => handleFieldChange("business_email", v)}
                    onBlur={v => persistField("business_email", v)}
                    placeholder="contact@company.com"
                    type="email"
                  />
                  <InlineField
                    label={t("context.business.fields.industry")}
                    value={form.industry}
                    onChange={v => handleFieldChange("industry", v)}
                    onBlur={v => persistField("industry", v)}
                    placeholder={t("context.business.industry_placeholder")}
                  />
                  <InlineField
                    label={t("context.business.fields.address")}
                    value={form.address}
                    onChange={v => handleFieldChange("address", v)}
                    onBlur={v => persistField("address", v)}
                    placeholder={t("context.business.address_placeholder")}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <InlineField
                      label={t("context.business.fields.city")}
                      value={form.city}
                      onChange={v => handleFieldChange("city", v)}
                      onBlur={v => persistField("city", v)}
                    />
                    <InlineField
                      label={t("context.business.fields.state")}
                      value={form.state}
                      onChange={v => handleFieldChange("state", v)}
                      onBlur={v => persistField("state", v)}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <InlineField
                      label={t("context.business.fields.postal_code")}
                      value={form.postal_code}
                      onChange={v => handleFieldChange("postal_code", v)}
                      onBlur={v => persistField("postal_code", v)}
                    />
                    <InlineField
                      label={t("context.business.fields.country")}
                      value={form.country}
                      onChange={v => handleFieldChange("country", v)}
                      onBlur={v => persistField("country", v)}
                    />
                  </div>
                </CardSection>

                {/* Colleagues at this Business */}
                <CardSection
                  title={t("context.business.team")}
                  count={colleagues.length}
                  defaultOpen={true}
                >
                  {colleagues.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground italic py-1">
                      {t("context.business.no_colleagues", { name: currentCompanyName })}
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {colleagues.map((c) => {
                        const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || t("context.business.colleague");
                        const cInitials = cName.split(/\s+/).map((n) => n[0]).join("").slice(0, 2).toUpperCase();
                        return (
                          <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                            key={c.id}
                            onClick={() => onSelectContact?.(c)}
                            className="flex items-center justify-between p-2 rounded-lg border border-border hover:border-primary/50 hover:bg-muted/50 transition cursor-pointer group"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <div className="w-6 h-6 rounded-full bg-blue-500/15 dark:bg-blue-950 text-blue-300 dark:text-blue-300 text-[10px] font-semibold flex items-center justify-center flex-shrink-0">
                                {cInitials}
                              </div>
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-foreground truncate group-hover:text-primary transition-colors">
                                  {cName}
                                </p>
                                {c.job_title && (
                                  <p className="text-[10px] text-muted-foreground truncate">{c.job_title}</p>
                                )}
                              </div>
                            </div>
                            <span className="text-[10px] text-primary font-semibold opacity-0 group-hover:opacity-100 transition-opacity">
                              {t("context.business.chat")}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardSection>
              </>
            ) : (
              /* Case B: NO Business Associated Empty State */
              <div className="rounded-xl border border-dashed border-border bg-card p-6 text-center space-y-3">
                <div className="w-10 h-10 rounded-xl bg-muted flex items-center justify-center mx-auto text-muted-foreground">
                  <Building2 aria-hidden="true" className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-foreground">{t("context.business.none_title")}</h4>
                  <p className="text-[11px] text-muted-foreground mt-1 max-w-xs mx-auto">
                    {t("context.business.none_body")}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => { setShowBusinessDialog(true); setBusinessMode("existing"); }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-primary-foreground rounded-lg text-xs font-semibold hover:bg-primary/90 transition-colors cursor-pointer"
                >
                  <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                  {t("context.business.add")}
                </button>
              </div>
            )}

            {/* Link / Add Business Drawer / Dialog */}
            {showBusinessDialog && (
              <div className="rounded-xl border border-border bg-card p-3.5 space-y-3 shadow-md animate-in fade-in-50 duration-150">
                <div className="flex items-center justify-between border-b border-border pb-2">
                  <span className="text-xs font-semibold text-foreground">
                    {currentCompanyName ? t("context.business.change_business") : t("context.business.add")}
                  </span>
                  <button aria-label={t("common:actions.close")}
                    type="button"
                    onClick={() => setShowBusinessDialog(false)}
                    className="p-0.5 hover:bg-muted rounded text-muted-foreground"
                  >
                    <X aria-hidden="true" className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Switcher Mode: Link Existing vs Create New */}
                <div className="grid grid-cols-2 p-0.5 bg-muted rounded-lg text-[10px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setBusinessMode("existing")}
                    className={cn(
                      "py-1 rounded-md transition-colors",
                      businessMode === "existing" ? "bg-card text-foreground" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {t("context.business.select_existing")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBusinessMode("new")}
                    className={cn(
                      "py-1 rounded-md transition-colors",
                      businessMode === "new" ? "bg-card text-foreground" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {t("context.business.create_new")}
                  </button>
                </div>

                {businessMode === "existing" ? (
                  /* Option 1: Select Existing Business */
                  <div className="space-y-2">
                    <div className="relative">
                      <Search aria-hidden="true" className="w-3 h-3 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        autoFocus
                        value={businessSearchQuery}
                        onChange={e => setBusinessSearchQuery(e.target.value)}
                        placeholder={t("context.business.search_companies")}
                        className="w-full pl-7 pr-3 py-1.5 bg-background border border-input rounded-lg text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary"
                      />
                    </div>

                    <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                      {filteredExistingCompanies.length === 0 ? (
                        <div className="text-center py-4 text-[11px] text-muted-foreground">
                          {existingCompanies.length === 0
                            ? (contactsComplete ? t("context.business.no_companies") : t("context.business.type_to_find"))
                            : t("context.business.no_companies_match")}
                          <button
                            type="button"
                            onClick={() => {
                              setBusinessMode("new");
                              setNewBusinessForm(prev => ({ ...prev, name: businessSearchQuery }));
                            }}
                            className="block mx-auto mt-1.5 text-primary font-semibold hover:underline"
                          >
                            {t("context.business.create_named", { name: businessSearchQuery || t("context.business.new_business") })}
                          </button>
                        </div>
                      ) : (
                        filteredExistingCompanies.map((b) => (
                          <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                            key={b.name}
                            onClick={() => linkExistingBusiness(b)}
                            className="flex items-center justify-between p-2 rounded-lg border border-border/80 hover:border-primary/50 hover:bg-muted/60 transition-colors cursor-pointer group"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-foreground truncate group-hover:text-primary">
                                {b.name}
                              </p>
                              <p className="text-[10px] text-muted-foreground">
                                {t("context.business.contact_count", { count: b.count })} {b.industry ? `• ${b.industry}` : ""}
                              </p>
                            </div>
                            <span className="text-[10px] text-primary font-semibold">{t("context.business.link")}</span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                ) : (
                  /* Option 2: Create New Business Form */
                  <form onSubmit={createAndLinkNewBusiness} className="space-y-2.5">
                    <div>
                      <label className="text-[10px] font-semibold text-foreground block mb-0.5">
                        {t("context.business.fields.name")} <span className="text-red-500">*</span>
                      </label>
                      <input
                        required
                        autoFocus
                        value={newBusinessForm.name}
                        onChange={e => setNewBusinessForm(prev => ({ ...prev, name: e.target.value }))}
                        placeholder={t("context.business.name_placeholder")}
                        className="w-full px-2.5 py-1.5 bg-background border border-input rounded-lg text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] font-medium text-muted-foreground block mb-0.5">{t("context.business.contact_role")}</label>
                        <input
                          value={newBusinessForm.job_title}
                          onChange={e => setNewBusinessForm(prev => ({ ...prev, job_title: e.target.value }))}
                          placeholder={t("context.business.role_placeholder")}
                          className="w-full px-2 py-1 bg-background border border-input rounded-md text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-medium text-muted-foreground block mb-0.5">{t("context.business.fields.website_short")}</label>
                        <input
                          value={newBusinessForm.website}
                          onChange={e => setNewBusinessForm(prev => ({ ...prev, website: e.target.value }))}
                          placeholder="https://..."
                          className="w-full px-2 py-1 bg-background border border-input rounded-md text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] font-medium text-muted-foreground block mb-0.5">{t("context.business.fields.phone")}</label>
                        <PhoneInput
                          value={newBusinessForm.phone}
                          onChange={e => setNewBusinessForm(prev => ({ ...prev, phone: e.target.value }))}
                          placeholder="555…"
                          size="sm"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-medium text-muted-foreground block mb-0.5">{t("context.business.fields.industry_short")}</label>
                        <input
                          value={newBusinessForm.industry}
                          onChange={e => setNewBusinessForm(prev => ({ ...prev, industry: e.target.value }))}
                          placeholder={t("context.business.industry_short_placeholder")}
                          className="w-full px-2 py-1 bg-background border border-input rounded-md text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-border">
                      <button
                        type="button"
                        onClick={() => setShowBusinessDialog(false)}
                        className="px-2.5 py-1 text-[11px] font-medium border border-border rounded-md hover:bg-muted text-foreground"
                      >
                        {t("common:actions.cancel")}
                      </button>
                      <button
                        type="submit"
                        className="px-3 py-1 bg-primary text-primary-foreground text-[11px] font-semibold rounded-md hover:bg-primary/90"
                      >
                        {t("context.business.save_link")}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>
    </div>
  );
}
