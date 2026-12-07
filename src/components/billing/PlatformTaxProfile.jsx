import { BRAND } from "@/lib/brand";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Section, Field, NativeSelect, StatusPill } from "@/components/app/kit";
import { LoadingRows, SaveBar, SwitchRow, useReportDirty } from "@/components/platform/settings/parts";
import { bill, saveBase64File } from "@/lib/billingApi";
import { STATE_OPTIONS, GST_RATES, gstinProblem, gstinState, previousMonth } from "@/lib/gstModel";
import { fmtMoney } from "./shared";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const BLANK = {
  enabled: false, registration: "regular", gstin: "", legal_name: "", name: "", email: "", phone: "", state_code: "",
  address: { line1: "", line2: "", city: "", postal_code: "" }, default_sac: "998315", default_gst_rate: 18,
  invoice_prefix: "INV", credit_note_prefix: "CN", lut_arn: "", export_with_igst: false,
};

/**
 * Platform Settings -> GST: the platform's own registration (BillingConfig/tax_profile, billing callable
 * tax_profile / tax_profile_save; platform admins only) and the GSTR-1 export of the platform's invoices to agencies.
 * When it is on, GST is added to agency subscription, add-on and wallet charges and paid invoices become tax invoices.
 */
export default function PlatformTaxProfile() {
  const { t } = useTranslation("billing");
  const [f, setF] = useState(BLANK);
  const [saved, setSaved] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState(() => ({ ...previousMonth(new Date().toISOString().slice(0, 10)), busy: false, result: null }));

  useEffect(() => {
    let alive = true;
    bill({}, "tax_profile")
      .then((out) => {
        if (!alive) return;
        const p = out.profile || {};
        const next = { ...BLANK, ...p, address: { ...BLANK.address, ...(p.address || {}) } };
        setF(next);
        setSaved(out.profile ? next : null);
      })
      .catch((e) => toast.error(e.message || t("tax.load_failed")))
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const setA = (patch) => setF((x) => ({ ...x, address: { ...x.address, ...patch } }));
  const gstinErr = gstinProblem(f.gstin);
  const fromGstin = gstinState(f.gstin);

  const save = async (e) => {
    e?.preventDefault?.();
    if (f.enabled && gstinErr) { document.getElementById("gst-gstin")?.focus(); return; }
    setBusy(true);
    try {
      const out = await bill({}, "tax_profile_save", { profile: f.enabled ? { ...f, state_code: fromGstin || f.state_code } : { enabled: false } });
      const next = { ...BLANK, ...out.profile, address: { ...BLANK.address, ...(out.profile.address || {}) } };
      setF(next);
      setSaved(next);
      toast.success(f.enabled ? t("tax.saved_on") : t("tax.saved_off"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    setR((x) => ({ ...x, busy: true, result: null }));
    try {
      const out = await bill({}, "gstr1_export", { seller: "platform", from: r.from, to: r.to });
      saveBase64File(out, "application/zip");
      setR((x) => ({ ...x, busy: false, result: out }));
      toast.success(t("panels.gst_returns.downloaded", { invoices: formatNumber(out.summary.invoices), notes: formatNumber(out.summary.credit_notes) }));
    } catch (e) {
      toast.error(e.message);
      setR((x) => ({ ...x, busy: false }));
    }
  };

  const dirty = !loading && JSON.stringify(f) !== JSON.stringify(saved || BLANK);
  useReportDirty("gst", dirty);

  return (
    <Section
      title={t("tax.title")}
      description={t("tax.description")}
      actions={loading ? null : saved?.enabled ? <StatusPill tone="green">{t("tax.on")}</StatusPill> : <StatusPill tone="neutral">{t("tax.off")}</StatusPill>}
      flush
    >
      {loading ? <LoadingRows rows={2} /> : (
      <form onSubmit={save} noValidate aria-label={t("tax.form_label")}>
        <div className="border-t border-line">
          <SwitchRow
            id="gst-enabled"
            label={t("tax.enable")}
            description={t("tax.enable_hint")}
            checked={f.enabled}
            disabled={busy}
            onChange={(v) => set({ enabled: v })}
          />
        </div>
        {f.enabled && (
          <div className="grid gap-4 border-t border-line p-5 sm:grid-cols-2">
            <Field label={t("panels.details.registration")}>
              <NativeSelect value={f.registration} onChange={(e) => set({ registration: e.target.value })}>
                <option value="regular">{t("panels.details.reg_regular")}</option>
                <option value="composition">{t("panels.details.reg_composition")}</option>
                <option value="unregistered">{t("panels.details.reg_unregistered")}</option>
              </NativeSelect>
            </Field>
            <Field id="gst-gstin" label="GSTIN" error={gstinErr || null}>
              <Input className="font-mono uppercase" maxLength={15} autoComplete="off" spellCheck={false} value={f.gstin} onChange={(e) => set({ gstin: e.target.value.toUpperCase().replace(/\s/g, "") })} />
            </Field>
            <Field label={t("tax.legal_name")} hint={t("tax.legal_name_hint")}><Input autoComplete="organization" value={f.legal_name} onChange={(e) => set({ legal_name: e.target.value })} /></Field>
            <Field label={t("tax.brand_name")}><Input value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder={BRAND.name} /></Field>
            <Field label={t("tax.address")}><Input autoComplete="address-line1" value={f.address.line1} onChange={(e) => setA({ line1: e.target.value })} /></Field>
            <Field label={t("tax.address_line2")}><Input autoComplete="address-line2" value={f.address.line2} onChange={(e) => setA({ line2: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("panels.details.city")}><Input autoComplete="address-level2" value={f.address.city} onChange={(e) => setA({ city: e.target.value })} /></Field>
              <Field label={t("tax.pin_code")}><Input autoComplete="postal-code" inputMode="numeric" maxLength={6} value={f.address.postal_code} onChange={(e) => setA({ postal_code: e.target.value.replace(/\D/g, "") })} /></Field>
            </div>
            <Field label={t("panels.details.state")} hint={fromGstin ? t("tax.state_from_gstin") : null}>
              <NativeSelect value={fromGstin || f.state_code} disabled={Boolean(fromGstin)} onChange={(e) => set({ state_code: e.target.value })}>
                <option value="">{t("tax.pick_state")}</option>
                {STATE_OPTIONS.map(([c, n]) => <option key={c} value={c}>{c} - {n}</option>)}
              </NativeSelect>
            </Field>
            <Field label={t("panels.details.email")}><Input type="email" autoComplete="email" value={f.email} onChange={(e) => set({ email: e.target.value })} /></Field>
            <Field label={t("panels.details.phone")}><Input type="tel" autoComplete="tel" value={f.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
            <Field label={t("panels.details.sac")} hint={t("tax.sac_hint", { code: "998315" })}>
              <Input className="font-mono" inputMode="numeric" maxLength={8} value={f.default_sac} onChange={(e) => set({ default_sac: e.target.value.replace(/\D/g, "") })} />
            </Field>
            <Field label={t("panels.details.gst_rate")}>
              <NativeSelect value={String(f.default_gst_rate)} onChange={(e) => set({ default_gst_rate: Number(e.target.value) })}>
                {GST_RATES.map((x) => <option key={x} value={x}>{t("panels.details.rate_option", { rate: formatNumber(x) })}</option>)}
              </NativeSelect>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("tax.invoice_prefix")} hint={t("tax.prefix_hint")}><Input className="font-mono uppercase" maxLength={5} value={f.invoice_prefix} onChange={(e) => set({ invoice_prefix: e.target.value.toUpperCase() })} /></Field>
              <Field label={t("panels.details.credit_note_prefix")}><Input className="font-mono uppercase" maxLength={5} value={f.credit_note_prefix} onChange={(e) => set({ credit_note_prefix: e.target.value.toUpperCase() })} /></Field>
            </div>
            <Field label={t("panels.details.lut")} hint={t("tax.lut_hint")}>
              <Input className="font-mono uppercase" maxLength={40} value={f.lut_arn} onChange={(e) => set({ lut_arn: e.target.value.toUpperCase() })} />
            </Field>
            <label className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5 text-[12.5px] text-ink-2 sm:col-span-2">
              {t("tax.igst_on_exports")}
              <Switch checked={f.export_with_igst} onCheckedChange={(v) => set({ export_with_igst: v })} />
            </label>
            <p className="text-[12px] text-ink-3 sm:col-span-2">
              {t("tax.numbers_look_like", { example: `${(f.invoice_prefix || "INV").toUpperCase()}/26-27/0001` })}
            </p>
          </div>
        )}
        <SaveBar dirty={dirty} saving={busy} saveText={t("tax.save")} onDiscard={() => setF(saved || BLANK)} />
      </form>
      )}
        {saved?.enabled && !loading && (
          <div className="border-t border-line px-5 py-4">
            <p className="text-[13px] font-medium text-ink">{t("panels.gst_returns.title")}</p>
            <p className="mt-0.5 text-[12.5px] text-ink-3">{t("tax.returns_description")}</p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <Field label={t("panels.gst_returns.from")}><Input type="date" value={r.from} onChange={(e) => setR({ ...r, from: e.target.value })} /></Field>
              <Field label={t("panels.gst_returns.to")}><Input type="date" value={r.to} onChange={(e) => setR({ ...r, to: e.target.value })} /></Field>
              <Button type="button" variant="outline" onClick={download} disabled={r.busy || !r.from || !r.to}>
                {r.busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />} {t("panels.gst_returns.download")}
              </Button>
            </div>
            {r.result && (
              <div className="mt-2 space-y-0.5 text-[12.5px] text-ink-2">
                <p>{t("tax.returns_summary", { taxable: fmtMoney(r.result.summary.taxable_minor, "INR"), cgst: fmtMoney(r.result.summary.cgst_minor, "INR"), sgst: fmtMoney(r.result.summary.sgst_minor, "INR"), igst: fmtMoney(r.result.summary.igst_minor, "INR") })}</p>
                {r.result.warnings.slice(0, 6).map((w) => <p key={w} className="text-amber-300">{w}</p>)}
              </div>
            )}
          </div>
        )}
    </Section>
  );
}
