import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { SaveBar, useReportDirty } from "./parts";
import { LEGAL_FIELDS, LEGAL_URL_MAX, legalErrors, legalForm, legalLinks, legalToSave } from "@/lib/platformSettingsModel";

/**
 * Legal Links (SystemSettings/platform_config.legal): the terms, privacy and refund policy agencies see where they start
 * a trial, pay the platform and ask for support. Handed out by the public getPlatformStatus callable, which checks
 * every link again (functions/src/agency/platform.js normalizeLegal); an empty link falls back to this site's page.
 */
export default function LegalSection({ config }) {
  const stored = legalForm(config.data?.legal);
  const storedKey = JSON.stringify(stored);
  const [form, setForm] = useState(stored);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => { setForm(JSON.parse(storedKey)); }, [storedKey]);
  const dirty = JSON.stringify(form) !== storedKey;
  useReportDirty("legal", dirty);

  const submit = async (e) => {
    e.preventDefault();
    const found = legalErrors(form);
    setErrors(found);
    const first = LEGAL_FIELDS.find((f) => found[f.key]);
    if (first) { document.getElementById(`ps-legal-${first.key}`)?.focus(); return; }
    const legal = legalToSave(form);
    setSaving(true);
    try {
      await config.save({ legal });
      setForm(legalForm(legal));
      toast.success("Legal links saved. Agencies see them within about a minute.");
    } catch (err) {
      toast.error(err?.message || "Could not save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const shown = legalLinks(legalToSave(form));
  const refundSet = Boolean(legalToSave(stored).refund_url);
  return (
    <Section
      title="Legal Links"
      description="Your terms, privacy policy and refund policy. Agencies see them when they start a trial, on their billing page and on the Customer Support page."
      actions={refundSet ? <StatusPill tone="green">All set</StatusPill> : <StatusPill tone="amber">No refund policy</StatusPill>}
      flush
    >
      <form onSubmit={submit} noValidate aria-label="Legal links">
        <div className="divide-y divide-line border-t border-line">
          {LEGAL_FIELDS.map((f) => (
            <Field key={f.key} id={`ps-legal-${f.key}`} layout="row" className="px-5" label={f.label} hint={f.hint} error={errors[f.key]}>
              <Input
                name={f.key}
                type="text"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                maxLength={LEGAL_URL_MAX + 20}
                disabled={saving}
                value={form[f.key]}
                placeholder={f.key === "refund_url" ? "https://yourdomain.com/refund-policy…" : f.key === "terms_url" ? "/terms" : "/privacy"}
                onChange={(e) => { const v = e.target.value; setForm((x) => ({ ...x, [f.key]: v })); setErrors((x) => ({ ...x, [f.key]: undefined })); }}
              />
            </Field>
          ))}
        </div>
        <div className="border-t border-line px-5 py-4">
          <p className="text-[12px] font-medium text-ink-3">What agencies see</p>
          <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px]">
            {shown.map((l) => (
              <a key={l.key} href={l.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-300 underline-offset-2 hover:underline">
                {l.label}<ExternalLink aria-hidden="true" className="h-3 w-3" /><span className="sr-only">(opens in a new tab)</span>
              </a>
            ))}
          </p>
        </div>
        <SaveBar dirty={dirty} saving={saving} onDiscard={() => { setForm(stored); setErrors({}); }} />
      </form>
    </Section>
  );
}
