/**
 * The invoice and estimate editor (GoHighLevel style), a full page:
 *   /account/:accountId/payments/invoices/new[?contact=<id>]   /account/:accountId/payments/invoices/:docId
 *   /account/:accountId/payments/estimates/new                 /account/:accountId/payments/estimates/:docId
 * The document is edited in place; the preview beside it is the customer's own page (PublicDocument), drawn from the
 * server's `preview` of the form, which runs the same code as a save. Totals are shown at once from invoiceDoc.js
 * (the server's rule, kept equal by tests) and replaced by the server's own as soon as its preview answers.
 * Saving, numbering, GST, recurring schedules and sending are the Payments module's (payHub, the same Send window).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ArrowLeft, ChevronDown, Download, Eye, LayoutTemplate, Loader2, Lock, Save, Send } from "lucide-react";
import AiAssistMenu from "@/components/ai/AiAssistMenu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton, SkeletonGroup, SkeletonLines } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, NativeSelect, Page, PageHeader, Segmented, StatusPill } from "@/components/app/kit";
import { promptText } from "@/components/app/confirm";
import { ErrorBox, useAsync } from "@/components/billing/shared";
import useAbandonGuard from "@/components/import/useAbandonGuard";
import ContactSearch from "@/components/payments/ContactSearch";
import InvoiceItems from "@/components/payments/InvoiceItems";
import InvoiceTemplates, { TEMPLATES } from "@/components/payments/InvoiceTemplates";
import PublicDocument, { BusinessMark } from "@/components/payments/PublicDocument";
import { CustomerGstFields, SendDialog, TotalsBox, contactName, copy, kindLabel, reportDelivery, run, today } from "@/components/payments/shared";
import { payHub, saveBase64Pdf } from "@/lib/billingApi";
import { getContactsByIds } from "@/lib/contactsData";
import { blankDoc, canEditDoc, docForEdit, docProblems, documentTotals, gstOf, saveInput, templateOf, totalsFromView, withTemplate } from "@/lib/invoiceDoc";
import { vpsAdd } from "@/lib/vpsRecords";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { currentLanguage } from "@/i18n";

const PREVIEW_WAIT_MS = 500;
const NONE = [];

/** A contact as the customer of the form. */
const customerOf = (c, e) => ({
  contact_id: c.id, customer_name: contactName(c), customer_email: c.email || "", customer_phone: c.phone || "",
  customer_address: [c.address1 || c.address, c.city, c.state, c.postal_code || c.zip, c.country].filter((x) => x && typeof x === "string").join(", ") || e.customer_address || "",
});

export default function InvoiceEditorRoute() {
  const { accountId, kind } = useParams();
  if (kind !== "invoices" && kind !== "estimates") return <Navigate to={`/account/${accountId}/payments`} replace />;
  return <InvoiceEditorPage key={`${accountId}:${kind}`} kind={kind === "invoices" ? "invoice" : "estimate"} />;
}

function InvoiceEditorPage({ kind }) {
  const { t } = useTranslation("payments");
  const { accountId, docId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const listUrl = `/account/${accountId}/payments?tab=${kind}s`;
  const from = location.state?.from;
  const backUrl = typeof from === "string" && from.startsWith(`/account/${accountId}/`) ? from : listUrl;

  const base = useAsync(async () => {
    const [status, products] = await Promise.all([payHub(accountId, "status"), payHub(accountId, "list", { type: "product" })]);
    return { settings: status.settings, business: status.business || {}, products: products.items };
  }, [accountId]);
  const settings = base.data?.settings;
  const gst = gstOf(settings);
  const taxRates = settings?.tax_rates || NONE;

  const [edit, setEdit] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [baseline, setBaseline] = useState(""); // what is stored (or the form as it opened), to know of unsaved changes
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false); // two clicks in the same frame
  const [showProblems, setShowProblems] = useState(false);
  const [preview, setPreview] = useState({ key: "", view: null, coupon: null, error: "" });
  const [previewOpen, setPreviewOpen] = useState(false);
  const [device, setDevice] = useState("desktop");
  const [sending, setSending] = useState(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);

  const currency = edit?.currency || settings?.currency || "usd";
  const keyOf = useCallback((e, s) => JSON.stringify(saveInput(kind, e, { gst: gstOf(s), currency: e.currency || s?.currency || "usd" })), [kind]);
  const key = useMemo(() => (edit ? keyOf(edit, settings) : ""), [edit, settings, keyOf]);
  const keyRef = useRef(key);
  keyRef.current = key;
  const editable = edit ? canEditDoc(kind, edit) : false;
  const dirty = editable && key !== baseline;
  const set = (patch) => setEdit((e) => ({ ...e, ...patch }));
  const show = useCallback((form, s) => { setEdit(form); setBaseline(keyOf(form, s)); }, [keyOf]);

  /* ---- loading ---- */
  const loadedId = edit ? edit.id || "new" : "";
  useEffect(() => {
    if (!settings || loadedId === docId || (docId === "new" && loadedId)) return undefined;
    let off = false;
    setLoadError("");
    (async () => {
      if (docId !== "new") return docForEdit((await payHub(accountId, "get", { type: kind, id: docId })).item);
      const form = blankDoc(kind, settings, { today: today(), title: t(`shared.doc.default_title.${kind}`) });
      const contactId = params.get("contact");
      // a contact that can't be read (removed, not theirs) leaves the customer empty
      const c = contactId ? (await getContactsByIds(accountId, [contactId]).catch(() => new Map())).get(contactId) : null;
      return c ? { ...form, ...customerOf(c, form) } : form;
    })().then((form) => { if (!off) show(form, settings); }).catch((err) => { if (!off) setLoadError(err?.message || t("editor.load_failed")); });
    return () => { off = true; };
  }, [settings, docId, loadedId, accountId, kind, params, show, t]);

  // A new document that has been saved gets its own address (a reload opens it again).
  useEffect(() => {
    if (docId === "new" && edit?.id && !dirty) navigate(`/account/${accountId}/payments/${kind}s/${edit.id}`, { replace: true, state: location.state });
  }, [docId, edit?.id, dirty, accountId, kind, navigate, location.state]);

  const guard = useAbandonGuard({ active: dirty, title: t("editor.leave.title"), description: t("editor.leave.body"), confirmText: t("editor.leave.confirm"), cancelText: t("editor.leave.stay") });

  /* ---- problems, totals, preview ---- */
  const problems = useMemo(() => (edit && editable ? docProblems(edit, { gst, currency, save: true }) : NONE), [edit, editable, gst, currency]);
  const unpriced = problems.filter((p) => ["qty", "price", "discount"].includes(p.code));
  const problemText = (p) => t(`editor.problems.${p.code}`, { n: p.n });

  const previewKey = editable ? (unpriced.length ? "" : key) : edit?.id || "";
  useEffect(() => {
    if (!previewKey) return undefined;
    let off = false;
    const timer = setTimeout(() => {
      payHub(accountId, "preview", { type: kind, id: edit?.id || null, item: editable ? JSON.parse(previewKey) : null })
        .then((r) => { if (!off) setPreview({ key: previewKey, view: r.view, coupon: r.coupon, error: "" }); })
        .catch((err) => { if (!off) setPreview((p) => ({ ...p, key: previewKey, coupon: null, error: err.message })); });
    }, editable ? PREVIEW_WAIT_MS : 0);
    return () => { off = true; clearTimeout(timer); };
  }, [previewKey, editable, accountId, kind, edit?.id]);

  const confirmed = preview.key === previewKey && Boolean(previewKey) && !preview.error;
  const code = String(edit?.coupon_code || "").trim().toUpperCase();
  const coupon = code && preview.coupon?.code === code ? preview.coupon : null;
  let totals = null;
  if (edit && !unpriced.length) {
    totals = documentTotals(edit, { taxRates, currency, gst, coupon });
    if (confirmed) totals = { rate: totals.rate, ...totalsFromView(preview.view) };
  }

  /* ---- actions ---- */
  /** -> the stored document, or null (said why). */
  const save = async () => {
    if (busyRef.current) return null;
    if (problems.length) {
      setShowProblems(true);
      toast.error(problemText(problems[0]));
      return null;
    }
    busyRef.current = true;
    setBusy(true);
    const sent = key;
    const form = edit;
    const schedule = Boolean(form.recurring?.enabled) && !form.id;
    const saved = kind === "estimate" ? t("shared.doc.toasts.estimate_saved") : schedule ? t("shared.doc.toasts.recurring_scheduled") : t("shared.doc.toasts.invoice_saved");
    const r = await run(() => payHub(accountId, "save", { type: kind, id: form.id || null, item: JSON.parse(sent) }), saved);
    busyRef.current = false;
    setBusy(false);
    if (!r) return null;
    setShowProblems(false);
    if (keyRef.current === sent) show(docForEdit(r, form), settings);
    else { // typed on while it was saving: that stays, as an unsaved change
      setBaseline(sent);
      setEdit((e) => ({ ...e, id: r.id, number: r.number, status: r.status, public_token: r.public_token, currency: r.currency }));
    }
    return r;
  };
  const openSend = async () => {
    const d = dirty || !edit.id ? await save() : edit;
    if (d) setSending({ ...d, kind });
  };
  const send = async (channels) => {
    const r = await run(() => payHub(accountId, `${kind}_action`, { id: sending.id, op: kind === "invoice" && sending.status !== "draft" ? "resend" : "send", payload: { channels } }));
    if (!r) return;
    reportDelivery(r.delivery);
    if (!channels.email && !channels.sms) copy(r.url, kind === "invoice" ? t("invoices.toasts.marked_sent_copied") : t("estimates.toasts.marked_sent_copied"));
    setSending(null);
    guard.release();
    navigate(backUrl);
  };
  const downloadPdf = async () => {
    const r = await run(() => payHub(accountId, "preview", { type: kind, id: edit.id || null, item: editable ? JSON.parse(key) : null, pdf: true }));
    if (r) saveBase64Pdf(r);
  };
  const saveTemplate = async () => {
    if (unpriced.length) { setShowProblems(true); toast.error(problemText(unpriced[0])); return; }
    const name = await promptText({ title: t("editor.templates.save_as"), label: t("editor.templates.name"), confirmText: t("editor.templates.save") });
    if (name) await run(() => vpsAdd(accountId, TEMPLATES, templateOf(kind, name, edit, { gst, currency })), t("editor.templates.saved"));
  };

  /* ---- screens ---- */
  const error = base.error || loadError;
  if (error) return <Page><PageHeader title={t(`shared.doc.default_title.${kind}`)} /><ErrorBox message={error} onRetry={() => { setLoadError(""); base.reload(); }} /></Page>;
  if (!base.data || !edit) return <EditorSkeleton />;

  const invoice = kind === "invoice";
  const business = base.data.business;
  const recurring = Boolean(edit.recurring?.enabled);
  const k = invoice ? (gst ? "tax_invoice" : "invoice") : "estimate";
  const number = edit.number && edit.number !== "RECURRING" ? edit.number : "";
  const heading = edit.id ? number || (recurring ? t("shared.doc.recurring_invoice") : t(`shared.doc.${k}.draft_name`)) : t(`shared.doc.${k}.new_title`);
  const numberNote = recurring ? t("editor.number_recurring") : gst && invoice ? t("editor.number_on_send") : t("editor.number_on_save");
  const canSend = !recurring && (editable || ["sent", "partially_paid"].includes(edit.status));

  const pane = (
    <section aria-label={t("editor.preview.title")} className={cn(editable ? "min-w-0" : "mx-auto max-w-3xl")}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented aria-label={t("editor.preview.device")} value={device} onChange={setDevice} items={[{ key: "desktop", label: t("editor.preview.desktop") }, { key: "mobile", label: t("editor.preview.mobile") }]} />
        <p role="status" className="text-[12px] text-ink-3">{!confirmed && previewKey && !preview.error ? t("editor.preview.updating") : ""}</p>
        <Button type="button" size="sm" variant="ghost" className="ml-auto" disabled={unpriced.length > 0} onClick={downloadPdf}><Download aria-hidden="true" /> {t("shared.actions.download_pdf")}</Button>
      </div>
      {preview.view ? (
        <div data-device={device} className={cn("rounded-xl border border-line bg-canvas p-4", device === "mobile" ? "mx-auto max-w-[375px]" : "sm:p-6")}>
          <div className="mb-4 flex flex-wrap items-center gap-3"><BusinessMark d={preview.view} /></div>
          <CustomerView view={{ ...preview.view, number: preview.view.number || numberNote }} mobile={device === "mobile"} />
        </div>
      ) : previewKey && !preview.error ? (
        <div className="rounded-xl border border-line bg-canvas p-4 sm:p-6"><SkeletonLines lines={8} label={t("editor.preview.updating")} /></div>
      ) : <p className="rounded-xl border border-dashed border-line p-8 text-center text-[13px] text-ink-3">{preview.error || t("editor.preview.empty")}</p>}
      <p className="mt-2 text-[12px] text-ink-3">{t("editor.preview.hint")}</p>
    </section>
  );

  return (
    <>
      <div className="sticky top-0 z-20 flex flex-wrap items-center gap-2 border-b border-line bg-canvas px-4 py-2.5 sm:px-6">
        <Button type="button" size="icon" variant="ghost" className="h-8 w-8" aria-label={t("editor.back")} title={t("editor.back")} onClick={() => navigate(backUrl)}><ArrowLeft aria-hidden="true" /></Button>
        <h1 className="min-w-0 truncate text-[15px] font-semibold text-ink">{heading}</h1>
        {edit.status && <StatusPill tone={edit.status === "draft" ? "neutral" : "blue"}>{t(`shared.status.${edit.status}`, { defaultValue: edit.status })}</StatusPill>}
        <p role="status" className="text-[12px] text-ink-3">{!editable ? "" : dirty ? t("editor.unsaved") : edit.id ? t("editor.saved") : ""}</p>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {editable && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button type="button" size="sm" variant="ghost"><LayoutTemplate aria-hidden="true" /> {t("editor.templates.title")} <ChevronDown aria-hidden="true" /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setTemplatesOpen(true)}>{t("editor.templates.start")}</DropdownMenuItem>
                <DropdownMenuItem onSelect={saveTemplate}>{t("editor.templates.save_as")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {editable && <Button type="button" size="sm" variant="outline" aria-pressed={previewOpen} onClick={() => setPreviewOpen((v) => !v)}><Eye aria-hidden="true" /> {previewOpen ? t("editor.preview.close") : t("editor.preview.open")}</Button>}
          {editable && (
            <Button type="button" size="sm" variant={recurring ? "default" : "outline"} disabled={busy || !(dirty || !edit.id)} onClick={save}>
              {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Save aria-hidden="true" />} {recurring ? t("editor.save_schedule") : edit.id && edit.status !== "draft" ? t("editor.save_changes") : t("editor.save_draft")}
            </Button>
          )}
          {canSend && <Button type="button" size="sm" disabled={busy} onClick={openSend}><Send aria-hidden="true" /> {["sent", "partially_paid"].includes(edit.status) ? t("shared.actions.resend") : t("shared.actions.send")}</Button>}
        </div>
      </div>

      {!editable ? (
        <div className="px-4 py-6 sm:px-6">
          <p className="mx-auto mb-4 flex max-w-3xl items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2"><Lock aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {edit.gst && invoice && edit.status === "sent" ? t("editor.locked_gst") : t("editor.locked")}</p>
          {pane}
        </div>
      ) : (
        <div className={cn("mx-auto w-full px-4 py-6 sm:px-6", previewOpen ? "grid max-w-[1600px] gap-6 2xl:grid-cols-2" : "max-w-5xl")}>
          <div className={cn("min-w-0 space-y-4", previewOpen && "hidden 2xl:block")}>
            <section className="panel space-y-6 p-5 sm:p-8" aria-label={heading}>
              <div className="flex flex-wrap items-start justify-between gap-6">
                <div className="min-w-0 max-w-[320px] text-[12.5px] text-ink-3">
                  <div className="mb-2 flex items-center gap-3"><BusinessMark d={{ business_name: business.name, business_logo_url: business.logo_url }} /></div>
                  {[business.address, business.email, business.phone].filter(Boolean).map((l) => <p key={l} className="break-words">{l}</p>)}
                  {gst?.gstin && <p>GSTIN <span className="font-mono">{gst.gstin}</span></p>}
                  <Link to={`/account/${accountId}/payments?tab=settings`} className="mt-1 inline-block font-medium text-blue-400 hover:underline">{t("editor.edit_business")}</Link>
                </div>
                <div className="w-full space-y-3 sm:w-[320px]">
                  <Field label={t(`shared.doc.${k}.title_label`)}><Input className="text-[16px] font-semibold" autoComplete="off" maxLength={120} value={edit.title} onChange={(e) => set({ title: e.target.value })} /></Field>
                  <p className="flex justify-between gap-3 text-[12.5px]"><span className="text-ink-3">{t("shared.table.number")}</span><span className={number ? "font-mono text-ink" : "text-ink-3"}>{number || numberNote}</span></p>
                  {invoice && !recurring && (
                    <div className="grid grid-cols-2 gap-3">
                      <Field label={t("editor.issue_date")} hint={gst ? t("editor.issue_date_gst") : null}><Input type="date" value={edit.issue_date || ""} onChange={(e) => set({ issue_date: e.target.value })} /></Field>
                      <Field label={t("shared.doc.due_date")}><Input type="date" value={edit.due_date || ""} onChange={(e) => set({ due_date: e.target.value })} /></Field>
                    </div>
                  )}
                  {!invoice && <Field label={t("shared.doc.valid_until")}><Input type="date" value={edit.expires_on || ""} onChange={(e) => set({ expires_on: e.target.value })} /></Field>}
                </div>
              </div>

              <div className="space-y-3">
                <h2 className="text-[13.5px] font-semibold text-ink">{invoice ? t("editor.bill_to") : t("editor.prepared_for")}</h2>
                <ContactSearch accountId={accountId} linked={Boolean(edit.contact_id)} onPick={(c) => set(customerOf(c, edit))} />
                {edit.contact_id && (
                  <p className="text-[12px] text-ink-3">{t("shared.doc.contact_linked", { name: edit.customer_name })} <button type="button" className="font-medium text-blue-400 hover:underline" onClick={() => set({ contact_id: null })}>{t("editor.unlink")}</button></p>
                )}
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label={t("shared.doc.customer_name")} required error={showProblems && problems.some((p) => p.code === "customer") ? t("editor.problems.customer") : null}><Input autoComplete="off" maxLength={200} value={edit.customer_name} onChange={(e) => set({ customer_name: e.target.value })} /></Field>
                  <Field label={t("shared.doc.email")}><Input type="email" autoComplete="off" spellCheck={false} value={edit.customer_email || ""} onChange={(e) => set({ customer_email: e.target.value })} /></Field>
                  <Field label={t("shared.doc.phone")}><Input type="tel" autoComplete="off" value={edit.customer_phone || ""} onChange={(e) => set({ customer_phone: e.target.value })} /></Field>
                </div>
                {gst ? <CustomerGstFields edit={edit} set={set} /> : <Field label={t("shared.customer_gst.billing_address")}><Input autoComplete="off" maxLength={300} value={edit.customer_address || ""} onChange={(e) => set({ customer_address: e.target.value })} /></Field>}
              </div>

              <InvoiceItems items={edit.items} onChange={(items) => set({ items })} products={base.data.products} gst={gst} currency={currency} problems={showProblems ? problems : unpriced} />

              <div className="grid gap-6 lg:grid-cols-2">
                <div className="space-y-4">
                  <div className="relative">
                    <div className="absolute right-0 top-[-6px]"><AiAssistMenu value={edit.notes || ""} onChange={(v) => set({ notes: v })} surface="payments" channel="general" label={t("shared.doc.ai")} /></div>
                    <Field label={t("shared.doc.notes")}><Textarea rows={3} maxLength={1000} value={edit.notes || ""} onChange={(e) => set({ notes: e.target.value })} placeholder={t("editor.notes_placeholder")} /></Field>
                  </div>
                  <Field label={t("editor.terms")}><Textarea rows={3} maxLength={2000} value={edit.terms || ""} onChange={(e) => set({ terms: e.target.value })} placeholder={t("editor.terms_placeholder")} /></Field>
                </div>
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <Field label={t("shared.doc.discount")}><Input type="number" inputMode="decimal" min="0" max="100" step="any" value={edit.discount_percent} onChange={(e) => set({ discount_percent: e.target.value })} /></Field>
                    <Field label={t("shared.doc.coupon_code")}><Input autoComplete="off" spellCheck={false} className="font-mono uppercase" value={edit.coupon_code || ""} onChange={(e) => set({ coupon_code: e.target.value })} /></Field>
                  </div>
                  {gst ? <p className="text-[12px] text-ink-3">{t("shared.doc.tax_gst_hint")} {totals ? kindLabel(totals.kind) : ""}</p> : (
                    <Field label={t("shared.doc.tax_rate")} hint={taxRates.length ? null : t("shared.doc.tax_rate_hint")}>
                      <NativeSelect value={edit.tax_rate_id || (edit.tax_percent > 0 ? "flat" : "")} onChange={(e) => { if (e.target.value !== "flat") set({ tax_rate_id: e.target.value || null, tax_percent: 0 }); }}>
                        <option value="">{t("shared.doc.no_tax")}</option>
                        {edit.tax_percent > 0 && <option value="flat">{t("shared.totals.rate", { name: t("shared.totals.tax"), percent: edit.tax_percent })}</option>}
                        {edit.tax_rate_id && !taxRates.some((r) => r.id === edit.tax_rate_id) && <option value={edit.tax_rate_id}>{edit.tax_name || t("shared.totals.tax")}</option>}
                        {taxRates.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.percent}%)</option>)}
                      </NativeSelect>
                    </Field>
                  )}
                  {totals ? <TotalsBox totals={totals} couponNote={Boolean(code) && !coupon && !confirmed} cur={currency} /> : <p role="alert" className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-300">{t("editor.no_total", { problem: problemText(unpriced[0]) })}</p>}
                  {totals && preview.key === previewKey && preview.error && <p role="alert" className="text-[12.5px] text-red-300">{preview.error}</p>}
                </div>
              </div>
            </section>

            {invoice && !(edit.id && !edit.recurring) && <RecurringPanel edit={edit} set={set} settings={settings} />}
          </div>
          {previewOpen && pane}
        </div>
      )}

      <SendDialog target={sending} onClose={() => setSending(null)} onSend={send} />
      {templatesOpen && <InvoiceTemplates accountId={accountId} kind={kind} onClose={() => setTemplatesOpen(false)} onUse={(tpl) => { setEdit((e) => withTemplate(e, tpl, { taxRates, currency })); setTemplatesOpen(false); }} />}
    </>
  );
}

/** The editor before the document is here: the bar on top, then the page with its business, customer and item fields. */
function EditorSkeleton() {
  const field = (w) => <div className="space-y-2"><Skeleton className={cn("h-2.5", w)} /><Skeleton className="h-9 w-full rounded-lg" /></div>;
  return (
    <SkeletonGroup>
      <div className="flex items-center gap-3 border-b border-line bg-canvas px-4 py-2.5 sm:px-6">
        <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
        <Skeleton className="h-4 w-40" />
        <div className="ml-auto flex items-center gap-2"><Skeleton className="h-8 w-24 rounded-lg max-sm:hidden" /><Skeleton className="h-8 w-28 rounded-lg" /></div>
      </div>
      <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6">
        <div className="panel space-y-6 p-5 sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="space-y-2.5"><Skeleton className="h-9 w-32 rounded-lg" /><Skeleton className="h-3 w-48" /><Skeleton className="h-3 w-40" /></div>
            <div className="w-full space-y-3 sm:w-[320px]">
              {field("w-20")}
              <div className="grid grid-cols-2 gap-3">{field("w-16")}{field("w-16")}</div>
            </div>
          </div>
          <div className="space-y-3">
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-9 w-full rounded-lg" />
            <div className="grid gap-3 sm:grid-cols-3">{field("w-24")}{field("w-12")}{field("w-12")}</div>
          </div>
          <div className="space-y-3 border-t border-line pt-5">
            {[0, 1].map((i) => <div key={i} className="flex gap-3"><Skeleton className="h-9 flex-1 rounded-lg" /><Skeleton className="h-9 w-20 rounded-lg" /><Skeleton className="h-9 w-28 rounded-lg" /></div>)}
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <Skeleton className="h-24 w-full rounded-lg" />
            <div className="space-y-3">{["w-full", "w-full", "w-3/4"].map((w, i) => <Skeleton key={i} className={cn("h-3.5", w)} />)}</div>
          </div>
        </div>
      </div>
    </SkeletonGroup>
  );
}

/** The customer's page of the document, in the language of this screen. */
function CustomerView({ view, mobile }) {
  const { t } = useTranslation("pages");
  return <PublicDocument d={view} t={t} lng={currentLanguage()} as="h2" className={mobile ? "p-4" : undefined} />;
}

/** "Repeat this invoice": every n weeks / months / years. */
function RecurringPanel({ edit, set, settings }) {
  const { t } = useTranslation("payments");
  const rec = edit.recurring;
  const upd = (patch) => set({ recurring: { ...rec, ...patch } });
  const channel = (ch, v) => upd({ channels: { ...rec.channels, [ch]: v } });
  return (
    <section className="panel p-5" aria-label={t("shared.doc.repeat.title")}>
      <div className="flex items-center justify-between gap-3">
        <div><p className="text-[13px] font-medium text-ink">{t("shared.doc.repeat.title")}</p><p className="text-[12px] text-ink-3">{t("shared.doc.repeat.desc")}</p></div>
        <Switch aria-label={t("shared.doc.repeat.title")} checked={Boolean(rec?.enabled)} disabled={Boolean(edit.id)} onCheckedChange={(v) => set({ recurring: v ? { enabled: true, interval: "month", interval_count: 1, start_date: today(), end_date: "", due_in_days: settings?.payment_terms_days ?? 14, channels: { email: true, sms: false } } : null })} />
      </div>
      {rec?.enabled && (
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Field label={t("shared.doc.repeat.every")}>
            <div className="flex gap-2">
              <Input aria-label={t("shared.doc.repeat.count_label")} type="number" min="1" max="12" className="w-16" value={rec.interval_count} onChange={(e) => upd({ interval_count: e.target.value })} />
              <NativeSelect aria-label={t("shared.doc.repeat.interval_label")} value={rec.interval} onChange={(e) => upd({ interval: e.target.value })}><option value="week">{t("shared.doc.repeat.weeks")}</option><option value="month">{t("shared.doc.repeat.months")}</option><option value="year">{t("shared.doc.repeat.years")}</option></NativeSelect>
            </div>
          </Field>
          <Field label={t("shared.doc.repeat.first")}><Input type="date" value={rec.start_date} onChange={(e) => upd({ start_date: e.target.value })} /></Field>
          <Field label={t("shared.doc.repeat.end")} hint={t("shared.doc.repeat.end_hint")}><Input type="date" value={rec.end_date || ""} onChange={(e) => upd({ end_date: e.target.value })} /></Field>
          <Field label={t("shared.doc.repeat.due_after")}><Input type="number" min="0" max="365" value={rec.due_in_days} onChange={(e) => upd({ due_in_days: e.target.value })} /></Field>
          <div className="flex flex-wrap items-end gap-4 pb-2 text-[13px] text-ink-2 sm:col-span-2">
            <label className="flex items-center gap-2"><Switch checked={rec.channels.email} onCheckedChange={(v) => channel("email", v)} /> {t("shared.doc.repeat.email")}</label>
            <label className="flex items-center gap-2"><Switch checked={rec.channels.sms} onCheckedChange={(v) => channel("sms", v)} /> {t("shared.doc.repeat.sms")}</label>
          </div>
        </div>
      )}
    </section>
  );
}
