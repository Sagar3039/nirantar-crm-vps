import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { COUNTRIES, getDialCodeForCountry, normalizeTimezone, timezoneOptionsWith } from "@/utils/countries";
import { BUSINESS_TYPES } from "@/utils/businessTypes";
import { useState } from "react";
import PhoneInput from "@/components/ui/phone-input";
import { Button } from "@/components/ui/button";
import ChangeMainContactDialog from "@/components/subaccounts/ChangeMainContactDialog";
import { useTranslation } from "@/i18n/react";

// Brand names: shown as they are.

const SOCIALS = [
  { key: "facebook", label: "Facebook" }, // i18n-ignore
  { key: "linkedin", label: "LinkedIn" }, // i18n-ignore
  { key: "twitter", label: "Twitter" }, // i18n-ignore
  { key: "instagram", label: "Instagram" }, // i18n-ignore
  { key: "pinterest", label: "Pinterest" }, // i18n-ignore
  { key: "youtube", label: "YouTube" }, // i18n-ignore
  { key: "google_maps", label: "Google Maps" }, // i18n-ignore
  { key: "yelp", label: "Yelp" }, // i18n-ignore
];

// Label keys for BUSINESS_TYPES, in the same order (the values are saved as they are; only the labels are translated).
const BUSINESS_TYPE_KEYS = [
  "sole_proprietorship", "partnership", "llc", "c_corp", "s_corp", "non_profit", "cooperative", "other",
];

/** `editingId`: the sub-account being edited. Its main email / phone then change only through ChangeMainContactDialog. */
export default function SubAccountForm({ form, setForm, agencies = [], editingId = null }) {
  const { t } = useTranslation("subaccounts");
  const uid = useId();
  const [contactField, setContactField] = useState(null);
  const fid = (k) => `${uid}-${k}`;
  const set = (key) => (e) => setForm(f => ({ ...f, [key]: e.target.value }));
  const setSocial = (key) => (e) =>
    setForm(f => ({ ...f, social_links: { ...(f.social_links || {}), [key]: e.target.value } }));

  // Auto-populate the phone country code from the selected country.
  const handleCountryChange = (countryName) => {
    const dialCode = getDialCodeForCountry(countryName);
    setForm(f => ({ ...f, country: countryName, phone_country_code: dialCode }));
  };

  const lbl = (k, text) => (
    <Label htmlFor={fid(k)} className="mb-1.5 block text-[12.5px] font-medium text-ink-3">{text}</Label>
  );

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <p className="eyebrow">{t("form.sections.account")}</p>
        {agencies && agencies.length > 0 && (
          <div>
            {lbl("agency", t("form.fields.agency"))}
            <Select
              value={form.agency_id || ""}
              onValueChange={(v) => setForm((f) => ({ ...f, agency_id: v }))}
            >
              <SelectTrigger id={fid("agency")}>
                <SelectValue placeholder={t("form.fields.select_agency")} />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                {agencies.map((a) => (
                  <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        <div>
          {lbl("name", t("form.fields.name"))}
          <Input id={fid("name")} value={form.name} onChange={set("name")} autoComplete="organization" />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            {lbl("type", t("form.fields.business_type"))}
            <Select
              value={form.business_type || ""}
              onValueChange={(v) => setForm((f) => ({ ...f, business_type: v }))}
            >
              <SelectTrigger id={fid("type")}><SelectValue placeholder={t("form.fields.select_business_type")} /></SelectTrigger>
              <SelectContent className="max-h-72">
                {BUSINESS_TYPES.map((bt, i) => <SelectItem key={bt} value={bt}>{BUSINESS_TYPE_KEYS[i] ? t(`form.business_types.${BUSINESS_TYPE_KEYS[i]}`) : bt}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            {lbl("website", t("form.fields.website"))}
            <Input id={fid("website")} value={form.website || ""} onChange={set("website")} placeholder="https://" />
          </div>
          <div>
            {lbl("status", t("form.fields.status"))}
            <Select value={form.status} onValueChange={v => setForm(f => ({ ...f, status: v }))}>
              <SelectTrigger id={fid("status")}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="active">{t("form.statuses.active")}</SelectItem>
                <SelectItem value="trial">{t("form.statuses.trial")}</SelectItem>
                <SelectItem value="suspended">{t("form.statuses.suspended")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            {lbl("plan", t("form.fields.plan"))}
            <Select value={form.plan} onValueChange={v => setForm(f => ({ ...f, plan: v }))}>
              <SelectTrigger id={fid("plan")}><SelectValue /></SelectTrigger>
              <SelectContent>
                {/* Plan names are product names: shown as they are. */}
                <SelectItem value="starter">Starter</SelectItem>{/* i18n-ignore */}
                <SelectItem value="pro">Pro</SelectItem>{/* i18n-ignore */}
                <SelectItem value="enterprise">Enterprise</SelectItem>{/* i18n-ignore */}
              </SelectContent>
            </Select>
          </div>
        </div>
      </section>

      <section className="space-y-3 border-t border-line pt-5">
        <p className="eyebrow">{t("form.sections.owner")}</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            {lbl("first", t("form.fields.first_name"))}
            <Input id={fid("first")} value={form.first_name || ""} onChange={set("first_name")} autoComplete="off" />
          </div>
          <div>
            {lbl("last", t("form.fields.last_name"))}
            <Input id={fid("last")} value={form.last_name || ""} onChange={set("last_name")} autoComplete="off" />
          </div>
          <div className="sm:col-span-2">
            {lbl("email", t("form.fields.owner_email"))}
            <div className="flex gap-2">
              <Input
                id={fid("email")}
                spellCheck={false}
                type="email"
                value={form.email || ""}
                onChange={set("email")}
                readOnly={Boolean(editingId)}
                placeholder="client.owner@example.com" // i18n-ignore
                autoComplete="off"
                aria-describedby={fid("email-hint")}
                required
              />
              {editingId ? <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" onClick={() => setContactField("email")}>{t("form.change")}</Button> : null}
            </div>
            <p id={fid("email-hint")} className="mt-1 text-[12px] text-ink-3">
              {editingId ? t("form.email_hint_edit") : t("form.email_hint_new")}
            </p>
          </div>
          <div className="sm:col-span-2">
            {lbl("phone", t("form.fields.owner_phone"))}
            <div className="flex gap-2">
              <div className="min-w-0 flex-1">
                <PhoneInput
                  id={fid("phone")}
                  value={form.phone || ""}
                  disabled={Boolean(editingId)}
                  onChange={(e) => {
                    const val = e?.target ? e.target.value : e;
                    setForm(f => ({ ...f, phone: val }));
                  }}
                />
              </div>
              {editingId ? <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" onClick={() => setContactField("phone")}>{t("form.change")}</Button> : null}
            </div>
          </div>
          {editingId ? (
            <ChangeMainContactDialog
              accountId={editingId}
              field={contactField || "email"}
              open={Boolean(contactField)}
              onOpenChange={(o) => { if (!o) setContactField(null); }}
              onChanged={(v) => setForm((f) => (contactField === "email" ? { ...f, email: v || "", owner_email: v || "" } : { ...f, phone: v || "" }))}
            />
          ) : null}
        </div>
      </section>

      <section className="space-y-3 border-t border-line pt-5">
        <p className="eyebrow">{t("form.sections.address")}</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            {lbl("address", t("form.fields.street"))}
            <Input id={fid("address")} value={form.address || ""} onChange={set("address")} autoComplete="off" />
          </div>
          <div>
            {lbl("city", t("form.fields.city"))}
            <Input id={fid("city")} value={form.city || ""} onChange={set("city")} autoComplete="off" />
          </div>
          <div>
            {lbl("state", t("form.fields.state"))}
            <Input id={fid("state")} value={form.state || ""} onChange={set("state")} autoComplete="off" />
          </div>
          <div>
            {lbl("country", t("form.fields.country"))}
            <Select value={form.country || ""} onValueChange={handleCountryChange}>
              <SelectTrigger id={fid("country")}><SelectValue placeholder={t("form.fields.select_country")} /></SelectTrigger>
              <SelectContent className="max-h-72">
                {COUNTRIES.map(c => <SelectItem key={c.code} value={c.name}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            {lbl("zip", t("form.fields.postal_code"))}
            <Input id={fid("zip")} value={form.postal_code || ""} onChange={set("postal_code")} autoComplete="off" />
          </div>
          <div className="sm:col-span-2">
            {lbl("tz", t("form.fields.timezone"))}
            <Select value={form.timezone ? normalizeTimezone(form.timezone) : ""} onValueChange={v => setForm(f => ({ ...f, timezone: v }))}>
              <SelectTrigger id={fid("tz")}><SelectValue placeholder={t("form.fields.select_timezone")} /></SelectTrigger>
              <SelectContent className="max-h-72">
                {timezoneOptionsWith(form.timezone).map(z => <SelectItem key={z.value} value={z.value}>{z.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
      </section>

      <section className="space-y-3 border-t border-line pt-5">
        <p className="eyebrow">{t("form.sections.social")}</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {SOCIALS.map(s => (
            <div key={s.key}>
              {lbl(`social-${s.key}`, s.label)}
              <Input id={fid(`social-${s.key}`)} value={form.social_links?.[s.key] || ""} onChange={setSocial(s.key)} placeholder="https://" />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
