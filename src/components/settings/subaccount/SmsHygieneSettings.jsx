/**
 * Settings → Compliance → US (A2P 10DLC): "SMS list hygiene" (server/src/conversations/smsHygiene.js,
 * GET / PUT /v1/accounts/:a/sms-hygiene). Two protections for bulk SMS:
 *   - Carrier lookup (paid Twilio Lookup, off by default, capped per month): bulk SMS skips landlines and numbers
 *     that are not real mobiles. Landlines Twilio reports on our own sends (21614 / 21635) are skipped for free.
 *   - Auto Do Not Disturb (on by default, 3 in a row): a number whose texts fail as unreachable / unknown
 *     (30003 / 30005 / 30006) that many times in a row gets SMS DND, a note on the contact and "Turn SMS back on".
 * Also the sub-account's 30-day STOP rate (warning above 1.5 %). Admins edit; everyone else sees it read-only.
 */
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SkeletonForm } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Section, Field } from "@/components/app/kit";
import { pgRequest } from "@/lib/contactsApi";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const pct = (v) => `${(Math.round((Number(v) || 0) * 1000) / 10).toLocaleString()}%`;
const path = (accountId) => `/v1/accounts/${encodeURIComponent(accountId)}/sms-hygiene`;

export default function SmsHygieneSettings({ accountId, canEdit }) {
  const { t } = useTranslation("conversations");
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!accountId) return undefined;
    let live = true;
    pgRequest("GET", path(accountId))
      .then((r) => { if (live) { setData(r); setForm(r); setError(""); } })
      .catch((err) => { if (live) setError(err?.message || t("hygiene.load_failed")); });
    return () => { live = false; };
  }, [accountId, t]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await pgRequest("PUT", path(accountId), { body: {
        lookup_enabled: form.lookup_enabled === true, lookup_monthly_cap: Number(form.lookup_monthly_cap),
        auto_dnd_enabled: form.auto_dnd_enabled === true, auto_dnd_threshold: Number(form.auto_dnd_threshold),
      } });
      setData(r);
      setForm(r);
      toast.success(t("hygiene.saved"));
    } catch (err) {
      toast.error(err?.message || t("hygiene.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  if (error) return <Section title={t("hygiene.title")}><p className="text-[12.5px] text-ink-3">{error}</p></Section>;
  if (!form) return <Section title={t("hygiene.title")} description={t("hygiene.description")}><SkeletonForm fields={3} label={t("hygiene.loading")} /></Section>;
  const rate = data?.stop_rate || {};
  const off = !canEdit || saving;

  return (
    <Section title={t("hygiene.title")} description={t("hygiene.description")}>
      <form onSubmit={save} className="space-y-5" data-testid="sms-hygiene-settings">
        <p className={rate.high ? "text-[12.5px] font-medium text-amber-500" : "text-[12.5px] text-ink-2"} data-testid="sms-hygiene-stop-rate">
          {rate.rate === null || rate.rate === undefined
            ? t("hygiene.stop_rate_not_enough", { stops: formatNumber(rate.stops || 0), delivered: formatNumber(rate.delivered || 0) })
            : t(rate.high ? "hygiene.stop_rate_high" : "hygiene.stop_rate", { rate: pct(rate.rate), limit: pct(rate.warn_at), stops: formatNumber(rate.stops), delivered: formatNumber(rate.delivered) })}
        </p>

        <div className="space-y-2">
          <label className="flex items-center gap-2.5 text-[13px] text-ink">
            <input type="checkbox" checked={form.lookup_enabled === true} onChange={(e) => set("lookup_enabled", e.target.checked)} disabled={off} className="h-3.5 w-3.5 accent-[#2563eb]" />
            {t("hygiene.lookup_label")}
          </label>
          <p className="text-[12px] text-ink-3">{t("hygiene.lookup_hint", { used: formatNumber(data?.lookups_this_month || 0) })}</p>
          <Field label={t("hygiene.lookup_cap")} id="sms-hygiene-cap">
            <Input id="sms-hygiene-cap" type="number" min={0} max={100000} value={form.lookup_monthly_cap} onChange={(e) => set("lookup_monthly_cap", e.target.value)} disabled={off || form.lookup_enabled !== true} className="w-40" />
          </Field>
        </div>

        <div className="space-y-2">
          <label className="flex items-center gap-2.5 text-[13px] text-ink">
            <input type="checkbox" checked={form.auto_dnd_enabled === true} onChange={(e) => set("auto_dnd_enabled", e.target.checked)} disabled={off} className="h-3.5 w-3.5 accent-[#2563eb]" />
            {t("hygiene.auto_dnd_label")}
          </label>
          <p className="text-[12px] text-ink-3">{t("hygiene.auto_dnd_hint")}</p>
          <Field label={t("hygiene.auto_dnd_threshold")} id="sms-hygiene-threshold">
            <Input id="sms-hygiene-threshold" type="number" min={2} max={10} value={form.auto_dnd_threshold} onChange={(e) => set("auto_dnd_threshold", e.target.value)} disabled={off || form.auto_dnd_enabled !== true} className="w-40" />
          </Field>
        </div>

        {canEdit ? (
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={saving}>
              {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
              {t("hygiene.save")}
            </Button>
          </div>
        ) : (
          <p className="text-[12px] text-ink-3">{t("hygiene.admins_only")}</p>
        )}
      </form>
    </Section>
  );
}
