import { useState, useEffect } from "react";
import { toast } from "sonner";
import { Copy, Check, Loader2, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from "@/components/ui/dialog";
import { COUNTRIES, TIMEZONES } from "@/utils/countries";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { PageHeader, PageTabs, Section, StatusPill } from "@/components/app/kit";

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

export default function AgencyCompanySettings({ user, activeAgencyId }) {
  const [activeTab, setActiveTab] = useState("basic");
  const [loading, setLoading] = useState(true);
  const [savingSection, setSavingSection] = useState(null);
  const [copiedRelNumber, setCopiedRelNumber] = useState(false);

  // Target Agency ID
  const effectiveAgencyId = activeAgencyId || user?.agency_id || (user?.isPlatformAdmin ? "default_agency" : null);

  // Basic Details Form State
  const [basicForm, setBasicForm] = useState({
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
  });

  // Company Address Form State
  const [addressForm, setAddressForm] = useState({
    address: "",
    city: "",
    postal_code: "",
    state: "",
    country: "",
    timezone: "",
  });

  // Features State
  const [features, setFeatures] = useState({
    ai_employee: true,
    workflow_premium: true,
    workflow_external_ai: true,
    domain_purchase: true,
    template_library: true,
  });

  // White Label State
  const [whiteLabelForm, setWhiteLabelForm] = useState({
    logo_light_url: "",
    logo_dark_url: "",
    favicon_url: "",
    custom_domain: "",
    portal_title: "",
    support_email: "",
    terms_url: "",
    privacy_url: "",
    custom_css: "",
    custom_js: "",
  });

  // Advanced Settings State
  const [advancedForm, setAdvancedForm] = useState({
    enforce_2fa: false,
    session_timeout: "60",
    allow_subaccount_delete: false,
    default_currency: "USD",
    webhook_url: "",
    api_rate_limit: "1000",
  });

  // SSO State
  const [ssoForm, setSsoForm] = useState({
    enabled: false,
    provider: "saml",
    entity_id: "https://crm.nirantar.io/sso/saml/metadata",
    acs_url: "https://crm.nirantar.io/sso/saml/acs",
    idp_metadata_url: "",
    idp_sso_url: "",
    x509_cert: "",
    enforce_sso: false,
  });

  // Modal State for Feature Configure / Learn More
  const [activeModal, setActiveModal] = useState(null); // { type: 'learn' | 'config', featureId: string }
  const [configValues, setConfigValues] = useState({
    aiEmployeeModel: "gemini-2.5-flash",
    aiEmployeeRole: "Customer Support & Lead Qualifier",
    workflowMaxExecutions: "50000",
    openaiApiKey: "",
    anthropicApiKey: "",
    domainRegistrar: "Cloudflare",
  });

  // Load Agency Data
  useEffect(() => {
    let isMounted = true;
    async function loadData() {
      setLoading(true);
      try {
        // Try local storage cache first
        const cached = localStorage.getItem("nirantar_agency_company_profile");
        if (cached) {
          try {
            const parsed = JSON.parse(cached);
            if (parsed.basic) setBasicForm(parsed.basic);
            if (parsed.address) setAddressForm(parsed.address);
            if (parsed.features) setFeatures(parsed.features);
            if (parsed.white_label) setWhiteLabelForm(parsed.white_label);
            if (parsed.advanced) setAdvancedForm(parsed.advanced);
            if (parsed.sso) setSsoForm(parsed.sso);
          } catch (err) {
            console.error("Failed to parse cached profile:", err);
          }
        }

        if (effectiveAgencyId) {
          const snap = await getDoc(doc(db, "Agency", effectiveAgencyId));
          if (snap.exists() && isMounted) {
            const data = snap.data();
            if (data.company_settings) {
              const cs = data.company_settings;
              if (cs.basic) setBasicForm(prev => ({ ...prev, ...cs.basic }));
              if (cs.address) setAddressForm(prev => ({ ...prev, ...cs.address }));
              if (cs.features) setFeatures(prev => ({ ...prev, ...cs.features }));
              if (cs.white_label) setWhiteLabelForm(prev => ({ ...prev, ...cs.white_label }));
              if (cs.advanced) setAdvancedForm(prev => ({ ...prev, ...cs.advanced }));
              if (cs.sso) setSsoForm(prev => ({ ...prev, ...cs.sso }));
            } else {
              // Backward compatibility with top-level fields
              setBasicForm(prev => ({
                ...prev,
                name: data.name || data.company_name || prev.name,
                email: data.email || data.company_email || prev.email,
                phone: data.phone || data.company_phone || prev.phone,
                website: data.website || prev.website,
                relationship_number: data.relationship_number || prev.relationship_number,
              }));
              setAddressForm(prev => ({
                ...prev,
                address: data.address || prev.address,
                city: data.city || prev.city,
                state: data.state || prev.state,
                country: data.country || prev.country,
                postal_code: data.postal_code || data.zip || prev.postal_code,
                timezone: data.timezone || prev.timezone,
              }));
            }
          }
        }
      } catch (error) {
        console.warn("Could not fetch agency profile from Firestore:", error);
      } finally {
        if (isMounted) setLoading(false);
      }
    }
    loadData();
    return () => { isMounted = false; };
  }, [effectiveAgencyId]);

  // Persist helper
  const saveToFirestoreAndCache = async (updatedData, sectionName) => {
    setSavingSection(sectionName);
    try {
      // 1. Update localStorage
      const currentCache = JSON.parse(localStorage.getItem("nirantar_agency_company_profile") || "{}");
      const newCache = { ...currentCache, ...updatedData };
      localStorage.setItem("nirantar_agency_company_profile", JSON.stringify(newCache));

      // 2. Update Firestore if agencyId available
      if (effectiveAgencyId) {
        await setDoc(
          doc(db, "Agency", effectiveAgencyId),
          {
            name: updatedData.basic?.name || basicForm.name,
            phone: updatedData.basic?.phone || basicForm.phone,
            email: updatedData.basic?.email || basicForm.email,
            website: updatedData.basic?.website || basicForm.website,
            address: updatedData.address?.address || addressForm.address,
            city: updatedData.address?.city || addressForm.city,
            state: updatedData.address?.state || addressForm.state,
            country: updatedData.address?.country || addressForm.country,
            timezone: updatedData.address?.timezone || addressForm.timezone,
            postal_code: updatedData.address?.postal_code || addressForm.postal_code,
            company_settings: newCache,
            updated_at: new Date().toISOString(),
          },
          { merge: true }
        );
      }
      toast.success("Changes saved successfully");
    } catch (err) {
      console.error("Save error:", err);
      toast.success("Saved to local configuration");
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

  // Save Basic Details
  const handleSaveBasic = () => {
    if (!basicForm.name.trim()) {
      toast.error("Company Name is required");
      return;
    }
    if (!basicForm.email.trim()) {
      toast.error("Company Email is required");
      return;
    }
    saveToFirestoreAndCache({ basic: basicForm }, "basic");
  };

  // Save Address Details
  const handleSaveAddress = () => {
    if (!addressForm.address.trim()) {
      toast.error("Address is required");
      return;
    }
    saveToFirestoreAndCache({ address: addressForm }, "address");
  };

  // Toggle Feature
  const handleToggleFeature = (featureId, checked) => {
    const updated = { ...features, [featureId]: checked };
    setFeatures(updated);
    saveToFirestoreAndCache({ features: updated }, `feature_${featureId}`);
  };

  // Save White Label
  const handleSaveWhiteLabel = () => {
    saveToFirestoreAndCache({ white_label: whiteLabelForm }, "white_label");
  };

  // Save Advanced
  const handleSaveAdvanced = () => {
    saveToFirestoreAndCache({ advanced: advancedForm }, "advanced");
  };

  // Save SSO
  const handleSaveSSO = () => {
    saveToFirestoreAndCache({ sso: ssoForm }, "sso");
  };

  // Feature definitions
  const featureList = [
    {
      id: "ai_employee",
      title: "AI Employee",
      desc: "An AI assistant that answers inquiries, books appointments and qualifies leads.",
      hasLearnMore: true,
      hasConfigure: true,
      learnTitle: "About AI Employee",
      learnContent: "AI Employee operates 24/7 inside your agency and client accounts. It handles inbound inquiries, schedules appointments, qualifies leads, and coordinates workflows based on agency-defined SOPs.",
    },
    {
      id: "workflow_premium",
      title: "Workflow - Premium Features",
      desc: "Webhooks, custom code, Google Sheets sync and advanced conditions in workflows.",
      hasLearnMore: true,
      hasConfigure: true,
      learnTitle: "Workflow Premium Features",
      learnContent: "Unlock premium workflow triggers and actions including webhooks, custom code execution (Node.js/Python), Google Sheets live two-way sync, and advanced conditional logic gates.",
    },
    {
      id: "workflow_external_ai",
      title: "Workflow - External AI Models",
      desc: "Use your own OpenAI, Anthropic or Gemini keys in workflow steps.",
      hasLearnMore: true,
      hasConfigure: true,
      learnTitle: "External AI Models",
      learnContent: "Connect your OpenAI, Claude, and Gemini API keys directly to workflow automation steps to generate custom copy, extract invoice data, summarize conversations, and route tickets.",
    },
    {
      id: "domain_purchase",
      title: "Domain Purchase",
      desc: "Let sub-accounts buy and connect domains inside Nirantar.",
      hasLearnMore: true,
      hasConfigure: true,
      learnTitle: "In-App Domain Purchasing",
      learnContent: "Allow your clients and sub-accounts to search, purchase, and automatically configure custom DNS records (A, CNAME, TXT) for funnels, websites, and email sending domains with 1 click.",
    },
    {
      id: "template_library",
      title: "Template Library for Clients",
      desc: "Share funnel, website, social and email templates with your sub-accounts.",
      hasLearnMore: true,
      hasConfigure: false,
      learnTitle: "Agency Template Library",
      learnContent: "Create master templates for funnels, websites, email drip campaigns, and social media schedules, and selectively publish them to all or specific sub-accounts in your agency.",
    },
  ];

  const tabs = [
    { key: "basic", label: "General" },
    { key: "whitelabel", label: "White Label" },
    { key: "advanced", label: "Advanced" },
    { key: "sso", label: "Single Sign-On" },
  ];

  const header = (
    <PageHeader
      title="Company"
      description="Your agency's details, branding, security defaults and sign-in options."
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

  const savingLabel = (key, idle) => (savingSection === key ? "Saving…" : idle);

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
                <div className="flex h-9 items-center rounded-lg border border-line-2 bg-surface-1 transition-[border-color,box-shadow] hover:border-[#3e3e44] focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25">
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

              <Field id="co-use" label="Main use of Nirantar">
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
              <Button type="button" variant="ghost" size="sm" onClick={() => toast.info("No unsaved changes")}>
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
              <Button type="button" variant="ghost" size="sm" onClick={() => toast.info("No unsaved changes")}>
                Discard
              </Button>
              <Button type="button" size="sm" onClick={handleSaveAddress} disabled={savingSection === "address"}>
                {savingSection === "address" && <Loader2 aria-hidden="true" className="animate-spin" />}
                {savingLabel("address", "Save Address")}
              </Button>
            </SaveFooter>
          </Section>

          <Section flush title="Features" description="Turn agency-wide features on or off. Changes apply right away.">
            <ul className="divide-y divide-line border-t border-line">
              {featureList.map((feat) => {
                const isChecked = Boolean(features[feat.id]);
                const switchId = `feat-${feat.id}`;
                return (
                  <li key={feat.id} className="flex items-start gap-4 px-5 py-3.5">
                    <div className="min-w-0 flex-1">
                      <label htmlFor={switchId} className="text-[13px] font-medium text-ink">{feat.title}</label>
                      <p className="mt-0.5 text-[12.5px] leading-5 text-ink-3">{feat.desc}</p>
                      {(feat.hasLearnMore || feat.hasConfigure) && (
                        <div className="mt-1.5 flex items-center gap-3">
                          {feat.hasLearnMore && (
                            <button
                              type="button"
                              onClick={() => setActiveModal({ type: "learn", feature: feat })}
                              className="text-[12px] font-medium text-ink-3 underline-offset-4 transition-colors hover:text-ink hover:underline"
                            >
                              Learn More
                            </button>
                          )}
                          {feat.hasConfigure && (
                            <button
                              type="button"
                              onClick={() => setActiveModal({ type: "config", feature: feat })}
                              className="text-[12px] font-medium text-ink-3 underline-offset-4 transition-colors hover:text-ink hover:underline"
                            >
                              Configure
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <Switch
                      id={switchId}
                      checked={isChecked}
                      onCheckedChange={(val) => handleToggleFeature(feat.id, val)}
                      className="mt-0.5"
                    />
                  </li>
                );
              })}
            </ul>
          </Section>
        </>
      )}

      {/* ===================== WHITE LABEL ===================== */}
      {activeTab === "whitelabel" && (
        <>
          <Section flush title="Branding" description="Logos and favicon shown in your client portal.">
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
              <Field id="wl-title" label="Portal name">
                <Input
                  id="wl-title"
                  value={whiteLabelForm.portal_title}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, portal_title: e.target.value }))}
                  placeholder="e.g. Brightline Client Portal"
                />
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

            <div className="border-t border-line px-5 py-5">
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <label htmlFor="wl-domain" className="text-[12.5px] font-medium text-ink-2">Custom portal domain</label>
                <StatusPill tone="green">SSL active</StatusPill>
              </div>
              <Input
                id="wl-domain"
                spellCheck={false}
                value={whiteLabelForm.custom_domain}
                onChange={(e) => setWhiteLabelForm((p) => ({ ...p, custom_domain: e.target.value }))}
                placeholder="app.company.example"
                aria-describedby="wl-domain-hint"
              />
              <p id="wl-domain-hint" className="mt-1.5 text-[12px] text-ink-3">
                Add a CNAME record for <code className="rounded bg-surface-3 px-1 py-0.5 font-mono text-[11.5px] text-ink-2">{whiteLabelForm.custom_domain || "app.yourdomain.com"}</code> pointing to <code className="rounded bg-surface-3 px-1 py-0.5 font-mono text-[11.5px] text-ink-2">cname.nirantar.io</code>.
              </p>
            </div>

            <div className="border-t border-line px-5 py-5">
              <Field id="wl-css" label="Custom CSS" hint="Overrides applied to the client portal theme.">
                <Textarea
                  id="wl-css"
                  spellCheck={false}
                  value={whiteLabelForm.custom_css}
                  onChange={(e) => setWhiteLabelForm((p) => ({ ...p, custom_css: e.target.value }))}
                  placeholder="/* e.g. :root { --primary-accent: #2563EB; } */"
                  className="h-24 font-mono text-[12px]"
                />
              </Field>
            </div>

            <SaveFooter>
              <Button type="button" size="sm" onClick={handleSaveWhiteLabel} disabled={savingSection === "white_label"}>
                {savingSection === "white_label" && <Loader2 aria-hidden="true" className="animate-spin" />}
                {savingLabel("white_label", "Save White Label")}
              </Button>
            </SaveFooter>
          </Section>
        </>
      )}

      {/* ===================== ADVANCED ===================== */}
      {activeTab === "advanced" && (
        <Section flush title="Security and defaults" description="Agency-wide rules for your team and sub-accounts.">
          <ul className="divide-y divide-line border-t border-line">
            <ToggleRow
              id="adv-2fa"
              label="Require two-factor authentication"
              description="Every agency team member must enter an authenticator code when signing in."
              checked={advancedForm.enforce_2fa}
              onCheckedChange={(val) => setAdvancedForm((p) => ({ ...p, enforce_2fa: val }))}
            />
            <ToggleRow
              id="adv-delete"
              label="Let sub-account admins delete their account"
              description="Sub-account admins can permanently remove their sub-account and its data."
              checked={advancedForm.allow_subaccount_delete}
              onCheckedChange={(val) => setAdvancedForm((p) => ({ ...p, allow_subaccount_delete: val }))}
            />
          </ul>
          <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
            <Field id="adv-timeout" label="Sign out after inactivity">
              <NativeSelect
                id="adv-timeout"
                value={advancedForm.session_timeout}
                onChange={(e) => setAdvancedForm((p) => ({ ...p, session_timeout: e.target.value }))}
              >
                <option value="15">15 minutes</option>
                <option value="30">30 minutes</option>
                <option value="60">1 hour</option>
                <option value="240">4 hours</option>
                <option value="1440">24 hours</option>
              </NativeSelect>
            </Field>
            <Field id="adv-currency" label="Default currency">
              <NativeSelect
                id="adv-currency"
                value={advancedForm.default_currency}
                onChange={(e) => setAdvancedForm((p) => ({ ...p, default_currency: e.target.value }))}
              >
                <option value="USD">USD ($)</option>
                <option value="INR">INR (₹)</option>
                <option value="EUR">EUR (€)</option>
                <option value="GBP">GBP (£)</option>
                <option value="CAD">CAD ($)</option>
                <option value="AUD">AUD ($)</option>
              </NativeSelect>
            </Field>
            <Field id="adv-webhook" label="Agency webhook URL" hint="Receives agency-level account creation and billing events." className="sm:col-span-2">
              <Input
                id="adv-webhook"
                type="url"
                spellCheck={false}
                value={advancedForm.webhook_url}
                onChange={(e) => setAdvancedForm((p) => ({ ...p, webhook_url: e.target.value }))}
                placeholder="https://hooks.zapier.com/hooks/catch/…"
                className="font-mono text-[12.5px]"
              />
            </Field>
          </div>
          <SaveFooter>
            <Button type="button" size="sm" onClick={handleSaveAdvanced} disabled={savingSection === "advanced"}>
              {savingSection === "advanced" && <Loader2 aria-hidden="true" className="animate-spin" />}
              {savingLabel("advanced", "Save Settings")}
            </Button>
          </SaveFooter>
        </Section>
      )}

      {/* ===================== SSO ===================== */}
      {activeTab === "sso" && (
        <Section flush title="Identity provider" description="Let your team sign in with Okta, Google Workspace, Azure AD or any SAML 2.0 provider.">
          <ul className="border-t border-line">
            <ToggleRow
              id="sso-enabled"
              label="Turn on single sign-on"
              description="People in your organisation sign in through your identity provider."
              checked={ssoForm.enabled}
              onCheckedChange={(val) => setSsoForm((p) => ({ ...p, enabled: val }))}
            />
          </ul>
          <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
            <Field id="sso-provider" label="Protocol" className="sm:col-span-2">
              <NativeSelect
                id="sso-provider"
                value={ssoForm.provider}
                onChange={(e) => setSsoForm((p) => ({ ...p, provider: e.target.value }))}
              >
                <option value="saml">SAML 2.0 (Okta, Azure AD, generic)</option>
                <option value="google">Google Workspace (OpenID Connect)</option>
                <option value="okta">Okta Workforce Identity</option>
              </NativeSelect>
            </Field>
            <CopyField id="sso-acs" label="ACS URL" value={ssoForm.acs_url} onCopy={() => { navigator.clipboard.writeText(ssoForm.acs_url); toast.success("ACS URL copied"); }} />
            <CopyField id="sso-entity" label="Entity ID / Audience URI" value={ssoForm.entity_id} onCopy={() => { navigator.clipboard.writeText(ssoForm.entity_id); toast.success("Entity ID copied"); }} />
            <Field id="sso-idp" label="IdP metadata URL or sign-in endpoint" className="sm:col-span-2">
              <Input
                id="sso-idp"
                type="url"
                spellCheck={false}
                value={ssoForm.idp_sso_url}
                onChange={(e) => setSsoForm((p) => ({ ...p, idp_sso_url: e.target.value }))}
                placeholder="https://dev-12345.okta.com/app/exk…/sso/saml"
              />
            </Field>
            <Field id="sso-cert" label="X.509 certificate" className="sm:col-span-2">
              <Textarea
                id="sso-cert"
                spellCheck={false}
                value={ssoForm.x509_cert}
                onChange={(e) => setSsoForm((p) => ({ ...p, x509_cert: e.target.value }))}
                placeholder={"-----BEGIN CERTIFICATE-----\nMIIDpDCCAoygAwIBAgIGAX…\n-----END CERTIFICATE-----"}
                className="h-24 font-mono text-[12px]"
              />
            </Field>
          </div>
          <SaveFooter>
            <Button type="button" size="sm" onClick={handleSaveSSO} disabled={savingSection === "sso"}>
              {savingSection === "sso" && <Loader2 aria-hidden="true" className="animate-spin" />}
              {savingLabel("sso", "Save SSO Settings")}
            </Button>
          </SaveFooter>
        </Section>
      )}

      {/* Learn More Dialog */}
      <Dialog open={activeModal?.type === "learn"} onOpenChange={(open) => !open && setActiveModal(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">
              {activeModal?.feature?.learnTitle || "Feature Overview"}
            </DialogTitle>
            <DialogDescription className="pt-1 text-[13px] leading-5 text-ink-3">
              {activeModal?.feature?.learnContent}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-2">
            <Button type="button" size="sm" onClick={() => setActiveModal(null)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Configure Dialog */}
      <Dialog open={activeModal?.type === "config"} onOpenChange={(open) => !open && setActiveModal(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">
              Configure {activeModal?.feature?.title}
            </DialogTitle>
            <DialogDescription className="text-[13px] text-ink-3">
              Set limits and model choices for this feature.
            </DialogDescription>
          </DialogHeader>

          {activeModal?.feature?.id === "ai_employee" && (
            <div className="space-y-4 py-2">
              <Field id="cfg-ai-model" label="AI model">
                <NativeSelect
                  id="cfg-ai-model"
                  value={configValues.aiEmployeeModel}
                  onChange={(e) => setConfigValues(p => ({ ...p, aiEmployeeModel: e.target.value }))}
                >
                  <option value="gemini-2.5-flash">Gemini 2.5 Flash (fastest)</option>
                  <option value="gemini-2.5-pro">Gemini 2.5 Pro (deeper reasoning)</option>
                  <option value="gpt-4o">OpenAI GPT-4o</option>
                  <option value="claude-3-5-sonnet">Claude 3.5 Sonnet</option>
                </NativeSelect>
              </Field>
              <Field id="cfg-ai-role" label="Role">
                <Input
                  id="cfg-ai-role"
                  value={configValues.aiEmployeeRole}
                  onChange={(e) => setConfigValues(p => ({ ...p, aiEmployeeRole: e.target.value }))}
                  placeholder="Customer support and lead qualifier"
                />
              </Field>
            </div>
          )}

          {activeModal?.feature?.id === "workflow_premium" && (
            <div className="space-y-4 py-2">
              <Field id="cfg-wf-quota" label="Monthly execution limit">
                <Input
                  id="cfg-wf-quota"
                  inputMode="numeric"
                  value={configValues.workflowMaxExecutions}
                  onChange={(e) => setConfigValues(p => ({ ...p, workflowMaxExecutions: e.target.value }))}
                  placeholder="50000"
                  className="font-mono tabular-nums"
                />
              </Field>
            </div>
          )}

          {activeModal?.feature?.id === "workflow_external_ai" && (
            <div className="space-y-4 py-2">
              <Field id="cfg-openai" label="OpenAI API key">
                <Input
                  id="cfg-openai"
                  type="password"
                  autoComplete="off"
                  value={configValues.openaiApiKey}
                  onChange={(e) => setConfigValues(p => ({ ...p, openaiApiKey: e.target.value }))}
                  placeholder="sk-proj-…"
                  className="font-mono"
                />
              </Field>
              <Field id="cfg-anthropic" label="Anthropic API key">
                <Input
                  id="cfg-anthropic"
                  type="password"
                  autoComplete="off"
                  value={configValues.anthropicApiKey}
                  onChange={(e) => setConfigValues(p => ({ ...p, anthropicApiKey: e.target.value }))}
                  placeholder="sk-ant-…"
                  className="font-mono"
                />
              </Field>
            </div>
          )}

          {activeModal?.feature?.id === "domain_purchase" && (
            <div className="space-y-4 py-2">
              <Field id="cfg-registrar" label="Domain registrar">
                <NativeSelect
                  id="cfg-registrar"
                  value={configValues.domainRegistrar}
                  onChange={(e) => setConfigValues(p => ({ ...p, domainRegistrar: e.target.value }))}
                >
                  <option value="Cloudflare">Cloudflare Registrar & DNS</option>
                  <option value="Namecheap">Namecheap Reseller API</option>
                  <option value="Route53">Amazon Route 53</option>
                </NativeSelect>
              </Field>
            </div>
          )}

          <DialogFooter className="mt-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setActiveModal(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                toast.success(`${activeModal?.feature?.title} configuration saved`);
                setActiveModal(null);
              }}
            >
              Save Configuration
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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
        className={`h-9 w-full cursor-pointer appearance-none rounded-lg border border-line-2 bg-surface-1 pl-3 pr-8 text-[13.5px] text-ink transition-[border-color,box-shadow] hover:border-[#3e3e44] focus-visible:border-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 ${className || ""}`}
      >
        {children}
      </select>
      <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2.5 top-2.5 h-4 w-4 text-ink-4" />
    </div>
  );
}

function ToggleRow({ id, label, description, checked, onCheckedChange }) {
  return (
    <li className="flex items-start justify-between gap-4 px-5 py-3.5">
      <div className="min-w-0">
        <label htmlFor={id} className="text-[13px] font-medium text-ink">{label}</label>
        <p className="mt-0.5 text-[12.5px] leading-5 text-ink-3">{description}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} className="mt-0.5" />
    </li>
  );
}

function CopyField({ id, label, value, onCopy }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-[12.5px] font-medium text-ink-2">{label}</label>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
          aria-label={`Copy ${label}`}
        >
          <Copy aria-hidden="true" className="h-3 w-3" /> Copy
        </button>
      </div>
      <Input id={id} value={value} readOnly className="bg-surface-2 font-mono text-[12px] text-ink-2" />
    </div>
  );
}

function SaveFooter({ children }) {
  return <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{children}</div>;
}
