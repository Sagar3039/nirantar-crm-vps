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

const SOCIALS = [
  { key: "facebook", label: "Facebook" },
  { key: "linkedin", label: "LinkedIn" },
  { key: "twitter", label: "Twitter" },
  { key: "instagram", label: "Instagram" },
  { key: "pinterest", label: "Pinterest" },
  { key: "youtube", label: "YouTube" },
  { key: "google_maps", label: "Google Maps" },
  { key: "yelp", label: "Yelp" },
];

/** `editingId`: the sub-account being edited. Its main email / phone then change only through ChangeMainContactDialog. */
export default function SubAccountForm({ form, setForm, agencies = [], editingId = null }) {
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
        <p className="eyebrow">Account</p>
        {agencies && agencies.length > 0 && (
          <div>
            {lbl("agency", "Agency *")}
            <Select
              value={form.agency_id || ""}
              onValueChange={(v) => setForm((f) => ({ ...f, agency_id: v }))}
            >
              <SelectTrigger id={fid("agency")}>
                <SelectValue placeholder="Select an agency" />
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
          {lbl("name", "Account name *")}
          <Input id={fid("name")} value={form.name} onChange={set("name")} autoComplete="organization" />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            {lbl("type", "Business type")}
            <Select
              value={form.business_type || ""}
              onValueChange={(v) => setForm((f) => ({ ...f, business_type: v }))}
            >
              <SelectTrigger id={fid("type")}><SelectValue placeholder="Select business type" /></SelectTrigger>
              <SelectContent className="max-h-72">
                {BUSINESS_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            {lbl("website", "Website")}
            <Input id={fid("website")} value={form.website || ""} onChange={set("website")} placeholder="https://" />
          </div>
          <div>
            {lbl("status", "Status")}
            <Select value={form.status} onValueChange={v => setForm(f => ({ ...f, status: v }))}>
              <SelectTrigger id={fid("status")}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="trial">Trial</SelectItem>
                <SelectItem value="suspended">Suspended</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            {lbl("plan", "Plan")}
            <Select value={form.plan} onValueChange={v => setForm(f => ({ ...f, plan: v }))}>
              <SelectTrigger id={fid("plan")}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="starter">Starter</SelectItem>
                <SelectItem value="pro">Pro</SelectItem>
                <SelectItem value="enterprise">Enterprise</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </section>

      <section className="space-y-3 border-t border-line pt-5">
        <p className="eyebrow">Owner</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            {lbl("first", "First name")}
            <Input id={fid("first")} value={form.first_name || ""} onChange={set("first_name")} autoComplete="off" />
          </div>
          <div>
            {lbl("last", "Last name")}
            <Input id={fid("last")} value={form.last_name || ""} onChange={set("last_name")} autoComplete="off" />
          </div>
          <div className="sm:col-span-2">
            {lbl("email", "Owner email *")}
            <div className="flex gap-2">
              <Input
                id={fid("email")}
                spellCheck={false}
                type="email"
                value={form.email || ""}
                onChange={set("email")}
                readOnly={Boolean(editingId)}
                placeholder="client.owner@example.com"
                autoComplete="off"
                aria-describedby={fid("email-hint")}
                required
              />
              {editingId ? <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" onClick={() => setContactField("email")}>Change</Button> : null}
            </div>
            <p id={fid("email-hint")} className="mt-1 text-[12px] text-ink-3">
              {editingId
                ? "The owner email is the sub-account's admin. Changing it needs a code sent to the current email or phone (or an agency override)."
                : "We create a sign-in for this email and send the owner their login details."}
            </p>
          </div>
          <div className="sm:col-span-2">
            {lbl("phone", "Owner phone")}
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
              {editingId ? <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" onClick={() => setContactField("phone")}>Change</Button> : null}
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
        <p className="eyebrow">Address</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            {lbl("address", "Street address")}
            <Input id={fid("address")} value={form.address || ""} onChange={set("address")} autoComplete="off" />
          </div>
          <div>
            {lbl("city", "City")}
            <Input id={fid("city")} value={form.city || ""} onChange={set("city")} autoComplete="off" />
          </div>
          <div>
            {lbl("state", "State / region")}
            <Input id={fid("state")} value={form.state || ""} onChange={set("state")} autoComplete="off" />
          </div>
          <div>
            {lbl("country", "Country")}
            <Select value={form.country || ""} onValueChange={handleCountryChange}>
              <SelectTrigger id={fid("country")}><SelectValue placeholder="Select country" /></SelectTrigger>
              <SelectContent className="max-h-72">
                {COUNTRIES.map(c => <SelectItem key={c.code} value={c.name}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            {lbl("zip", "Postal code")}
            <Input id={fid("zip")} value={form.postal_code || ""} onChange={set("postal_code")} autoComplete="off" />
          </div>
          <div className="sm:col-span-2">
            {lbl("tz", "Timezone")}
            <Select value={form.timezone ? normalizeTimezone(form.timezone) : ""} onValueChange={v => setForm(f => ({ ...f, timezone: v }))}>
              <SelectTrigger id={fid("tz")}><SelectValue placeholder="Select timezone" /></SelectTrigger>
              <SelectContent className="max-h-72">
                {timezoneOptionsWith(form.timezone).map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
      </section>

      <section className="space-y-3 border-t border-line pt-5">
        <p className="eyebrow">Social Links</p>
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
