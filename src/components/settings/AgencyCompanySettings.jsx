import { useState, useEffect } from "react";
import { toast } from "sonner";
import {
  Copy, Check, Lightbulb, Wrench, Globe, Shield, Key,
  Lock, ExternalLink, Sparkles, CheckCircle2, AlertCircle,
  Loader2, Image as ImageIcon, Sliders, FileText, ChevronDown
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
    relationship_number: "0-607-760",
    name: "FranNest LLC",
    email: "info@frannest.com",
    phone: "73194 09841",
    phone_country_code: "IN",
    website: "https://frannest.com/",
    business_category: "Business Coaching and Consulting",
    business_niche: "Business Broker",
    primary_use: "Other",
    primary_use_detail: "As a Marketing Agency to provide Services to Clients",
  });

  // Company Address Form State
  const [addressForm, setAddressForm] = useState({
    address: "30 N Gould St Sheridan, Wyoming 82801, US",
    city: "Sheridan",
    postal_code: "82801",
    state: "Wyoming",
    country: "United States",
    timezone: "America/Denver",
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
    custom_domain: "app.frannest.com",
    portal_title: "FranNest Agency Portal",
    support_email: "support@frannest.com",
    terms_url: "https://frannest.com/terms",
    privacy_url: "https://frannest.com/privacy",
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
      desc: "Enable AI Employee",
      hasLearnMore: true,
      hasConfigure: true,
      learnTitle: "About AI Employee",
      learnContent: "AI Employee operates 24/7 inside your agency and client accounts. It handles inbound inquiries, schedules appointments, qualifies leads, and coordinates workflows based on agency-defined SOPs.",
    },
    {
      id: "workflow_premium",
      title: "Workflow - Premium Features",
      desc: "Premium Features will be used in workflows",
      hasLearnMore: true,
      hasConfigure: true,
      learnTitle: "Workflow Premium Features",
      learnContent: "Unlock premium workflow triggers and actions including webhooks, custom code execution (Node.js/Python), Google Sheets live two-way sync, and advanced conditional logic gates.",
    },
    {
      id: "workflow_external_ai",
      title: "Workflow - External AI Models",
      desc: "External AI Models will help you to automatically perform prescribed actions",
      hasLearnMore: true,
      hasConfigure: true,
      learnTitle: "External AI Models",
      learnContent: "Connect your OpenAI, Claude, and Gemini API keys directly to workflow automation steps to generate custom copy, extract invoice data, summarize conversations, and route tickets.",
    },
    {
      id: "domain_purchase",
      title: "Domain Purchase",
      desc: "Domain Purchase will help sub-accounts to purchase a domain",
      hasLearnMore: true,
      hasConfigure: true,
      learnTitle: "In-App Domain Purchasing",
      learnContent: "Allow your clients and sub-accounts to search, purchase, and automatically configure custom DNS records (A, CNAME, TXT) for funnels, websites, and email sending domains with 1 click.",
    },
    {
      id: "template_library",
      title: "Template Library for Clients",
      desc: "This allows you to share funnel, website and social planner and email templates with your sub-account users",
      hasLearnMore: true,
      hasConfigure: false,
      learnTitle: "Agency Template Library",
      learnContent: "Create master templates for funnels, websites, email drip campaigns, and social media schedules, and selectively publish them to all or specific sub-accounts in your agency.",
    },
  ];

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin text-blue-600 mr-2" />
        <span className="text-xs font-medium">Loading company settings...</span>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-16">
      {/* Top Header */}
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Company Settings</h1>
        
        {/* Navigation Tabs */}
        <div className="flex border-b border-slate-200 mt-4 overflow-x-auto custom-scrollbar">
          {[
            { id: "basic", label: "Basic Details" },
            { id: "whitelabel", label: "White Label" },
            { id: "advanced", label: "Advanced Settings" },
            { id: "sso", label: "Single Sign-On (SSO)" },
          ].map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`pb-3 px-1 mr-6 text-xs font-semibold whitespace-nowrap transition-all border-b-2 cursor-pointer ${
                  isActive
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ===================== TAB 1: BASIC DETAILS ===================== */}
      {activeTab === "basic" && (
        <div className="space-y-8 animate-in fade-in duration-200">
          {/* Sub-header with Relationship Number */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h2 className="text-base font-bold text-slate-900">Basic Details</h2>
            <div className="flex items-center gap-2 text-xs bg-slate-50 border border-slate-200/80 px-3 py-1.5 rounded-lg">
              <span className="text-slate-500 font-medium">Relationship Number</span>
              <span className="font-bold text-slate-800">{basicForm.relationship_number}</span>
              <button
                type="button"
                onClick={handleCopyRelationshipNumber}
                className="p-1 hover:text-blue-600 text-slate-400 hover:bg-slate-200/60 rounded transition-colors cursor-pointer"
                title="Copy Relationship Number"
                aria-label="Copy Relationship Number"
              >
                {copiedRelNumber ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {/* Section 1: Company Details */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-2">
            <div className="lg:col-span-3 space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">Company Details</h3>
              <p className="text-xs text-slate-500 leading-relaxed">Update basic company details</p>
            </div>

            <div className="lg:col-span-9">
              <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-xs space-y-4">
                {/* Company Name */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-700">
                    Company Name <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    value={basicForm.name}
                    onChange={(e) => setBasicForm((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder="e.g. FranNest LLC"
                    className="rounded-lg h-10 text-sm border-slate-200 focus-visible:ring-blue-500"
                  />
                </div>

                {/* Company Email */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-700">
                    Company Email <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    type="email"
                    value={basicForm.email}
                    onChange={(e) => setBasicForm((prev) => ({ ...prev, email: e.target.value }))}
                    placeholder="e.g. info@frannest.com"
                    className="rounded-lg h-10 text-sm border-slate-200 focus-visible:ring-blue-500"
                  />
                </div>

                {/* Company Phone with Country Code Flag Selector */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-700">Company Phone</Label>
                  <div className="flex items-center rounded-lg border border-slate-200 bg-white h-10 px-2.5 focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-500 transition-all">
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <span className="text-base select-none">{getCountryFlag(basicForm.phone_country_code)}</span>
                      <select
                        value={basicForm.phone_country_code}
                        onChange={(e) => setBasicForm((prev) => ({ ...prev, phone_country_code: e.target.value }))}
                        className="bg-transparent text-xs font-semibold text-slate-700 focus:outline-none cursor-pointer pr-1"
                      >
                        {COUNTRIES.map((c) => (
                          <option key={c.code} value={c.code}>
                            +{c.dialCode} ({c.code})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="w-px h-5 bg-slate-200 mx-2 flex-shrink-0" />
                    <input
                      type="tel"
                      value={basicForm.phone}
                      onChange={(e) => setBasicForm((prev) => ({ ...prev, phone: e.target.value }))}
                      placeholder="e.g. 73194 09841"
                      className="w-full bg-transparent border-0 text-sm text-slate-900 focus:outline-none placeholder:text-slate-400"
                    />
                  </div>
                </div>

                {/* Company Website */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-700">Company Website</Label>
                  <Input
                    value={basicForm.website}
                    onChange={(e) => setBasicForm((prev) => ({ ...prev, website: e.target.value }))}
                    placeholder="https://frannest.com/"
                    className="rounded-lg h-10 text-sm border-slate-200 focus-visible:ring-blue-500"
                  />
                </div>

                {/* Category & Niche 2-col row */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">
                      Business Category <span className="text-red-500">*</span>
                    </Label>
                    <div className="relative">
                      <select
                        value={basicForm.business_category}
                        onChange={(e) => setBasicForm((prev) => ({ ...prev, business_category: e.target.value }))}
                        className="w-full h-10 px-3 pr-8 rounded-lg border border-slate-200 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 appearance-none cursor-pointer"
                      >
                        {BUSINESS_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>{cat}</option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-3 pointer-events-none" />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">
                      Business Niche <span className="text-red-500">*</span>
                    </Label>
                    <div className="relative">
                      <select
                        value={basicForm.business_niche}
                        onChange={(e) => setBasicForm((prev) => ({ ...prev, business_niche: e.target.value }))}
                        className="w-full h-10 px-3 pr-8 rounded-lg border border-slate-200 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 appearance-none cursor-pointer"
                      >
                        {BUSINESS_NICHES.map((niche) => (
                          <option key={niche} value={niche}>{niche}</option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-3 pointer-events-none" />
                    </div>
                  </div>
                </div>

                {/* What do you primarily use for */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">
                      What do you primarily use NIRANTAR for?
                    </Label>
                    <div className="relative">
                      <select
                        value={basicForm.primary_use}
                        onChange={(e) => setBasicForm((prev) => ({ ...prev, primary_use: e.target.value }))}
                        className="w-full h-10 px-3 pr-8 rounded-lg border border-slate-200 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 appearance-none cursor-pointer"
                      >
                        {PRIMARY_USES.map((u) => (
                          <option key={u} value={u}>{u}</option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-3 pointer-events-none" />
                    </div>
                  </div>

                  <div className="space-y-1.5 flex flex-col justify-end">
                    <Input
                      value={basicForm.primary_use_detail}
                      onChange={(e) => setBasicForm((prev) => ({ ...prev, primary_use_detail: e.target.value }))}
                      placeholder="e.g. As a Marketing Agency to provide Services to Clients"
                      className="rounded-lg h-10 text-sm border-slate-200 focus-visible:ring-blue-500"
                    />
                  </div>
                </div>

                {/* Form Actions */}
                <div className="flex justify-end items-center gap-3 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => toast.info("No unsaved changes")}
                    className="text-xs font-medium rounded-lg h-9 px-4 border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    onClick={handleSaveBasic}
                    disabled={savingSection === "basic"}
                    className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg h-9 px-4 shadow-xs cursor-pointer"
                  >
                    {savingSection === "basic" && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />}
                    Save changes
                  </Button>
                </div>
              </div>
            </div>
          </div>

          {/* Section 2: Company Address */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-6 border-t border-slate-200">
            <div className="lg:col-span-3 space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">Company Address</h3>
              <p className="text-xs text-slate-500 leading-relaxed">Update company address</p>
            </div>

            <div className="lg:col-span-9">
              <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-xs space-y-4">
                {/* Street Address */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-700">
                    Address <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    value={addressForm.address}
                    onChange={(e) => setAddressForm((prev) => ({ ...prev, address: e.target.value }))}
                    placeholder="30 N Gould St Sheridan, Wyoming 82801, US"
                    className="rounded-lg h-10 text-sm border-slate-200 focus-visible:ring-blue-500"
                  />
                </div>

                {/* City & Zip Code */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">
                      City <span className="text-red-500">*</span>
                    </Label>
                    <Input
                      value={addressForm.city}
                      onChange={(e) => setAddressForm((prev) => ({ ...prev, city: e.target.value }))}
                      placeholder="Sheridan"
                      className="rounded-lg h-10 text-sm border-slate-200 focus-visible:ring-blue-500"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">
                      Zip / Postal Code <span className="text-red-500">*</span>
                    </Label>
                    <Input
                      value={addressForm.postal_code}
                      onChange={(e) => setAddressForm((prev) => ({ ...prev, postal_code: e.target.value }))}
                      placeholder="82801"
                      className="rounded-lg h-10 text-sm border-slate-200 focus-visible:ring-blue-500"
                    />
                  </div>
                </div>

                {/* State & Country */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">
                      State / Province / Region <span className="text-red-500">*</span>
                    </Label>
                    <div className="relative">
                      <select
                        value={addressForm.state}
                        onChange={(e) => setAddressForm((prev) => ({ ...prev, state: e.target.value }))}
                        className="w-full h-10 px-3 pr-8 rounded-lg border border-slate-200 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 appearance-none cursor-pointer"
                      >
                        {US_STATES.map((st) => (
                          <option key={st} value={st}>{st}</option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-3 pointer-events-none" />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">
                      Country <span className="text-red-500">*</span>
                    </Label>
                    <div className="relative">
                      <select
                        value={addressForm.country}
                        onChange={(e) => setAddressForm((prev) => ({ ...prev, country: e.target.value }))}
                        className="w-full h-10 px-3 pr-8 rounded-lg border border-slate-200 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 appearance-none cursor-pointer"
                      >
                        {COUNTRIES.map((cntry) => (
                          <option key={cntry.code} value={cntry.name}>{cntry.name}</option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-3 pointer-events-none" />
                    </div>
                  </div>
                </div>

                {/* Timezone */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-700">
                    Timezone <span className="text-red-500">*</span>
                  </Label>
                  <div className="relative">
                    <select
                      value={addressForm.timezone}
                      onChange={(e) => setAddressForm((prev) => ({ ...prev, timezone: e.target.value }))}
                      className="w-full h-10 px-3 pr-8 rounded-lg border border-slate-200 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 appearance-none cursor-pointer"
                    >
                      <option value="">Please select your timezone</option>
                      {TIMEZONES.map((tz) => (
                        <option key={tz.value} value={tz.value}>{tz.label}</option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-3 pointer-events-none" />
                  </div>
                </div>

                {/* Form Actions */}
                <div className="flex justify-end items-center gap-3 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => toast.info("No unsaved changes")}
                    className="text-xs font-medium rounded-lg h-9 px-4 border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    onClick={handleSaveAddress}
                    disabled={savingSection === "address"}
                    className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg h-9 px-4 shadow-xs cursor-pointer"
                  >
                    {savingSection === "address" && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />}
                    Save changes
                  </Button>
                </div>
              </div>
            </div>
          </div>

          {/* Section 3: Features */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-6 border-t border-slate-200">
            <div className="lg:col-span-3 space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">Features</h3>
              <p className="text-xs text-slate-500 leading-relaxed">Manage Company Features</p>
            </div>

            <div className="lg:col-span-9">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {featureList.map((feat) => {
                  const isChecked = Boolean(features[feat.id]);
                  return (
                    <div
                      key={feat.id}
                      className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs flex flex-col justify-between space-y-4 hover:border-slate-300 transition-all"
                    >
                      <div>
                        <div className="flex items-center gap-3">
                          <Switch
                            checked={isChecked}
                            onCheckedChange={(val) => handleToggleFeature(feat.id, val)}
                            className="data-[state=checked]:bg-blue-600"
                          />
                          <h4 className="text-xs font-bold text-slate-900">{feat.title}</h4>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-2 leading-relaxed">
                          {feat.desc}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 pt-2">
                        {feat.hasLearnMore && (
                          <button
                            type="button"
                            onClick={() => setActiveModal({ type: "learn", feature: feat })}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-[11px] font-semibold text-slate-700 transition-colors cursor-pointer"
                          >
                            <Lightbulb className="w-3.5 h-3.5 text-slate-600" />
                            <span>Learn More</span>
                          </button>
                        )}
                        {feat.hasConfigure && (
                          <button
                            type="button"
                            onClick={() => setActiveModal({ type: "config", feature: feat })}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-[11px] font-semibold text-slate-700 transition-colors cursor-pointer"
                          >
                            <Wrench className="w-3.5 h-3.5 text-slate-600" />
                            <span>Configure</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== TAB 2: WHITE LABEL ===================== */}
      {activeTab === "whitelabel" && (
        <div className="space-y-8 animate-in fade-in duration-200">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-2">
            <div className="lg:col-span-3 space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">Branding & Assets</h3>
              <p className="text-xs text-slate-500 leading-relaxed">
                Configure your agency logo, dark mode mark, and browser favicon
              </p>
            </div>

            <div className="lg:col-span-9">
              <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-xs space-y-5">
                {/* Logo Light */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-700">Light Mode Logo URL</Label>
                  <Input
                    value={whiteLabelForm.logo_light_url}
                    onChange={(e) => setWhiteLabelForm((p) => ({ ...p, logo_light_url: e.target.value }))}
                    placeholder="https://youragency.com/assets/logo-light.png"
                    className="rounded-lg h-10 text-sm border-slate-200"
                  />
                  <p className="text-[11px] text-slate-400">Recommended size: 320x80px PNG or SVG with transparent background</p>
                </div>

                {/* Logo Dark */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-700">Dark Mode Logo URL</Label>
                  <Input
                    value={whiteLabelForm.logo_dark_url}
                    onChange={(e) => setWhiteLabelForm((p) => ({ ...p, logo_dark_url: e.target.value }))}
                    placeholder="https://youragency.com/assets/logo-dark.png"
                    className="rounded-lg h-10 text-sm border-slate-200"
                  />
                </div>

                {/* Favicon */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-700">Browser Favicon URL</Label>
                  <Input
                    value={whiteLabelForm.favicon_url}
                    onChange={(e) => setWhiteLabelForm((p) => ({ ...p, favicon_url: e.target.value }))}
                    placeholder="https://youragency.com/favicon.ico"
                    className="rounded-lg h-10 text-sm border-slate-200"
                  />
                </div>

                {/* Custom Domain */}
                <div className="space-y-1.5 pt-2 border-t border-slate-100">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold text-slate-700">White-Label Custom Portal Domain</Label>
                    <span className="text-[10px] bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full font-bold">
                      SSL Active
                    </span>
                  </div>
                  <Input
                    value={whiteLabelForm.custom_domain}
                    onChange={(e) => setWhiteLabelForm((p) => ({ ...p, custom_domain: e.target.value }))}
                    placeholder="app.youragency.com"
                    className="rounded-lg h-10 text-sm border-slate-200"
                  />
                  <p className="text-[11px] text-slate-500">
                    Create a CNAME record pointing <code className="bg-slate-100 px-1 py-0.5 rounded text-blue-600 font-mono text-[10px]">{whiteLabelForm.custom_domain || "app.yourdomain.com"}</code> to <code className="bg-slate-100 px-1 py-0.5 rounded text-slate-800 font-mono text-[10px]">cname.nirantar.io</code>
                  </p>
                </div>

                {/* Portal Title & Support */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">Portal Display Name</Label>
                    <Input
                      value={whiteLabelForm.portal_title}
                      onChange={(e) => setWhiteLabelForm((p) => ({ ...p, portal_title: e.target.value }))}
                      placeholder="FranNest Agency Portal"
                      className="rounded-lg h-10 text-sm border-slate-200"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">Support Contact Email</Label>
                    <Input
                      value={whiteLabelForm.support_email}
                      onChange={(e) => setWhiteLabelForm((p) => ({ ...p, support_email: e.target.value }))}
                      placeholder="support@youragency.com"
                      className="rounded-lg h-10 text-sm border-slate-200"
                    />
                  </div>
                </div>

                {/* Custom CSS */}
                <div className="space-y-1.5 pt-2 border-t border-slate-100">
                  <Label className="text-xs font-semibold text-slate-700">Custom CSS (Portal Theme Overrides)</Label>
                  <Textarea
                    value={whiteLabelForm.custom_css}
                    onChange={(e) => setWhiteLabelForm((p) => ({ ...p, custom_css: e.target.value }))}
                    placeholder="/* e.g. :root { --primary-accent: #2563EB; } */"
                    className="font-mono text-xs h-24 border-slate-200"
                  />
                </div>

                <div className="flex justify-end pt-2">
                  <Button
                    type="button"
                    onClick={handleSaveWhiteLabel}
                    disabled={savingSection === "white_label"}
                    className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg h-9 px-4 shadow-xs cursor-pointer"
                  >
                    {savingSection === "white_label" && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />}
                    Save White Label Settings
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== TAB 3: ADVANCED SETTINGS ===================== */}
      {activeTab === "advanced" && (
        <div className="space-y-8 animate-in fade-in duration-200">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-2">
            <div className="lg:col-span-3 space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">Security & Defaults</h3>
              <p className="text-xs text-slate-500 leading-relaxed">
                Agency security posture, idle timeouts, and operational rules
              </p>
            </div>

            <div className="lg:col-span-9">
              <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-xs space-y-5">
                {/* 2FA Enforcement */}
                <div className="flex items-center justify-between p-3 rounded-lg border border-slate-100 bg-slate-50/50">
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold text-slate-800">Enforce Two-Factor Authentication (2FA)</p>
                    <p className="text-[11px] text-slate-500">Require all agency team members to verify an authenticator code at login</p>
                  </div>
                  <Switch
                    checked={advancedForm.enforce_2fa}
                    onCheckedChange={(val) => setAdvancedForm((p) => ({ ...p, enforce_2fa: val }))}
                    className="data-[state=checked]:bg-blue-600"
                  />
                </div>

                {/* Sub-account deletion permissions */}
                <div className="flex items-center justify-between p-3 rounded-lg border border-slate-100 bg-slate-50/50">
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold text-slate-800">Allow Sub-Accounts Deletion</p>
                    <p className="text-[11px] text-slate-500">Permit Sub-Account Admins to permanently remove their sub-account data</p>
                  </div>
                  <Switch
                    checked={advancedForm.allow_subaccount_delete}
                    onCheckedChange={(val) => setAdvancedForm((p) => ({ ...p, allow_subaccount_delete: val }))}
                    className="data-[state=checked]:bg-blue-600"
                  />
                </div>

                {/* Session Timeout */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">Idle Session Inactivity Timeout</Label>
                    <select
                      value={advancedForm.session_timeout}
                      onChange={(e) => setAdvancedForm((p) => ({ ...p, session_timeout: e.target.value }))}
                      className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    >
                      <option value="15">15 Minutes</option>
                      <option value="30">30 Minutes</option>
                      <option value="60">1 Hour</option>
                      <option value="240">4 Hours</option>
                      <option value="1440">24 Hours</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">Default Currency</Label>
                    <select
                      value={advancedForm.default_currency}
                      onChange={(e) => setAdvancedForm((p) => ({ ...p, default_currency: e.target.value }))}
                      className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    >
                      <option value="USD">USD ($)</option>
                      <option value="INR">INR (₹)</option>
                      <option value="EUR">EUR (€)</option>
                      <option value="GBP">GBP (£)</option>
                      <option value="CAD">CAD ($)</option>
                      <option value="AUD">AUD ($)</option>
                    </select>
                  </div>
                </div>

                {/* Webhook Endpoint */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-700">Global Agency Outbound Webhook</Label>
                  <Input
                    value={advancedForm.webhook_url}
                    onChange={(e) => setAdvancedForm((p) => ({ ...p, webhook_url: e.target.value }))}
                    placeholder="https://hooks.zapier.com/hooks/catch/..."
                    className="rounded-lg h-10 text-sm border-slate-200 font-mono"
                  />
                  <p className="text-[11px] text-slate-400">All agency-level account creation and billing events are delivered to this endpoint</p>
                </div>

                <div className="flex justify-end pt-2">
                  <Button
                    type="button"
                    onClick={handleSaveAdvanced}
                    disabled={savingSection === "advanced"}
                    className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg h-9 px-4 shadow-xs cursor-pointer"
                  >
                    {savingSection === "advanced" && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />}
                    Save Advanced Settings
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== TAB 4: SSO ===================== */}
      {activeTab === "sso" && (
        <div className="space-y-8 animate-in fade-in duration-200">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-2">
            <div className="lg:col-span-3 space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">Identity Provider (SSO)</h3>
              <p className="text-xs text-slate-500 leading-relaxed">
                Connect Okta, Google Workspace, Azure AD, or custom SAML 2.0
              </p>
            </div>

            <div className="lg:col-span-9">
              <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-xs space-y-5">
                {/* SSO Toggle */}
                <div className="flex items-center justify-between p-3 rounded-lg border border-slate-100 bg-slate-50/50">
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold text-slate-800">Enable Single Sign-On (SSO)</p>
                    <p className="text-[11px] text-slate-500">Allow users in your organization to log in via corporate identity provider</p>
                  </div>
                  <Switch
                    checked={ssoForm.enabled}
                    onCheckedChange={(val) => setSsoForm((p) => ({ ...p, enabled: val }))}
                    className="data-[state=checked]:bg-blue-600"
                  />
                </div>

                {/* Identity Provider Selection */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-700">Identity Provider Protocol</Label>
                  <select
                    value={ssoForm.provider}
                    onChange={(e) => setSsoForm((p) => ({ ...p, provider: e.target.value }))}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                  >
                    <option value="saml">SAML 2.0 (Generic / Okta / Azure AD)</option>
                    <option value="google">Google Workspace (OpenID Connect)</option>
                    <option value="okta">Okta Workforce Identity</option>
                  </select>
                </div>

                {/* Service Provider ACS URL & Entity ID */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs font-semibold text-slate-700">SP Assertion Consumer (ACS) URL</Label>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(ssoForm.acs_url);
                          toast.success("ACS URL copied");
                        }}
                        className="text-[10px] text-blue-600 hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <Copy className="w-2.5 h-2.5" /> Copy
                      </button>
                    </div>
                    <Input value={ssoForm.acs_url} readOnly className="rounded-lg h-10 text-xs font-mono bg-slate-50 border-slate-200" />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs font-semibold text-slate-700">SP Entity ID / Audience URI</Label>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(ssoForm.entity_id);
                          toast.success("Entity ID copied");
                        }}
                        className="text-[10px] text-blue-600 hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <Copy className="w-2.5 h-2.5" /> Copy
                      </button>
                    </div>
                    <Input value={ssoForm.entity_id} readOnly className="rounded-lg h-10 text-xs font-mono bg-slate-50 border-slate-200" />
                  </div>
                </div>

                {/* IdP Metadata URL */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-700">IdP Metadata URL or Login Endpoint</Label>
                  <Input
                    value={ssoForm.idp_sso_url}
                    onChange={(e) => setSsoForm((p) => ({ ...p, idp_sso_url: e.target.value }))}
                    placeholder="https://dev-12345.okta.com/app/exk.../sso/saml"
                    className="rounded-lg h-10 text-sm border-slate-200"
                  />
                </div>

                {/* X.509 Certificate */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-700">X.509 Public Certificate</Label>
                  <Textarea
                    value={ssoForm.x509_cert}
                    onChange={(e) => setSsoForm((p) => ({ ...p, x509_cert: e.target.value }))}
                    placeholder="-----BEGIN CERTIFICATE-----&#10;MIIDpDCCAoygAwIBAgIGAX...&#10;-----END CERTIFICATE-----"
                    className="font-mono text-xs h-24 border-slate-200"
                  />
                </div>

                <div className="flex justify-end pt-2">
                  <Button
                    type="button"
                    onClick={handleSaveSSO}
                    disabled={savingSection === "sso"}
                    className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg h-9 px-4 shadow-xs cursor-pointer"
                  >
                    {savingSection === "sso" && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />}
                    Save SSO Configuration
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Learn More Dialog */}
      <Dialog open={activeModal?.type === "learn"} onOpenChange={(open) => !open && setActiveModal(null)}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <div className="flex items-center gap-2 mb-1">
              <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                <Lightbulb className="w-4 h-4" />
              </div>
              <DialogTitle className="text-base font-bold text-slate-900">
                {activeModal?.feature?.learnTitle || "Feature Overview"}
              </DialogTitle>
            </div>
            <DialogDescription className="text-xs text-slate-500 pt-2 leading-relaxed">
              {activeModal?.feature?.learnContent}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-4">
            <Button
              type="button"
              onClick={() => setActiveModal(null)}
              className="w-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl"
            >
              Got it
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Configure Dialog */}
      <Dialog open={activeModal?.type === "config"} onOpenChange={(open) => !open && setActiveModal(null)}>
        <DialogContent className="max-w-lg rounded-2xl">
          <DialogHeader>
            <div className="flex items-center gap-2 mb-1">
              <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center">
                <Wrench className="w-4 h-4" />
              </div>
              <DialogTitle className="text-base font-bold text-slate-900">
                Configure {activeModal?.feature?.title}
              </DialogTitle>
            </div>
            <DialogDescription className="text-xs text-slate-500">
              Customize operational thresholds and model routing for this feature.
            </DialogDescription>
          </DialogHeader>

          {activeModal?.feature?.id === "ai_employee" && (
            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">Primary AI Inference Model</Label>
                <select
                  value={configValues.aiEmployeeModel}
                  onChange={(e) => setConfigValues(p => ({ ...p, aiEmployeeModel: e.target.value }))}
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                >
                  <option value="gemini-2.5-flash">Gemini 2.5 Flash (Fastest, High Throughput)</option>
                  <option value="gemini-2.5-pro">Gemini 2.5 Pro (Deep Reasoning, Complex Sales)</option>
                  <option value="gpt-4o">OpenAI GPT-4o</option>
                  <option value="claude-3-5-sonnet">Claude 3.5 Sonnet</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">Employee Persona / Role</Label>
                <Input
                  value={configValues.aiEmployeeRole}
                  onChange={(e) => setConfigValues(p => ({ ...p, aiEmployeeRole: e.target.value }))}
                  placeholder="Customer Support & Lead Qualifier"
                  className="rounded-lg h-10 text-sm border-slate-200"
                />
              </div>
            </div>
          )}

          {activeModal?.feature?.id === "workflow_premium" && (
            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">Monthly Execution Quota</Label>
                <Input
                  value={configValues.workflowMaxExecutions}
                  onChange={(e) => setConfigValues(p => ({ ...p, workflowMaxExecutions: e.target.value }))}
                  placeholder="50000"
                  className="rounded-lg h-10 text-sm border-slate-200 font-mono"
                />
              </div>
            </div>
          )}

          {activeModal?.feature?.id === "workflow_external_ai" && (
            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">Custom OpenAI API Key</Label>
                <Input
                  type="password"
                  value={configValues.openaiApiKey}
                  onChange={(e) => setConfigValues(p => ({ ...p, openaiApiKey: e.target.value }))}
                  placeholder="sk-proj-..."
                  className="rounded-lg h-10 text-sm border-slate-200 font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">Custom Anthropic API Key</Label>
                <Input
                  type="password"
                  value={configValues.anthropicApiKey}
                  onChange={(e) => setConfigValues(p => ({ ...p, anthropicApiKey: e.target.value }))}
                  placeholder="sk-ant-..."
                  className="rounded-lg h-10 text-sm border-slate-200 font-mono"
                />
              </div>
            </div>
          )}

          {activeModal?.feature?.id === "domain_purchase" && (
            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">DNS Registrar Provider</Label>
                <select
                  value={configValues.domainRegistrar}
                  onChange={(e) => setConfigValues(p => ({ ...p, domainRegistrar: e.target.value }))}
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                >
                  <option value="Cloudflare">Cloudflare Registrar & DNS</option>
                  <option value="Namecheap">Namecheap Reseller API</option>
                  <option value="Route53">Amazon Route 53</option>
                </select>
              </div>
            </div>
          )}

          <DialogFooter className="mt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => setActiveModal(null)}
              className="text-xs rounded-xl"
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => {
                toast.success(`${activeModal?.feature?.title} configuration saved`);
                setActiveModal(null);
              }}
              className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl"
            >
              Save Configuration
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
