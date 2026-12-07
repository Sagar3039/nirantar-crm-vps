import { BRAND } from "@/lib/brand";
import { useState, useEffect } from "react";
import { toast } from "sonner";
import { Copy, Check, Loader2, ChevronDown, Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { COUNTRIES, TIMEZONES, normalizeTimezone } from "@/utils/countries";
import { writeAgency } from "@/lib/tenancyWrites";
import { readAgency } from "@/lib/tenancyWrites";
import { PageHeader, PageTabs, Section, EmptyState } from "@/components/app/kit";
import MobileAppSettings from "@/components/settings/agency/MobileAppSettings";
import { useTranslation } from "@/i18n/react";

// Convert 2-letter country code to flag emoji
function getCountryFlag(countryCode) {
  if (!countryCode || countryCode.length !== 2) return "🌐";
  try {
    return countryCode
      .toUpperCase()
      .split("")
      .map((char) => String.fromCodePoint(127397 + char.charCodeAt(0)))
      .join("");
  } catch {
    return "🌐";
  }
}

const BUSINESS_CATEGORIES = [
  "Business Coaching and Consulting",
  "Digital Marketing & Advertising Agency",
  "Real Estate & Property Management",
  "Healthcare, Dental & Medical",
  "Software & Information Technology",
  "Financial Services & Accounting",
  "Legal Services & Law Firm",
  "Automotive & Dealerships",
  "Home Services & Contracting",
  "Fitness, Health & Wellness",
  "Retail & E-Commerce",
  "Insurance & Risk Advisory",
  "Education & Coaching",
  "Hospitality & Restaurants",
  "Other"
];

const BUSINESS_NICHES = [
  "Business Broker",
  "Marketing Automation Specialist",
  "Lead Generation & Acquisition",
  "SaaS Reseller & White-Label Provider",
  "Sales Funnel Architect",
  "SEO & Content Strategy",
  "CRM Implementation & Operations",
  "Executive & Life Coaching",
  "Paid Media / Performance Marketing",
  "Web Development & Design",
  "Other"
];

const PRIMARY_USES = [
  "As a Marketing Agency to provide Services to Clients",
  "For my own single business",
  "SaaS / White Label Reselling",
  "Internal Sales & CRM operations",
  "Other"
];

/** US state names (data, the value saved; shown as is). */
const US_STATES = [
  "Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado", "Connecticut",
  "Delaware", "Florida", "Georgia", "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa",
  "Kansas", "Kentucky", "Louisiana", "Maine", "Maryland", "Massachusetts", "Michigan",
  "Minnesota", "Mississippi", "Missouri", "Montana", "Nebraska", "Nevada", "New Hampshire",
  "New Jersey", "New Mexico", "New York", "North Carolina", "North Dakota", "Ohio",
  "Oklahoma", "Oregon", "Pennsylvania", "Rhode Island", "South Carolina", "South Dakota",
  "Tennessee", "Texas", "Utah", "Vermont", "Virginia", "Washington", "West Virginia",
  "Wisconsin", "Wyoming"
];

/** The saved values above stay English; these give each one its label key (settings:agency.company.categories|niches|uses.*). */
const CATEGORY_KEYS = {
  "Business Coaching and Consulting": "coaching",
  "Digital Marketing & Advertising Agency": "marketing_agency",
  "Real Estate & Property Management": "real_estate",
  "Healthcare, Dental & Medical": "healthcare",
  "Software & Information Technology": "software",
  "Financial Services & Accounting": "finance",
  "Legal Services & Law Firm": "legal",
  "Automotive & Dealerships": "automotive",
  "Home Services & Contracting": "home_services",
  "Fitness, Health & Wellness": "fitness",
  "Retail & E-Commerce": "retail",
  "Insurance & Risk Advisory": "insurance",
  "Education & Coaching": "education",
  "Hospitality & Restaurants": "hospitality",
  "Other": "other",
};
const NICHE_KEYS = {
  "Business Broker": "broker",
  "Marketing Automation Specialist": "automation",
  "Lead Generation & Acquisition": "lead_gen",
  "SaaS Reseller & White-Label Provider": "saas_reseller",
  "Sales Funnel Architect": "funnels",
  "SEO & Content Strategy": "seo",
  "CRM Implementation & Operations": "crm",
  "Executive & Life Coaching": "coaching",
  "Paid Media / Performance Marketing": "paid_media",
  "Web Development & Design": "web",
  "Other": "other",
};
const USE_KEYS = {
  "As a Marketing Agency to provide Services to Clients": "agency",
  "For my own single business": "own_business",
  "SaaS / White Label Reselling": "saas",
  "Internal Sales & CRM operations": "internal",
  "Other": "other",
};

const EMPTY_BASIC = {
  relationship_number: "",
  name: "",
  email: "",
  phone: "",
  phone_country_code: "US",
  website: "",
  business_category: "",
  business_niche: "",
  primary_use: "",
  primary_use_detail: "",
};
const EMPTY_ADDRESS = { address: "", city: "", postal_code: "", state: "", country: "", timezone: "" };
/** Agency.company_settings.white_label - read by useAgencyBranding (agency + sub-account shells). */
const EMPTY_WHITE_LABEL = {
  app_name: "",
  portal_title: "",
  logo_light_url: "",
  logo_dark_url: "",
  favicon_url: "",
  primary_color: "",
  support_email: "",
  white_label_domain: "",
  api_domain: "",
  privacy_policy_url: "",
  terms_conditions_url: "",
  custom_js: "",
  custom_css: "",
  session_timeout_minutes: "",
};

export default function AgencyCompanySettings({ user, activeAgencyId }) {
  const { t } = useTranslation("settings");
  const [activeTab, setActiveTab] = useState("basic");
  const [loading, setLoading] = useState(true);
  const [savingSection, setSavingSection] = useState(null);
  const [copiedRelNumber, setCopiedRelNumber] = useState(false);

  // Target agency: the agency the signed-in owner belongs to (or the one a platform admin picked).
  const effectiveAgencyId = activeAgencyId || user?.agency_id || null;

  const [basicForm, setBasicForm] = useState(EMPTY_BASIC);
  const [addressForm, setAddressForm] = useState(EMPTY_ADDRESS);
  const [whiteLabelForm, setWhiteLabelForm] = useState(EMPTY_WHITE_LABEL);
  // Last values loaded from / saved to Firestore: Discard restores these.
  const [saved, setSaved] = useState({ basic: EMPTY_BASIC, address: EMPTY_ADDRESS, white_label: EMPTY_WHITE_LABEL, company_settings: {} });
  const [loadError, setLoadError] = useState("");

  // Load agency data. Firestore is the only source: nothing is cached in the browser any more.
  useEffect(() => {
    let isMounted = true;
    async function loadData() {
      setLoading(true);
      setLoadError("");
      try {
        localStorage.removeItem("nirantar_agency_company_profile"); // old "local configuration" cache
      } catch { /* storage unavailable */ }
      if (!effectiveAgencyId) {
        setLoading(false);
        return;
      }
      try {
        const agency = await readAgency(effectiveAgencyId);
        if (!isMounted) return;
        const data = agency || {};
        const cs = data.company_settings || {};
        const basic = {
          ...EMPTY_BASIC,
          name: data.name || data.company_name || "",
          email: data.email || data.company_email || "",
          phone: data.phone || data.company_phone || "",
          website: data.website || "",
          relationship_number: data.relationship_number || "",
          ...(cs.basic || {}),
        };
        const address = {
          ...EMPTY_ADDRESS,
          address: data.address || "",
          city: data.city || "",
          state: data.state || "",
          country: data.country || "",
          postal_code: data.postal_code || data.zip || "",
          timezone: data.timezone ? normalizeTimezone(data.timezone) : "",
          ...(cs.address || {}),
        };
        const whiteLabel = { ...EMPTY_WHITE_LABEL, ...(cs.white_label || {}) };
        if (!whiteLabel.app_name && whiteLabel.portal_title) whiteLabel.app_name = whiteLabel.portal_title;
        setBasicForm(basic);
        setAddressForm(address);
        setWhiteLabelForm(whiteLabel);
        setSaved({ basic, address, white_label: whiteLabel, company_settings: cs });
      } catch (error) {
        console.warn("Could not fetch agency profile from Firestore:", error);
        if (isMounted) setLoadError(error.message || t("agency.company.load_failed"));
      } finally {
        if (isMounted) setLoading(false);
      }
    }
    loadData();
    return () => { isMounted = false; };
  }, [effectiveAgencyId]);

  // Persist one section to Agency/{id}. A failed write is reported as an error, never as "saved".
  const saveSection = async (sectionKey, value) => {
    if (!effectiveAgencyId) {
      toast.error(t("agency.company.no_agency_toast"));
      return;
    }
    setSavingSection(sectionKey);
    try {
      const companySettings = { ...saved.company_settings, [sectionKey]: value };
      const patch = { company_settings: companySettings, updated_at: new Date().toISOString() };
      if (sectionKey === "basic") {
        Object.assign(patch, { name: value.name, phone: value.phone, email: value.email, website: value.website });
      }
      if (sectionKey === "address") {
        Object.assign(patch, {
          address: value.address, city: value.city, state: value.state,
          country: value.country, timezone: value.timezone, postal_code: value.postal_code,
        });
      }
      await writeAgency(effectiveAgencyId, patch, { label: t("agency.company.write_label") });
      setSaved((prev) => ({ ...prev, [sectionKey]: value, company_settings: companySettings }));
      toast.success(t("agency.company.saved"));
    } catch (err) {
      console.error("Save error:", err);
      toast.error(
        err?.code === "permission-denied"
          ? t("agency.company.no_permission")
          : t("agency.company.save_failed", { message: err?.message || t("agency.company.unknown_error") })
      );
    } finally {
      setSavingSection(null);
    }
  };

  // Copy Relationship Number
  const handleCopyRelationshipNumber = () => {
    navigator.clipboard.writeText(basicForm.relationship_number);
    setCopiedRelNumber(true);
    toast.success(t("agency.company.rel_copied"));
    setTimeout(() => setCopiedRelNumber(false), 2000);
  };

  const handleSaveBasic = () => {
    if (!basicForm.name.trim()) {
      toast.error(t("agency.company.name_required"));
      return;
    }
    if (!basicForm.email.trim()) {
      toast.error(t("agency.company.email_required"));
      return;
    }
    saveSection("basic", basicForm);
  };

  const handleSaveAddress = () => {
    if (!addressForm.address.trim()) {
      toast.error(t("agency.company.address_required"));
      return;
    }
    saveSection("address", addressForm);
  };

  const isHttpsUrl = (v) => !v || /^https:\/\/\S+$/i.test(v);
  const handleSaveWhiteLabel = () => {
    const wl = Object.fromEntries(Object.entries(whiteLabelForm).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));
    for (const k of ["logo_light_url", "logo_dark_url", "favicon_url", "privacy_policy_url", "terms_conditions_url"]) {
      if (wl[k] && !isHttpsUrl(wl[k])) {
        toast.error(t("agency.company.urls_https"));
        return;
      }
    }
    if (wl.primary_color && !/^#[0-9a-f]{6}$/i.test(wl.primary_color)) {
      toast.error(t("agency.company.color_invalid"));
      return;
    }
    wl.portal_title = wl.app_name || "";
    saveSection("white_label", wl);
  };

  const dirty = (key, form) => JSON.stringify(form) !== JSON.stringify(saved[key]);

  const tabs = [
    { key: "basic", label: t("agency.company.tab_general") },
    { key: "whitelabel", label: t("agency.company.tab_white_label") },
  ];

  const header = (
    <PageHeader
      title={t("agency.company.title")}
      description={t("agency.company.description")}
    >
      <PageTabs items={tabs} value={activeTab} onChange={setActiveTab} />
    </PageHeader>
  );

  if (loading) {
    return (
      <>
        {header}
        <Section>
          <p className="flex items-center justify-center gap-2 py-10 text-[13px] text-ink-3">
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
            {t("agency.company.loading")}
          </p>
        </Section>
      </>
    );
  }

  if (!effectiveAgencyId || loadError) {
    return (
      <>
        {header}
        <Section>
          <EmptyState
            icon={Building2}
            title={loadError ? t("agency.company.load_failed_title") : t("agency.common.no_agency_title")}
            body={loadError ? t("agency.company.load_failed_body", { error: loadError }) : t("agency.company.no_agency_body")}
          />
        </Section>
      </>
    );
  }

  const savingLabel =(key, idle) => (savingSection === key ? t("common:status.saving") : idle);

  return (
    <>
      {header}

      {/* ===================== GENERAL ===================== */}
      {activeTab === "basic" && (
        <>
          <Section
            flush
            title={t("agency.company.details_title")}
            description={t("agency.company.details_description")}
            actions={basicForm.relationship_number ? (
              <div className="flex items-center gap-1.5 rounded-lg border border-line bg-surface-2 py-1 pl-2.5 pr-1 text-[12px]">
                <span className="text-ink-3">{t("agency.company.rel_no")}</span>
                <span className="font-mono text-ink">{basicForm.relationship_number}</span>
                <button
                  type="button"
                  onClick={handleCopyRelationshipNumber}
                  className="grid h-6 w-6 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-4 hover:text-ink"
                  aria-label={t("agency.company.rel_copy")}
                  title={t("agency.company.rel_copy")}
                >
                  {copiedRelNumber ? <Check aria-hidden="true" className="h-3.5 w-3.5 text-emerald-400" /> : <Copy aria-hidden="true" className="h-3.5 w-3.5" />}
                </button>
              </div>
            ) : null}
          >
            <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
              <Field id="co-name" label={t("agency.company.name")} required className="sm:col-span-2">
                <Input
                  id="co-name"
                  name="organization"
                  autoComplete="organization"
                  value={basicForm.name}
                  onChange={(e) => setBasicForm((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder={t("agency.company.name_placeholder")}
                />
              </Field>

              <Field id="co-email" label={t("agency.company.email")} required>
                <Input
                  id="co-email"
                  type="email"
                  name="email"
                  autoComplete="email"
                  spellCheck={false}
                  value={basicForm.email}
                  onChange={(e) => setBasicForm((prev) => ({ ...prev, email: e.target.value }))}
                  placeholder="info@company.example"
                />
              </Field>

              <Field id="co-phone" label={t("agency.company.phone")}>
                <div className="flex h-9 items-center rounded-lg border border-line-2 bg-surface-1 transition-[border-color,box-shadow] hover:border-line-3 focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25">
                  <span aria-hidden="true" className="select-none pl-2.5 text-[14px]">{getCountryFlag(basicForm.phone_country_code)}</span>
                  <label htmlFor="co-phone-country" className="sr-only">{t("agency.company.country_code")}</label>
                  <select
                    id="co-phone-country"
                    value={basicForm.phone_country_code}
                    onChange={(e) => setBasicForm((prev) => ({ ...prev, phone_country_code: e.target.value }))}
                    className="h-full cursor-pointer bg-transparent pl-1.5 pr-1 text-[13px] text-ink-2 focus:outline-none"
                  >
                    {COUNTRIES.map((c) => (
                      <option key={c.code} value={c.code}>
                        +{c.dialCode} ({c.code})
                      </option>
                    ))}
                  </select>
                  <span aria-hidden="true" className="mx-1.5 h-5 w-px shrink-0 bg-line-2" />
                  <input
                    id="co-phone"
                    type="tel"
                    name="tel-national"
                    autoComplete="tel-national"
                    value={basicForm.phone}
                    onChange={(e) => setBasicForm((prev) => ({ ...prev, phone: e.target.value }))}
                    placeholder="73194 09841"
                    className="h-full w-full min-w-0 rounded-r-lg border-0 bg-transparent pr-3 text-[13.5px] text-ink placeholder:text-ink-4 focus:outline-none"
                  />
                </div>
              </Field>

              <Field id="co-website" label={t("agency.company.website")} className="sm:col-span-2">
                <Input
                  id="co-website"
                  type="url"
                  name="url"
                  autoComplete="url"
                  spellCheck={false}
                  value={basicForm.website}
                  onChange={(e) => setBasicForm((prev) => ({ ...prev, website: e.target.value }))}
                  placeholder="https://company.example"
                />
              </Field>

              <Field id="co-category" label={t("agency.company.category")} required>
                <NativeSelect
                  id="co-category"
                  value={basicForm.business_category}
                  onChange={(e) => setBasicForm((prev) => ({ ...prev, business_category: e.target.value }))}
                >
                  {BUSINESS_CATEGORIES.map((cat) => <option key={cat} value={cat}>{t(`agency.company.categories.${CATEGORY_KEYS[cat]}`)}</option>)}
                </NativeSelect>
              </Field>

              <Field id="co-niche" label={t("agency.company.niche")} required>
                <NativeSelect
                  id="co-niche"
                  value={basicForm.business_niche}
                  onChange={(e) => setBasicForm((prev) => ({ ...prev, business_niche: e.target.value }))}
                >
                  {BUSINESS_NICHES.map((niche) => <option key={niche} value={niche}>{t(`agency.company.niches.${NICHE_KEYS[niche]}`)}</option>)}
                </NativeSelect>
              </Field>

              <Field id="co-use" label={t("agency.company.main_use", { brand: BRAND.name })}>
                <NativeSelect
                  id="co-use"
                  value={basicForm.primary_use}
                  onChange={(e) => setBasicForm((prev) => ({ ...prev, primary_use: e.target.value }))}
                >
                  {PRIMARY_USES.map((u) => <option key={u} value={u}>{t(`agency.company.uses.${USE_KEYS[u]}`)}</option>)}
                </NativeSelect>
              </Field>

              <Field id="co-use-detail" label={t("agency.company.tell_more")} hint={t("common:status.optional")}>
                <Input
                  id="co-use-detail"
                  value={basicForm.primary_use_detail}
                  onChange={(e) => setBasicForm((prev) => ({ ...prev, primary_use_detail: e.target.value }))}
                  placeholder={t("agency.company.tell_more_placeholder")}
                />
              </Field>
            </div>
            <SaveFooter>
              <Button type="button" variant="ghost" size="sm" disabled={!dirty("basic", basicForm)} onClick={() => setBasicForm(saved.basic)}>
                {t("agency.company.discard")}
              </Button>
              <Button type="button" size="sm" onClick={handleSaveBasic} disabled={savingSection === "basic"}>
                {savingSection === "basic" && <Loader2 aria-hidden="true" className="animate-spin" />}
                {savingLabel("basic", t("agency.company.save_details"))}
              </Button>
            </SaveFooter>
          </Section>

          <Section flush title={t("agency.company.address_title")} description={t("agency.company.address_description")}>
            <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
              <Field id="co-address" label={t("agency.company.street")} required className="sm:col-span-2">
                <Input
                  id="co-address"
                  name="street-address"
                  autoComplete="street-address"
                  value={addressForm.address}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, address: e.target.value }))}
                  placeholder={t("agency.company.street_placeholder")}
                />
              </Field>

              <Field id="co-city" label={t("agency.company.city")} required>
                <Input
                  id="co-city"
                  name="address-level2"
                  autoComplete="address-level2"
                  value={addressForm.city}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, city: e.target.value }))}
                  placeholder={t("agency.company.city")}
                />
              </Field>

              <Field id="co-postal" label={t("agency.company.postal")} required>
                <Input
                  id="co-postal"
                  name="postal-code"
                  autoComplete="postal-code"
                  value={addressForm.postal_code}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, postal_code: e.target.value }))}
                  placeholder={t("agency.company.postal")}
                />
              </Field>

              <Field id="co-state" label={t("agency.company.state")} required>
                <NativeSelect
                  id="co-state"
                  autoComplete="address-level1"
                  value={addressForm.state}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, state: e.target.value }))}
                >
                  {US_STATES.map((st) => <option key={st} value={st}>{st}</option>)}
                </NativeSelect>
              </Field>

              <Field id="co-country" label={t("agency.company.country")} required>
                <NativeSelect
                  id="co-country"
                  autoComplete="country-name"
                  value={addressForm.country}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, country: e.target.value }))}
                >
                  {COUNTRIES.map((cntry) => <option key={cntry.code} value={cntry.name}>{cntry.name}</option>)}
                </NativeSelect>
              </Field>

              <Field id="co-timezone" label={t("agency.company.timezone")} required className="sm:col-span-2">
                <NativeSelect
                  id="co-timezone"
                  value={addressForm.timezone}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, timezone: e.target.value }))}
                >
                  <option value="">{t("agency.company.timezone_select")}</option>
                  {TIMEZONES.map((tz) => <option key={tz.value} value={tz.value}>{tz.label}</option>)}
                </NativeSelect>
              </Field>
            </div>
            <SaveFooter>
              <Button type="button" variant="ghost" size="sm" disabled={!dirty("address", addressForm)} onClick={() => setAddressForm(saved.address)}>
                {t("agency.company.discard")}
              </Button>
              <Button type="button" size="sm" onClick={handleSaveAddress} disabled={savingSection === "address"}>
                {savingSection === "address" && <Loader2 aria-hidden="true" className="animate-spin" />}
                {savingLabel("address", t("agency.company.save_address"))}
              </Button>
            </SaveFooter>
          </Section>

        </>
      )}

      {/* ===================== WHITE LABEL ===================== */}
      {activeTab === "whitelabel" && (
        <>
          <Section flush title={t("agency.company.branding_title")} description={t("agency.company.branding_description")}>
            <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
              <Field id="wl-logo-light" label={t("agency.company.logo_light")} hint={t("agency.company.logo_light_hint")} className="sm:col-span-2">
                <Input
                  id="wl-logo-light"
                  type="url"
                  spellCheck={false}
                  value={whiteLabelForm.logo_light_url}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, logo_light_url: e.target.value }))}
                  placeholder="https://company.example/logo-light.png"
                />
              </Field>
              <Field id="wl-logo-dark" label={t("agency.company.logo_dark")}>
                <Input
                  id="wl-logo-dark"
                  type="url"
                  spellCheck={false}
                  value={whiteLabelForm.logo_dark_url}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, logo_dark_url: e.target.value }))}
                  placeholder="https://company.example/logo-dark.png"
                />
              </Field>
              <Field id="wl-favicon" label={t("agency.company.favicon")}>
                <Input
                  id="wl-favicon"
                  type="url"
                  spellCheck={false}
                  value={whiteLabelForm.favicon_url}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, favicon_url: e.target.value }))}
                  placeholder="https://company.example/favicon.ico"
                />
              </Field>
              <Field id="wl-app-name" label={t("agency.company.app_name")} hint={t("agency.company.app_name_hint", { brand: BRAND.name })}>
                <Input
                  id="wl-app-name"
                  maxLength={40}
                  value={whiteLabelForm.app_name}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, app_name: e.target.value }))}
                  placeholder={t("agency.company.app_name_placeholder")}
                />
              </Field>
              <Field id="wl-color" label={t("agency.company.accent")} hint={t("agency.company.accent_hint")}>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label={t("agency.company.accent_pick")}
                    value={/^#[0-9a-f]{6}$/i.test(whiteLabelForm.primary_color || "") ? whiteLabelForm.primary_color : "#2563eb"}
                    onChange={(e) => setWhiteLabelForm((p) => ({ ...p, primary_color: e.target.value }))}
                    className="h-9 w-10 flex-shrink-0 cursor-pointer rounded-lg border border-line-2 bg-surface-1 p-1"
                  />
                  <Input
                    id="wl-color"
                    spellCheck={false}
                    value={whiteLabelForm.primary_color}
                    onChange={(e) => setWhiteLabelForm((p) => ({ ...p, primary_color: e.target.value }))}
                    placeholder="#2563EB"
                    className="font-mono"
                  />
                </div>
              </Field>
              <Field id="wl-support" label={t("agency.company.support_email")}>
                <Input
                  id="wl-support"
                  type="email"
                  autoComplete="email"
                  spellCheck={false}
                  value={whiteLabelForm.support_email}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, support_email: e.target.value }))}
                  placeholder="support@company.example"
                />
              </Field>
            </div>
          </Section>

          <Section flush title={t("agency.company.domains_title")} description={t("agency.company.domains_description")}>
            <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
              <Field id="wl-app-domain" label={t("agency.company.app_domain")} hint={t("agency.company.app_domain_hint")}>
                <Input
                  id="wl-app-domain"
                  spellCheck={false}
                  value={whiteLabelForm.white_label_domain}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, white_label_domain: e.target.value }))}
                  placeholder="app.youragency.com"
                />
              </Field>
              <Field id="wl-api-domain" label={t("agency.company.api_domain")} hint={t("agency.company.api_domain_hint")}>
                <Input
                  id="wl-api-domain"
                  spellCheck={false}
                  value={whiteLabelForm.api_domain}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, api_domain: e.target.value }))}
                  placeholder="link.youragency.com"
                />
              </Field>
            </div>
          </Section>

          <Section flush title={t("agency.company.policies_title")} description={t("agency.company.policies_description")}>
            <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
              <Field id="wl-privacy" label={t("agency.company.privacy_url")}>
                <Input
                  id="wl-privacy"
                  type="url"
                  spellCheck={false}
                  value={whiteLabelForm.privacy_policy_url}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, privacy_policy_url: e.target.value }))}
                  placeholder="https://youragency.com/privacy"
                />
              </Field>
              <Field id="wl-terms" label={t("agency.company.terms_url")}>
                <Input
                  id="wl-terms"
                  type="url"
                  spellCheck={false}
                  value={whiteLabelForm.terms_conditions_url}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, terms_conditions_url: e.target.value }))}
                  placeholder="https://youragency.com/terms"
                />
              </Field>
            </div>
          </Section>

          <Section flush title={t("agency.company.advanced_title")} description={t("agency.company.advanced_description")}>
            <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
              <Field id="wl-session-timeout" label={t("agency.company.session_timeout")} hint={t("agency.company.session_timeout_hint")}>
                <Input
                  id="wl-session-timeout"
                  type="number"
                  min="15"
                  max="1440"
                  value={whiteLabelForm.session_timeout_minutes}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, session_timeout_minutes: e.target.value }))}
                  placeholder="60"
                />
              </Field>
              <div className="sm:col-span-2 space-y-4">
                <Field id="wl-custom-css" label={t("agency.company.custom_css")} hint={t("agency.company.custom_css_hint")}>
                  <textarea
                    id="wl-custom-css"
                    rows={3}
                    spellCheck={false}
                    value={whiteLabelForm.custom_css}
                    onChange={(e) => setWhiteLabelForm((p) => ({ ...p, custom_css: e.target.value }))}
                    placeholder={t("agency.company.custom_css_placeholder")}
                    className="w-full rounded-lg border border-line-2 bg-surface-1 p-2.5 font-mono text-[12.5px] text-ink placeholder:text-ink-4 focus:outline-none focus:ring-2 focus:ring-primary/40 resize-y"
                  />
                </Field>
                <Field id="wl-custom-js" label={t("agency.company.custom_js")} hint={t("agency.company.custom_js_hint")}>
                  <textarea
                    id="wl-custom-js"
                    rows={3}
                    spellCheck={false}
                    value={whiteLabelForm.custom_js}
                    onChange={(e) => setWhiteLabelForm((p) => ({ ...p, custom_js: e.target.value }))}
                    placeholder={t("agency.company.custom_js_placeholder")}
                    className="w-full rounded-lg border border-line-2 bg-surface-1 p-2.5 font-mono text-[12.5px] text-ink placeholder:text-ink-4 focus:outline-none focus:ring-2 focus:ring-primary/40 resize-y"
                  />
                </Field>
              </div>
            </div>

            <SaveFooter>
              <Button type="button" variant="ghost" size="sm" disabled={!dirty("white_label", whiteLabelForm)} onClick={() => setWhiteLabelForm(saved.white_label)}>
                {t("agency.company.discard")}
              </Button>
              <Button type="button" size="sm" onClick={handleSaveWhiteLabel} disabled={savingSection === "white_label"}>
                {savingSection === "white_label" && <Loader2 aria-hidden="true" className="animate-spin" />}
                {savingLabel("white_label", t("agency.company.save_white_label"))}
              </Button>
            </SaveFooter>
          </Section>
          <MobileAppSettings agencyId={effectiveAgencyId} />
        </>
      )}

    </>
  );
}

/* ---- Local form helpers (the kit has no field primitives yet) ---- */

function Field({ id, label, required, hint, className, children }) {
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-[12.5px] font-medium text-ink-2">
        {label}
        {required && <span aria-hidden="true" className="ml-0.5 text-ink-4">*</span>}
      </label>
      {children}
      {hint && <p className="mt-1.5 text-[12px] text-ink-3">{hint}</p>}
    </div>
  );
}

function NativeSelect({ className, children, ...props }) {
  return (
    <div className="relative">
      <select
        {...props}
        className={`h-9 w-full cursor-pointer appearance-none rounded-lg border border-line-2 bg-surface-1 pl-3 pr-8 text-[13.5px] text-ink transition-[border-color,box-shadow] hover:border-line-3 focus-visible:border-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 ${className || ""}`}
      >
        {children}
      </select>
      <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2.5 top-2.5 h-4 w-4 text-ink-4" />
    </div>
  );
}

function SaveFooter({ children }) {
  return <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{children}</div>;
}
