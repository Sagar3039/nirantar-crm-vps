import { BRAND } from "@/lib/brand";
import { useState, useEffect } from "react";
import { toast } from "sonner";
import { Copy, Check, Loader2, ChevronDown, Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { COUNTRIES, TIMEZONES, normalizeTimezone } from "@/utils/countries";
import { doc, getDoc } from "firebase/firestore";
import { writeAgency } from "@/lib/tenancyWrites";
import { db } from "@/lib/firebase";
import { PageHeader, PageTabs, Section, EmptyState } from "@/components/app/kit";
import MobileAppSettings from "@/components/settings/agency/MobileAppSettings";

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
        const snap = await getDoc(doc(db, "Agency", effectiveAgencyId));
        if (!isMounted) return;
        const data = snap.exists() ? snap.data() : {};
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
        if (isMounted) setLoadError(error.message || "Could not load your company settings.");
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
      toast.error("No agency is selected. Pick an agency first.");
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
      await writeAgency(effectiveAgencyId, patch, { label: "Company settings" });
      setSaved((prev) => ({ ...prev, [sectionKey]: value, company_settings: companySettings }));
      toast.success("Changes saved");
    } catch (err) {
      console.error("Save error:", err);
      toast.error(
        err?.code === "permission-denied"
          ? "You do not have permission to change this agency. Only the agency owner can."
          : `Could not save: ${err?.message || "unknown error"}. Try again.`
      );
    } finally {
      setSavingSection(null);
    }
  };

  // Copy Relationship Number
  const handleCopyRelationshipNumber = () => {
    navigator.clipboard.writeText(basicForm.relationship_number);
    setCopiedRelNumber(true);
    toast.success("Relationship number copied to clipboard");
    setTimeout(() => setCopiedRelNumber(false), 2000);
  };

  const handleSaveBasic = () => {
    if (!basicForm.name.trim()) {
      toast.error("Company Name is required");
      return;
    }
    if (!basicForm.email.trim()) {
      toast.error("Company Email is required");
      return;
    }
    saveSection("basic", basicForm);
  };

  const handleSaveAddress = () => {
    if (!addressForm.address.trim()) {
      toast.error("Address is required");
      return;
    }
    saveSection("address", addressForm);
  };

  const isHttpsUrl = (v) => !v || /^https:\/\/\S+$/i.test(v);
  const handleSaveWhiteLabel = () => {
    const wl = Object.fromEntries(Object.entries(whiteLabelForm).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));
    for (const k of ["logo_light_url", "logo_dark_url", "favicon_url", "privacy_policy_url", "terms_conditions_url"]) {
      if (wl[k] && !isHttpsUrl(wl[k])) {
        toast.error("Logo, favicon and policy links must be full https:// addresses.");
        return;
      }
    }
    if (wl.primary_color && !/^#[0-9a-f]{6}$/i.test(wl.primary_color)) {
      toast.error("Accent colour must be a hex value like #2563EB.");
      return;
    }
    wl.portal_title = wl.app_name || "";
    saveSection("white_label", wl);
  };

  const dirty = (key, form) => JSON.stringify(form) !== JSON.stringify(saved[key]);

  const tabs = [
    { key: "basic", label: "General" },
    { key: "whitelabel", label: "White Label" },
  ];

  const header = (
    <PageHeader
      title="Company"
      description="Your agency's details and the branding your team and clients see."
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
            Loading company settings…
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
            title={loadError ? "Could not load your company settings" : "No agency selected"}
            body={loadError ? `${loadError} Reload the page to try again.` : "Pick an agency from the agency switcher at the top of the page first."}
          />
        </Section>
      </>
    );
  }

  const savingLabel =(key, idle) => (savingSection === key ? "Saving…" : idle);

  return (
    <>
      {header}

      {/* ===================== GENERAL ===================== */}
      {activeTab === "basic" && (
        <>
          <Section
            flush
            title="Company details"
            description="Shown on invoices, emails and your client portal."
            actions={basicForm.relationship_number ? (
              <div className="flex items-center gap-1.5 rounded-lg border border-line bg-surface-2 py-1 pl-2.5 pr-1 text-[12px]">
                <span className="text-ink-3">Relationship No.</span>
                <span className="font-mono text-ink">{basicForm.relationship_number}</span>
                <button
                  type="button"
                  onClick={handleCopyRelationshipNumber}
                  className="grid h-6 w-6 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-4 hover:text-ink"
                  aria-label="Copy relationship number"
                  title="Copy relationship number"
                >
                  {copiedRelNumber ? <Check aria-hidden="true" className="h-3.5 w-3.5 text-emerald-400" /> : <Copy aria-hidden="true" className="h-3.5 w-3.5" />}
                </button>
              </div>
            ) : null}
          >
            <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
              <Field id="co-name" label="Company name" required className="sm:col-span-2">
                <Input
                  id="co-name"
                  name="organization"
                  autoComplete="organization"
                  value={basicForm.name}
                  onChange={(e) => setBasicForm((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder="e.g. Brightline Marketing"
                />
              </Field>

              <Field id="co-email" label="Company email" required>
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

              <Field id="co-phone" label="Company phone">
                <div className="flex h-9 items-center rounded-lg border border-line-2 bg-surface-1 transition-[border-color,box-shadow] hover:border-line-3 focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25">
                  <span aria-hidden="true" className="select-none pl-2.5 text-[14px]">{getCountryFlag(basicForm.phone_country_code)}</span>
                  <label htmlFor="co-phone-country" className="sr-only">Country code</label>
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

              <Field id="co-website" label="Website" className="sm:col-span-2">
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

              <Field id="co-category" label="Business category" required>
                <NativeSelect
                  id="co-category"
                  value={basicForm.business_category}
                  onChange={(e) => setBasicForm((prev) => ({ ...prev, business_category: e.target.value }))}
                >
                  {BUSINESS_CATEGORIES.map((cat) => <option key={cat} value={cat}>{cat}</option>)}
                </NativeSelect>
              </Field>

              <Field id="co-niche" label="Business niche" required>
                <NativeSelect
                  id="co-niche"
                  value={basicForm.business_niche}
                  onChange={(e) => setBasicForm((prev) => ({ ...prev, business_niche: e.target.value }))}
                >
                  {BUSINESS_NICHES.map((niche) => <option key={niche} value={niche}>{niche}</option>)}
                </NativeSelect>
              </Field>

              <Field id="co-use" label={`Main use of ${BRAND.name}`}>
                <NativeSelect
                  id="co-use"
                  value={basicForm.primary_use}
                  onChange={(e) => setBasicForm((prev) => ({ ...prev, primary_use: e.target.value }))}
                >
                  {PRIMARY_USES.map((u) => <option key={u} value={u}>{u}</option>)}
                </NativeSelect>
              </Field>

              <Field id="co-use-detail" label="Tell us more" hint="Optional">
                <Input
                  id="co-use-detail"
                  value={basicForm.primary_use_detail}
                  onChange={(e) => setBasicForm((prev) => ({ ...prev, primary_use_detail: e.target.value }))}
                  placeholder="e.g. Marketing services for clients"
                />
              </Field>
            </div>
            <SaveFooter>
              <Button type="button" variant="ghost" size="sm" disabled={!dirty("basic", basicForm)} onClick={() => setBasicForm(saved.basic)}>
                Discard
              </Button>
              <Button type="button" size="sm" onClick={handleSaveBasic} disabled={savingSection === "basic"}>
                {savingSection === "basic" && <Loader2 aria-hidden="true" className="animate-spin" />}
                {savingLabel("basic", "Save Details")}
              </Button>
            </SaveFooter>
          </Section>

          <Section flush title="Address" description="Your business address and the time zone used for reports and schedules.">
            <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
              <Field id="co-address" label="Street address" required className="sm:col-span-2">
                <Input
                  id="co-address"
                  name="street-address"
                  autoComplete="street-address"
                  value={addressForm.address}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, address: e.target.value }))}
                  placeholder="Street and number"
                />
              </Field>

              <Field id="co-city" label="City" required>
                <Input
                  id="co-city"
                  name="address-level2"
                  autoComplete="address-level2"
                  value={addressForm.city}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, city: e.target.value }))}
                  placeholder="City"
                />
              </Field>

              <Field id="co-postal" label="Postal code" required>
                <Input
                  id="co-postal"
                  name="postal-code"
                  autoComplete="postal-code"
                  value={addressForm.postal_code}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, postal_code: e.target.value }))}
                  placeholder="Postal code"
                />
              </Field>

              <Field id="co-state" label="State / region" required>
                <NativeSelect
                  id="co-state"
                  autoComplete="address-level1"
                  value={addressForm.state}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, state: e.target.value }))}
                >
                  {US_STATES.map((st) => <option key={st} value={st}>{st}</option>)}
                </NativeSelect>
              </Field>

              <Field id="co-country" label="Country" required>
                <NativeSelect
                  id="co-country"
                  autoComplete="country-name"
                  value={addressForm.country}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, country: e.target.value }))}
                >
                  {COUNTRIES.map((cntry) => <option key={cntry.code} value={cntry.name}>{cntry.name}</option>)}
                </NativeSelect>
              </Field>

              <Field id="co-timezone" label="Time zone" required className="sm:col-span-2">
                <NativeSelect
                  id="co-timezone"
                  value={addressForm.timezone}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, timezone: e.target.value }))}
                >
                  <option value="">Select a time zone</option>
                  {TIMEZONES.map((tz) => <option key={tz.value} value={tz.value}>{tz.label}</option>)}
                </NativeSelect>
              </Field>
            </div>
            <SaveFooter>
              <Button type="button" variant="ghost" size="sm" disabled={!dirty("address", addressForm)} onClick={() => setAddressForm(saved.address)}>
                Discard
              </Button>
              <Button type="button" size="sm" onClick={handleSaveAddress} disabled={savingSection === "address"}>
                {savingSection === "address" && <Loader2 aria-hidden="true" className="animate-spin" />}
                {savingLabel("address", "Save Address")}
              </Button>
            </SaveFooter>
          </Section>

        </>
      )}

      {/* ===================== WHITE LABEL ===================== */}
      {activeTab === "whitelabel" && (
        <>
          <Section flush title="Branding" description="Applied to the agency and sub-account workspaces for everyone in your agency: sidebar logo, app name in the browser tab, favicon and accent colour.">
            <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
              <Field id="wl-logo-light" label="Logo for light backgrounds" hint="320×80 px PNG or SVG with a transparent background." className="sm:col-span-2">
                <Input
                  id="wl-logo-light"
                  type="url"
                  spellCheck={false}
                  value={whiteLabelForm.logo_light_url}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, logo_light_url: e.target.value }))}
                  placeholder="https://company.example/logo-light.png"
                />
              </Field>
              <Field id="wl-logo-dark" label="Logo for dark backgrounds">
                <Input
                  id="wl-logo-dark"
                  type="url"
                  spellCheck={false}
                  value={whiteLabelForm.logo_dark_url}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, logo_dark_url: e.target.value }))}
                  placeholder="https://company.example/logo-dark.png"
                />
              </Field>
              <Field id="wl-favicon" label="Favicon">
                <Input
                  id="wl-favicon"
                  type="url"
                  spellCheck={false}
                  value={whiteLabelForm.favicon_url}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, favicon_url: e.target.value }))}
                  placeholder="https://company.example/favicon.ico"
                />
              </Field>
              <Field id="wl-app-name" label="App name" hint={`Replaces “${BRAND.name}” in the sidebar and the browser tab.`}>
                <Input
                  id="wl-app-name"
                  maxLength={40}
                  value={whiteLabelForm.app_name}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, app_name: e.target.value }))}
                  placeholder="e.g. Brightline"
                />
              </Field>
              <Field id="wl-color" label="Accent colour" hint="Hex value, e.g. #2563EB. Leave empty for the default blue.">
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label="Pick accent colour"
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
              <Field id="wl-support" label="Support email">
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

          <Section flush title="Custom Domains" description="Host your white-labeled CRM and links on your own custom domain.">
            <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
              <Field id="wl-app-domain" label="White Label App Domain" hint="Point a CNAME record at your DNS provider to cname.nirantarcrm.com">
                <Input
                  id="wl-app-domain"
                  spellCheck={false}
                  value={whiteLabelForm.white_label_domain}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, white_label_domain: e.target.value }))}
                  placeholder="app.youragency.com"
                />
              </Field>
              <Field id="wl-api-domain" label="API & Branded Link Domain" hint="Used for white-labeled form embeds, surveys, tracking, and calendar booking links.">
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

          <Section flush title="Policies & Compliance" description="Legal documentation links displayed in your client portal and automated communications.">
            <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
              <Field id="wl-privacy" label="Privacy Policy URL">
                <Input
                  id="wl-privacy"
                  type="url"
                  spellCheck={false}
                  value={whiteLabelForm.privacy_policy_url}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, privacy_policy_url: e.target.value }))}
                  placeholder="https://youragency.com/privacy"
                />
              </Field>
              <Field id="wl-terms" label="Terms & Conditions URL">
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

          <Section flush title="Advanced Customization & Security" description="Custom header scripts, stylesheets, and session lifetime for your agency portal.">
            <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
              <Field id="wl-session-timeout" label="Session Timeout (minutes)" hint="Automatically log users out after inactivity. Default is 60 minutes.">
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
                <Field id="wl-custom-css" label="Custom CSS" hint="Injected into your branded agency and sub-account workspace.">
                  <textarea
                    id="wl-custom-css"
                    rows={3}
                    spellCheck={false}
                    value={whiteLabelForm.custom_css}
                    onChange={(e) => setWhiteLabelForm((p) => ({ ...p, custom_css: e.target.value }))}
                    placeholder="/* Custom CSS overrides */"
                    className="w-full rounded-lg border border-line-2 bg-surface-1 p-2.5 font-mono text-[12.5px] text-ink placeholder:text-ink-4 focus:outline-none focus:ring-2 focus:ring-primary/40 resize-y"
                  />
                </Field>
                <Field id="wl-custom-js" label="Custom Header JS" hint="Injected into the <head> of your portal (e.g. tracking pixels, live chat widgets).">
                  <textarea
                    id="wl-custom-js"
                    rows={3}
                    spellCheck={false}
                    value={whiteLabelForm.custom_js}
                    onChange={(e) => setWhiteLabelForm((p) => ({ ...p, custom_js: e.target.value }))}
                    placeholder="<!-- Custom header script -->"
                    className="w-full rounded-lg border border-line-2 bg-surface-1 p-2.5 font-mono text-[12.5px] text-ink placeholder:text-ink-4 focus:outline-none focus:ring-2 focus:ring-primary/40 resize-y"
                  />
                </Field>
              </div>
            </div>

            <SaveFooter>
              <Button type="button" variant="ghost" size="sm" disabled={!dirty("white_label", whiteLabelForm)} onClick={() => setWhiteLabelForm(saved.white_label)}>
                Discard
              </Button>
              <Button type="button" size="sm" onClick={handleSaveWhiteLabel} disabled={savingSection === "white_label"}>
                {savingSection === "white_label" && <Loader2 aria-hidden="true" className="animate-spin" />}
                {savingLabel("white_label", "Save White Label Settings")}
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
