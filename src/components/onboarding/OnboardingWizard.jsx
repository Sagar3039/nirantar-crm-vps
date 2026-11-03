import { createSubAccountApi } from "@/lib/billingApi";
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
  Sparkles,
  Zap,
  Kanban,
  Bot,
  Layers,
  Check,
  Shield,
  Loader2,
  X,
  Clock,
  DollarSign,
  SlidersHorizontal,
} from "lucide-react";
import {
  doc,
  setDoc,
  addDoc,
  collection,
} from "firebase/firestore";
import PhoneInput from "@/components/ui/phone-input";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import confetti from "canvas-confetti";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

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
      { id: "stage_2", name: "Contacted / Qualified", color: "#6366f1", order: 1 },
      { id: "stage_3", name: "Meeting / Demo Booked", color: "#8b5cf6", order: 2 },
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
      { id: "stage_2", name: "Showing Scheduled", color: "#8b5cf6", order: 1 },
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
      { id: "stage_3", name: "Warm Prospect", color: "#8b5cf6", order: 2 },
      { id: "stage_4", name: "Payment Link Sent", color: "#6366f1", order: 3 },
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
        colors: ["#2563eb", "#4f46e5", "#10b981", "#f59e0b", "#8b5cf6"],
      });
    } catch {
      // safe fallback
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
        const created = await createSubAccountApi({ agencyId: targetAgencyId || undefined, account: {
          name: subAccountName.trim(),
          agency_id: targetAgencyId || null,
          owner_uid: user?.uid || null,
          business_type: industry,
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

        // 3. Seed Default Sales Pipeline with selected preset
        try {
          const chosenPreset =
            PIPELINE_PRESETS.find((p) => p.id === selectedPipelinePreset) || PIPELINE_PRESETS[0];
          await addDoc(collection(db, "Pipeline"), {
            name: `${subAccountName.trim()} Sales Pipeline`,
            sub_account_id: newSubAccountId,
            agency_id: targetAgencyId || null,
            stages: chosenPreset.stages,
            is_default: true,
            created_date: now,
            updated_at: now,
          });
        } catch (pipeErr) {
          console.warn("Could not seed pipeline:", pipeErr.message);
        }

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
      // Save telephony preferences to subaccount if created
      if (createdSubAccountId) {
        setDoc(
          doc(db, "SubAccount", createdSubAccountId),
          {
            "settings.auto_missed_call_text_back": autoMissedCallText,
            "settings.call_recording_notice": callRecordingEnabled,
            updated_at: new Date().toISOString(),
          },
          { merge: true }
        ).catch(() => {});
      }
      setCurrentStep(4);
    } else if (currentStep === 4) {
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
    "Agency Setup",
    "First Sub-Account",
    "Omnichannel Suite",
    "Pipeline & Arsenal",
    "Launch Ready",
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4 sm:p-6 overflow-y-auto animate-in fade-in-0 duration-200">
      <div className="relative flex w-full max-w-2xl sm:max-w-3xl flex-col overflow-hidden rounded-3xl border border-slate-200/90 dark:border-border bg-card text-foreground shadow-2xl transition-all my-auto">
        
        {/* Top Progress Header */}
        <div className="relative border-b border-border/80 bg-muted/40 px-6 sm:px-8 py-5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-gradient-to-tr from-blue-600 to-indigo-600 text-white shadow-xs">
                <Rocket className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm sm:text-base font-extrabold text-foreground tracking-tight">
                  Nirantar CRM Quick-Start Setup
                </h3>
                <p className="text-xs text-muted-foreground font-medium">
                  Step {currentStep} of {totalSteps} — {stepTitles[currentStep - 1]}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleSkip}
              className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1.5 px-3 py-1.5 rounded-xl hover:bg-background/80 font-medium cursor-pointer"
            >
              <span>Skip Setup</span>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Stepper Progress Bar */}
          <div className="mt-4 flex gap-2">
            {[1, 2, 3, 4, 5].map((s) => (
              <div
                key={s}
                className={cn(
                  "h-1.5 flex-1 rounded-full transition-all duration-300",
                  s < currentStep
                    ? "bg-gradient-to-r from-blue-600 to-indigo-600"
                    : s === currentStep
                    ? "bg-blue-600 ring-2 ring-blue-500/20"
                    : "bg-muted"
                )}
              />
            ))}
          </div>
        </div>

        {/* Wizard Step Body */}
        <div className="p-6 sm:p-8 min-h-[420px] flex flex-col justify-between">
          
          {/* STEP 1: Agency Workspace */}
          {currentStep === 1 && (
            <div className="space-y-6 animate-in fade-in-50 duration-200">
              <div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 border border-blue-200/60 px-3 py-0.5 text-xs font-semibold text-blue-700 dark:bg-blue-950/60 dark:border-blue-800 dark:text-blue-300">
                  <Building2 className="h-3.5 w-3.5" /> Tier 1: Agency Workspace
                </span>
                <h2 className="mt-2.5 text-xl sm:text-2xl font-black text-foreground tracking-tight">
                  Welcome! Let’s name your Agency Workspace
                </h2>
                <p className="mt-1 text-xs sm:text-sm text-muted-foreground leading-relaxed">
                  Your Agency account serves as the central command center to manage clients, white-label credentials, and isolated sub-accounts.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-foreground">
                    Agency / Organization Name *
                  </label>
                  <input
                    type="text"
                    value={agencyName}
                    onChange={(e) => setAgencyName(e.target.value)}
                    placeholder="e.g. Apex Growth Agency"
                    required
                    className="w-full h-11 rounded-2xl border border-input bg-background px-3.5 text-xs sm:text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-foreground">
                    Agency Contact Phone
                  </label>
                  <PhoneInput
                    value={agencyPhone}
                    onChange={(e) => setAgencyPhone(e.target.value)}
                    placeholder="98765 43210"
                    size="lg"
                    className="rounded-2xl"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-foreground flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5 text-muted-foreground" /> Primary Timezone
                  </label>
                  <select
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    className="w-full h-11 rounded-2xl border border-input bg-background px-3.5 text-xs sm:text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                  >
                    <option value="Asia/Kolkata">Asia/Kolkata (IST +5:30)</option>
                    <option value="America/New_York">America/New York (EST -5:00)</option>
                    <option value="America/Los_Angeles">America/Los Angeles (PST -8:00)</option>
                    <option value="Europe/London">Europe/London (GMT +0:00)</option>
                    <option value="Asia/Dubai">Asia/Dubai (GST +4:00)</option>
                    <option value="Asia/Singapore">Asia/Singapore (SGT +8:00)</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-foreground flex items-center gap-1">
                    <DollarSign className="h-3.5 w-3.5 text-muted-foreground" /> Default Currency
                  </label>
                  <select
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    className="w-full h-11 rounded-2xl border border-input bg-background px-3.5 text-xs sm:text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                  >
                    <option value="USD">USD ($ - US Dollar)</option>
                    <option value="INR">INR (₹ - Indian Rupee)</option>
                    <option value="EUR">EUR (€ - Euro)</option>
                    <option value="GBP">GBP (£ - British Pound)</option>
                    <option value="AED">AED (د.إ - UAE Dirham)</option>
                  </select>
                </div>
              </div>

              <div className="rounded-2xl border border-blue-100 bg-blue-50/50 dark:border-blue-900/40 dark:bg-blue-950/20 p-4 text-xs text-muted-foreground flex items-start gap-3">
                <Shield className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-foreground">Strict Multi-Tenant Isolation</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5 leading-relaxed">
                    Every client or brand you onboard will have 100% isolated contacts, deals, calendars, dialer numbers, and automation rules with zero crosstalk.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: First Sub-Account */}
          {currentStep === 2 && (
            <div className="space-y-5 animate-in fade-in-50 duration-200">
              <div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 border border-indigo-200/60 px-3 py-0.5 text-xs font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:border-indigo-800 dark:text-indigo-300">
                  <Layers className="h-3.5 w-3.5" /> Tier 2: Client Sub-Account
                </span>
                <h2 className="mt-2.5 text-xl sm:text-2xl font-black text-foreground tracking-tight">
                  Create Your First Client Sub-Account
                </h2>
                <p className="mt-1 text-xs sm:text-sm text-muted-foreground leading-relaxed">
                  A sub-account is a dedicated, self-contained CRM space for a specific business branch, brand, or client.
                </p>
              </div>

              <div className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-foreground">
                    Sub-Account / Business Name *
                  </label>
                  <input
                    type="text"
                    value={subAccountName}
                    onChange={(e) => setSubAccountName(e.target.value)}
                    placeholder="e.g. Downtown Dental, Horizon Realty, or Acme Corp"
                    required
                    className="w-full h-11 rounded-2xl border border-input bg-background px-3.5 text-xs sm:text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-foreground">
                    Select Industry / Business Model
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                    {INDUSTRY_OPTIONS.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setIndustry(item.id)}
                        className={cn(
                          "flex items-center gap-2 rounded-2xl border p-3 text-left text-xs transition-all cursor-pointer",
                          industry === item.id
                            ? "border-blue-600 bg-blue-50/70 text-blue-900 font-bold dark:bg-blue-950/40 dark:text-blue-200 dark:border-blue-500 shadow-xs ring-1 ring-blue-500/40"
                            : "border-border bg-background hover:bg-muted/50 text-foreground"
                        )}
                      >
                        <span className="text-base">{item.icon}</span>
                        <span className="truncate">{item.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-foreground">
                      Sub-Account Contact Email
                    </label>
                    <input
                      type="email"
                      value={subAccountEmail}
                      onChange={(e) => setSubAccountEmail(e.target.value)}
                      placeholder="client@business.com"
                      className="w-full h-10 rounded-2xl border border-input bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-foreground">
                      Sub-Account Contact Phone
                    </label>
                    <PhoneInput
                      value={subAccountPhone}
                      onChange={(e) => setSubAccountPhone(e.target.value)}
                      placeholder="98765 43210"
                      size="md"
                      className="rounded-2xl"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: Omnichannel Communication */}
          {currentStep === 3 && (
            <div className="space-y-5 animate-in fade-in-50 duration-200">
              <div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-purple-50 border border-purple-200/60 px-3 py-0.5 text-xs font-semibold text-purple-700 dark:bg-purple-950/60 dark:border-purple-800 dark:text-purple-300">
                  <PhoneCall className="h-3.5 w-3.5" /> Omnichannel Communication
                </span>
                <h2 className="mt-2.5 text-xl sm:text-2xl font-black text-foreground tracking-tight">
                  Twilio Telephony & 2-Way Messaging
                </h2>
                <p className="mt-1 text-xs sm:text-sm text-muted-foreground leading-relaxed">
                  Power your sub-account with verified WebRTC in-browser calling, SMS delivery, and call analytics.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-2xl border border-border bg-muted/20 p-4 flex flex-col justify-between space-y-3">
                  <div>
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950 dark:text-blue-400 mb-2.5">
                      <PhoneCall className="h-4 w-4" />
                    </div>
                    <h4 className="text-xs font-bold text-foreground">Browser WebRTC Dialer</h4>
                    <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
                      Make and receive calls directly inside the browser with live recording and call notes.
                    </p>
                  </div>
                  <div className="flex items-center gap-1 text-[11px] font-bold text-emerald-600">
                    <Check className="h-3.5 w-3.5" /> Active in Navbar
                  </div>
                </div>

                <div className="rounded-2xl border border-border bg-muted/20 p-4 flex flex-col justify-between space-y-3">
                  <div>
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-400 mb-2.5">
                      <Mail className="h-4 w-4" />
                    </div>
                    <h4 className="text-xs font-bold text-foreground">2-Way SMS & Email</h4>
                    <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
                      Unified conversations inbox to chat with leads across SMS, email, and WhatsApp.
                    </p>
                  </div>
                  <div className="flex items-center gap-1 text-[11px] font-bold text-emerald-600">
                    <Check className="h-3.5 w-3.5" /> Integrated
                  </div>
                </div>

                <div className="rounded-2xl border border-border bg-muted/20 p-4 flex flex-col justify-between space-y-3">
                  <div>
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-50 text-amber-600 dark:bg-amber-950 dark:text-amber-400 mb-2.5">
                      <Zap className="h-4 w-4" />
                    </div>
                    <h4 className="text-xs font-bold text-foreground">Missed Call Text-Back</h4>
                    <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
                      Automatically fire an instant text response when an incoming customer call is missed.
                    </p>
                  </div>
                  <div className="flex items-center gap-1 text-[11px] font-bold text-emerald-600">
                    <Check className="h-3.5 w-3.5" /> Automated
                  </div>
                </div>
              </div>

              {/* Preferences Toggles */}
              <div className="rounded-2xl border border-border bg-background p-4 space-y-3">
                <h4 className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  <SlidersHorizontal className="h-3.5 w-3.5 text-blue-600" /> Default Telephony Preferences
                </h4>
                
                <label className="flex items-center justify-between gap-3 text-xs text-foreground cursor-pointer">
                  <div className="space-y-0.5">
                    <span className="font-semibold block">Auto Missed-Call Text-Back</span>
                    <span className="text-[11px] text-muted-foreground block">
                      Send automated SMS to prospects when their call isn't answered.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoMissedCallText}
                    onChange={(e) => setAutoMissedCallText(e.target.checked)}
                    className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500 cursor-pointer"
                  />
                </label>

                <div className="border-t border-border pt-2.5">
                  <label className="flex items-center justify-between gap-3 text-xs text-foreground cursor-pointer">
                    <div className="space-y-0.5">
                      <span className="font-semibold block">Enable Inbound Call Recording Notice</span>
                      <span className="text-[11px] text-muted-foreground block">
                        Compliant voice message informing callers that the conversation is recorded.
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={callRecordingEnabled}
                      onChange={(e) => setCallRecordingEnabled(e.target.checked)}
                      className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500 cursor-pointer"
                    />
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* STEP 4: Core Capabilities & Pipeline Preset */}
          {currentStep === 4 && (
            <div className="space-y-5 animate-in fade-in-50 duration-200">
              <div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200/60 px-3 py-0.5 text-xs font-semibold text-amber-700 dark:bg-amber-950/60 dark:border-amber-800 dark:text-amber-300">
                  <Sparkles className="h-3.5 w-3.5" /> Pipeline & Capabilities
                </span>
                <h2 className="mt-2.5 text-xl sm:text-2xl font-black text-foreground tracking-tight">
                  Choose Your Sales Pipeline Preset
                </h2>
                <p className="mt-1 text-xs sm:text-sm text-muted-foreground leading-relaxed">
                  Your sales pipeline comes pre-configured with industry-standard stages and drag-and-drop opportunity cards.
                </p>
              </div>

              <div className="space-y-2.5">
                {PIPELINE_PRESETS.map((preset) => (
                  <div
                    key={preset.id}
                    onClick={() => setSelectedPipelinePreset(preset.id)}
                    className={cn(
                      "p-4 rounded-2xl border transition-all cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3",
                      selectedPipelinePreset === preset.id
                        ? "border-blue-600 bg-blue-50/60 dark:bg-blue-950/30 dark:border-blue-500 shadow-xs ring-1 ring-blue-500/30"
                        : "border-border bg-background hover:bg-muted/40"
                    )}
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <Kanban className="h-4 w-4 text-blue-600" />
                        <h4 className="text-xs font-bold text-foreground">{preset.name}</h4>
                      </div>
                      <p className="text-[11px] text-muted-foreground">{preset.desc}</p>
                    </div>

                    <div className="flex items-center gap-1 flex-wrap">
                      {preset.stages.map((st) => (
                        <span
                          key={st.id}
                          className="px-2 py-0.5 rounded-md text-[10px] font-bold"
                          style={{
                            backgroundColor: `${st.color}15`,
                            color: st.color,
                            border: `1px solid ${st.color}30`,
                          }}
                        >
                          {st.name}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <div className="p-3 rounded-2xl border border-border bg-muted/20 flex items-center gap-2.5">
                  <Users className="h-4 w-4 text-indigo-600 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-foreground truncate">CSV Contact Import</p>
                    <p className="text-[10px] text-muted-foreground">Custom tags & fields</p>
                  </div>
                </div>

                <div className="p-3 rounded-2xl border border-border bg-muted/20 flex items-center gap-2.5">
                  <Bot className="h-4 w-4 text-purple-600 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-foreground truncate">AI Agents & Triggers</p>
                    <p className="text-[10px] text-muted-foreground">Automated follow-ups</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 5: Success & Launch */}
          {currentStep === 5 && (
            <div className="space-y-6 text-center py-4 animate-in zoom-in-95 duration-300">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-3xl bg-emerald-50 text-emerald-600 border border-emerald-200 dark:bg-emerald-950/60 dark:border-emerald-800 dark:text-emerald-400 shadow-lg shadow-emerald-500/10">
                <CheckCircle2 className="h-8 w-8" />
              </div>

              <div className="space-y-2">
                <h2 className="text-2xl sm:text-3xl font-black text-foreground tracking-tight">
                  You're Ready to Launch! 🚀
                </h2>
                <p className="text-xs sm:text-sm text-muted-foreground max-w-md mx-auto leading-relaxed">
                  Agency Workspace <strong>"{agencyName}"</strong> and your first Sub-Account <strong>"{subAccountName || 'Default Sub-Account'}"</strong> are active and configured.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-md mx-auto pt-2">
                {createdSubAccountId && (
                  <button
                    type="button"
                    onClick={() => handleCompleteOnboarding("subaccount")}
                    disabled={saving}
                    className="flex flex-col items-center justify-center p-4 rounded-2xl border border-blue-600 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white transition-all shadow-md group cursor-pointer"
                  >
                    <Rocket className="h-5 w-5 mb-2 group-hover:scale-110 transition-transform" />
                    <span className="text-xs font-bold">Open Sub-Account Launchpad</span>
                    <span className="text-[10px] text-blue-100/90 mt-0.5">Setup checklist & contacts</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => handleCompleteOnboarding("dashboard")}
                  disabled={saving}
                  className="flex flex-col items-center justify-center p-4 rounded-2xl border border-border bg-background hover:bg-muted text-foreground transition-all shadow-xs group cursor-pointer"
                >
                  <Building2 className="h-5 w-5 text-muted-foreground mb-2 group-hover:scale-110 transition-transform" />
                  <span className="text-xs font-bold">Go to Agency Dashboard</span>
                  <span className="text-[10px] text-muted-foreground mt-0.5">Manage all sub-accounts & team</span>
                </button>
              </div>
            </div>
          )}

          {/* Bottom Actions Bar */}
          <div className="mt-8 flex items-center justify-between border-t border-border/80 pt-4">
            {currentStep > 1 && currentStep < 5 ? (
              <button
                type="button"
                onClick={() => setCurrentStep((prev) => prev - 1)}
                disabled={saving}
                className="flex items-center gap-1.5 rounded-2xl border border-border bg-background hover:bg-muted px-4 py-2.5 text-xs font-bold text-foreground transition-all disabled:opacity-50 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Back
              </button>
            ) : (
              <div />
            )}

            {currentStep < 5 ? (
              <button
                type="button"
                onClick={handleNext}
                disabled={saving}
                className="flex items-center gap-2 rounded-2xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 px-6 py-2.5 text-xs font-bold text-white transition-all shadow-xs active:scale-95 disabled:opacity-50 cursor-pointer"
              >
                {saving ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Saving...
                  </>
                ) : (
                  <>
                    Continue <ArrowRight className="h-3.5 w-3.5" />
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleCompleteOnboarding("dashboard")}
                disabled={saving}
                className="flex items-center gap-2 rounded-2xl bg-emerald-600 hover:bg-emerald-500 px-6 py-2.5 text-xs font-bold text-white transition-all shadow-sm active:scale-95 disabled:opacity-50 cursor-pointer"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Finish & Launch CRM"}
              </button>
            )}
          </div>

        </div>
      </div>
    </div>
  );
}
