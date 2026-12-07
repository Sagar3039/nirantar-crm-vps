import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { bill, catalog as loadCatalog } from "@/lib/billingApi";
import { TRIAL_LIMITS, trialErrors } from "@/lib/platformSettingsModel";
import { LoadError, LoadingRows, SaveBar, SwitchRow, useReportDirty } from "./parts";
import { Trans, useTranslation } from "@/i18n/react";

const formOf = (p) => ({
  trial_days: String(p?.trial?.trial_days ?? TRIAL_LIMITS.default_days),
  founding_enabled: p?.founding?.enabled !== false,
  founding_seats: String(p?.founding?.seats ?? 0),
});
const limitText = (t, n) => (Number(n) < 0 ? t("settings.defaults.unlimited") : Number(n).toLocaleString("en-IN"));

/**
 * New Agency Defaults: what every new agency starts with. Stored server-side by the billing callable (platform admins):
 *   BillingConfig/trial_policy { trial_days }   the free trial a new agency gets after adding a card (startTrial)
 *   BillingConfig/founding { enabled, seats }   the founding-member offer (a free year, no card), places never below
 *                                               those already claimed
 * Plan limits come from the plans themselves (billing core.js) and are shown read-only.
 */
export default function AgencyDefaultsSection({ onOpen }) {
  const { t } = useTranslation("platform");
  const { t: tm } = useTranslation("settings"); // model texts: settings:platformModel.*
  const [policy, setPolicy] = useState(null);
  const [plans, setPlans] = useState([]);
  const [form, setForm] = useState(formOf(null));
  const [errors, setErrors] = useState({});
  const [state, setState] = useState({ loading: true, error: "" });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setState({ loading: true, error: "" });
    try {
      const [p, c] = await Promise.all([bill({}, "trial_policy"), loadCatalog().catch(() => null)]);
      setPolicy(p);
      setForm(formOf(p));
      setPlans(Array.isArray(c?.plans) ? c.plans : []);
      setState({ loading: false, error: "" });
    } catch (err) {
      setState({ loading: false, error: err?.message || t("settings.defaults.load_failed") });
    }
  }, [t]);
  useEffect(() => { load(); }, [load]);

  const stored = formOf(policy);
  const dirty = Boolean(policy) && JSON.stringify(form) !== JSON.stringify(stored);
  useReportDirty("defaults", dirty);
  const limits = policy?.limits || TRIAL_LIMITS;
  const claimed = Number(policy?.founding?.claimed || 0);

  const submit = async (e) => {
    e.preventDefault();
    const found = trialErrors(form, { claimed, limits, t: tm });
    setErrors(found);
    if (found.trial_days) { document.getElementById("ps-trial-days")?.focus(); return; }
    if (found.founding_seats) { document.getElementById("ps-founding-seats")?.focus(); return; }
    setSaving(true);
    try {
      const out = await bill({}, "trial_policy_save", { trial_days: Number(form.trial_days), founding_enabled: form.founding_enabled, founding_seats: Number(form.founding_seats) });
      const next = { ...policy, ...out };
      setPolicy(next);
      setForm(formOf(next));
      toast.success(t("settings.defaults.saved"));
    } catch (err) {
      toast.error(err?.message || t("settings.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setErrors((x) => ({ ...x, [k]: undefined })); };
  const left = Math.max(0, Number(form.founding_seats || 0) - claimed);

  return (
    <Section
      title={t("settings.defaults.title")}
      description={t("settings.defaults.description")}
      actions={policy ? <StatusPill tone="neutral">{t("settings.defaults.trial_pill", { days: stored.trial_days })}</StatusPill> : null}
      flush
    >
      {state.error ? <LoadError message={state.error} onRetry={load} /> : state.loading ? <LoadingRows rows={2} /> : (
        <form onSubmit={submit} noValidate aria-label={t("settings.defaults.form_label")}>
          <div className="divide-y divide-line border-t border-line">
            <Field
              id="ps-trial-days"
              layout="row"
              className="px-5"
              label={t("settings.defaults.trial_label")}
              hint={t("settings.defaults.trial_hint", { min: limits.min_days, max: limits.max_days, def: limits.default_days })}
              error={errors.trial_days}
            >
              <Input name="trial_days" type="number" inputMode="numeric" min={limits.min_days} max={limits.max_days} step={1} autoComplete="off" className="w-28 tabular-nums" value={form.trial_days} onChange={(e) => set("trial_days", e.target.value)} disabled={saving} />
            </Field>
            <SwitchRow
              id="ps-founding"
              label={t("settings.defaults.founding_label")}
              description={limits.founding_days === 365 ? t("settings.defaults.founding_year", { claimed }) : t("settings.defaults.founding_days", { days: limits.founding_days, claimed })}
              checked={form.founding_enabled}
              onChange={(v) => set("founding_enabled", v)}
              disabled={saving}
            />
            <Field
              id="ps-founding-seats"
              layout="row"
              className="px-5"
              label={t("settings.defaults.seats_label")}
              hint={form.founding_enabled ? t("settings.defaults.seats_hint_left", { claimed, left }) : t("settings.defaults.seats_hint_off", { claimed })}
              error={errors.founding_seats}
            >
              <Input name="founding_seats" type="number" inputMode="numeric" min={claimed} max={limits.max_seats} step={1} autoComplete="off" className="w-28 tabular-nums" value={form.founding_seats} onChange={(e) => set("founding_seats", e.target.value)} disabled={saving || !form.founding_enabled} />
            </Field>
          </div>

          <div className="border-t border-line px-5 py-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-ink">{t("settings.defaults.plan_limits")}</h3>
              <p className="text-[12px] text-ink-3">{t("settings.defaults.plan_limits_note")}</p>
            </div>
            {plans.length ? (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[460px] text-left text-[12.5px]">
                  <caption className="sr-only">{t("settings.defaults.table.caption")}</caption>
                  <thead className="text-ink-3">
                    <tr className="border-b border-line">
                      <th scope="col" className="py-2 pr-4 font-medium">{t("settings.defaults.table.plan")}</th>
                      <th scope="col" className="py-2 pr-4 text-right font-medium">{t("settings.defaults.table.subaccounts")}</th>
                      <th scope="col" className="py-2 pr-4 text-right font-medium">{t("settings.defaults.table.users")}</th>
                      <th scope="col" className="py-2 pr-4 text-right font-medium">{t("settings.defaults.table.contacts")}</th>
                      <th scope="col" className="py-2 text-right font-medium">{t("settings.defaults.table.storage")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-ink-2">
                    {plans.map((p) => (
                      <tr key={p.id}>
                        <th scope="row" className="py-2 pr-4 font-medium text-ink">{p.name || p.id}</th>
                        <td className="py-2 pr-4 text-right tabular-nums">{limitText(t, p.limits?.sub_accounts)}</td>
                        <td className="py-2 pr-4 text-right tabular-nums">{limitText(t, p.limits?.users)}</td>
                        <td className="py-2 pr-4 text-right tabular-nums">{limitText(t, p.limits?.contacts)}</td>
                        <td className="py-2 text-right tabular-nums">{Number(p.limits?.media_storage_gb) < 0 ? t("settings.defaults.unlimited") : t("settings.defaults.storage_gb", { gb: p.limits?.media_storage_gb })}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="mt-2 text-[12.5px] text-ink-3">{t("settings.defaults.plans_failed")}</p>}
            <p className="mt-3 text-[12px] text-ink-3"><Trans t={t} i18nKey="settings.defaults.signups_link" components={{ link: <button type="button" onClick={() => onOpen?.("access")} className="text-blue-300 underline-offset-2 hover:underline" /> }} /></p>
          </div>
          <SaveBar dirty={dirty} saving={saving} onDiscard={() => { setForm(stored); setErrors({}); }} />
        </form>
      )}
    </Section>
  );
}
