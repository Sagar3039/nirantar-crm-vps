import { useEffect, useState, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
  Info, Copy, Plus, AlertTriangle, ArrowRight, Loader2, Check
} from "lucide-react";
import { COUNTRIES, TIMEZONES, getDialCodeForCountry } from "@/utils/countries";
import { Switch } from "@/components/ui/switch";
import PhoneInput from "@/components/ui/phone-input";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { doc, getDoc, updateDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";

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

const BUSINESS_TYPES = [
  "Sole Proprietorship",
  "Partnership",
  "Limited Liability Company (LLC)",
  "Corporation (C-Corp)",
  "S-Corporation",
  "Non-Profit Corporation",
  "Cooperative",
  "Other"
];

const BUSINESS_INDUSTRIES = [
  "Advertising & Marketing",
  "Agriculture & Forestry",
  "Automotive & Vehicles",
  "Banking & Financial Services",
  "Construction & Contracting",
  "Dental & Orthodontics",
  "Education & Training",
  "Entertainment & Recreation",
  "Food & Beverage / Restaurant",
  "Healthcare & Medical",
  "Home Services & Trades",
  "Information Technology & SaaS",
  "Insurance",
  "Legal Services",
  "Manufacturing & Industrial",
  "Real Estate & Property Management",
  "Retail & E-commerce",
  "Transportation & Logistics",
  "Other"
];

const REGISTRATION_ID_TYPES = [
  "EIN (Employer Identification Number)",
  "DUNS (Data Universal Numbering System)",
  "TIN (Taxpayer Identification Number)",
  "VAT (Value Added Tax ID)",
  "CRN (Company Registration Number)",
  "Other"
];

const REGIONS = [
  "Africa",
  "Asia",
  "Europe",
  "Latin America",
  "USA and Canada"
];

const NICHES = [
  "Business Broker",
  "Advertising / Marketing Agency",
  "Automotive Dealership / Repair",
  "Coaching / Consulting",
  "Dental Practice",
  "E-commerce",
  "Education / Tutoring",
  "Financial Planning / CPA",
  "Fitness / Gym / Yoga",
  "Healthcare / Clinic",
  "Home Improvement / HVAC / Plumbing",
  "Hospitality / Restaurant / Cafe",
  "Insurance Brokerage",
  "Legal / Law Firm",
  "Real Estate Brokerage / Realtor",
  "Roofing / Solar",
  "Software / Technology / SaaS",
  "Other"
];

const CURRENCIES = [
  { code: "USD", label: "USD ($)" },
  { code: "EUR", label: "EUR (€)" },
  { code: "GBP", label: "GBP (£)" },
  { code: "CAD", label: "CAD ($)" },
  { code: "AUD", label: "AUD ($)" },
  { code: "INR", label: "INR (₹)" },
  { code: "NZD", label: "NZD ($)" },
  { code: "SGD", label: "SGD ($)" },
  { code: "JPY", label: "JPY (¥)" },
  { code: "AED", label: "AED (د.إ)" }
];

const LANGUAGES = [
  "English (United States)",
  "English (United Kingdom)",
  "English (Australia)",
  "English (Canada)",
  "Spanish (Latin America)",
  "Spanish (Spain)",
  "French (France)",
  "French (Canada)",
  "German",
  "Italian",
  "Portuguese (Brazil)",
  "Hindi",
  "Arabic",
  "Chinese (Simplified)"
];

const JOB_POSITIONS = [
  "Chief Executive Officer (CEO)",
  "Owner / Founder",
  "Managing Director",
  "Vice President",
  "Operations Director",
  "General Manager",
  "Marketing Director",
  "Sales Director",
  "Legal Counsel",
  "Other"
];

const defaultForm = {
  name: "",
  legal_business_name: "",
  logo_url: "",
  email: "",
  phone: "",
  branded_domain: "",
  website: "",
  business_niche: "Business Broker",
  business_currency: "USD",
  business_type: "",
  business_industry: "",
  registration_id_type: "",
  registration_number: "",
  is_not_registered: false,
  regions_of_operations: ["USA and Canada"],
  address: "",
  city: "",
  postal_code: "",
  state: "Minnesota",
  country: "United States",
  timezone: "America/New_York_EDT",
  platform_language: "English (United States)",
  outbound_language: "English (United States)",
  rep_first_name: "",
  rep_last_name: "",
  rep_email: "",
  rep_job_position: "",
  rep_phone: "",
  general_settings: {
    merge_facebook_messenger: false,
    merge_facebook_forms: false,
    disable_contact_timezone: false,
    bot_detection_enabled: false,
    verify_email_first_send: false,
    email_unsubscribe_enabled: true,
    unsubscribe_text: "If you no longer wish to receive these emails you may /*unsubscribe*/"
  },
  deduplication_settings: {
    allow_duplicates: false,
    primary_preference: "Email",
    secondary_preference: "Phone"
  }
};

export default function BasicDetailsTab({ accountId }) {
  const navigate = useNavigate();
  const fileInputRef = useRef(null);

  const [form, setForm] = useState(defaultForm);
  const [loading, setLoading] = useState(true);
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [savingBusinessInfo, setSavingBusinessInfo] = useState(false);
  const [savingAddress, setSavingAddress] = useState(false);
  const [savingRep, setSavingRep] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [editingUnsubscribe, setEditingUnsubscribe] = useState(false);
  const [customUnsubscribeText, setCustomUnsubscribeText] = useState("");

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        if (!accountId) return;
        const snap = await getDoc(doc(db, "SubAccount", accountId));
        if (snap.exists() && mounted) {
          const data = snap.data();
          setForm(prev => ({
            ...prev,
            ...data,
            name: data.name || data.friendly_business_name || prev.name,
            general_settings: {
              ...prev.general_settings,
              ...(data.general_settings || {})
            },
            deduplication_settings: {
              ...prev.deduplication_settings,
              ...(data.deduplication_settings || {})
            },
            regions_of_operations: Array.isArray(data.regions_of_operations)
              ? data.regions_of_operations
              : prev.regions_of_operations
          }));
          setCustomUnsubscribeText(
            data.general_settings?.unsubscribe_text || ""
          );
        }
      } catch (err) {
        console.error("Error loading SubAccount:", err);
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => { mounted = false; };
  }, [accountId]);

  const handleChange = (key, val) => {
    setForm(prev => ({ ...prev, [key]: val }));
  };

  const handleCountryChange = (cName) => {
    const dialCode = getDialCodeForCountry(cName);
    setForm(prev => ({
      ...prev,
      country: cName,
      phone_country_code: dialCode
    }));
  };

  const copyLocationId = () => {
    if (!accountId) return;
    navigator.clipboard.writeText(accountId);
    setCopiedId(true);
    toast.success("Location ID copied to clipboard");
    setTimeout(() => setCopiedId(false), 2500);
  };

  // Logo upload handler (reads file as Base64 DataURL, validates max 2.5 MB)
  const handleLogoUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 2.5 * 1024 * 1024) {
      toast.error("Logo file size exceeds 2.5 MB limit");
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result;
      if (dataUrl) {
        setForm(prev => ({ ...prev, logo_url: dataUrl }));
        toast.success("Logo uploaded. Click 'Update Information' to save.");
      }
    };
    reader.readAsDataURL(file);
  };

  const removeLogo = () => {
    setForm(prev => ({ ...prev, logo_url: "" }));
    if (fileInputRef.current) fileInputRef.current.value = "";
    toast.success("Logo removed");
  };

  const handleRegionToggle = (region) => {
    const current = form.regions_of_operations || [];
    const updated = current.includes(region)
      ? current.filter(r => r !== region)
      : [...current, region];
    setForm(prev => ({ ...prev, regions_of_operations: updated }));
  };

  const handleGeneralSettingToggle = async (key, val) => {
    const updated = {
      ...form.general_settings,
      [key]: val
    };
    setForm(prev => ({ ...prev, general_settings: updated }));
    try {
      await updateDoc(doc(db, "SubAccount", accountId), { general_settings: updated });
    } catch (err) {
      console.error("Failed to update general settings:", err);
      toast.error("Failed to update setting");
    }
  };

  const handleDeduplicationChange = async (key, val) => {
    const updated = {
      ...form.deduplication_settings,
      [key]: val
    };
    setForm(prev => ({ ...prev, deduplication_settings: updated }));
    try {
      await updateDoc(doc(db, "SubAccount", accountId), { deduplication_settings: updated });
      toast.success("Contact deduplication preferences saved");
    } catch (err) {
      console.error("Failed to update deduplication settings:", err);
      toast.error("Failed to save deduplication preferences");
    }
  };

  // Card 1: General Information Save
  const handleUpdateGeneral = async () => {
    setSavingGeneral(true);
    try {
      const payload = {
        name: form.name.trim(),
        friendly_business_name: form.name.trim(),
        legal_business_name: (form.legal_business_name || "").trim(),
        logo_url: form.logo_url || "",
        email: (form.email || "").trim(),
        phone: (form.phone || "").trim(),
        branded_domain: (form.branded_domain || "").trim(),
        website: (form.website || "").trim(),
        business_niche: form.business_niche || "",
        business_currency: form.business_currency || "USD"
      };
      await updateDoc(doc(db, "SubAccount", accountId), payload);
      toast.success("General Information updated successfully");
    } catch (err) {
      console.error("Failed to save general information:", err);
      toast.error("Failed to update general information");
    } finally {
      setSavingGeneral(false);
    }
  };

  // Card 2: Business Information Save
  const handleUpdateBusinessInfo = async () => {
    setSavingBusinessInfo(true);
    try {
      const payload = {
        business_type: form.business_type || "",
        business_industry: form.business_industry || "",
        registration_id_type: form.registration_id_type || "",
        registration_number: form.is_not_registered ? "" : (form.registration_number || "").trim(),
        is_not_registered: Boolean(form.is_not_registered),
        regions_of_operations: form.regions_of_operations || []
      };
      await updateDoc(doc(db, "SubAccount", accountId), payload);
      toast.success("Business Information updated successfully");
    } catch (err) {
      console.error("Failed to save business information:", err);
      toast.error("Failed to update business information");
    } finally {
      setSavingBusinessInfo(false);
    }
  };

  // Card 3: Business Physical Address Save
  const handleUpdateAddress = async () => {
    setSavingAddress(true);
    try {
      const payload = {
        address: (form.address || "").trim(),
        city: (form.city || "").trim(),
        postal_code: (form.postal_code || "").trim(),
        state: form.state || "",
        country: form.country || "United States",
        timezone: form.timezone || "America/New_York_EDT",
        platform_language: form.platform_language || "English (United States)",
        outbound_language: form.outbound_language || "English (United States)"
      };
      await updateDoc(doc(db, "SubAccount", accountId), payload);
      toast.success("Business physical address updated successfully");
    } catch (err) {
      console.error("Failed to save address:", err);
      toast.error("Failed to update physical address");
    } finally {
      setSavingAddress(false);
    }
  };

  // Card 4: Authorized Representative Save
  const handleUpdateRepresentative = async () => {
    setSavingRep(true);
    try {
      const payload = {
        rep_first_name: (form.rep_first_name || "").trim(),
        rep_last_name: (form.rep_last_name || "").trim(),
        rep_email: (form.rep_email || "").trim(),
        rep_job_position: form.rep_job_position || "",
        rep_phone: (form.rep_phone || "").trim()
      };
      await updateDoc(doc(db, "SubAccount", accountId), payload);
      toast.success("Authorized representative updated successfully");
    } catch (err) {
      console.error("Failed to save authorized representative:", err);
      toast.error("Failed to update authorized representative");
    } finally {
      setSavingRep(false);
    }
  };

  const handleSaveCustomUnsubscribe = async () => {
    const updated = {
      ...form.general_settings,
      unsubscribe_text: customUnsubscribeText.trim() || defaultForm.general_settings.unsubscribe_text
    };
    setForm(prev => ({ ...prev, general_settings: updated }));
    setEditingUnsubscribe(false);
    try {
      await updateDoc(doc(db, "SubAccount", accountId), { general_settings: updated });
      toast.success("Unsubscribe disclaimer updated");
    } catch (err) {
      console.error("Failed to save unsubscribe text:", err);
      toast.error("Failed to save unsubscribe text");
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
        <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
      </div>
    );
  }

  return (
    <TooltipProvider delayDuration={150}>
      <div className="space-y-6 pb-12 max-w-[1400px]">
        {/* Page Title & Subtitle */}
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Business Profile Settings</h1>
          <p className="text-xs text-slate-500 mt-1">Manage your business profile information & settings</p>
        </div>

        {/* 2-Column Responsive Layout Matching GHL Screenshot */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">

          {/* =========================================================================
              LEFT COLUMN
             ========================================================================= */}
          <div className="space-y-6">

            {/* CARD 1: General Information */}
            <div className="bg-white border border-slate-200/80 rounded-xl p-6 shadow-2xs space-y-5">
              {/* Header with Location ID */}
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <h2 className="text-sm font-bold text-slate-900">General Information</h2>
                <div className="flex items-center gap-1.5 text-xs text-slate-600">
                  <span>Location ID</span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Info className="w-3.5 h-3.5 text-slate-400 hover:text-slate-600 cursor-pointer" />
                    </TooltipTrigger>
                    <TooltipContent className="bg-slate-900 text-white text-[11px] rounded-lg">
                      Unique identifier for this sub-account location
                    </TooltipContent>
                  </Tooltip>
                  <code className="text-slate-800 bg-slate-100 font-mono text-[11px] px-2 py-0.5 rounded border border-slate-200">
                    {accountId || "—"}
                  </code>
                  <button
                    type="button"
                    onClick={copyLocationId}
                    title="Copy Location ID"
                    className="p-1 hover:text-blue-600 rounded text-slate-500 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    {copiedId ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              {/* Business Logo Area */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5 pt-1">
                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="w-40 h-24 rounded-xl border-2 border-dashed border-slate-200 hover:border-blue-400 bg-slate-50 flex items-center justify-center cursor-pointer overflow-hidden transition-all flex-shrink-0 group relative"
                  title="Click to upload logo"
                >
                  {form.logo_url ? (
                    <img
                      src={form.logo_url}
                      alt="Business Logo"
                      className="w-full h-full object-contain p-2"
                    />
                  ) : (
                    <Plus className="w-8 h-8 text-slate-400 group-hover:text-blue-500 transition-colors" />
                  )}
                </div>

                <div className="space-y-2">
                  <div>
                    <h3 className="text-xs font-bold text-slate-900">Business Logo</h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      The proposed size is 350px * 180px. No bigger than 2.5 MB
                    </p>
                  </div>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleLogoUpload}
                    className="hidden"
                  />

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 hover:border-slate-400 transition-colors cursor-pointer shadow-2xs"
                    >
                      Upload
                    </button>
                    <button
                      type="button"
                      onClick={removeLogo}
                      disabled={!form.logo_url}
                      className="px-3.5 py-1.5 text-xs font-semibold text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 hover:text-rose-600 disabled:opacity-40 disabled:hover:text-slate-600 transition-colors cursor-pointer shadow-2xs"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              </div>

              {/* Friendly Business Name */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Friendly Business Name
                </label>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => handleChange("name", e.target.value)}
                  placeholder="e.g. F2 Franchising"
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                />
              </div>

              {/* Legal Business Name */}
              <div>
                <label className="text-xs font-semibold text-slate-700 flex items-center gap-1 mb-1">
                  <span>Legal Business Name</span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Info className="w-3.5 h-3.5 text-slate-400 hover:text-slate-600 cursor-pointer" />
                    </TooltipTrigger>
                    <TooltipContent className="bg-slate-900 text-white text-[11px] rounded-lg">
                      Enter the registered legal name of the entity
                    </TooltipContent>
                  </Tooltip>
                </label>
                <input
                  type="text"
                  value={form.legal_business_name}
                  onChange={(e) => handleChange("legal_business_name", e.target.value)}
                  placeholder="Legal Business Name"
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  Enter the exact legal business name, as registered with the EIN
                </p>
              </div>

              {/* Business Email & Business Phone */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">
                    Business Email
                  </label>
                  <input
                    type="email"
                    value={form.email}
                    onChange={(e) => handleChange("email", e.target.value)}
                    placeholder="contact@example.com"
                    className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">
                    Business Phone
                  </label>
                  <PhoneInput
                    value={form.phone}
                    onChange={(e) => handleChange("phone", e.target.value)}
                    placeholder="Business Phone"
                    size="sm"
                  />
                </div>
              </div>

              {/* Branded Domain */}
              <div>
                <label className="text-xs font-semibold text-slate-700 flex items-center gap-1 mb-1">
                  <span>Branded Domain</span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Info className="w-3.5 h-3.5 text-slate-400 hover:text-slate-600 cursor-pointer" />
                    </TooltipTrigger>
                    <TooltipContent className="bg-slate-900 text-white text-[11px] rounded-lg">
                      Custom white-label domain for tracking links and portals
                    </TooltipContent>
                  </Tooltip>
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={form.branded_domain}
                    onChange={(e) => handleChange("branded_domain", e.target.value)}
                    placeholder="Branded Domain"
                    className="flex-1 border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const domain = prompt("Enter branded domain to connect (e.g. portal.mybrand.com):", form.branded_domain || "");
                      if (domain) {
                        handleChange("branded_domain", domain.trim());
                        toast.success(`Connected domain: ${domain.trim()}`);
                      }
                    }}
                    className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg flex items-center gap-1 cursor-pointer transition-colors shadow-2xs whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Domain
                  </button>
                </div>
              </div>

              {/* Business Website */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Business Website
                </label>
                <input
                  type="text"
                  value={form.website}
                  onChange={(e) => handleChange("website", e.target.value)}
                  placeholder="https://f-2i.com/"
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                />
              </div>

              {/* Business Niche & Business Currency */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">
                    Business Niche
                  </label>
                  <select
                    value={form.business_niche}
                    onChange={(e) => handleChange("business_niche", e.target.value)}
                    className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                  >
                    <option value="">Choose one..</option>
                    {NICHES.map(n => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-700 flex items-center gap-1 mb-1">
                    <span>Business Currency</span>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Info className="w-3.5 h-3.5 text-slate-400 hover:text-slate-600 cursor-pointer" />
                      </TooltipTrigger>
                      <TooltipContent className="bg-slate-900 text-white text-[11px] rounded-lg">
                        Primary currency used for invoicing and pipelines
                      </TooltipContent>
                    </Tooltip>
                  </label>
                  <select
                    value={form.business_currency}
                    onChange={(e) => handleChange("business_currency", e.target.value)}
                    className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                  >
                    <option value="">Choose one..</option>
                    {CURRENCIES.map(c => (
                      <option key={c.code} value={c.code}>{c.label}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Card Footer Button */}
              <div className="flex justify-end pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleUpdateGeneral}
                  disabled={savingGeneral}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg text-xs transition-colors cursor-pointer shadow-xs disabled:opacity-50 flex items-center gap-1.5"
                >
                  {savingGeneral && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Update Information
                </button>
              </div>
            </div>

            {/* CARD 2: Business Information */}
            <div className="bg-white border border-slate-200/80 rounded-xl p-6 shadow-2xs space-y-4">
              <h2 className="text-sm font-bold text-slate-900 pb-3 border-b border-slate-100">
                Business Information
              </h2>

              {/* Business Type */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Business Type
                </label>
                <select
                  value={form.business_type}
                  onChange={(e) => handleChange("business_type", e.target.value)}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                >
                  <option value="">Pick Business Type</option>
                  {BUSINESS_TYPES.map(t => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>

              {/* Business Industry */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Business Industry
                </label>
                <select
                  value={form.business_industry}
                  onChange={(e) => handleChange("business_industry", e.target.value)}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                >
                  <option value="">Pick Business Industry</option>
                  {BUSINESS_INDUSTRIES.map(ind => (
                    <option key={ind} value={ind}>{ind}</option>
                  ))}
                </select>
              </div>

              {/* Business Registration ID Type */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Business Registration ID Type
                </label>
                <select
                  value={form.registration_id_type}
                  onChange={(e) => handleChange("registration_id_type", e.target.value)}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                >
                  <option value="">Pick Business Registration ID Type</option>
                  {REGISTRATION_ID_TYPES.map(rt => (
                    <option key={rt} value={rt}>{rt}</option>
                  ))}
                </select>
              </div>

              {/* Business Registration Number */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Business Registration Number
                </label>
                <input
                  type="text"
                  disabled={form.is_not_registered}
                  value={form.registration_number}
                  onChange={(e) => handleChange("registration_number", e.target.value)}
                  placeholder="Business Registration Number"
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800 disabled:bg-slate-50 disabled:text-slate-400"
                />
              </div>

              {/* My business is Not registered checkbox */}
              <div className="flex items-center gap-2 pt-0.5">
                <input
                  type="checkbox"
                  id="not-registered-check"
                  checked={form.is_not_registered}
                  onChange={(e) => handleChange("is_not_registered", e.target.checked)}
                  className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                />
                <label htmlFor="not-registered-check" className="text-xs text-slate-700 cursor-pointer select-none">
                  My business is Not registered
                </label>
              </div>

              {/* Business Regions of Operations */}
              <div className="space-y-2 pt-2">
                <label className="text-xs font-semibold text-slate-700 block">
                  Business Regions of Operations
                </label>
                <div className="space-y-1.5">
                  {REGIONS.map(reg => {
                    const isChecked = (form.regions_of_operations || []).includes(reg);
                    return (
                      <label key={reg} className="flex items-center gap-2 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => handleRegionToggle(reg)}
                          className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                        />
                        <span className="text-xs text-slate-700">{reg}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Card Footer Button */}
              <div className="flex justify-end pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleUpdateBusinessInfo}
                  disabled={savingBusinessInfo}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg text-xs transition-colors cursor-pointer shadow-xs disabled:opacity-50 flex items-center gap-1.5"
                >
                  {savingBusinessInfo && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Update Information
                </button>
              </div>
            </div>

          </div>

          {/* =========================================================================
              RIGHT COLUMN
             ========================================================================= */}
          <div className="space-y-6">

            {/* CARD 3: Business Physical Address */}
            <div className="bg-white border border-slate-200/80 rounded-xl p-6 shadow-2xs space-y-4">
              <div className="flex items-center gap-1 pb-3 border-b border-slate-100">
                <h2 className="text-sm font-bold text-slate-900">Business Physical Address</h2>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Info className="w-3.5 h-3.5 text-slate-400 hover:text-slate-600 cursor-pointer" />
                  </TooltipTrigger>
                  <TooltipContent className="bg-slate-900 text-white text-[11px] rounded-lg">
                    Official address used for mail and compliance
                  </TooltipContent>
                </Tooltip>
              </div>

              {/* Street Address */}
              <div>
                <label className="text-xs font-semibold text-slate-700 flex items-center gap-1 mb-1">
                  <span>Street Address</span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Info className="w-3.5 h-3.5 text-slate-400 hover:text-slate-600 cursor-pointer" />
                    </TooltipTrigger>
                    <TooltipContent className="bg-slate-900 text-white text-[11px] rounded-lg">
                      Physical street name, suite or building number
                    </TooltipContent>
                  </Tooltip>
                </label>
                <input
                  type="text"
                  value={form.address}
                  onChange={(e) => handleChange("address", e.target.value)}
                  placeholder="339 Woodlawn Avenue"
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                />
              </div>

              {/* City & Postal/Zip Code */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">
                    City
                  </label>
                  <input
                    type="text"
                    value={form.city}
                    onChange={(e) => handleChange("city", e.target.value)}
                    placeholder="St. Paul"
                    className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">
                    Postal/Zip Code
                  </label>
                  <input
                    type="text"
                    value={form.postal_code}
                    onChange={(e) => handleChange("postal_code", e.target.value)}
                    placeholder="55105"
                    className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                  />
                </div>
              </div>

              {/* State / Prov / Region */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  State / Prov / Region
                </label>
                <select
                  value={form.state}
                  onChange={(e) => handleChange("state", e.target.value)}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                >
                  <option value="">Choose state...</option>
                  {US_STATES.map(s => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                  {form.state && !US_STATES.includes(form.state) && (
                    <option value={form.state}>{form.state}</option>
                  )}
                </select>
              </div>

              {/* Country */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Country
                </label>
                <select
                  value={form.country}
                  onChange={(e) => handleCountryChange(e.target.value)}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                >
                  {COUNTRIES.map(c => (
                    <option key={c.code} value={c.name}>{c.name}</option>
                  ))}
                </select>
              </div>

              {/* Time Zone * */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Time Zone <span className="text-red-500">*</span>
                </label>
                <select
                  value={form.timezone}
                  onChange={(e) => handleChange("timezone", e.target.value)}
                  required
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                >
                  {TIMEZONES.map(tz => (
                    <option key={tz.value} value={tz.value}>{tz.label}</option>
                  ))}
                </select>
              </div>

              {/* Platform Language */}
              <div>
                <label className="text-xs font-semibold text-slate-700 flex items-center gap-1 mb-1">
                  <span>Platform Language</span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Info className="w-3.5 h-3.5 text-slate-400 hover:text-slate-600 cursor-pointer" />
                    </TooltipTrigger>
                    <TooltipContent className="bg-slate-900 text-white text-[11px] rounded-lg">
                      Default interface language for this sub-account
                    </TooltipContent>
                  </Tooltip>
                </label>
                <select
                  value={form.platform_language}
                  onChange={(e) => handleChange("platform_language", e.target.value)}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                >
                  {LANGUAGES.map(lang => (
                    <option key={lang} value={lang}>{lang}</option>
                  ))}
                </select>
              </div>

              {/* Outbound communication language for custom values */}
              <div>
                <label className="text-xs font-semibold text-slate-700 flex items-center gap-1 mb-1">
                  <span>Outbound communication language for custom values</span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Info className="w-3.5 h-3.5 text-slate-400 hover:text-slate-600 cursor-pointer" />
                    </TooltipTrigger>
                    <TooltipContent className="bg-slate-900 text-white text-[11px] rounded-lg">
                      Determines date/currency/number formatting in outbound communications
                    </TooltipContent>
                  </Tooltip>
                </label>
                <select
                  value={form.outbound_language}
                  onChange={(e) => handleChange("outbound_language", e.target.value)}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                >
                  {LANGUAGES.map(lang => (
                    <option key={lang} value={lang}>{lang}</option>
                  ))}
                </select>
              </div>

              {/* Card Footer Button */}
              <div className="flex justify-end pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleUpdateAddress}
                  disabled={savingAddress}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg text-xs transition-colors cursor-pointer shadow-xs disabled:opacity-50 flex items-center gap-1.5"
                >
                  {savingAddress && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Update
                </button>
              </div>
            </div>

            {/* CARD 4: Authorized Representative */}
            <div className="bg-white border border-slate-200/80 rounded-xl p-6 shadow-2xs space-y-4">
              <h2 className="text-sm font-bold text-slate-900 pb-3 border-b border-slate-100">
                Authorized Representative
              </h2>

              {/* First Name & Last Name */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">
                    First Name
                  </label>
                  <input
                    type="text"
                    value={form.rep_first_name}
                    onChange={(e) => handleChange("rep_first_name", e.target.value)}
                    placeholder="First Name"
                    className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">
                    Last Name
                  </label>
                  <input
                    type="text"
                    value={form.rep_last_name}
                    onChange={(e) => handleChange("rep_last_name", e.target.value)}
                    placeholder="Last Name"
                    className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                  />
                </div>
              </div>

              {/* Representative Email */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Representative Email
                </label>
                <input
                  type="email"
                  value={form.rep_email}
                  onChange={(e) => handleChange("rep_email", e.target.value)}
                  placeholder="Representative Email"
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                />
              </div>

              {/* Job Position */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Job Position
                </label>
                <select
                  value={form.rep_job_position}
                  onChange={(e) => handleChange("rep_job_position", e.target.value)}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                >
                  <option value="">Pick Job Position</option>
                  {JOB_POSITIONS.map(p => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </div>

              {/* Phone Number (With Country Code) */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Phone Number (With Country Code)
                </label>
                <PhoneInput
                  value={form.rep_phone}
                  onChange={(e) => handleChange("rep_phone", e.target.value)}
                  placeholder="Phone Number"
                  size="sm"
                />
              </div>

              {/* Card Footer Button */}
              <div className="flex justify-end pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleUpdateRepresentative}
                  disabled={savingRep}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg text-xs transition-colors cursor-pointer shadow-xs disabled:opacity-50 flex items-center gap-1.5"
                >
                  {savingRep && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Update Information
                </button>
              </div>
            </div>

            {/* CARD 5: General */}
            <div className="bg-white border border-slate-200/80 rounded-xl p-6 shadow-2xs space-y-3.5">
              <h2 className="text-sm font-bold text-slate-900 pb-3 border-b border-slate-100">
                General
              </h2>

              <div className="space-y-3">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.general_settings.merge_facebook_messenger}
                    onChange={(e) => handleGeneralSettingToggle("merge_facebook_messenger", e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                  />
                  <span className="text-xs text-slate-700 leading-relaxed">
                    Merge Facebook contacts by matching contact names from Messenger conversations
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.general_settings.merge_facebook_forms}
                    onChange={(e) => handleGeneralSettingToggle("merge_facebook_forms", e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                  />
                  <span className="text-xs text-slate-700 leading-relaxed">
                    Merge Facebook contacts by matching contact names from Facebook Lead Form submissions
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.general_settings.disable_contact_timezone}
                    onChange={(e) => handleGeneralSettingToggle("disable_contact_timezone", e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                  />
                  <span className="text-xs text-slate-700 leading-relaxed">
                    Disable Contact Timezone
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.general_settings.bot_detection_enabled}
                    onChange={(e) => handleGeneralSettingToggle("bot_detection_enabled", e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                  />
                  <span className="text-xs text-slate-700 leading-relaxed flex items-center gap-1">
                    Bot Detection Preventing Statistics Increment and Automation Execution
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Info className="w-3.5 h-3.5 text-slate-400 hover:text-slate-600 cursor-pointer flex-shrink-0" />
                      </TooltipTrigger>
                      <TooltipContent className="bg-slate-900 text-white text-[11px] rounded-lg">
                        Filters automated scanners and email protection bot clicks from triggering workflows
                      </TooltipContent>
                    </Tooltip>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.general_settings.verify_email_first_send}
                    onChange={(e) => handleGeneralSettingToggle("verify_email_first_send", e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                  />
                  <span className="text-xs text-slate-700 leading-relaxed flex items-center gap-1">
                    Verify Email Address when first email is sent to a new contact.
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Info className="w-3.5 h-3.5 text-slate-400 hover:text-slate-600 cursor-pointer flex-shrink-0" />
                      </TooltipTrigger>
                      <TooltipContent className="bg-slate-900 text-white text-[11px] rounded-lg">
                        Performs DNS and mailbox verification before dispatching emails
                      </TooltipContent>
                    </Tooltip>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.general_settings.email_unsubscribe_enabled}
                    onChange={(e) => handleGeneralSettingToggle("email_unsubscribe_enabled", e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                  />
                  <span className="text-xs text-slate-700 leading-relaxed flex items-center gap-1">
                    Make Email compliant by adding an Unsubscribe link
                    <span className="text-slate-400 text-[11px]">( (i) How does it work? )</span>
                    in your email.
                  </span>
                </label>

                {/* Sub-box for Unsubscribe Disclaimer */}
                {form.general_settings.email_unsubscribe_enabled && (
                  <div className="ml-6 mt-1 border border-slate-200 rounded-lg p-2.5 bg-slate-50/50 flex items-center justify-between gap-2">
                    {editingUnsubscribe ? (
                      <div className="flex-1 flex items-center gap-2">
                        <input
                          type="text"
                          value={customUnsubscribeText}
                          onChange={(e) => setCustomUnsubscribeText(e.target.value)}
                          className="flex-1 border border-slate-300 rounded px-2 py-1 text-xs bg-white text-slate-800"
                        />
                        <button
                          type="button"
                          onClick={handleSaveCustomUnsubscribe}
                          className="text-xs px-2.5 py-1 bg-blue-600 text-white rounded font-medium hover:bg-blue-700 cursor-pointer"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingUnsubscribe(false)}
                          className="text-xs px-2 py-1 border border-slate-200 rounded hover:bg-slate-100 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        <span className="text-[11px] text-slate-600 truncate flex-1 font-mono">
                          {form.general_settings.unsubscribe_text || defaultForm.general_settings.unsubscribe_text}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setCustomUnsubscribeText(form.general_settings.unsubscribe_text || defaultForm.general_settings.unsubscribe_text);
                            setEditingUnsubscribe(true);
                          }}
                          className="text-xs text-blue-600 hover:text-blue-700 font-semibold cursor-pointer whitespace-nowrap hover:underline"
                        >
                          Customize
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* CARD 6: Contact Deduplication Preferences (User Request & GHL Standard) */}
            <div className="bg-white border border-slate-200/80 rounded-xl p-6 shadow-2xs space-y-4">
              <h2 className="text-sm font-bold text-slate-900 pb-3 border-b border-slate-100">
                Contact Deduplication Preferences
              </h2>

              {/* Allow Duplicate Contact Toggle */}
              <div className="flex items-center gap-3">
                <Switch
                  checked={form.deduplication_settings.allow_duplicates}
                  onCheckedChange={(checked) => handleDeduplicationChange("allow_duplicates", checked)}
                />
                <span className="text-xs font-semibold text-slate-700 select-none">
                  Allow Duplicate Contact
                </span>
              </div>

              {/* Find existing contacts based on */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Find existing contacts based on
                </label>
                <select
                  value={form.deduplication_settings.primary_preference}
                  onChange={(e) => handleDeduplicationChange("primary_preference", e.target.value)}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                >
                  <option value="Email">Email</option>
                  <option value="Phone">Phone</option>
                  <option value="Email or Phone">Email or Phone</option>
                </select>
              </div>

              {/* Second preference for search (Optional) */}
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Second preference for search (Optional)
                </label>
                <select
                  value={form.deduplication_settings.secondary_preference}
                  onChange={(e) => handleDeduplicationChange("secondary_preference", e.target.value)}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                >
                  <option value="Phone">Phone</option>
                  <option value="Email">Email</option>
                  <option value="None">None</option>
                </select>
              </div>
            </div>

            {/* CARD 7: Looking for Missed Call Textback Settings? (Amber callout banner) */}
            <div className="border border-amber-200 bg-amber-50/70 rounded-xl p-5 space-y-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
                <div>
                  <h4 className="text-xs font-bold text-amber-900">
                    Looking for Missed Call Textback Settings?
                  </h4>
                  <p className="text-[11px] text-amber-800/90 mt-0.5 leading-relaxed">
                    You can now find these settings under &apos;Voicemail and Missed Call Text-Back&apos; in &apos;Advanced Settings&apos;
                  </p>
                </div>
              </div>

              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => navigate(`/account/${accountId}/phone-system`)}
                  className="text-xs font-semibold text-amber-900 hover:text-amber-950 bg-white/80 hover:bg-white border border-amber-300 px-3.5 py-1.5 rounded-lg transition-colors cursor-pointer shadow-2xs flex items-center gap-1.5"
                >
                  <span>Go To Missed Call Textback Settings</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

          </div>

        </div>
      </div>
    </TooltipProvider>
  );
}