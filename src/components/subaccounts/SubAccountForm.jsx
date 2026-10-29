import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { COUNTRIES, TIMEZONES, getDialCodeForCountry } from "@/utils/countries";
import { BUSINESS_TYPES } from "@/utils/businessTypes";
import PhoneInput from "@/components/ui/phone-input";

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

export default function SubAccountForm({ form, setForm, agencies = [] }) {
  const set = (key) => (e) => setForm(f => ({ ...f, [key]: e.target.value }));
  const setSocial = (key) => (e) =>
    setForm(f => ({ ...f, social_links: { ...(f.social_links || {}), [key]: e.target.value } }));

  // Auto-populate the phone country code from the selected country.
  const handleCountryChange = (countryName) => {
    const dialCode = getDialCodeForCountry(countryName);
    setForm(f => ({ ...f, country: countryName, phone_country_code: dialCode }));
  };

  return (
    <div className="space-y-4">
      {agencies && agencies.length > 0 && (
        <div>
          <Label className="text-xs font-medium text-purple-700 dark:text-purple-300">Target Agency *</Label>
          <Select
            value={form.agency_id || ""}
            onValueChange={(v) => setForm((f) => ({ ...f, agency_id: v }))}
          >
            <SelectTrigger className="mt-1 rounded-xl border-purple-300 dark:border-purple-800">
              <SelectValue placeholder="Select target agency" />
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
        <Label className="text-xs font-medium">Account Name *</Label>
        <Input value={form.name} onChange={set("name")} className="mt-1 rounded-xl" />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label className="text-xs font-medium">Business Type</Label>
          <Select
            value={form.business_type || ""}
            onValueChange={(v) => setForm((f) => ({ ...f, business_type: v }))}
          >
            <SelectTrigger className="mt-1 rounded-xl"><SelectValue placeholder="Select business type" /></SelectTrigger>
            <SelectContent className="max-h-72">
              {BUSINESS_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div><Label className="text-xs font-medium">Website</Label><Input value={form.website || ""} onChange={set("website")} className="mt-1 rounded-xl" /></div>
        <div><Label className="text-xs font-medium">First Name</Label><Input value={form.first_name || ""} onChange={set("first_name")} className="mt-1 rounded-xl" /></div>
        <div><Label className="text-xs font-medium">Last Name</Label><Input value={form.last_name || ""} onChange={set("last_name")} className="mt-1 rounded-xl" /></div>
        <div className="col-span-2">
          <Label className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            Owner Email *
          </Label>
          <Input
            type="email"
            value={form.email || ""}
            onChange={set("email")}
            placeholder="client.owner@example.com"
            className="mt-1 rounded-xl"
            required
          />
          <p className="text-[11px] text-slate-500 mt-1">
            A sub-account owner login will be automatically created in the database for this email.
          </p>
        </div>
        <div className="col-span-2">
          <Label className="text-xs font-medium">Owner Phone</Label>
          <PhoneInput
            value={form.phone || ""}
            onChange={(e) => {
              const val = e?.target ? e.target.value : e;
              setForm(f => ({ ...f, phone: val }));
            }}
            className="mt-1"
          />
        </div>

        <div className="col-span-2"><Label className="text-xs font-medium">Street Address</Label><Input value={form.address || ""} onChange={set("address")} className="mt-1 rounded-xl" /></div>
        <div><Label className="text-xs font-medium">City</Label><Input value={form.city || ""} onChange={set("city")} className="mt-1 rounded-xl" /></div>
        <div><Label className="text-xs font-medium">State / Prov / Region</Label><Input value={form.state || ""} onChange={set("state")} className="mt-1 rounded-xl" /></div>
        <div>
          <Label className="text-xs font-medium">Country</Label>
          <Select value={form.country || ""} onValueChange={handleCountryChange}>
            <SelectTrigger className="mt-1 rounded-xl"><SelectValue placeholder="Select country" /></SelectTrigger>
            <SelectContent className="max-h-72">
              {COUNTRIES.map(c => <SelectItem key={c.code} value={c.name}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div><Label className="text-xs font-medium">Zip / Postal Code</Label><Input value={form.postal_code || ""} onChange={set("postal_code")} className="mt-1 rounded-xl" /></div>

        <div>
          <Label className="text-xs font-medium">Timezone</Label>
          <Select value={form.timezone || ""} onValueChange={v => setForm(f => ({ ...f, timezone: v }))}>
            <SelectTrigger className="mt-1 rounded-xl"><SelectValue placeholder="Select timezone" /></SelectTrigger>
            <SelectContent className="max-h-72">
              {TIMEZONES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        <div>
          <Label className="text-xs font-medium">Status</Label>
          <Select value={form.status} onValueChange={v => setForm(f => ({ ...f, status: v }))}>
            <SelectTrigger className="mt-1 rounded-xl"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="trial">Trial</SelectItem>
              <SelectItem value="suspended">Suspended</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs font-medium">Plan</Label>
          <Select value={form.plan} onValueChange={v => setForm(f => ({ ...f, plan: v }))}>
            <SelectTrigger className="mt-1 rounded-xl"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="starter">Starter</SelectItem>
              <SelectItem value="pro">Pro</SelectItem>
              <SelectItem value="enterprise">Enterprise</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div>
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Social Links</p>
        <div className="grid grid-cols-2 gap-3">
          {SOCIALS.map(s => (
            <div key={s.key}>
              <Label className="text-xs font-medium">{s.label}</Label>
              <Input value={form.social_links?.[s.key] || ""} onChange={setSocial(s.key)} className="mt-1 rounded-xl" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}