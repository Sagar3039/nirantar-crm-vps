/**
 * Public signing page: /sign/:token (the link in "please sign" emails and texts). No login and no CRM shell: it
 * talks to the documentsPublic HTTPS function with plain fetch (see documentsApiBase), so only React + this chunk load.
 *
 *   GET  /doc?t=    document, me, recipients, values (others' filled fields), canSign, reason?, payUrl?, company?
 *   POST /sign      { t, values, signature?, initials?, consent: true } -> { status, completed, payUrl? }
 *   POST /decline   { t, reason }
 *   GET  /final?t=  the completed document + all values + audit events (for the signed copy and the PDF)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { AlertCircle, ArrowDown, CheckCircle2, Clock, CreditCard, Download, FileX2, Loader2, RefreshCw, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import DocumentView from "@/components/documents/render/DocumentView";
import { fieldsForRole } from "@/components/documents/documentModel";
import {
  buildSignPayload, documentsApiBase, errorState, formatDate, nextFieldAfter, pendingSigners, requiredProgress,
  safeUrl, signingState, validateValues,
} from "@/components/documents/render/renderModel";
import { useNoIndex } from "@/hooks/usePageHead";
import { usePublicTranslation } from "@/i18n/usePublicTranslation";

async function api(path, { method = "GET", body, signal } = {}) {
  const res = await fetch(`${documentsApiBase()}${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    // The server's message when it sends one; the screens show their own (translated) text otherwise.
    const err = new Error(data?.error || data?.message || "");
    err.status = res.status;
    err.code = data?.code || data?.reason || "";
    throw err;
  }
  return data || {};
}

const finalEvents = (f) => f?.events || f?.audit?.events || (Array.isArray(f?.audit) ? f.audit : []);
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function Shell({ company, children, bottomPad = false }) {
  const { t } = usePublicTranslation();
  const name = company?.name || company?.business_name || "";
  const logo = safeUrl(company?.logo_url || company?.logoUrl || company?.logo || "", { image: true });
  const [logoOk, setLogoOk] = useState(true);
  return (
    <div className="min-h-screen bg-canvas text-ink">
      {name || logo ? (
        <header className="border-b border-line bg-surface-1">
          <div className="mx-auto flex h-14 w-full max-w-[880px] items-center gap-3 px-4">
            {logo && logoOk ? (
              <img src={logo} alt={name ? t("sign.logo_named", { name }) : t("sign.logo")} onError={() => setLogoOk(false)} className="h-8 w-auto max-w-[140px] rounded object-contain" />
            ) : null}
            {name ? <span className="truncate text-[14px] font-semibold text-ink">{name}</span> : null}
          </div>
        </header>
      ) : null}
      <main className={`mx-auto w-full max-w-[880px] px-3 py-5 sm:px-4 sm:py-8 ${bottomPad ? "pb-[calc(17rem+env(safe-area-inset-bottom))]" : "pb-16"}`}>
        {children}
      </main>
    </div>
  );
}

function StatusCard({ icon: Icon, tone = "neutral", title, children, actions }) {
  const tones = { neutral: "text-ink-3", green: "text-emerald-400", amber: "text-amber-400", red: "text-red-400", blue: "text-blue-400" };
  return (
    <section className="rounded-xl border border-line-2 bg-surface-1 p-5 sm:p-6" aria-live="polite">
      <div className="flex items-start gap-3">
        {Icon ? <Icon aria-hidden="true" className={`mt-0.5 h-5 w-5 shrink-0 ${tones[tone]}`} /> : null}
        <div className="min-w-0 flex-1 space-y-1.5">
          <h2 className="text-[16px] font-semibold text-ink">{title}</h2>
          {children ? <div className="text-[13.5px] leading-relaxed text-ink-2">{children}</div> : null}
          {actions ? <div className="flex flex-wrap gap-2 pt-2">{actions}</div> : null}
        </div>
      </div>
    </section>
  );
}

export default function SignDocument() {
  useNoIndex(); // signed-in or private screen: keep it out of search results
  const { t } = usePublicTranslation();
  const { token } = useParams();
  const [phase, setPhase] = useState({ name: "loading" }); // loading | ready | error {state, message}
  const [res, setRes] = useState(null);
  const [view, setView] = useState(null);
  const [mine, setMine] = useState({});
  const [errors, setErrors] = useState({});
  const [consent, setConsent] = useState(false);
  const [notice, setNotice] = useState(null); // { tone: "error" | "info", text }
  const [submitting, setSubmitting] = useState(false);
  const [payUrl, setPayUrl] = useState("");
  const [finalRes, setFinalRes] = useState(null);
  const [finalError, setFinalError] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declineReason, setDeclineReason] = useState("");
  const [declineError, setDeclineError] = useState("");
  const [declining, setDeclining] = useState(false);
  const consentRef = useRef(null);
  const lastFieldRef = useRef(null);

  const load = useCallback(async (signal) => {
    setPhase({ name: "loading" });
    try {
      const data = await api(`/doc?t=${encodeURIComponent(token || "")}`, { signal });
      setRes(data);
      setView(signingState(data));
      setPayUrl(data.payUrl || "");
      setPhase({ name: "ready" });
    } catch (err) {
      if (err?.name === "AbortError") return;
      setPhase({ name: "error", state: errorState(err), message: err?.message || "" });
    }
  }, [token]);

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal);
    return () => ctrl.abort();
  }, [load]);

  // The signed copy (all values + audit trail) once everyone has signed.
  useEffect(() => {
    if (view !== "completed" || finalRes) return undefined;
    const ctrl = new AbortController();
    setFinalError("");
    api(`/final?t=${encodeURIComponent(token || "")}`, { signal: ctrl.signal })
      .then((f) => { setFinalRes(f); if (f?.payUrl) setPayUrl(f.payUrl); })
      .catch((err) => { if (err?.name !== "AbortError") setFinalError(t("sign.errors.final_failed")); });
    return () => ctrl.abort();
  }, [view, token, finalRes, t]);

  const docData = res?.document || null;
  useEffect(() => {
    if (docData?.name) document.title = t("sign.page_title", { name: docData.name });
  }, [docData?.name, t]);

  const recipients = useMemo(() => res?.recipients || [], [res?.recipients]);
  const myId = res?.me?.recipient_id || null;
  const myRoleId = res?.me?.role_id || recipients.find((r) => r.id === myId)?.role_id || null;
  const blocks = useMemo(() => docData?.blocks || [], [docData?.blocks]);
  const viewDoc = useMemo(() => (docData ? { ...docData, recipients } : null), [docData, recipients]);
  const values = useMemo(() => ({ ...(res?.values || {}), ...mine }), [res?.values, mine]);
  const progress = useMemo(() => requiredProgress(blocks, myRoleId, values), [blocks, myRoleId, values]);
  const company = res?.company || docData?.company || res?.sender || null;
  const senderName = company?.name || company?.business_name || res?.sender?.name || t("sign.sender_fallback");
  const safePay = safeUrl(payUrl);

  const onValueChange = useCallback((id, v) => {
    setMine((prev) => (prev[id] === v ? prev : { ...prev, [id]: v }));
    setErrors((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const jumpTo = useCallback((fieldId) => {
    const el = document.getElementById(`docfield-${fieldId}`);
    if (!el) return;
    lastFieldRef.current = fieldId;
    el.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "center" });
    el.querySelector("[data-field-focus]")?.focus({ preventScroll: true });
  }, []);

  const jumpNext = () => {
    const active = document.activeElement?.closest?.("[data-field-id]")?.getAttribute("data-field-id");
    const next = nextFieldAfter(blocks, myRoleId, values, active || lastFieldRef.current);
    if (next) jumpTo(next);
    else setNotice({ tone: "info", text: t("sign.notices.all_done") });
  };

  const submit = async () => {
    const myFields = fieldsForRole(blocks, myRoleId);
    const errs = validateValues(myFields, values);
    const bad = myFields.filter((f) => errs[f.id]);
    if (bad.length) {
      setErrors(errs);
      setNotice({ tone: "error", text: t("sign.notices.fields_attention", { count: bad.length }) });
      jumpTo(bad[0].id);
      return;
    }
    if (!consent) {
      setNotice({ tone: "error", text: t("sign.notices.consent_needed") });
      consentRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setNotice(null);
    try {
      const payload = buildSignPayload(blocks, myRoleId, values);
      const out = await api("/sign", { method: "POST", body: { t: token, ...payload, consent: true } });
      const now = new Date().toISOString();
      setRes((prev) => ({
        ...prev,
        me: { ...prev.me, status: "signed" },
        recipients: (prev.recipients || []).map((r) => (r.id === myId ? { ...r, status: "signed", signed_at: now } : r)),
        values: { ...(prev.values || {}), ...mine },
        document: out?.completed ? { ...prev.document, status: "completed" } : prev.document,
      }));
      if (out?.payUrl) setPayUrl(out.payUrl);
      setView(out?.completed ? "completed" : "signed");
      window.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
    } catch (err) {
      const st = errorState(err);
      if (st === "expired" || st === "voided" || st === "declined") setView(st);
      else setNotice({ tone: "error", text: err?.status ? err.message || t("sign.errors.generic") : t("sign.errors.network") });
    } finally {
      setSubmitting(false);
    }
  };

  const decline = async (e) => {
    e.preventDefault();
    const reason = declineReason.trim();
    if (reason.length < 2) {
      setDeclineError(t("sign.decline.reason_needed"));
      return;
    }
    setDeclining(true);
    setDeclineError("");
    try {
      await api("/decline", { method: "POST", body: { t: token, reason: reason.slice(0, 500) } });
      setDeclineOpen(false);
      setView("declined_by_me");
      window.scrollTo({ top: 0 });
    } catch (err) {
      setDeclineError(err?.status ? err.message || t("sign.errors.generic") : t("sign.errors.network"));
    } finally {
      setDeclining(false);
    }
  };

  const downloadPdf = async () => {
    setDownloading(true);
    setDownloadError("");
    try {
      const src = finalRes || (await api(`/final?t=${encodeURIComponent(token || "")}`));
      if (!finalRes) setFinalRes(src);
      const fdoc = src.document || docData || {};
      const people = src.recipients || fdoc.recipients || recipients;
      const { exportDocumentPdf } = await import("@/components/documents/render/exportPdf");
      await exportDocumentPdf({ ...fdoc, recipients: people }, { values: src.values || values, events: finalEvents(src), recipients: people });
    } catch (err) {
      console.error("PDF export failed:", err);
      setDownloadError(t("sign.errors.pdf_failed"));
    } finally {
      setDownloading(false);
    }
  };

  /* ------------------------------------------------------------------------------------------ screens */

  if (phase.name === "loading") {
    return (
      <Shell>
        {/* The sheet is white paper in every theme, so its grey and its sheen are the light ones (a dark sheen of the
            whole group would cross the paper: switched off). */}
        <SkeletonGroup label={t("sign.opening")} className="after:content-none">
          <div className="mb-4 space-y-3 px-1 sm:mb-6"><Skeleton className="h-2.5 w-40 opacity-60" /><Skeleton className="h-6 w-72 max-w-full" /></div>
          <div data-theme="light" className="skeleton-group mx-auto max-w-[816px] space-y-4 rounded-md bg-white px-[18px] py-7 sm:px-16 sm:py-14">
            <Skeleton className="h-6 w-1/2" />
            {["w-full", "w-[94%]", "w-full", "w-3/5", "w-full", "w-[88%]", "w-full", "w-2/5"].map((w, i) => <Skeleton key={i} className={`h-3 ${w}`} />)}
            <div className="flex gap-6 pt-6"><Skeleton className="h-14 w-full max-w-[240px]" /><Skeleton className="h-14 w-full max-w-[160px]" /></div>
          </div>
        </SkeletonGroup>
      </Shell>
    );
  }

  if (phase.name === "error") {
    const st = phase.state;
    const kind = ["invalid", "expired", "voided", "declined", "network", "error"].includes(st) ? st : "error";
    const copy = [t(`sign.load_errors.${kind}.title`), t(`sign.load_errors.${kind}.body`)];
    const retry = st === "network" || st === "error";
    return (
      <Shell>
        <div className="mx-auto max-w-lg pt-6 sm:pt-12">
          <StatusCard
            icon={retry ? AlertCircle : FileX2}
            tone={retry ? "amber" : "red"}
            title={copy[0]}
            actions={retry ? <Button variant="outline" onClick={() => load()}><RefreshCw aria-hidden="true" /> {t("sign.try_again")}</Button> : null}
          >
            {copy[1]}
          </StatusCard>
        </div>
      </Shell>
    );
  }

  const expires = docData?.expires_at ? formatDate(docData.expires_at) : "";
  const heading = (
    <div className="mb-4 space-y-1 px-1 sm:mb-6">
      <p className="text-[12.5px] text-ink-3">{t("sign.sent_you", { name: senderName })}</p>
      <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.01em] text-ink sm:text-[26px]">{docData?.name || t("sign.document_fallback")}</h1>
      {view === "sign" && expires ? <p className="text-[12.5px] text-ink-3">{t("sign.sign_by", { date: expires })}</p> : null}
    </div>
  );

  // Blocked states: nothing to sign here.
  if (["voided", "expired", "declined", "declined_by_me", "unavailable"].includes(view)) {
    const copy = {
      voided: [FileX2, "red", t("sign.blocked.voided.title"), docData?.void_reason ? t("sign.blocked.voided.body_reason", { name: senderName, reason: docData.void_reason }) : t("sign.blocked.voided.body", { name: senderName })],
      expired: [Clock, "amber", t("sign.blocked.expired.title"), t("sign.blocked.expired.body", { name: senderName })],
      declined: [XCircle, "red", t("sign.blocked.declined.title"), t("sign.blocked.declined.body")],
      declined_by_me: [XCircle, "neutral", t("sign.blocked.declined_by_me.title"), t("sign.blocked.declined_by_me.body", { name: senderName })],
      unavailable: [AlertCircle, "amber", t("sign.blocked.unavailable.title"), t("sign.blocked.unavailable.body", { name: senderName })],
    }[view];
    return (
      <Shell company={company}>
        {heading}
        <StatusCard icon={copy[0]} tone={copy[1]} title={copy[2]}>{copy[3]}</StatusCard>
      </Shell>
    );
  }

  if (view === "completed") {
    const src = finalRes || res;
    const fdoc = finalRes?.document ? { ...finalRes.document, recipients: finalRes.recipients || finalRes.document.recipients || recipients } : viewDoc;
    return (
      <Shell company={company}>
        {heading}
        <div className="mb-5 space-y-3">
          <StatusCard
            icon={CheckCircle2}
            tone="green"
            title={t("sign.completed.title")}
            actions={
              <>
                {safePay ? (
                  <Button asChild>
                    <a href={safePay}><CreditCard aria-hidden="true" /> {t("sign.completed.pay_now")}</a>
                  </Button>
                ) : null}
                <Button variant={safePay ? "outline" : "default"} onClick={downloadPdf} disabled={downloading}>
                  {downloading ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />}
                  {downloading ? t("sign.completed.preparing_pdf") : t("sign.completed.download_pdf")}
                </Button>
              </>
            }
          >
            {safePay ? t("sign.completed.body_pay") : t("sign.completed.body")}
            {downloadError ? <p role="alert" className="mt-2 text-red-400">{downloadError}</p> : null}
            {finalError ? <p role="alert" className="mt-2 text-amber-400">{finalError}</p> : null}
          </StatusCard>
        </div>
        {fdoc ? <DocumentView doc={fdoc} mode="final" values={src?.values || values} /> : null}
      </Shell>
    );
  }

  if (view === "signed" || view === "waiting") {
    const others = pendingSigners(res);
    const list = others.length ? others.join(", ") : t("sign.waiting.others_fallback");
    return (
      <Shell company={company}>
        {heading}
        <div className="mb-5">
          {view === "signed" ? (
            <StatusCard icon={CheckCircle2} tone="green" title={t("sign.waiting.signed_title")}>
              {t("sign.waiting.signed_body", { list })}
            </StatusCard>
          ) : (
            <StatusCard icon={Clock} tone="blue" title={t("sign.waiting.not_turn_title")}>
              {t("sign.waiting.not_turn_body", { list, count: others.length })}
            </StatusCard>
          )}
        </div>
        {viewDoc ? <DocumentView doc={viewDoc} mode="sign" recipientId={myId} roleId={myRoleId} values={view === "signed" ? values : res?.values || {}} /> : null}
      </Shell>
    );
  }

  /* ------------------------------------------------------------------------------------------ signing */

  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 100;
  const allDone = progress.done >= progress.total;
  return (
    <Shell company={company} bottomPad>
      {heading}
      {viewDoc ? (
        <DocumentView
          doc={viewDoc}
          mode="sign"
          recipientId={myId}
          roleId={myRoleId}
          values={values}
          onValueChange={onValueChange}
          errors={errors}
          currency={docData?.payment?.currency}
        />
      ) : null}

      <div
        role="region"
        aria-label={t("sign.bar.label")}
        className="fixed inset-x-0 bottom-0 z-40 border-t border-line-2 bg-surface-1/95 px-3 pt-3 backdrop-blur supports-[backdrop-filter]:bg-surface-1/85 sm:px-4"
        style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))" }}
      >
        <div className="mx-auto w-full max-w-[816px] space-y-2.5">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-ink" aria-live="polite">
                {progress.total
                  ? t("sign.bar.progress", { done: progress.done, count: progress.total })
                  : t("sign.bar.no_required")}
              </p>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden="true">
                <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
              </div>
            </div>
            {!allDone ? (
              <Button type="button" variant="outline" size="sm" onClick={jumpNext}>
                {t("sign.bar.next_field")} <ArrowDown aria-hidden="true" />
              </Button>
            ) : null}
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 text-[12.5px] leading-snug text-ink-2">
            <input
              ref={consentRef}
              type="checkbox"
              checked={consent}
              onChange={(e) => { setConsent(e.target.checked); if (e.target.checked) setNotice(null); }}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[#2563eb]"
            />
            <span>{t("sign.bar.consent")}</span>
          </label>

          {notice ? (
            <p role={notice.tone === "error" ? "alert" : "status"} className={`text-[12.5px] ${notice.tone === "error" ? "text-red-400" : "text-ink-2"}`}>
              {notice.text}
            </p>
          ) : null}

          <div className="flex items-center justify-between gap-2">
            <Button type="button" variant="ghost" onClick={() => { setDeclineError(""); setDeclineOpen(true); }}>
              {t("sign.decline.action")}
            </Button>
            <Button type="button" onClick={submit} disabled={submitting} className="min-w-[150px]">
              {submitting ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
              {submitting ? t("sign.bar.signing") : t("sign.bar.finish")}
            </Button>
          </div>
        </div>
      </div>

      <Dialog open={declineOpen} onOpenChange={(o) => { if (!declining) setDeclineOpen(o); }}>
        <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md rounded-xl p-5 sm:p-6">
          <div className="space-y-1 pr-6">
            <DialogTitle>{t("sign.decline.title")}</DialogTitle>
            <DialogDescription>
              {t("sign.decline.description", { name: senderName })}
            </DialogDescription>
          </div>
          <form onSubmit={decline} className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="decline-reason" className="block text-[12.5px] font-medium text-ink-2">{t("sign.decline.reason")}</label>
              <textarea
                id="decline-reason"
                rows={4}
                maxLength={500}
                value={declineReason}
                onChange={(e) => setDeclineReason(e.target.value)}
                aria-invalid={declineError ? true : undefined}
                aria-describedby={declineError ? "decline-error" : undefined}
                className="w-full rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[16px] text-ink placeholder:text-ink-4 focus-visible:border-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 sm:text-[14px]"
                placeholder={t("sign.decline.reason_placeholder")}
              />
              {declineError ? <p id="decline-error" role="alert" className="text-[12.5px] text-red-400">{declineError}</p> : null}
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="ghost" onClick={() => setDeclineOpen(false)} disabled={declining}>{t("sign.decline.cancel")}</Button>
              <Button type="submit" variant="destructive" disabled={declining}>
                {declining ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                {t("sign.decline.action")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </Shell>
  );
}
