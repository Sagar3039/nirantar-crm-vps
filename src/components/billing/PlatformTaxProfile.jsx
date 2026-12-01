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
      .catch((e) => toast.error(e.message || "Could not load the GST settings."))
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
      toast.success(f.enabled ? "GST details saved. New platform invoices carry GST." : "GST invoicing turned off for new platform invoices.");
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
      toast.success(`GSTR-1 files downloaded: ${out.summary.invoices} invoices, ${out.summary.credit_notes} credit notes.`);
    } catch (e) {
      toast.error(e.message);
      setR((x) => ({ ...x, busy: false }));
    }
  };

  const dirty = !loading && JSON.stringify(f) !== JSON.stringify(saved || BLANK);
  useReportDirty("gst", dirty);

  return (
    <Section
      title="GST Invoices"
      description="The platform's GST registration. When it is on, GST is added to what agencies pay (plans, add-ons, wallet top-ups) and every paid invoice becomes a tax invoice with its own number series."
      actions={loading ? null : saved?.enabled ? <StatusPill tone="green">On</StatusPill> : <StatusPill tone="neutral">Off</StatusPill>}
      flush
    >
      {loading ? <LoadingRows rows={2} /> : (
      <form onSubmit={save} noValidate aria-label="GST settings">
        <div className="border-t border-line">
          <SwitchRow
            id="gst-enabled"
            label="Issue GST tax invoices"
            description="Agencies in your state pay CGST + SGST, other states IGST; agencies outside India are billed as zero-rated exports."
            checked={f.enabled}
            disabled={busy}
            onChange={(v) => set({ enabled: v })}
          />
        </div>
        {f.enabled && (
          <div className="grid gap-4 border-t border-line p-5 sm:grid-cols-2">
            <Field label="Registration">
              <NativeSelect value={f.registration} onChange={(e) => set({ registration: e.target.value })}>
                <option value="regular">Registered (regular): tax invoices with GST</option>
                <option value="composition">Composition scheme: bills of supply, no GST</option>
                <option value="unregistered">Not registered: bills of supply, no GST</option>
              </NativeSelect>
            </Field>
            <Field id="gst-gstin" label="GSTIN" error={gstinErr || null}>
              <Input className="font-mono uppercase" maxLength={15} autoComplete="off" spellCheck={false} value={f.gstin} onChange={(e) => set({ gstin: e.target.value.toUpperCase().replace(/\s/g, "") })} />
            </Field>
            <Field label="Legal name" hint="Exactly as on the GST registration."><Input autoComplete="organization" value={f.legal_name} onChange={(e) => set({ legal_name: e.target.value })} /></Field>
            <Field label="Brand name on invoices"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder={BRAND.name} /></Field>
            <Field label="Registered address"><Input autoComplete="address-line1" value={f.address.line1} onChange={(e) => setA({ line1: e.target.value })} /></Field>
            <Field label="Address line 2"><Input autoComplete="address-line2" value={f.address.line2} onChange={(e) => setA({ line2: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="City"><Input autoComplete="address-level2" value={f.address.city} onChange={(e) => setA({ city: e.target.value })} /></Field>
              <Field label="PIN code"><Input autoComplete="postal-code" inputMode="numeric" maxLength={6} value={f.address.postal_code} onChange={(e) => setA({ postal_code: e.target.value.replace(/\D/g, "") })} /></Field>
            </div>
            <Field label="State" hint={fromGstin ? "From the GSTIN." : null}>
              <NativeSelect value={fromGstin || f.state_code} disabled={Boolean(fromGstin)} onChange={(e) => set({ state_code: e.target.value })}>
                <option value="">Pick the state</option>
                {STATE_OPTIONS.map(([c, n]) => <option key={c} value={c}>{c} - {n}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Billing email"><Input type="email" autoComplete="email" value={f.email} onChange={(e) => set({ email: e.target.value })} /></Field>
            <Field label="Phone"><Input type="tel" autoComplete="tel" value={f.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
            <Field label="SAC code" hint="998315: hosting and IT infrastructure provisioning (covers SaaS). Confirm with your CA.">
              <Input className="font-mono" inputMode="numeric" maxLength={8} value={f.default_sac} onChange={(e) => set({ default_sac: e.target.value.replace(/\D/g, "") })} />
            </Field>
            <Field label="GST rate">
              <NativeSelect value={String(f.default_gst_rate)} onChange={(e) => set({ default_gst_rate: Number(e.target.value) })}>
                {GST_RATES.map((x) => <option key={x} value={x}>{x}%</option>)}
              </NativeSelect>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Invoice prefix" hint="Up to 5 characters."><Input className="font-mono uppercase" maxLength={5} value={f.invoice_prefix} onChange={(e) => set({ invoice_prefix: e.target.value.toUpperCase() })} /></Field>
              <Field label="Credit note prefix"><Input className="font-mono uppercase" maxLength={5} value={f.credit_note_prefix} onChange={(e) => set({ credit_note_prefix: e.target.value.toUpperCase() })} /></Field>
            </div>
            <Field label="LUT reference (exports)" hint="Letter of Undertaking ARN for this financial year, printed on zero-rated export invoices.">
              <Input className="font-mono uppercase" maxLength={40} value={f.lut_arn} onChange={(e) => set({ lut_arn: e.target.value.toUpperCase() })} />
            </Field>
            <label className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5 text-[12.5px] text-ink-2 sm:col-span-2">
              Charge IGST on exports instead of using an LUT
              <Switch checked={f.export_with_igst} onCheckedChange={(v) => set({ export_with_igst: v })} />
            </label>
            <p className="text-[12px] text-ink-3 sm:col-span-2">
              Numbers look like {(f.invoice_prefix || "INV").toUpperCase()}/26-27/0001 and restart every April. An invoice takes its number when it is paid, so failed or cancelled charges never leave gaps.
            </p>
          </div>
        )}
        <SaveBar dirty={dirty} saving={busy} saveText="Save GST Settings" onDiscard={() => setF(saved || BLANK)} />
      </form>
      )}
        {saved?.enabled && !loading && (
          <div className="border-t border-line px-5 py-4">
            <p className="text-[13px] font-medium text-ink">GST returns</p>
            <p className="mt-0.5 text-[12.5px] text-ink-3">The platform&apos;s invoices and credit notes to agencies as GSTR-1 CSV files (B2B, B2CL, B2CS, credit notes, exports, HSN, documents issued).</p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <Field label="From"><Input type="date" value={r.from} onChange={(e) => setR({ ...r, from: e.target.value })} /></Field>
              <Field label="To"><Input type="date" value={r.to} onChange={(e) => setR({ ...r, to: e.target.value })} /></Field>
              <Button type="button" variant="outline" onClick={download} disabled={r.busy || !r.from || !r.to}>
                {r.busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />} Download GSTR-1
              </Button>
            </div>
            {r.result && (
              <div className="mt-2 space-y-0.5 text-[12.5px] text-ink-2">
                <p>Taxable value {fmtMoney(r.result.summary.taxable_minor, "INR")} · CGST {fmtMoney(r.result.summary.cgst_minor, "INR")} · SGST {fmtMoney(r.result.summary.sgst_minor, "INR")} · IGST {fmtMoney(r.result.summary.igst_minor, "INR")} (after credit notes).</p>
                {r.result.warnings.slice(0, 6).map((w) => <p key={w} className="text-amber-300">{w}</p>)}
              </div>
            )}
          </div>
        )}
    </Section>
  );
}
