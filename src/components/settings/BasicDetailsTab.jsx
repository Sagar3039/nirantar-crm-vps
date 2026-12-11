import { useEffect, useState, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
  Info, Copy, Plus, ArrowRight, Loader2, Check, Lock
} from "lucide-react";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { COUNTRIES, TIMEZONES, getDialCodeForCountry, normalizeTimezone } from "@/utils/countries";
import { stateAfterCountryChange, statesOf } from "@/utils/states";
import { withHttps } from "@/lib/websiteUrl";
import { browserTimeZone, currencyForAccount, defaultCurrency } from "@/lib/localeDefaults";
import { Switch } from "@/components/ui/switch";
import PhoneInput from "@/components/ui/phone-input";
import ChangeMainContactDialog from "@/components/subaccounts/ChangeMainContactDialog";
import { Button } from "@/components/ui/button";
import { SkeletonForm } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { readSubAccount, writeSubAccount } from "@/lib/tenancyWrites";
import { industryOf, isOnboardingIndustryId } from "@/utils/businessTypes";
import { PageHeader } from "@/components/app/kit";

import { promptText } from "@/components/app/confirm";
import { uploadFile, imageExtension } from "@/lib/storageUpload";
import { useTranslation } from "@/i18n/react";

/** "Limited Liability Company (LLC)" -> "limited_liability_company_llc": the dictionary key of a stored option. */
const optionKey = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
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
  { code: "USD", label: "USD ($)" }, // i18n-ignore (currency code and symbol)
  { code: "EUR", label: "EUR (€)" }, // i18n-ignore
  { code: "GBP", label: "GBP (£)" }, // i18n-ignore
  { code: "CAD", label: "CAD ($)" }, // i18n-ignore
  { code: "AUD", label: "AUD ($)" }, // i18n-ignore
  { code: "INR", label: "INR (₹)" }, // i18n-ignore
  { code: "NZD", label: "NZD ($)" }, // i18n-ignore
  { code: "SGD", label: "SGD ($)" }, // i18n-ignore
  { code: "JPY", label: "JPY (¥)" }, // i18n-ignore
  { code: "AED", label: "AED (د.إ)" } // i18n-ignore
];

// Platform / outbound language pickers were removed: the app has no translations and template rendering
// ignores a language, so the choice changed nothing. Existing saved values are kept as they are.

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
  business_niche: "", // and state below: empty until somebody picks one, so a save never stores a choice nobody made
  // Unset values follow the account's country / the viewer's locale (see localeDefaults.js), not USD / New York.
  business_currency: defaultCurrency(),
  business_type: "",
  business_industry: "",
  registration_id_type: "",
  registration_number: "",
  is_not_registered: false,
  regions_of_operations: ["USA and Canada"],
  address: "",
  city: "",
  postal_code: "",
  state: "",
  country: "United States",
  timezone: browserTimeZone(),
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

/**
 * canEdit - false for a Viewer of this sub-account: the SubAccount update rule and the branding upload rule both
 * refuse viewers. Staff (non-viewer members) may save every field on this page, so they keep full edit rights.
 * Read-only keeps everything visible; each card's controls sit in a disabled <fieldset>.
 */
export default function BasicDetailsTab({ accountId, showHeader = true, canEdit = true }) {
  const { t } = useTranslation("settings");
  // Option lists keep their stored (English) values; only the text shown is translated.
  const optionLabel = (group, value) => t(`business.options.${group}.${optionKey(value)}`, { defaultValue: value });
  const navigate = useNavigate();
  const fileInputRef = useRef(null);
  const [logoUploading, setLogoUploading] = useState(false);
  const readOnly = !canEdit;
  const fieldsetCls = (space) => `m-0 min-w-0 border-0 p-0 ${space}${readOnly ? " [&_*]:!cursor-default" : ""}`;
  // Auto-save state per sub-account and settings group (general / deduplication): the value the server last confirmed
  // (and which save confirmed it), so a failed auto-save can put the switches back, plus the saves still on their way.
  // Keyed by account and replaced on every account load, so a save that finishes after a switch changes nothing.
  const confirmedRef = useRef({});
  const currentAccountRef = useRef(accountId);
  currentAccountRef.current = accountId;
  const groupState = (acc, field) => {
    const byAccount = (confirmedRef.current[acc] ||= {});
    return (byAccount[field] ||= { confirmed: undefined, confirmedSeq: 0, seq: 0, inFlight: new Set() });
  };

  const [form, setForm] = useState(defaultForm);
  const stateList = statesOf(form.country); // [] = no list for this country: the state is typed
  const [contactField, setContactField] = useState(null); // "email" | "phone": the change dialog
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
    confirmedRef.current = { [accountId]: {} }; // results of saves made for another account (or an earlier visit) are dropped
    (async () => {
      try {
        if (!accountId) return;
        // A VPS sub-account is read from the VPS (the master of its settings), others from Firestore.
        const data = await readSubAccount(accountId);
        if (data && mounted) {
          // Defaults (not the previous account's values) fill whatever this account hasn't saved yet.
          const general_settings = { ...defaultForm.general_settings, ...(data.general_settings || {}) };
          const deduplication_settings = { ...defaultForm.deduplication_settings, ...(data.deduplication_settings || {}) };
          for (const [field, value] of [["general_settings", general_settings], ["deduplication_settings", deduplication_settings]]) {
            const g = groupState(accountId, field);
            if (g.confirmedSeq === 0) g.confirmed = value; // an auto-save already confirmed is newer than this read
          }
          setForm(prev => ({
            ...prev,
            ...data,
            name: data.name || data.friendly_business_name || prev.name,
            // Older docs saved the non-IANA "America/New_York_EDT".
            timezone: normalizeTimezone(data.timezone, prev.timezone),
            business_currency: currencyForAccount(data),
            // Sub-accounts made by the onboarding wizard before 2026-11-26 hold its industry id in business_type: show it
            // as the industry, and the legal form as not set (saving then stores both correctly).
            ...(isOnboardingIndustryId(data.business_type)
              ? { business_industry: data.business_industry || industryOf(data), business_type: "" }
              : {}),
            general_settings,
            deduplication_settings,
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
      state: stateAfterCountryChange(prev.state, prev.country, cName),
      phone_country_code: dialCode
    }));
  };

  const copyLocationId = () => {
    if (!accountId) return;
    navigator.clipboard.writeText(accountId);
    setCopiedId(true);
    toast.success(t("business.toasts.location_copied"));
    setTimeout(() => setCopiedId(false), 2500);
  };

  // Logo upload: the file goes to Storage and only its URL is saved on the sub-account.
  const handleLogoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (e.target) e.target.value = "";
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp|gif)$/i.test(file.type)) {
      toast.error(t("business.toasts.logo_type"));
      return;
    }
    if (file.size > 2.5 * 1024 * 1024) {
      toast.error(t("business.toasts.logo_size"));
      return;
    }
    setLogoUploading(true);
    try {
      const { url } = await uploadFile(`accounts/${accountId}/branding/logo_${Date.now()}.${imageExtension(file.type)}`, file);
      setForm(prev => ({ ...prev, logo_url: url }));
      toast.success(t("business.toasts.logo_uploaded"));
    } catch (err) {
      console.error("Logo upload failed:", err);
      toast.error(t("business.toasts.logo_failed"));
    } finally {
      setLogoUploading(false);
    }
  };

  const removeLogo = () => {
    setForm(prev => ({ ...prev, logo_url: "" }));
    if (fileInputRef.current) fileInputRef.current.value = "";
    toast.success(t("business.toasts.logo_removed"));
  };

  const handleRegionToggle = (region) => {
    const current = form.regions_of_operations || [];
    const updated = current.includes(region)
      ? current.filter(r => r !== region)
      : [...current, region];
    setForm(prev => ({ ...prev, regions_of_operations: updated }));
  };

  // Switches save the moment they change (optimistic). Once the last save of a group has settled, the group shows
  // what the server last confirmed: a failed save goes back to the newest value that did save - which can be an older
  // save that succeeded after a newer one failed. While other saves of the group are on their way they decide.
  // Returns true (saved), false (failed) or null (read-only, nothing sent, or the account changed meanwhile).
  const autoSaveGroup = async (field, updated) => {
    if (readOnly) return null;
    const forAccount = accountId;
    const g = groupState(forAccount, field);
    const seq = ++g.seq;
    g.inFlight.add(seq);
    setForm(prev => ({ ...prev, [field]: updated }));
    let ok = false;
    try {
      await writeSubAccount(forAccount, { [field]: updated });
      ok = true;
    } catch (err) {
      console.error(`Failed to save ${field}:`, err);
    }
    g.inFlight.delete(seq);
    // Another sub-account is on screen now (or this one was reloaded): the result belongs to the old form.
    if (currentAccountRef.current !== forAccount || confirmedRef.current[forAccount]?.[field] !== g) return null;
    if (ok && seq > g.confirmedSeq) {
      g.confirmed = updated;
      g.confirmedSeq = seq;
    }
    if (g.inFlight.size === 0) {
      const shown = g.confirmed || defaultForm[field];
      setForm(prev => ({ ...prev, [field]: shown }));
    }
    return ok;
  };

  const handleGeneralSettingToggle = async (key, val) => {
    const ok = await autoSaveGroup("general_settings", { ...form.general_settings, [key]: val });
    if (ok === false) toast.error(t("business.toasts.setting_reverted"));
  };

  const handleDeduplicationChange = async (key, val) => {
    const ok = await autoSaveGroup("deduplication_settings", { ...form.deduplication_settings, [key]: val });
    if (ok) toast.success(t("business.toasts.dedupe_saved"));
    else if (ok === false) toast.error(t("business.toasts.dedupe_reverted"));
  };

  // Card 1: General Information Save
  const handleUpdateGeneral = async () => {
    if (readOnly) return;
    setSavingGeneral(true);
    const site = withHttps(form.website);
    try {
      const payload = {
        name: form.name.trim(),
        friendly_business_name: form.name.trim(),
        legal_business_name: (form.legal_business_name || "").trim(),
        logo_url: form.logo_url || "",
        // email / phone: the main contact, changed only through ChangeMainContactDialog (a code to the current one).
        branded_domain: (form.branded_domain || "").trim(),
        website: site,
        business_niche: form.business_niche || "",
        business_currency: form.business_currency || currencyForAccount(form)
      };
      await writeSubAccount(accountId, payload, { label: t("business.general.title") });
      if (currentAccountRef.current === accountId) setForm(prev => ({ ...prev, website: site }));
      toast.success(t("business.toasts.general_saved"));
    } catch (err) {
      console.error("Failed to save general information:", err);
      toast.error(t("business.toasts.general_failed"));
    } finally {
      setSavingGeneral(false);
    }
  };

  // Card 2: Business Information Save
  const handleUpdateBusinessInfo = async () => {
    if (readOnly) return;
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
      await writeSubAccount(accountId, payload, { label: t("business.info.title") });
      toast.success(t("business.toasts.info_saved"));
    } catch (err) {
      console.error("Failed to save business information:", err);
      toast.error(t("business.toasts.info_failed"));
    } finally {
      setSavingBusinessInfo(false);
    }
  };

  // Card 3: Business Physical Address Save
  const handleUpdateAddress = async () => {
    if (readOnly) return;
    setSavingAddress(true);
    try {
      const payload = {
        address: (form.address || "").trim(),
        city: (form.city || "").trim(),
        postal_code: (form.postal_code || "").trim(),
        state: (form.state || "").trim(),
        country: form.country || "United States",
        timezone: normalizeTimezone(form.timezone),
        platform_language: form.platform_language || "English (United States)",
        outbound_language: form.outbound_language || "English (United States)"
      };
      await writeSubAccount(accountId, payload, { label: t("business.address.label") });
      toast.success(t("business.toasts.address_saved"));
    } catch (err) {
      console.error("Failed to save address:", err);
      toast.error(t("business.toasts.address_failed"));
    } finally {
      setSavingAddress(false);
    }
  };

  // Card 4: Authorized Representative Save
  const handleUpdateRepresentative = async () => {
    if (readOnly) return;
    setSavingRep(true);
    try {
      const payload = {
        rep_first_name: (form.rep_first_name || "").trim(),
        rep_last_name: (form.rep_last_name || "").trim(),
        rep_email: (form.rep_email || "").trim(),
        rep_job_position: form.rep_job_position || "",
        rep_phone: (form.rep_phone || "").trim()
      };
      await writeSubAccount(accountId, payload, { label: t("business.rep.label") });
      toast.success(t("business.toasts.rep_saved"));
    } catch (err) {
      console.error("Failed to save authorized representative:", err);
      toast.error(t("business.toasts.rep_failed"));
    } finally {
      setSavingRep(false);
    }
  };

  const handleSaveCustomUnsubscribe = async () => {
    const updated = {
      ...form.general_settings,
      unsubscribe_text: customUnsubscribeText.trim() || defaultForm.general_settings.unsubscribe_text
    };
    setEditingUnsubscribe(false);
    const ok = await autoSaveGroup("general_settings", updated);
    if (ok) {
      toast.success(t("business.toasts.unsubscribe_saved"));
    } else if (ok === false) {
      setEditingUnsubscribe(true); // the typed text is still in the box
      toast.error(t("business.toasts.unsubscribe_failed"));
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-6">
        {showHeader && <PageHeader title={t("business.title")} description={t("business.description")} />}
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
          <div className="panel p-5">
            <h2 className="mb-5 border-b border-line pb-3 text-[14px] font-semibold text-ink">{t("business.general.title")}</h2>
            <SkeletonForm fields={7} />
          </div>
          <div className="panel p-5"><SkeletonForm fields={6} /></div>
        </div>
      </div>
    );
  }

  return (
    <TooltipProvider delayDuration={150}>
      <div className="flex flex-col gap-6">
        {showHeader && (
          <PageHeader
            title={t("business.title")}
            description={t("business.description")}
          />
        )}

        {readOnly && (
          <div role="note" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-surface-1 px-3.5 py-2.5">
            <Lock aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
            <p className="min-w-0 flex-1 text-[12.5px] leading-5 text-ink-2">
              {t("business.viewer_note")}
            </p>
            <RequestAccessButton
              accountId={accountId}
              kind="role"
              requestKey="settings:business-profile"
              label={t("business.request_label")}
              variant="outline"
              size="sm"
            />
          </div>
        )}

        {/* 2-Column Responsive Layout Matching GHL Screenshot */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">

          {/* =========================================================================
              LEFT COLUMN
             ========================================================================= */}
          <div className="space-y-6">

            {/* CARD 1: General Information */}
            <div className="panel p-5 space-y-5">
              {/* Header with Location ID */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-line">
                <h2 className="text-[14px] font-semibold text-ink">{t("business.general.title")}</h2>
                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-ink-2">
                  <span>{t("business.general.location_id")}</span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Info aria-hidden="true" className="w-3.5 h-3.5 text-ink-4 hover:text-ink-2 cursor-help" />
                    </TooltipTrigger>
                    <TooltipContent className="bg-surface-4 text-ink border border-line-2 text-[12px] rounded-lg">
                      {t("business.general.location_id_hint")}
                    </TooltipContent>
                  </Tooltip>
                  <code className="break-all text-ink-2 bg-surface-3 font-mono text-[11.5px] px-1.5 py-0.5 rounded-md border border-line">
                    {accountId || "—"}
                  </code>
                  <button
                    type="button"
                    onClick={copyLocationId}
                    title={t("business.general.copy_location_id")}
                    className="grid h-6 w-6 place-items-center rounded-md text-ink-3 hover:text-ink hover:bg-surface-3 transition-colors cursor-pointer"
                  >
                    {copiedId ? <Check aria-hidden="true" className="w-3.5 h-3.5 text-emerald-400" /> : <Copy aria-hidden="true" className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <fieldset disabled={readOnly} aria-label={t("business.general.title")} className={fieldsetCls("space-y-5")}>
                {/* Business Logo Area */}
                <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5 pt-1">
                  <div role="button" tabIndex={readOnly ? -1 : 0} aria-disabled={readOnly || undefined} aria-label={readOnly ? t("business.logo.label") : t("business.logo.upload_label")}
                    onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                    onClick={() => { if (!readOnly) fileInputRef.current?.click(); }}
                    className="w-40 h-24 rounded-xl border border-dashed border-line-2 hover:border-ink-4 bg-surface-2 flex items-center justify-center cursor-pointer overflow-hidden transition-colors flex-shrink-0 group relative"
                    title={readOnly ? undefined : t("business.logo.click_to_upload")}
                  >
                    {form.logo_url ? (
                      <img
                        src={form.logo_url}
                        alt={t("business.logo.title")}
                        className="w-full h-full object-contain p-2"
                      />
                    ) : (
                      <Plus aria-hidden="true" className="w-6 h-6 text-ink-4 group-hover:text-ink-2 transition-colors" />
                    )}
                  </div>

                  <div className="space-y-2">
                    <div>
                      <h3 className="text-[13px] font-medium text-ink">{t("business.logo.title")}</h3>
                      <p className="text-[12px] text-ink-3 mt-0.5">
                        {t("business.logo.hint")}
                      </p>
                    </div>

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      onChange={handleLogoUpload}
                      className="hidden"
                    />

                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={logoUploading}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-2 px-3 text-[13px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink cursor-pointer disabled:opacity-60"
                      >
                        {logoUploading ? t("business.logo.uploading") : t("common:actions.upload")}
                      </button>
                      <button
                        type="button"
                        onClick={removeLogo}
                        disabled={!form.logo_url}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-2 px-3 text-[13px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-red-300 cursor-pointer disabled:opacity-40 disabled:hover:text-ink-2"
                      >
                        {t("common:actions.remove")}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Friendly Business Name */}
                <div>
                  <label htmlFor="bd-name" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.general.friendly_name")}
                  </label>
                  <input id="bd-name"
                    type="text"
                    value={form.name}
                    onChange={(e) => handleChange("name", e.target.value)}
                    placeholder={t("business.general.friendly_name_placeholder")}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  />
                </div>

                {/* Legal Business Name */}
                <div>
                  <label htmlFor="bd-legal-business-name" className="mb-1.5 flex items-center gap-1 text-[12.5px] font-medium text-ink-2">
                    <span>{t("business.general.legal_name")}</span>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Info aria-hidden="true" className="w-3.5 h-3.5 text-ink-4 hover:text-ink-2 cursor-help" />
                      </TooltipTrigger>
                      <TooltipContent className="bg-surface-4 text-ink border border-line-2 text-[12px] rounded-lg">
                        {t("business.general.legal_name_tooltip")}
                      </TooltipContent>
                    </Tooltip>
                  </label>
                  <input id="bd-legal-business-name"
                    type="text"
                    value={form.legal_business_name}
                    onChange={(e) => handleChange("legal_business_name", e.target.value)}
                    placeholder={t("business.general.legal_name")}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  />
                  <p className="text-[12px] text-ink-3 mt-1">
                    {t("business.general.legal_name_hint")}
                  </p>
                </div>

                {/* Business Email & Business Phone */}
                <div className="grid grid-cols-1 gap-4">
                  <div>
                    <label htmlFor="bd-email" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                      {t("business.general.email")}
                    </label>
                    <div className="flex gap-2">
                      <input id="bd-email" autoComplete="email" spellCheck={false}
                        type="email"
                        value={form.email}
                        readOnly
                        aria-describedby="bd-email-hint"
                        placeholder={t("business.general.no_email")}
                        className="w-full h-9 rounded-lg border border-line-2 bg-surface-2 px-3 text-[13px] text-ink placeholder:text-ink-4"
                      />
                      {!readOnly ? <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" onClick={() => setContactField("email")}>{t("business.general.change")}</Button> : null}
                    </div>
                    <p id="bd-email-hint" className="mt-1 text-[11.5px] text-ink-3">{t("business.general.email_hint")}</p>
                  </div>
                  <div>
                    <label className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                      {t("business.general.phone")}
                    </label>
                    <div className="flex gap-2">
                      <div className="min-w-0 flex-1">
                        <PhoneInput
                          value={form.phone}
                          onChange={() => {}}
                          placeholder={t("business.general.no_phone")}
                          size="sm"
                          disabled
                        />
                      </div>
                      {!readOnly ? <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" onClick={() => setContactField("phone")}>{t("business.general.change")}</Button> : null}
                    </div>
                  </div>
                </div>
                <ChangeMainContactDialog
                  accountId={accountId}
                  field={contactField || "email"}
                  open={Boolean(contactField)}
                  onOpenChange={(o) => { if (!o) setContactField(null); }}
                  onChanged={(v) => setForm((f) => ({ ...f, [contactField]: v || "" }))}
                />

                {/* Branded Domain */}
                <div>
                  <label htmlFor="bd-branded-domain" className="mb-1.5 flex items-center gap-1 text-[12.5px] font-medium text-ink-2">
                    <span>{t("business.general.domain")}</span>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Info aria-hidden="true" className="w-3.5 h-3.5 text-ink-4 hover:text-ink-2 cursor-help" />
                      </TooltipTrigger>
                      <TooltipContent className="bg-surface-4 text-ink border border-line-2 text-[12px] rounded-lg">
                        {t("business.general.domain_tooltip")}
                      </TooltipContent>
                    </Tooltip>
                  </label>
                  <div className="flex gap-2">
                    <input id="bd-branded-domain"
                      type="text"
                      value={form.branded_domain}
                      onChange={(e) => handleChange("branded_domain", e.target.value)}
                      placeholder={t("business.general.domain")}
                      className="flex-1 min-w-0 h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        const domain = await promptText({ title: t("business.domain_prompt.title"), label: t("business.domain_prompt.label"), description: t("business.domain_prompt.body"), placeholder: "portal.mybrand.com", defaultValue: form.branded_domain || "", confirmText: t("business.domain_prompt.confirm") });
                        if (domain) {
                          handleChange("branded_domain", domain);
                          toast.success(t("business.toasts.domain_set", { domain }));
                        }
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-2 px-3 text-[13px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink cursor-pointer whitespace-nowrap"
                    >
                      <Plus aria-hidden="true" className="w-3.5 h-3.5" /> {t("business.domain_prompt.confirm")}
                    </button>
                  </div>
                </div>

                {/* Business Website */}
                <div>
                  <label htmlFor="bd-website" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.general.website")}
                  </label>
                  <input id="bd-website"
                    type="text"
                    value={form.website}
                    onChange={(e) => handleChange("website", e.target.value)}
                    placeholder="https://www.example.com" // i18n-ignore (sample address)
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  />
                </div>

                {/* Business Niche & Business Currency */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="bd-business-niche" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                      {t("business.general.niche")}
                    </label>
                    <select id="bd-business-niche"
                      value={form.business_niche}
                      onChange={(e) => handleChange("business_niche", e.target.value)}
                      className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                    >
                      <option value="">{t("business.choose_prompt")}</option>
                      {NICHES.map(n => (
                        <option key={n} value={n}>{optionLabel("niches", n)}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="bd-business-currency" className="mb-1.5 flex items-center gap-1 text-[12.5px] font-medium text-ink-2">
                      <span>{t("business.general.currency")}</span>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Info aria-hidden="true" className="w-3.5 h-3.5 text-ink-4 hover:text-ink-2 cursor-help" />
                        </TooltipTrigger>
                        <TooltipContent className="bg-surface-4 text-ink border border-line-2 text-[12px] rounded-lg">
                          {t("business.general.currency_tooltip")}
                        </TooltipContent>
                      </Tooltip>
                    </label>
                    <select id="bd-business-currency"
                      value={form.business_currency}
                      onChange={(e) => handleChange("business_currency", e.target.value)}
                      className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                    >
                      <option value="">{t("business.choose_prompt")}</option>
                      {CURRENCIES.map(c => (
                        <option key={c.code} value={c.code}>{c.label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Card Footer Button */}
                <div className="-mx-5 -mb-5 flex justify-end border-t border-line px-5 py-3">
                  <button
                    type="button"
                    onClick={handleUpdateGeneral}
                    disabled={savingGeneral}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-[13px] font-medium text-white transition-[background-color,transform] hover:bg-blue-500 active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                  >
                    {savingGeneral && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}
                    {t("business.update_information")}
                  </button>
                </div>
              </fieldset>
            </div>

            {/* CARD 2: Business Information */}
            <div className="panel p-5 space-y-4">
              <h2 className="text-[14px] font-semibold text-ink">
                {t("business.info.title")}
              </h2>
              <fieldset disabled={readOnly} aria-label={t("business.info.title")} className={fieldsetCls("space-y-4")}>
                {/* Business Type */}
                <div>
                  <label htmlFor="bd-business-type" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.info.type")}
                  </label>
                  <select id="bd-business-type"
                    value={form.business_type}
                    onChange={(e) => handleChange("business_type", e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    <option value="">{t("business.info.type_pick")}</option>
                    {BUSINESS_TYPES.map(bt => (
                      <option key={bt} value={bt}>{optionLabel("types", bt)}</option>
                    ))}
                  </select>
                </div>

                {/* Business Industry */}
                <div>
                  <label htmlFor="bd-business-industry" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.info.industry")}
                  </label>
                  <select id="bd-business-industry"
                    value={form.business_industry}
                    onChange={(e) => handleChange("business_industry", e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    <option value="">{t("business.info.industry_pick")}</option>
                    {BUSINESS_INDUSTRIES.map(ind => (
                      <option key={ind} value={ind}>{optionLabel("industries", ind)}</option>
                    ))}
                  </select>
                </div>

                {/* Business Registration ID Type */}
                <div>
                  <label htmlFor="bd-registration-id-type" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.info.id_type")}
                  </label>
                  <select id="bd-registration-id-type"
                    value={form.registration_id_type}
                    onChange={(e) => handleChange("registration_id_type", e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    <option value="">{t("business.info.id_type_pick")}</option>
                    {REGISTRATION_ID_TYPES.map(rt => (
                      <option key={rt} value={rt}>{optionLabel("id_types", rt)}</option>
                    ))}
                  </select>
                </div>

                {/* Business Registration Number */}
                <div>
                  <label htmlFor="bd-registration-number" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.info.number")}
                  </label>
                  <input id="bd-registration-number"
                    type="text"
                    disabled={form.is_not_registered}
                    value={form.registration_number}
                    onChange={(e) => handleChange("registration_number", e.target.value)}
                    placeholder={t("business.info.number")}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:bg-surface-2 disabled:text-ink-3"
                  />
                </div>

                {/* My business is Not registered checkbox */}
                <div className="flex items-center gap-2 pt-0.5">
                  <input
                    type="checkbox"
                    id="not-registered-check"
                    checked={form.is_not_registered}
                    onChange={(e) => handleChange("is_not_registered", e.target.checked)}
                    className="w-4 h-4 rounded border-line-2 accent-primary cursor-pointer"
                  />
                  <label htmlFor="not-registered-check" className="text-xs text-ink-2 cursor-pointer select-none">
                    {t("business.info.not_registered")}
                  </label>
                </div>

                {/* Business Regions of Operations */}
                <div className="space-y-2 pt-2">
                  <label className="block text-[12.5px] font-medium text-ink-2">
                    {t("business.info.regions")}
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
                            className="w-4 h-4 rounded border-line-2 accent-primary cursor-pointer"
                          />
                          <span className="text-xs text-ink-2">{optionLabel("regions", reg)}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Card Footer Button */}
                <div className="-mx-5 -mb-5 flex justify-end border-t border-line px-5 py-3">
                  <button
                    type="button"
                    onClick={handleUpdateBusinessInfo}
                    disabled={savingBusinessInfo}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-[13px] font-medium text-white transition-[background-color,transform] hover:bg-blue-500 active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                  >
                    {savingBusinessInfo && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}
                    {t("business.update_information")}
                  </button>
                </div>
              </fieldset>
            </div>

          </div>

          {/* =========================================================================
              RIGHT COLUMN
             ========================================================================= */}
          <div className="space-y-6">

            {/* CARD 3: Business Physical Address */}
            <div className="panel p-5 space-y-4">
              <div className="flex items-center gap-1 pb-3 border-b border-line">
                <h2 className="text-[14px] font-semibold text-ink">{t("business.address.title")}</h2>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Info aria-hidden="true" className="w-3.5 h-3.5 text-ink-4 hover:text-ink-2 cursor-help" />
                  </TooltipTrigger>
                  <TooltipContent className="bg-surface-4 text-ink border border-line-2 text-[12px] rounded-lg">
                    {t("business.address.tooltip")}
                  </TooltipContent>
                </Tooltip>
              </div>
              <fieldset disabled={readOnly} aria-label={t("business.address.title")} className={fieldsetCls("space-y-4")}>

                {/* Street Address */}
                <div>
                  <label htmlFor="bd-address" className="mb-1.5 flex items-center gap-1 text-[12.5px] font-medium text-ink-2">
                    <span>{t("business.address.street")}</span>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Info aria-hidden="true" className="w-3.5 h-3.5 text-ink-4 hover:text-ink-2 cursor-help" />
                      </TooltipTrigger>
                      <TooltipContent className="bg-surface-4 text-ink border border-line-2 text-[12px] rounded-lg">
                        {t("business.address.street_tooltip")}
                      </TooltipContent>
                    </Tooltip>
                  </label>
                  <input id="bd-address"
                    type="text"
                    value={form.address}
                    onChange={(e) => handleChange("address", e.target.value)}
                    placeholder={t("business.address.street_placeholder")}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  />
                </div>

                {/* City & Postal/Zip Code */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="bd-city" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                      {t("business.address.city")}
                    </label>
                    <input id="bd-city"
                      type="text"
                      value={form.city}
                      onChange={(e) => handleChange("city", e.target.value)}
                      placeholder={t("business.address.city")}
                      className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                    />
                  </div>
                  <div>
                    <label htmlFor="bd-postal-code" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                      {t("business.address.postal_code")}
                    </label>
                    <input id="bd-postal-code"
                      type="text"
                      value={form.postal_code}
                      onChange={(e) => handleChange("postal_code", e.target.value)}
                      placeholder={t("business.address.postal_placeholder")}
                      className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                    />
                  </div>
                </div>

                {/* State / Prov / Region */}
                <div>
                  <label htmlFor="bd-state" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.address.state")}
                  </label>
                  {stateList.length > 0 ? (
                  <select id="bd-state"
                    value={form.state || ""}
                    onChange={(e) => handleChange("state", e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    <option value="">{t("business.address.state_pick")}</option>
                    {stateList.map(s => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                    {form.state && !stateList.includes(form.state) && (
                      <option value={form.state}>{form.state}</option>
                    )}
                  </select>
                  ) : (
                  <input id="bd-state"
                    type="text"
                    value={form.state || ""}
                    onChange={(e) => handleChange("state", e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  />
                  )}
                </div>

                {/* Country */}
                <div>
                  <label htmlFor="bd-country" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.address.country")}
                  </label>
                  <select id="bd-country"
                    value={form.country}
                    onChange={(e) => handleCountryChange(e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    {COUNTRIES.map(c => (
                      <option key={c.code} value={c.name}>{c.name}</option>
                    ))}
                  </select>
                </div>

                {/* Time Zone * */}
                <div>
                  <label htmlFor="bd-timezone" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.address.time_zone")} <span className="text-red-500">*</span>
                  </label>
                  <select id="bd-timezone"
                    value={form.timezone}
                    onChange={(e) => handleChange("timezone", e.target.value)}
                    required
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    {TIMEZONES.map(tz => (
                      <option key={tz.value} value={tz.value}>{tz.label}</option>
                    ))}
                    {form.timezone && !TIMEZONES.some(tz => tz.value === form.timezone) && (
                      <option value={form.timezone}>{form.timezone}</option>
                    )}
                  </select>
                </div>

                {/* Card Footer Button */}
                <div className="-mx-5 -mb-5 flex justify-end border-t border-line px-5 py-3">
                  <button
                    type="button"
                    onClick={handleUpdateAddress}
                    disabled={savingAddress}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-[13px] font-medium text-white transition-[background-color,transform] hover:bg-blue-500 active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                  >
                    {savingAddress && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}
                    {t("common:actions.update")}
                  </button>
                </div>
              </fieldset>
            </div>

            {/* CARD 4: Authorized Representative */}
            <div className="panel p-5 space-y-4">
              <h2 className="text-[14px] font-semibold text-ink">
                {t("business.rep.title")}
              </h2>
              <fieldset disabled={readOnly} aria-label={t("business.rep.title")} className={fieldsetCls("space-y-4")}>

                {/* First Name & Last Name */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="bd-rep-first-name" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                      {t("business.rep.first_name")}
                    </label>
                    <input id="bd-rep-first-name"
                      type="text"
                      value={form.rep_first_name}
                      onChange={(e) => handleChange("rep_first_name", e.target.value)}
                      placeholder={t("business.rep.first_name")}
                      className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                    />
                  </div>
                  <div>
                    <label htmlFor="bd-rep-last-name" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                      {t("business.rep.last_name")}
                    </label>
                    <input id="bd-rep-last-name"
                      type="text"
                      value={form.rep_last_name}
                      onChange={(e) => handleChange("rep_last_name", e.target.value)}
                      placeholder={t("business.rep.last_name")}
                      className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                    />
                  </div>
                </div>

                {/* Representative Email */}
                <div>
                  <label htmlFor="bd-rep-email" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.rep.email")}
                  </label>
                  <input id="bd-rep-email" autoComplete="off" spellCheck={false}
                    type="email"
                    value={form.rep_email}
                    onChange={(e) => handleChange("rep_email", e.target.value)}
                    placeholder={t("business.rep.email")}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  />
                </div>

                {/* Job Position */}
                <div>
                  <label htmlFor="bd-rep-job-position" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.rep.position")}
                  </label>
                  <select id="bd-rep-job-position"
                    value={form.rep_job_position}
                    onChange={(e) => handleChange("rep_job_position", e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    <option value="">{t("business.rep.position_pick")}</option>
                    {JOB_POSITIONS.map(p => (
                      <option key={p} value={p}>{optionLabel("positions", p)}</option>
                    ))}
                  </select>
                </div>

                {/* Phone Number (With Country Code) */}
                <div>
                  <label className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.rep.phone")}
                  </label>
                  <PhoneInput
                    value={form.rep_phone}
                    onChange={(e) => handleChange("rep_phone", e.target.value)}
                    placeholder={t("business.rep.phone_placeholder")}
                    size="sm"
                    disabled={readOnly}
                  />
                </div>

                {/* Card Footer Button */}
                <div className="-mx-5 -mb-5 flex justify-end border-t border-line px-5 py-3">
                  <button
                    type="button"
                    onClick={handleUpdateRepresentative}
                    disabled={savingRep}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-[13px] font-medium text-white transition-[background-color,transform] hover:bg-blue-500 active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                  >
                    {savingRep && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}
                    {t("business.update_information")}
                  </button>
                </div>
              </fieldset>
            </div>

            {/* CARD 5: General */}
            <div className="bg-surface-1 border border-line/80 rounded-xl p-6 shadow-2xs space-y-3.5">
              <h2 className="text-[14px] font-semibold text-ink">
                {t("business.prefs.title")}
              </h2>

              <fieldset disabled={readOnly} aria-label={t("business.prefs.title")} className={fieldsetCls("space-y-3")}>
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.general_settings.merge_facebook_messenger}
                    onChange={(e) => handleGeneralSettingToggle("merge_facebook_messenger", e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-line-2 accent-primary cursor-pointer"
                  />
                  <span className="text-[13px] text-ink-2 leading-relaxed">
                    {t("business.prefs.merge_messenger")}
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.general_settings.merge_facebook_forms}
                    onChange={(e) => handleGeneralSettingToggle("merge_facebook_forms", e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-line-2 accent-primary cursor-pointer"
                  />
                  <span className="text-[13px] text-ink-2 leading-relaxed">
                    {t("business.prefs.merge_forms")}
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.general_settings.disable_contact_timezone}
                    onChange={(e) => handleGeneralSettingToggle("disable_contact_timezone", e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-line-2 accent-primary cursor-pointer"
                  />
                  <span className="text-[13px] text-ink-2 leading-relaxed">
                    {t("business.prefs.disable_contact_tz")}
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.general_settings.bot_detection_enabled}
                    onChange={(e) => handleGeneralSettingToggle("bot_detection_enabled", e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-line-2 accent-primary cursor-pointer"
                  />
                  <span className="text-[13px] text-ink-2 leading-relaxed flex items-center gap-1">
                    {t("business.prefs.bot_detection")}
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Info aria-hidden="true" className="w-3.5 h-3.5 text-ink-4 hover:text-ink-2 cursor-help flex-shrink-0" />
                      </TooltipTrigger>
                      <TooltipContent className="bg-surface-4 text-ink border border-line-2 text-[12px] rounded-lg">
                        {t("business.prefs.bot_detection_tooltip")}
                      </TooltipContent>
                    </Tooltip>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.general_settings.verify_email_first_send}
                    onChange={(e) => handleGeneralSettingToggle("verify_email_first_send", e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-line-2 accent-primary cursor-pointer"
                  />
                  <span className="text-[13px] text-ink-2 leading-relaxed flex items-center gap-1">
                    {t("business.prefs.verify_email")}
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Info aria-hidden="true" className="w-3.5 h-3.5 text-ink-4 hover:text-ink-2 cursor-help flex-shrink-0" />
                      </TooltipTrigger>
                      <TooltipContent className="bg-surface-4 text-ink border border-line-2 text-[12px] rounded-lg">
                        {t("business.prefs.verify_email_tooltip")}
                      </TooltipContent>
                    </Tooltip>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.general_settings.email_unsubscribe_enabled}
                    onChange={(e) => handleGeneralSettingToggle("email_unsubscribe_enabled", e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-line-2 accent-primary cursor-pointer"
                  />
                  <span className="text-[13px] text-ink-2 leading-relaxed flex items-center gap-1">
                    {t("business.prefs.unsubscribe_before")}
                    <span className="text-ink-3 text-[11px]">{t("business.prefs.unsubscribe_how")}</span>
                    {t("business.prefs.unsubscribe_after")}
                  </span>
                </label>

                {/* Sub-box for Unsubscribe Disclaimer */}
                {form.general_settings.email_unsubscribe_enabled && (
                  <div className="ml-6 mt-1 border border-line rounded-lg p-2.5 bg-surface-2/50 flex items-center justify-between gap-2">
                    {editingUnsubscribe ? (
                      <div className="flex-1 flex items-center gap-2">
                        <input
                          type="text"
                          value={customUnsubscribeText}
                          onChange={(e) => setCustomUnsubscribeText(e.target.value)}
                          className="flex-1 border border-line-2 rounded px-2 py-1 text-xs bg-surface-1 text-ink"
                        />
                        <button
                          type="button"
                          onClick={handleSaveCustomUnsubscribe}
                          className="h-7 rounded-md bg-primary px-2.5 text-[12px] font-medium text-white transition-colors hover:bg-blue-500 cursor-pointer"
                        >
                          {t("common:actions.save")}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingUnsubscribe(false)}
                          className="h-7 rounded-md border border-line-2 px-2 text-[12px] text-ink-2 transition-colors hover:bg-surface-3 cursor-pointer"
                        >
                          {t("common:actions.cancel")}
                        </button>
                      </div>
                    ) : (
                      <>
                        <span className="text-[11px] text-ink-2 truncate flex-1 font-mono">
                          {form.general_settings.unsubscribe_text || defaultForm.general_settings.unsubscribe_text}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setCustomUnsubscribeText(form.general_settings.unsubscribe_text || defaultForm.general_settings.unsubscribe_text);
                            setEditingUnsubscribe(true);
                          }}
                          className="text-xs text-blue-400 hover:text-blue-300 font-semibold cursor-pointer whitespace-nowrap hover:underline"
                        >
                          {t("business.prefs.customize")}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </fieldset>
            </div>

            {/* CARD 6: Contact Deduplication Preferences (User Request & GHL Standard) */}
            <div className="panel p-5 space-y-4">
              <h2 className="text-[14px] font-semibold text-ink">
                {t("business.dedupe.title")}
              </h2>
              <fieldset disabled={readOnly} aria-label={t("business.dedupe.title")} className={fieldsetCls("space-y-4")}>
                {/* Allow Duplicate Contact Toggle */}
                <div className="flex items-center gap-3">
                  <Switch
                    aria-label={t("business.dedupe.allow")}
                    checked={form.deduplication_settings.allow_duplicates}
                    onCheckedChange={(checked) => handleDeduplicationChange("allow_duplicates", checked)}
                    disabled={readOnly}
                  />
                  <span className="text-[12.5px] font-medium text-ink-2 select-none">
                    {t("business.dedupe.allow")}
                  </span>
                </div>

                {/* Find existing contacts based on */}
                <div>
                  <label htmlFor="bd-primary-preference" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.dedupe.primary")}
                  </label>
                  <select id="bd-primary-preference"
                    value={form.deduplication_settings.primary_preference}
                    onChange={(e) => handleDeduplicationChange("primary_preference", e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    <option value="Email">{t("business.dedupe.email")}</option>
                    <option value="Phone">{t("business.dedupe.phone")}</option>
                    <option value="Email or Phone">{t("business.dedupe.email_or_phone")}</option>
                  </select>
                </div>

                {/* Second preference for search (Optional) */}
                <div>
                  <label htmlFor="bd-secondary-preference" className="block mb-1.5 text-[12.5px] font-medium text-ink-2">
                    {t("business.dedupe.secondary")}
                  </label>
                  <select id="bd-secondary-preference"
                    value={form.deduplication_settings.secondary_preference}
                    onChange={(e) => handleDeduplicationChange("secondary_preference", e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-ink-4/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    <option value="Phone">{t("business.dedupe.phone")}</option>
                    <option value="Email">{t("business.dedupe.email")}</option>
                    <option value="None">{t("common:status.none")}</option>
                  </select>
                </div>
              </fieldset>
            </div>

            {/* CARD 7: Looking for Missed Call Textback Settings? (Amber callout banner) */}
            <div className="panel p-5 space-y-3">
              <div className="flex items-start gap-2.5">
                <Info aria-hidden="true" className="w-4 h-4 text-ink-3 flex-shrink-0 mt-0.5" />
                <div>
                  <h4 className="text-[13.5px] font-medium text-ink">
                    {t("business.missed_call.title")}
                  </h4>
                  <p className="text-[12.5px] text-ink-3 mt-0.5 leading-relaxed">
                    {t("business.missed_call.body")}
                  </p>
                </div>
              </div>

              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => navigate(`/account/${accountId}/phone-system`)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-2 px-3 text-[13px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink cursor-pointer"
                >
                  <span>{t("business.missed_call.open")}</span>
                  <ArrowRight aria-hidden="true" className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

          </div>

        </div>
      </div>
    </TooltipProvider>
  );
}