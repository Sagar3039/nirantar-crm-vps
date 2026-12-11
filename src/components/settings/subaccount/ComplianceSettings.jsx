import { useEffect, useState } from "react";
import { Loader2, ExternalLink, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonForm, SkeletonLines } from "@/components/ui/skeleton";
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
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";

const REQUEST_KEY = "settings:compliance";

// `value` is what is saved (in English, as filed with Twilio); the label is settings:compliance.<list>.<key>.
const BUSINESS_TYPES = [
  { key: "sole_proprietor", value: "Sole Proprietor" }, { key: "partnership", value: "Partnership" },
  { key: "llc", value: "Limited Liability Company" }, { key: "corporation", value: "Corporation" },
  { key: "non_profit", value: "Non-profit" }, { key: "government", value: "Government" }, { key: "other", value: "Other" },
];
const TAX_ID_TYPES = [
  { key: "us_ein", value: "USA: Employer Identification Number (EIN)" }, { key: "ca_bn", value: "Canada: Business Number (BN)" },
  { key: "in_gstin", value: "India: GSTIN" }, { key: "uk_company", value: "UK: Company Number" }, { key: "other", value: "Other" },
];
const USE_CASES = [
  { key: "customer_care", value: "Customer Care" }, { key: "account_notifications", value: "Account Notifications" },
  { key: "marketing", value: "Marketing" }, { key: "mixed", value: "Mixed" }, { key: "two_fa", value: "2FA / One-time Passwords" },
  { key: "delivery_notifications", value: "Delivery Notifications" }, { key: "low_volume_mixed", value: "Low Volume Mixed" },
];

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
  const { t } = useTranslation("settings");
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
      .catch((err) => toast.error(errorText(err, t("compliance.load_failed"))))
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
      toast.error(errorText(e, t("compliance.save_failed")));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveDraft = async (e) => {
    e.preventDefault();
    if (await persist()) toast.success(t("compliance.saved"));
  };

  const markSubmitted = async () => {
    const errs = {};
    for (const [g, k] of REQUIRED) if (!String(form[g][k] || "").trim()) errs[`${g}.${k}`] = t("compliance.required");
    if (form.business.rep_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.business.rep_email)) errs["business.rep_email"] = t("compliance.invalid_email");
    setErrors(errs);
    if (Object.keys(errs).length) {
      toast.error(t("compliance.fill_required"));
      return;
    }
    const ok = await confirmAction({
      title: t("compliance.submit_title"),
      description: t("compliance.submit_body"),
      confirmText: t("compliance.mark_submitted"),
    });
    if (!ok) return;
    if (await persist({ status: "submitted", submitted_at: new Date().toISOString(), submitted_by: user?.email || user?.uid || null })) {
      toast.success(t("compliance.marked_submitted"));
    }
  };

  const reopen = async () => {
    if (await persist({ status: "draft", submitted_at: null, submitted_by: null })) toast.success(t("compliance.moved_to_draft"));
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <Section title={t("compliance.status_title")}><SkeletonLines lines={2} label={t("common:status.loading")} /></Section>
        <Section title={t("compliance.business_title")} description={t("compliance.business_description")}>
          <SkeletonForm fields={8} cols={2} label={t("common:status.loading")} />
        </Section>
      </div>
    );
  }

  const submitted = form.status === "submitted";
  const dis = !canEdit;

  return (
    <form onSubmit={saveDraft} className="space-y-6">
      {!canEdit && (
        <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
          <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1">{t("compliance.view_only")}</span>
          <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey={REQUEST_KEY} label={t("compliance.edit_label")}>
            {t("compliance.request_edit_access")}
          </RequestAccessButton>
        </div>
      )}
      <Section
        title={t("compliance.status_title")}
        actions={<StatusPill tone={submitted ? "blue" : "neutral"}>{submitted ? t("compliance.submitted") : t("compliance.draft")}</StatusPill>}
      >
        <p className="text-[13px] text-ink-2">
          {t("compliance.status_body")}
        </p>
        {submitted && meta.submitted_at && (
          <p className="mt-2 text-[12.5px] text-ink-3">{meta.submitted_by ? t("compliance.submitted_on_by", { when: formatDateTime(meta.submitted_at), by: meta.submitted_by }) : t("compliance.submitted_on", { when: formatDateTime(meta.submitted_at) })}</p>
        )}
        <a
          href="https://console.twilio.com/us1/develop/sms/regulatory-compliance/a2p-10dlc-overview"
          target="_blank"
          rel="noopener noreferrer"
          className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-medium text-blue-300 hover:text-blue-200"
        >
          {t("compliance.open_twilio")} <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
        </a>
      </Section>

      <Section title={t("compliance.business_title")} description={t("compliance.business_description")}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t("compliance.legal_name")} required error={err("business", "legal_name")} className="sm:col-span-2">
            <Input value={form.business.legal_name} onChange={setB("legal_name")} autoComplete="organization" disabled={dis} />
          </Field>
          <Field label={t("compliance.business_type")} required error={err("business", "business_type")}>
            <NativeSelect value={form.business.business_type} onChange={setB("business_type")} disabled={dis}>
              <option value="">{t("compliance.choose")}</option>
              {BUSINESS_TYPES.map((o) => <option key={o.key} value={o.value}>{t(`compliance.business_types.${o.key}`)}</option>)}
            </NativeSelect>
          </Field>
          <Field label={t("compliance.tax_id_type")}>
            <NativeSelect value={form.business.tax_id_type} onChange={setB("tax_id_type")} disabled={dis}>
              <option value="">{t("compliance.choose")}</option>
              {TAX_ID_TYPES.map((o) => <option key={o.key} value={o.value}>{t(`compliance.tax_id_types.${o.key}`)}</option>)}
            </NativeSelect>
          </Field>
          <Field label={t("compliance.tax_id")} required error={err("business", "tax_id")}>
            <Input value={form.business.tax_id} onChange={setB("tax_id")} autoComplete="off" spellCheck={false} disabled={dis} />
          </Field>
          <Field label={t("compliance.website")} required error={err("business", "website")}>
            <Input type="url" value={form.business.website} onChange={setB("website")} placeholder="https://" autoComplete="url" disabled={dis} />
          </Field>
          <Field label={t("compliance.street")} required error={err("business", "street")} className="sm:col-span-2">
            <Input value={form.business.street} onChange={setB("street")} autoComplete="street-address" disabled={dis} />
          </Field>
          <Field label={t("compliance.city")} required error={err("business", "city")}>
            <Input value={form.business.city} onChange={setB("city")} autoComplete="address-level2" disabled={dis} />
          </Field>
          <Field label={t("compliance.region")}>
            <Input value={form.business.region} onChange={setB("region")} autoComplete="address-level1" disabled={dis} />
          </Field>
          <Field label={t("compliance.postal_code")}>
            <Input value={form.business.postal_code} onChange={setB("postal_code")} autoComplete="postal-code" disabled={dis} />
          </Field>
          <Field label={t("compliance.country")} required error={err("business", "country")}>
            <Input value={form.business.country} onChange={setB("country")} autoComplete="country-name" disabled={dis} />
          </Field>
        </div>
      </Section>

      <Section title={t("compliance.rep_title")} description={t("compliance.rep_description")}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t("compliance.first_name")} required error={err("business", "rep_first_name")}>
            <Input value={form.business.rep_first_name} onChange={setB("rep_first_name")} autoComplete="given-name" disabled={dis} />
          </Field>
          <Field label={t("compliance.last_name")} required error={err("business", "rep_last_name")}>
            <Input value={form.business.rep_last_name} onChange={setB("rep_last_name")} autoComplete="family-name" disabled={dis} />
          </Field>
          <Field label={t("compliance.email")} required error={err("business", "rep_email")}>
            <Input type="email" value={form.business.rep_email} onChange={setB("rep_email")} autoComplete="email" disabled={dis} />
          </Field>
          <Field label={t("compliance.phone")}>
            <Input type="tel" value={form.business.rep_phone} onChange={setB("rep_phone")} autoComplete="tel" disabled={dis} />
          </Field>
          <Field label={t("compliance.job_title")}>
            <Input value={form.business.rep_title} onChange={setB("rep_title")} autoComplete="organization-title" disabled={dis} />
          </Field>
        </div>
      </Section>

      <Section title={t("compliance.campaign_title")} description={t("compliance.campaign_description_section")}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t("compliance.use_case")} required error={err("a2p", "use_case")}>
            <NativeSelect value={form.a2p.use_case} onChange={setA("use_case")} disabled={dis}>
              <option value="">{t("compliance.choose")}</option>
              {USE_CASES.map((o) => <option key={o.key} value={o.value}>{t(`compliance.use_cases.${o.key}`)}</option>)}
            </NativeSelect>
          </Field>
          <Field label={t("compliance.monthly_volume")}>
            <Input type="number" min="0" inputMode="numeric" value={form.a2p.monthly_volume} onChange={setA("monthly_volume")} disabled={dis} />
          </Field>
          <Field label={t("compliance.campaign_description")} required error={err("a2p", "campaign_description")} className="sm:col-span-2">
            <Textarea rows={3} value={form.a2p.campaign_description} onChange={setA("campaign_description")} placeholder={t("compliance.campaign_placeholder")} disabled={dis} />
          </Field>
          <Field label={t("compliance.sample_1")} required error={err("a2p", "sample_message_1")} className="sm:col-span-2">
            <Textarea rows={2} value={form.a2p.sample_message_1} onChange={setA("sample_message_1")} placeholder={t("compliance.sample_1_placeholder")} disabled={dis} />
          </Field>
          <Field label={t("compliance.sample_2")} className="sm:col-span-2">
            <Textarea rows={2} value={form.a2p.sample_message_2} onChange={setA("sample_message_2")} disabled={dis} />
          </Field>
          <Field label={t("compliance.opt_in")} required error={err("a2p", "opt_in_description")} className="sm:col-span-2" hint={t("compliance.opt_in_hint")}>
            <Textarea rows={3} value={form.a2p.opt_in_description} onChange={setA("opt_in_description")} disabled={dis} />
          </Field>
          <Field label={t("compliance.opt_out")} hint={t("compliance.opt_out_hint")}>
            <Input value={form.a2p.opt_out_keywords} onChange={setA("opt_out_keywords")} disabled={dis} />
          </Field>
          <Field label={t("compliance.help")} hint={t("compliance.help_hint")}>
            <Input value={form.a2p.help_keywords} onChange={setA("help_keywords")} disabled={dis} />
          </Field>
        </div>
      </Section>

      {canEdit ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {submitted ? (
            <Button type="button" variant="ghost" size="sm" onClick={reopen} disabled={saving}>{t("compliance.move_to_draft")}</Button>
          ) : (
            <Button type="button" variant="outline" size="sm" onClick={markSubmitted} disabled={saving}>{t("compliance.mark_submitted")}</Button>
          )}
          <Button type="submit" size="sm" disabled={saving}>
            {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
            {saving ? t("common:status.saving") : t("compliance.save")}
          </Button>
        </div>
      ) : (
        <div className="flex justify-end">
          {/* LockedButton is type="button": clicking it explains the lock, it never submits the form. */}
          <LockedButton variant="default" size="sm" label={t("compliance.edit_label")} accountId={accountId} requestKey={REQUEST_KEY} help={t("compliance.admin_only")}>
            {t("compliance.save")}
          </LockedButton>
        </div>
      )}
    </form>
  );
}

// Labels: settings:compliance.regions.<key>.
const REGIONS = [{ key: "india" }, { key: "us" }];

/**
 * Settings → Compliance: carrier registration for business SMS. India (DLT entity, sender headers and approved
 * templates, used to check every SMS sent through MSG91: DltRegistry.jsx) and US A2P 10DLC (A2pComplianceForm above).
 */
export default function ComplianceSettings({ accountId, canEdit, india = false }) {
  const { t } = useTranslation("settings");
  const [picked, setRegion] = useState(null);
  const region = india ? picked || "india" : "us";
  return (
    <div className="space-y-6">
      {india && <Segmented aria-label={t("compliance.regions_label")} items={REGIONS.map((r) => ({ key: r.key, label: t(`compliance.regions.${r.key}`) }))} value={region} onChange={setRegion} />}
      {region === "india" ? <DltRegistry accountId={accountId} canEdit={canEdit} /> : (
        <>
          <A2pComplianceForm accountId={accountId} canEdit={canEdit} />
          <SmsHygieneSettings accountId={accountId} canEdit={canEdit} />
        </>
      )}
    </div>
  );
}
