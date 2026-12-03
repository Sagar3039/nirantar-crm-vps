import { BRAND } from "@/lib/brand";
import { createSubAccount } from "@/lib/subAccountCreate";
import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Building2,
  Rocket,
  Users,
  PhoneCall,
  Mail,
  CheckCircle2,
  ArrowRight,
  ArrowLeft,
  Zap,
  Bot,
  Shield,
  Loader2,
  X,
} from "lucide-react";
import {
  doc,
  setDoc,
  updateDoc,
  collection,
  getDocs,
  query,
  where,
  writeBatch,
} from "firebase/firestore";
import { addPresetAsDefaultPipeline } from "./presetPipeline";
import { ONBOARDING_INDUSTRIES } from "@/utils/businessTypes";

/** The Business Profile industry for a wizard choice (saved as business_industry, never in business_type). */
const industryOfChoice = (id) => ONBOARDING_INDUSTRIES.find((i) => i.id === id)?.industry || "Other";
import PhoneInput from "@/components/ui/phone-input";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser } from "@/lib/permissions";
import { canManageRecordings, loadRecordingSettings, saveRecordingSettings } from "@/lib/recordingService";
import confetti from "canvas-confetti";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

const INDUSTRY_OPTIONS = [
  { id: "marketing_agency", label: "Digital Marketing Agency", icon: "🚀" },
  { id: "real_estate", label: "Real Estate & Property", icon: "🏢" },
  { id: "healthcare", label: "Healthcare & Clinics", icon: "🏥" },
  { id: "legal_finance", label: "Legal & Financial", icon: "⚖️" },
  { id: "local_services", label: "Home & Local Services", icon: "🛠️" },
  { id: "ecommerce", label: "E-Commerce & Retail", icon: "🛍️" },
  { id: "general_sales", label: "General B2B / B2C Sales", icon: "💼" },
];

const PIPELINE_PRESETS = [
  {
    id: "standard_b2b",
    name: "Standard B2B Pipeline",
    desc: "Best for consultative sales, agencies, and enterprise deals",
    stages: [
      { id: "stage_1", name: "New Lead", color: "#3b82f6", order: 0 },
      { id: "stage_2", name: "Contacted / Qualified", color: "#3b82f6", order: 1 },
      { id: "stage_3", name: "Meeting / Demo Booked", color: "#3b82f6", order: 2 },
      { id: "stage_4", name: "Proposal Sent", color: "#f59e0b", order: 3 },
      { id: "stage_5", name: "Closed Won", color: "#10b981", order: 4 },
    ],
  },
  {
    id: "real_estate_pipeline",
    name: "Real Estate & Appointments",
    desc: "Tailored for property showings, consultations, and client follow-ups",
    stages: [
      { id: "stage_1", name: "New Inquiry", color: "#3b82f6", order: 0 },
      { id: "stage_2", name: "Showing Scheduled", color: "#3b82f6", order: 1 },
      { id: "stage_3", name: "Offer Submitted", color: "#f59e0b", order: 2 },
      { id: "stage_4", name: "Under Contract", color: "#ec4899", order: 3 },
      { id: "stage_5", name: "Closed / Won", color: "#10b981", order: 4 },
    ],
  },
  {
    id: "high_volume_sales",
    name: "High-Volume Direct Sales",
    desc: "Speed-to-lead flow with rapid follow-ups and automated touchpoints",
    stages: [
      { id: "stage_1", name: "Incoming Lead", color: "#3b82f6", order: 0 },
      { id: "stage_2", name: "Attempted Call / SMS", color: "#f59e0b", order: 1 },
      { id: "stage_3", name: "Warm Prospect", color: "#3b82f6", order: 2 },
      { id: "stage_4", name: "Payment Link Sent", color: "#3b82f6", order: 3 },
      { id: "stage_5", name: "Converted Customer", color: "#10b981", order: 4 },
    ],
  },
];

export default function OnboardingWizard({ onComplete, onDismiss }) {
  const navigate = useNavigate();
  const { user, refreshUserProfile } = useAuth();

  const [currentStep, setCurrentStep] = useState(1);
  const totalSteps = 5;

  // Step 1: Agency Info
  const [agencyName, setAgencyName] = useState(
    user?.displayName ? `${user.displayName.split(" ")[0]}'s Agency` : "My Growth Agency"
  );
  const [agencyPhone, setAgencyPhone] = useState(user?.phoneNumber || "");
  const [timezone, setTimezone] = useState("Asia/Kolkata");
  const [currency, setCurrency] = useState("USD");

  // Step 2: First Sub-Account Info
  const [subAccountName, setSubAccountName] = useState("");
  const [industry, setIndustry] = useState("marketing_agency");
  const [subAccountEmail, setSubAccountEmail] = useState(user?.email || "");
  const [subAccountPhone, setSubAccountPhone] = useState(user?.phoneNumber || "");

  // Step 3: Telephony & Automation Preferences
  const [autoMissedCallText, setAutoMissedCallText] = useState(true);
  const [callRecordingEnabled, setCallRecordingEnabled] = useState(true);

  // Step 4: Pipeline Template
  const [selectedPipelinePreset, setSelectedPipelinePreset] = useState("standard_b2b");

  // Created Sub-Account & Agency IDs
  const [createdSubAccountId, setCreatedSubAccountId] = useState(null);
  const [resolvedAgencyId, setResolvedAgencyId] = useState(null);
  const [saving, setSaving] = useState(false);

  // Celebration confetti
  const triggerConfetti = () => {
    try {
      confetti({
        particleCount: 120,
        spread: 70,
        origin: { y: 0.6 },
        colors: ["#2563eb", "#3b82f6", "#10b981", "#f59e0b", "#3b82f6"],
      });
    } catch (err) {
      console.warn("OnboardingWizard: confetti trigger failed:", err);
    }
  };

  const saveTelephonyPreferences = async (accountId) => {
    // updateDoc reads "settings.x" as a path inside the settings map (setDoc + merge would create a top-level field
    // literally named "settings.x").
    try {
      await updateDoc(doc(db, "SubAccount", accountId), {
        "settings.auto_missed_call_text_back": autoMissedCallText,
        updated_at: new Date().toISOString(),
      });
    } catch (err) {
      console.warn("Could not save the missed-call text back preference:", err);
      toast.error("Couldn't save the missed-call text back setting. You can change it later in the sub-account settings.");
    }
    // The recording notice is part of the call-recording policy: only the saveRecordingSettings callable (account
    // admins) may change it. Someone who isn't an admin keeps the default silently.
    if (!canManageRecordings(getScopedUser(user, accountId))) return;
    try {
      const current = await loadRecordingSettings(accountId);
      if (current.notice === callRecordingEnabled) return; // already what was chosen (set when the account was created)
      await saveRecordingSettings(accountId, { ...current, notice: callRecordingEnabled });
    } catch (err) {
      console.warn("Could not save the call recording notice preference:", err);
      toast.error("Couldn't save the call recording notice. You can change it later in the call recording settings.", {
        description: err?.message || undefined,
      });
    }
  };

  const handleNext = async () => {
    if (currentStep === 1) {
      if (!agencyName.trim()) {
        toast.error("Please enter an agency name.");
        return;
      }
      setCurrentStep(2);
    } else if (currentStep === 2) {
      if (!subAccountName.trim()) {
        toast.error("Please enter a name for your first sub-account.");
        return;
      }

      // Back from step 3 and Continue again: the sub-account exists, so save the edits instead of making a second one.
      if (createdSubAccountId) {
        setSaving(true);
        try {
          await updateDoc(doc(db, "SubAccount", createdSubAccountId), {
            name: subAccountName.trim(),
            business_industry: industryOfChoice(industry),
            email: subAccountEmail.trim(),
            phone: subAccountPhone.trim(),
            updated_at: new Date().toISOString(),
          });
        } catch (err) {
          toast.error("Couldn't save the changes to the sub-account. You can edit it later in its settings.", { description: err?.message || undefined });
        } finally {
          setSaving(false);
        }
        setCurrentStep(3);
        return;
      }

      setSaving(true);
      try {
        const now = new Date().toISOString();
        let targetAgencyId = user?.agency_id || resolvedAgencyId;

        // 1. Agency: created by the server (ensureUserProfile) when the owner
        //    first signs in. The browser never creates agencies.
        if (!targetAgencyId) {
          throw new Error("Your agency is not set up yet. Please reload the page and try again.");
        }
        await setDoc(
          doc(db, "Agency", targetAgencyId),
          {
            name: agencyName.trim(),
            phone: agencyPhone.trim(),
            timezone,
            currency,
            owner_uid: user?.uid,
            updated_at: now,
          },
          { merge: true }
        );

        setResolvedAgencyId(targetAgencyId);

        // 2. Create the first SubAccount
        // On the VPS from its first second (src/lib/subAccountCreate.js).
        const created = await createSubAccount({ isPlatformAdmin: Boolean(user?.isPlatformAdmin), agencyId: targetAgencyId || undefined, account: {
          name: subAccountName.trim(),
          agency_id: targetAgencyId || null,
          owner_uid: user?.uid || null,
          business_industry: industryOfChoice(industry),
          email: subAccountEmail.trim(),
          phone: subAccountPhone.trim(),
          timezone,
          currency,
          status: "active",
          plan: "pro",
          created_date: now,
          updated_at: now,
          launchpad_steps: {
            business_profile: true,
          },
          settings: {
            auto_missed_call_text_back: autoMissedCallText,
            call_recording_notice: callRecordingEnabled,
          },
        } });
        const subAccountRef = { id: created.id };

        const newSubAccountId = subAccountRef.id;
        setCreatedSubAccountId(newSubAccountId);

        // 3. The pipeline picked in step 4 is added then (presetPipeline.js); the server already created
        //    Cold / Warm / Hot for the new sub-account.

        // 4. Assign SubAccount to User & Synchronize Auth State
        if (user?.uid) {
          // Agency owners already have access to every sub-account of their
          // agency; nothing is written to their user profile here.

          // Save active account into local storage for immediate persistence
          localStorage.setItem("nirantar_last_active_account", newSubAccountId);

          // Realtime Auth Profile Refresh
          if (refreshUserProfile) {
            await refreshUserProfile().catch(() => {});
          }
        }

        toast.success(`Sub-account "${subAccountName}" created successfully!`);
        setCurrentStep(3);
      } catch (err) {
        console.error("Error creating sub-account:", err);
        toast.error("Failed to save sub-account: " + (err?.message || ""));
        setCurrentStep(3);
      } finally {
        setSaving(false);
      }
    } else if (currentStep === 3) {
      // Save telephony preferences to the sub-account if it was created (in the background; failures are toasted)
      if (createdSubAccountId) saveTelephonyPreferences(createdSubAccountId);
      setCurrentStep(4);
    } else if (currentStep === 4) {
      if (createdSubAccountId) {
        setSaving(true);
        try {
          const preset = PIPELINE_PRESETS.find((p) => p.id === selectedPipelinePreset) || PIPELINE_PRESETS[0];
          await addPresetAsDefaultPipeline({
            db,
            fs: { collection, doc, getDocs, query, where, writeBatch },
            accountId: createdSubAccountId,
            agencyId: resolvedAgencyId || user?.agency_id || null,
            accountName: subAccountName,
            preset,
          });
        } catch (err) {
          console.warn("Could not add the pipeline:", err);
          toast.error("Couldn't add the pipeline. You can add it later in Opportunities.", { description: err?.message || undefined });
        } finally {
          setSaving(false);
        }
      }
      setCurrentStep(5);
      triggerConfetti();
    }
  };

  const handleCompleteOnboarding = async (target = "dashboard") => {
    setSaving(true);
    try {
      const now = new Date().toISOString();
      if (user?.uid) {
        await setDoc(
          doc(db, "Users", user.uid),
          {
            onboarding_completed: true,
            updated_at: now,
          },
          { merge: true }
        );
      }

      if (createdSubAccountId) {
        localStorage.setItem("nirantar_last_active_account", createdSubAccountId);
      }

      if (refreshUserProfile) {
        await refreshUserProfile().catch(() => {});
      }

      if (onComplete) onComplete();

      if (target === "subaccount" && createdSubAccountId) {
        navigate(`/account/${createdSubAccountId}/launchpad`);
      } else if (target === "subaccounts_list") {
        navigate("/sub-accounts");
      } else {
        navigate("/dashboard");
      }
    } catch (err) {
      console.error("Error completing onboarding:", err);
      if (onComplete) onComplete();
      navigate("/dashboard");
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = async () => {
    if (user?.uid) {
      await setDoc(
        doc(db, "Users", user.uid),
        {
          onboarding_completed: true,
          updated_at: new Date().toISOString(),
        },
        { merge: true }
      ).catch(() => {});
      if (refreshUserProfile) {
        await refreshUserProfile().catch(() => {});
      }
    }
    if (onDismiss) onDismiss();
  };

  const stepTitles = [
    "Agency",
    "First sub-account",
    "Calls and messaging",
    "Pipeline",
    "Done",
  ];

  const LBL = "mb-1.5 block text-[12.5px] font-medium text-ink-2";
  const FIELD =
    "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-sm text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] hover:border-line-3 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";
  const StepHeading = ({ eyebrow, title, body }) => (
    <div>
      <p className="eyebrow">{eyebrow}</p>
      <h2 id="onboarding-step-title" className="mt-1.5 text-[18px] font-semibold leading-6 tracking-[-0.01em] text-ink">{title}</h2>
      {body && <p className="mt-1 max-w-[60ch] text-[13px] leading-5 text-ink-3">{body}</p>}
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-scrim p-4 sm:p-6 animate-in fade-in-0 duration-200">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-step-title"
        className="relative my-auto flex w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-line-2 bg-surface-1 text-ink"
      >
        {/* Header + progress */}
        <div className="border-b border-line px-6 py-4 sm:px-8">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-[14px] font-semibold text-ink">Set up {BRAND.name}</p>
              <p className="text-[12.5px] text-ink-3">
                Step {currentStep} of {totalSteps} · {stepTitles[currentStep - 1]}
              </p>
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={handleSkip}>
              Skip Setup
              <X aria-hidden="true" />
            </Button>
          </div>
          <div
            className="mt-4 flex gap-1.5"
            role="progressbar"
            aria-label="Setup progress"
            aria-valuemin={1}
            aria-valuemax={totalSteps}
            aria-valuenow={currentStep}
          >
            {[1, 2, 3, 4, 5].map((s) => (
              <span
                key={s}
                className={cn("h-1 flex-1 rounded-full transition-colors duration-300", s <= currentStep ? "bg-primary" : "bg-surface-4")}
              />
            ))}
          </div>
        </div>

        {/* Body */}
        <div className="flex min-h-[420px] flex-col justify-between p-6 sm:p-8">
          {currentStep === 1 && (
            <div className="space-y-6 animate-in fade-in-50 duration-200">
              <StepHeading
                eyebrow="Agency"
                title="Name your agency workspace"
                body="The agency workspace is where you manage clients, branding and each client's sub-account."
              />

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label htmlFor="onb-agency" className={LBL}>Agency name</label>
                  <input
                    id="onb-agency"
                    type="text"
                    autoComplete="organization"
                    value={agencyName}
                    onChange={(e) => setAgencyName(e.target.value)}
                    placeholder="Apex Growth Agency"
                    required
                    className={FIELD}
                  />
                </div>
                <div>
                  <span className={LBL}>Contact phone</span>
                  <PhoneInput
                    value={agencyPhone}
                    onChange={(e) => setAgencyPhone(e.target.value)}
                    placeholder="98765 43210"
                    size="md"
                    className="h-9 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="onb-tz" className={LBL}>Timezone</label>
                  <select id="onb-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)} className={FIELD}>
                    <option value="Asia/Kolkata">Asia/Kolkata (IST +5:30)</option>
                    <option value="America/New_York">America/New York (EST -5:00)</option>
                    <option value="America/Los_Angeles">America/Los Angeles (PST -8:00)</option>
                    <option value="Europe/London">Europe/London (GMT +0:00)</option>
                    <option value="Asia/Dubai">Asia/Dubai (GST +4:00)</option>
                    <option value="Asia/Singapore">Asia/Singapore (SGT +8:00)</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="onb-cur" className={LBL}>Currency</label>
                  <select id="onb-cur" value={currency} onChange={(e) => setCurrency(e.target.value)} className={FIELD}>
                    <option value="USD">USD ($ - US Dollar)</option>
                    <option value="INR">INR (₹ - Indian Rupee)</option>
                    <option value="EUR">EUR (€ - Euro)</option>
                    <option value="GBP">GBP (£ - British Pound)</option>
                    <option value="AED">AED (د.إ - UAE Dirham)</option>
                  </select>
                </div>
              </div>

              <div className="flex items-start gap-3 rounded-lg border border-line bg-surface-2 p-4">
                <Shield aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
                <div>
                  <p className="text-[13px] font-medium text-ink">Each client is kept separate</p>
                  <p className="mt-0.5 text-[12.5px] leading-5 text-ink-3">
                    Every sub-account has its own contacts, deals, calendars, phone numbers and automations. Nothing is shared between them.
                  </p>
                </div>
              </div>
            </div>
          )}

          {currentStep === 2 && (
            <div className="space-y-5 animate-in fade-in-50 duration-200">
              <StepHeading
                eyebrow="Sub-account"
                title="Create your first sub-account"
                body="A sub-account is a separate CRM space for one client, brand or branch."
              />

              <div className="space-y-4">
                <div>
                  <label htmlFor="onb-sub" className={LBL}>Business name</label>
                  <input
                    id="onb-sub"
                    type="text"
                    autoComplete="off"
                    value={subAccountName}
                    onChange={(e) => setSubAccountName(e.target.value)}
                    placeholder="Downtown Dental"
                    required
                    className={FIELD}
                  />
                </div>

                <fieldset>
                  <legend className={LBL}>Industry</legend>
                  <div role="radiogroup" className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                    {INDUSTRY_OPTIONS.map((item) => {
                      const active = industry === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => setIndustry(item.id)}
                          className={cn(
                            "flex min-h-[40px] items-center rounded-lg border px-3 py-2 text-left text-[12.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                            active ? "border-primary/60 bg-primary/10 font-medium text-ink" : "border-line bg-surface-1 text-ink-2 hover:border-line-2 hover:bg-surface-2"
                          )}
                        >
                          <span className="line-clamp-2">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </fieldset>

                <div className="grid grid-cols-1 gap-3 pt-1 md:grid-cols-2">
                  <div>
                    <label htmlFor="onb-sub-email" className={LBL}>Contact email</label>
                    <input
                      id="onb-sub-email"
                      spellCheck={false}
                      type="email"
                      autoComplete="off"
                      value={subAccountEmail}
                      onChange={(e) => setSubAccountEmail(e.target.value)}
                      placeholder="client@business.com"
                      className={FIELD}
                    />
                  </div>
                  <div>
                    <span className={LBL}>Contact phone</span>
                    <PhoneInput
                      value={subAccountPhone}
                      onChange={(e) => setSubAccountPhone(e.target.value)}
                      placeholder="98765 43210"
                      size="md"
                      className="h-9 rounded-lg"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {currentStep === 3 && (
            <div className="space-y-5 animate-in fade-in-50 duration-200">
              <StepHeading
                eyebrow="Calls and messaging"
                title="Calls, SMS and email"
                body="Each sub-account can call from the browser and message leads through Twilio."
              />

              <ul className="divide-y divide-line rounded-lg border border-line">
                {[
                  { icon: PhoneCall, title: "Browser dialer", body: "Make and take calls in the browser, with recording and call notes.", tag: "In the top bar" },
                  { icon: Mail, title: "SMS and email inbox", body: "Reply to leads across SMS, email and WhatsApp from one inbox.", tag: "Included" },
                  { icon: Zap, title: "Missed-call text back", body: "Send a text automatically when you miss a customer's call.", tag: "Optional" },
                ].map((f) => (
                  <li key={f.title} className="flex items-start gap-3 px-4 py-3">
                    <f.icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-4" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-medium text-ink">{f.title}</p>
                      <p className="text-[12.5px] text-ink-3">{f.body}</p>
                    </div>
                    <span className="shrink-0 text-[12px] text-ink-3">{f.tag}</span>
                  </li>
                ))}
              </ul>

              <fieldset className="space-y-3 rounded-lg border border-line p-4">
                <legend className="px-1 text-[12.5px] font-medium text-ink-2">Default settings</legend>
                <label htmlFor="onb-mctb" className="flex cursor-pointer items-center justify-between gap-3">
                  <span>
                    <span className="block text-[13px] font-medium text-ink">Missed-call text back</span>
                    <span className="block text-[12.5px] text-ink-3">Text callers automatically when nobody answers.</span>
                  </span>
                  <input
                    id="onb-mctb"
                    type="checkbox"
                    checked={autoMissedCallText}
                    onChange={(e) => setAutoMissedCallText(e.target.checked)}
                    className="h-4 w-4 cursor-pointer rounded accent-[#2563eb]"
                  />
                </label>
                <div className="border-t border-line pt-3">
                  <label htmlFor="onb-recnotice" className="flex cursor-pointer items-center justify-between gap-3">
                    <span>
                      <span className="block text-[13px] font-medium text-ink">Recording notice on inbound calls</span>
                      <span className="block text-[12.5px] text-ink-3">Tell callers that the call is recorded.</span>
                    </span>
                    <input
                      id="onb-recnotice"
                      type="checkbox"
                      checked={callRecordingEnabled}
                      onChange={(e) => setCallRecordingEnabled(e.target.checked)}
                      className="h-4 w-4 cursor-pointer rounded accent-[#2563eb]"
                    />
                  </label>
                </div>
              </fieldset>
            </div>
          )}

          {currentStep === 4 && (
            <div className="space-y-5 animate-in fade-in-50 duration-200">
              <StepHeading
                eyebrow="Pipeline"
                title="Pick a pipeline to start with"
                body="You can rename, add or remove stages later."
              />

              <div role="radiogroup" className="space-y-2">
                {PIPELINE_PRESETS.map((preset) => {
                  const active = selectedPipelinePreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setSelectedPipelinePreset(preset.id)}
                      className={cn(
                        "flex w-full flex-col gap-3 rounded-lg border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                        active ? "border-primary/60 bg-primary/10" : "border-line bg-surface-1 hover:border-line-2 hover:bg-surface-2"
                      )}
                    >
                      <span className="flex items-start gap-3">
                        <span
                          aria-hidden="true"
                          className={cn("mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border", active ? "border-primary" : "border-line-2")}
                        >
                          {active && <span className="h-2 w-2 rounded-full bg-primary" />}
                        </span>
                        <span>
                          <span className="block text-[13.5px] font-medium text-ink">{preset.name}</span>
                          <span className="block text-[12.5px] text-ink-3">{preset.desc}</span>
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-1 pl-7">
                        {preset.stages.map((st, i) => (
                          <span key={st.id} className="flex items-center gap-1 text-[12px] text-ink-3">
                            {i > 0 && <ArrowRight aria-hidden="true" className="h-3 w-3 text-ink-4" />}
                            <span className="rounded-md border border-line bg-surface-3 px-1.5 py-0.5 text-ink-2">{st.name}</span>
                          </span>
                        ))}
                      </span>
                    </button>
                  );
                })}
              </div>

              <p className="flex flex-wrap gap-x-5 gap-y-1 text-[12.5px] text-ink-3">
                <span className="flex items-center gap-1.5"><Users aria-hidden="true" className="h-3.5 w-3.5" /> Import contacts from CSV later</span>
                <span className="flex items-center gap-1.5"><Bot aria-hidden="true" className="h-3.5 w-3.5" /> Add AI agents and follow-ups later</span>
              </p>
            </div>
          )}

          {currentStep === 5 && (
            <div className="space-y-6 py-4 text-center animate-in fade-in-50 duration-200">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl border border-emerald-500/25 bg-emerald-500/10">
                <CheckCircle2 aria-hidden="true" className="h-6 w-6 text-emerald-400" />
              </div>
              <div className="space-y-1.5">
                <h2 id="onboarding-step-title" className="text-[20px] font-semibold tracking-[-0.01em] text-ink">You're set up</h2>
                <p className="mx-auto max-w-md text-[13px] leading-5 text-ink-3">
                  The agency workspace <span className="text-ink-2">“{agencyName}”</span> and the sub-account{" "}
                  <span className="text-ink-2">“{subAccountName || "Default Sub-Account"}”</span> are ready.
                </p>
              </div>

              <div className="mx-auto grid max-w-md grid-cols-1 gap-2 pt-2 sm:grid-cols-2">
                {createdSubAccountId && (
                  <button
                    type="button"
                    onClick={() => handleCompleteOnboarding("subaccount")}
                    disabled={saving}
                    className="panel panel-hover flex flex-col items-start p-4 text-left disabled:opacity-50"
                  >
                    <Rocket aria-hidden="true" className="mb-2 h-4 w-4 text-ink-3" />
                    <span className="text-[13px] font-medium text-ink">Open Launchpad</span>
                    <span className="mt-0.5 text-[12px] text-ink-3">Setup checklist for the sub-account</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleCompleteOnboarding("dashboard")}
                  disabled={saving}
                  className="panel panel-hover flex flex-col items-start p-4 text-left disabled:opacity-50"
                >
                  <Building2 aria-hidden="true" className="mb-2 h-4 w-4 text-ink-3" />
                  <span className="text-[13px] font-medium text-ink">Agency Dashboard</span>
                  <span className="mt-0.5 text-[12px] text-ink-3">Manage sub-accounts and your team</span>
                </button>
              </div>
            </div>
          )}

          {/* Footer */}
          <div className="mt-8 flex items-center justify-between border-t border-line pt-4">
            {currentStep > 1 && currentStep < 5 ? (
              <Button type="button" variant="ghost" onClick={() => setCurrentStep((prev) => prev - 1)} disabled={saving}>
                <ArrowLeft aria-hidden="true" />
                Back
              </Button>
            ) : (
              <div />
            )}

            {currentStep < 5 ? (
              <Button type="button" onClick={handleNext} disabled={saving}>
                {saving ? (
                  <>
                    <Loader2 aria-hidden="true" className="animate-spin" />
                    Saving…
                  </>
                ) : (
                  <>
                    Continue
                    <ArrowRight aria-hidden="true" />
                  </>
                )}
              </Button>
            ) : (
              <Button type="button" onClick={() => handleCompleteOnboarding("dashboard")} disabled={saving}>
                {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
                {saving ? "Finishing…" : "Finish Setup"}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
