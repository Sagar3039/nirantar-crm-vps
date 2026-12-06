import { useEffect, useState } from "react";
import { Loader2, ExternalLink, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Section, Field, NativeSelect, StatusPill, Segmented } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { useAuth } from "@/lib/AuthContext";
import { toast } from "sonner";
import { loadSubAccount, saveSubAccountFields, errorText } from "./api";
import DltRegistry from "./DltRegistry";
import SmsHygieneSettings from "./SmsHygieneSettings";

const REQUEST_KEY = "settings:compliance";
const ADMIN_ONLY_HELP = "Only account admins can change this.";

const BUSINESS_TYPES = ["Sole Proprietor", "Partnership", "Limited Liability Company", "Corporation", "Non-profit", "Government", "Other"];
const TAX_ID_TYPES = ["USA: Employer Identification Number (EIN)", "Canada: Business Number (BN)", "India: GSTIN", "UK: Company Number", "Other"];
const USE_CASES = ["Customer Care", "Account Notifications", "Marketing", "Mixed", "2FA / One-time Passwords", "Delivery Notifications", "Low Volume Mixed"];

const EMPTY = {
  business: {
    legal_name: "", business_type: "", tax_id_type: "", tax_id: "", website: "",
    street: "", city: "", region: "", postal_code: "", country: "",
    rep_first_name: "", rep_last_name: "", rep_email: "", rep_phone: "", rep_title: "",
  },
  a2p: { use_case: "", campaign_description: "", sample_message_1: "", sample_message_2: "", opt_in_description: "", opt_out_keywords: "STOP", help_keywords: "HELP", monthly_volume: "" },
  status: "draft",
};

const REQUIRED = [
  ["business", "legal_name"], ["business", "business_type"], ["business", "tax_id"], ["business", "website"],
  ["business", "street"], ["business", "city"], ["business", "country"],
  ["business", "rep_first_name"], ["business", "rep_last_name"], ["business", "rep_email"],
  ["a2p", "use_case"], ["a2p", "campaign_description"], ["a2p", "sample_message_1"], ["a2p", "opt_in_description"],
];

/**
 * A2P 10DLC / business registration details, stored as SubAccount.compliance. This keeps the information
 * your agency needs to file the brand and campaign registration in the Twilio Console (Trust Hub).
 * Nothing here is sent to carriers, so we never show an "approved" state: only Draft or Submitted
 * (the agency marks it submitted after filing in Twilio).
 * Admins only (`canEdit`): everyone else sees the fields disabled, "Save Details" locked and a "Request edit access" note.
 */
function A2pComplianceForm({ accountId, canEdit }) {
  const { user } = useAuth();
  const [form, setForm] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  const [meta, setMeta] = useState({});

  useEffect(() => {
    let cancelled = false;
    loadSubAccount(accountId)
      .then((acc) => {
        if (cancelled) return;
        const c = acc?.compliance || {};
        setForm({ business: { ...EMPTY.business, ...(c.business || {}) }, a2p: { ...EMPTY.a2p, ...(c.a2p || {}) }, status: c.status || "draft" });
        setMeta({ submitted_at: c.submitted_at || null, submitted_by: c.submitted_by || null, updated_at: c.updated_at || null });
      })
      .catch((err) => toast.error(errorText(err, "Could not load compliance details.")))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [accountId]);

  const setB = (k) => (e) => setForm((f) => ({ ...f, business: { ...f.business, [k]: e.target.value } }));
  const setA = (k) => (e) => setForm((f) => ({ ...f, a2p: { ...f.a2p, [k]: e.target.value } }));
  const err = (group, k) => errors[`${group}.${k}`];

  const persist = async (extra = {}) => {
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const compliance = { business: form.business, a2p: form.a2p, status: form.status, submitted_at: meta.submitted_at, submitted_by: meta.submitted_by, ...extra, updated_at: now };
      await saveSubAccountFields(accountId, { compliance });
      setForm((f) => ({ ...f, status: compliance.status }));
      setMeta({ submitted_at: compliance.submitted_at || null, submitted_by: compliance.submitted_by || null, updated_at: now });
      return true;
    } catch (e) {
      toast.error(errorText(e, "Could not save compliance details."));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveDraft = async (e) => {
    e.preventDefault();
    if (await persist()) toast.success("Compliance details saved");
  };

  const markSubmitted = async () => {
    const errs = {};
    for (const [g, k] of REQUIRED) if (!String(form[g][k] || "").trim()) errs[`${g}.${k}`] = "Required before you submit.";
    if (form.business.rep_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.business.rep_email)) errs["business.rep_email"] = "Enter a valid email address.";
    setErrors(errs);
    if (Object.keys(errs).length) {
      toast.error("Fill in the required fields first.");
      return;
    }
    const ok = await confirmAction({
      title: "Mark this registration as submitted?",
      description: "Do this after you have filed the brand and campaign in the Twilio Console. It only records the date here; carriers review the registration in Twilio.",
      confirmText: "Mark as Submitted",
    });
    if (!ok) return;
    if (await persist({ status: "submitted", submitted_at: new Date().toISOString(), submitted_by: user?.email || user?.uid || null })) {
      toast.success("Marked as submitted");
    }
  };

  const reopen = async () => {
    if (await persist({ status: "draft", submitted_at: null, submitted_by: null })) toast.success("Moved back to draft");
  };

  if (loading) return <Section><p className="text-[13px] text-ink-3">Loading…</p></Section>;

  const submitted = form.status === "submitted";
  const dis = !canEdit;

  return (
    <form onSubmit={saveDraft} className="space-y-6">
      {!canEdit && (
        <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
          <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1">View only. Only account admins can change the registration details.</span>
          <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey={REQUEST_KEY} label="Edit compliance details">
            Request edit access
          </RequestAccessButton>
        </div>
      )}
      <Section
        title="Registration Status"
        actions={<StatusPill tone={submitted ? "blue" : "neutral"}>{submitted ? "Submitted to Twilio" : "Draft"}</StatusPill>}
      >
        <p className="text-[13px] text-ink-2">
          US carriers block SMS from 10-digit numbers that are not registered for A2P 10DLC. Fill in the details below, then file the
          brand and campaign in the Twilio Console under Messaging → Regulatory Compliance. Approval comes from the carriers through Twilio;
          check its status there.
        </p>
        {submitted && meta.submitted_at && (
          <p className="mt-2 text-[12.5px] text-ink-3">Marked submitted {new Date(meta.submitted_at).toLocaleString()}{meta.submitted_by ? ` by ${meta.submitted_by}` : ""}.</p>
        )}
        <a
          href="https://console.twilio.com/us1/develop/sms/regulatory-compliance/a2p-10dlc-overview"
          target="_blank"
          rel="noopener noreferrer"
          className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-medium text-blue-300 hover:text-blue-200"
        >
          Open A2P 10DLC in Twilio <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
        </a>
      </Section>

      <Section title="Business Information" description="Must match your tax registration exactly.">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Legal business name" required error={err("business", "legal_name")} className="sm:col-span-2">
            <Input value={form.business.legal_name} onChange={setB("legal_name")} autoComplete="organization" disabled={dis} />
          </Field>
          <Field label="Business type" required error={err("business", "business_type")}>
            <NativeSelect value={form.business.business_type} onChange={setB("business_type")} disabled={dis}>
              <option value="">Choose…</option>
              {BUSINESS_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Tax ID type">
            <NativeSelect value={form.business.tax_id_type} onChange={setB("tax_id_type")} disabled={dis}>
              <option value="">Choose…</option>
              {TAX_ID_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Tax ID / registration number" required error={err("business", "tax_id")}>
            <Input value={form.business.tax_id} onChange={setB("tax_id")} autoComplete="off" spellCheck={false} disabled={dis} />
          </Field>
          <Field label="Website" required error={err("business", "website")}>
            <Input type="url" value={form.business.website} onChange={setB("website")} placeholder="https://" autoComplete="url" disabled={dis} />
          </Field>
          <Field label="Street address" required error={err("business", "street")} className="sm:col-span-2">
            <Input value={form.business.street} onChange={setB("street")} autoComplete="street-address" disabled={dis} />
          </Field>
          <Field label="City" required error={err("business", "city")}>
            <Input value={form.business.city} onChange={setB("city")} autoComplete="address-level2" disabled={dis} />
          </Field>
          <Field label="State / region">
            <Input value={form.business.region} onChange={setB("region")} autoComplete="address-level1" disabled={dis} />
          </Field>
          <Field label="Postal code">
            <Input value={form.business.postal_code} onChange={setB("postal_code")} autoComplete="postal-code" disabled={dis} />
          </Field>
          <Field label="Country" required error={err("business", "country")}>
            <Input value={form.business.country} onChange={setB("country")} autoComplete="country-name" disabled={dis} />
          </Field>
        </div>
      </Section>

      <Section title="Authorized Representative" description="The person carriers may contact about this registration.">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="First name" required error={err("business", "rep_first_name")}>
            <Input value={form.business.rep_first_name} onChange={setB("rep_first_name")} autoComplete="given-name" disabled={dis} />
          </Field>
          <Field label="Last name" required error={err("business", "rep_last_name")}>
            <Input value={form.business.rep_last_name} onChange={setB("rep_last_name")} autoComplete="family-name" disabled={dis} />
          </Field>
          <Field label="Email" required error={err("business", "rep_email")}>
            <Input type="email" value={form.business.rep_email} onChange={setB("rep_email")} autoComplete="email" disabled={dis} />
          </Field>
          <Field label="Phone">
            <Input type="tel" value={form.business.rep_phone} onChange={setB("rep_phone")} autoComplete="tel" disabled={dis} />
          </Field>
          <Field label="Job title">
            <Input value={form.business.rep_title} onChange={setB("rep_title")} autoComplete="organization-title" disabled={dis} />
          </Field>
        </div>
      </Section>

      <Section title="A2P Campaign" description="What you send, and how contacts agree to receive it.">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Use case" required error={err("a2p", "use_case")}>
            <NativeSelect value={form.a2p.use_case} onChange={setA("use_case")} disabled={dis}>
              <option value="">Choose…</option>
              {USE_CASES.map((t) => <option key={t} value={t}>{t}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Expected messages per month">
            <Input type="number" min="0" inputMode="numeric" value={form.a2p.monthly_volume} onChange={setA("monthly_volume")} disabled={dis} />
          </Field>
          <Field label="Campaign description" required error={err("a2p", "campaign_description")} className="sm:col-span-2">
            <Textarea rows={3} value={form.a2p.campaign_description} onChange={setA("campaign_description")} placeholder="Appointment reminders and follow-ups for patients of our clinic." disabled={dis} />
          </Field>
          <Field label="Sample message 1" required error={err("a2p", "sample_message_1")} className="sm:col-span-2">
            <Textarea rows={2} value={form.a2p.sample_message_1} onChange={setA("sample_message_1")} placeholder="Hi Sam, this is Bright Dental reminding you of your visit tomorrow at 3 PM. Reply STOP to opt out." disabled={dis} />
          </Field>
          <Field label="Sample message 2" className="sm:col-span-2">
            <Textarea rows={2} value={form.a2p.sample_message_2} onChange={setA("sample_message_2")} disabled={dis} />
          </Field>
          <Field label="How contacts opt in" required error={err("a2p", "opt_in_description")} className="sm:col-span-2" hint="E.g. a website form with an unchecked SMS consent box, and where it is.">
            <Textarea rows={3} value={form.a2p.opt_in_description} onChange={setA("opt_in_description")} disabled={dis} />
          </Field>
          <Field label="Opt-out keywords" hint="Comma separated. A reply that is just one of these words turns on Do Not Disturb for SMS / WhatsApp. STOP, UNSUBSCRIBE, CANCEL, END and QUIT always work.">
            <Input value={form.a2p.opt_out_keywords} onChange={setA("opt_out_keywords")} disabled={dis} />
          </Field>
          <Field label="Help keywords" hint="For your A2P registration only. Replies are not answered automatically.">
            <Input value={form.a2p.help_keywords} onChange={setA("help_keywords")} disabled={dis} />
          </Field>
        </div>
      </Section>

      {canEdit ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {submitted ? (
            <Button type="button" variant="ghost" size="sm" onClick={reopen} disabled={saving}>Move Back to Draft</Button>
          ) : (
            <Button type="button" variant="outline" size="sm" onClick={markSubmitted} disabled={saving}>Mark as Submitted</Button>
          )}
          <Button type="submit" size="sm" disabled={saving}>
            {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
            {saving ? "Saving…" : "Save Details"}
          </Button>
        </div>
      ) : (
        <div className="flex justify-end">
          {/* LockedButton is type="button": clicking it explains the lock, it never submits the form. */}
          <LockedButton variant="default" size="sm" label="Edit compliance details" accountId={accountId} requestKey={REQUEST_KEY} help={ADMIN_ONLY_HELP}>
            Save Details
          </LockedButton>
        </div>
      )}
    </form>
  );
}

const REGIONS = [{ key: "india", label: "India (DLT)" }, { key: "us", label: "US (A2P 10DLC)" }];

/**
 * Settings → Compliance: carrier registration for business SMS. India (DLT entity, sender headers and approved
 * templates, used to check every SMS sent through MSG91: DltRegistry.jsx) and US A2P 10DLC (A2pComplianceForm above).
 */
export default function ComplianceSettings({ accountId, canEdit }) {
  const [region, setRegion] = useState("india");
  return (
    <div className="space-y-6">
      <Segmented aria-label="Where you send SMS" items={REGIONS} value={region} onChange={setRegion} />
      {region === "india" ? <DltRegistry accountId={accountId} canEdit={canEdit} /> : (
        <>
          <A2pComplianceForm accountId={accountId} canEdit={canEdit} />
          <SmsHygieneSettings accountId={accountId} canEdit={canEdit} />
        </>
      )}
    </div>
  );
}
