import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { SaveBar, useReportDirty } from "./parts";
import { LIMITS, contactErrors, contactForm, contactGroups, contactToSave } from "@/lib/supportModel";

const FIELDS = ["email", "phone", "whatsapp", "help_url", "hours"];

/**
 * Customer support contact (SystemSettings/platform_config.support_contact): shown on the Customer Support page of
 * every workspace. The `support` callable checks every value again before handing it out (functions/src/support/model.js
 * cleanContact); a field left empty is not shown.
 */
export default function SupportSection({ config }) {
  const stored = contactForm(config.data?.support_contact);
  const storedKey = JSON.stringify(stored);
  const [form, setForm] = useState(stored);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => { setForm(JSON.parse(storedKey)); }, [storedKey]);
  const dirty = JSON.stringify(form) !== storedKey;
  useReportDirty("support", dirty);

  const submit = async (e) => {
    e.preventDefault();
    const found = contactErrors(form);
    setErrors(found);
    const first = FIELDS.find((k) => found[k]);
    if (first) {
      toast.error("Check the customer support details.");
      document.getElementById(`ps-support-${first}`)?.focus();
      return;
    }
    const support = contactToSave(form);
    setSaving(true);
    try {
      await config.save({ support_contact: support });
      setForm(contactForm(support));
      toast.success("Support details saved. They show on every Customer Support page within about 30 seconds.");
    } catch (err) {
      toast.error(err?.message || "Could not save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const field = (key, label, hint, props = {}) => (
    <Field id={`ps-support-${key}`} label={label} hint={hint} error={errors[key]}>
      <Input
        name={key}
        disabled={saving}
        autoComplete="off"
        value={form[key]}
        onChange={(e) => { setForm((f) => ({ ...f, [key]: e.target.value })); setErrors((x) => ({ ...x, [key]: undefined })); }}
        {...props}
      />
    </Field>
  );

  // What agencies see, from what is typed (only values that would be kept).
  const preview = contactGroups({ nirantar: contactToSave(form) });
  return (
    <Section
      title="Customer Support"
      description="How agencies and their teams reach you. Shown on the Customer Support page of every workspace; leave a field empty to hide it."
      actions={(
        <>
          <Link to="/platform/support" className="hidden items-center gap-1 text-[12.5px] font-medium text-ink-3 hover:text-ink sm:inline-flex">Support Inbox <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" /></Link>
          {preview.length ? <StatusPill tone="green">Shown</StatusPill> : <StatusPill tone="neutral">No contact card</StatusPill>}
        </>
      )}
      flush
    >
      <form onSubmit={submit} noValidate aria-label="Customer support details">
        <div className="grid gap-4 border-t border-line p-5 sm:grid-cols-2">
          {field("email", "Support email", "New requests are emailed here too, and replies to the confirmation email arrive here.", { type: "email", spellCheck: false, placeholder: "care@example.com…" })}
          {field("phone", "Phone", "With the country code.", { type: "tel", inputMode: "tel", placeholder: "+91 98765 43210…" })}
          {field("whatsapp", "WhatsApp number", "With the country code. Opens a chat on wa.me.", { type: "tel", inputMode: "tel", placeholder: "+91 98765 43210…" })}
          {field("help_url", "Help centre link", "Starts with https://", { type: "url", inputMode: "url", spellCheck: false, placeholder: "https://help.example.com…", maxLength: LIMITS.urlMax })}
          <div className="sm:col-span-2">{field("hours", "Support hours", "", { placeholder: "Mon to Sat, 10:00 to 18:00 IST…", maxLength: LIMITS.hoursMax })}</div>
        </div>
        <div className="border-t border-line px-5 py-4">
          <p className="text-[12px] font-medium text-ink-3">What agencies see</p>
          {preview.length ? (
            <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px] text-ink-2">
              {preview[0].items.map((i) => <li key={i.key}><span className="text-ink-3">{i.label}:</span> <span translate="no" className="break-all">{i.value}</span></li>)}
              {preview[0].hours && <li><span className="text-ink-3">Hours:</span> {preview[0].hours}</li>}
            </ul>
          ) : (
            <p className="mt-1 text-[12.5px] text-ink-3">Nothing yet. With no email, phone, WhatsApp or help link there is no contact card, only the request form.</p>
          )}
        </div>
        <SaveBar dirty={dirty} saving={saving} onDiscard={() => { setForm(stored); setErrors({}); }} />
      </form>
    </Section>
  );
}
