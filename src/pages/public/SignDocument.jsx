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
import DocumentView from "@/components/documents/render/DocumentView";
import { fieldsForRole } from "@/components/documents/documentModel";
import {
  buildSignPayload, documentsApiBase, errorState, formatDate, nextFieldAfter, pendingSigners, requiredProgress,
  safeUrl, signingState, validateValues,
} from "@/components/documents/render/renderModel";
import { useNoIndex } from "@/hooks/usePageHead";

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
    const err = new Error(data?.error || data?.message || "Something went wrong. Try again.");
    err.status = res.status;
    err.code = data?.code || data?.reason || "";
    throw err;
  }
  return data || {};
}

const finalEvents = (f) => f?.events || f?.audit?.events || (Array.isArray(f?.audit) ? f.audit : []);
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function Shell({ company, children, bottomPad = false }) {
  const name = company?.name || company?.business_name || "";
  const logo = safeUrl(company?.logo_url || company?.logoUrl || company?.logo || "", { image: true });
  const [logoOk, setLogoOk] = useState(true);
  return (
    <div className="min-h-screen bg-canvas text-ink">
      {name || logo ? (
        <header className="border-b border-line bg-surface-1">
          <div className="mx-auto flex h-14 w-full max-w-[880px] items-center gap-3 px-4">
            {logo && logoOk ? (
              <img src={logo} alt={name ? `${name} logo` : "Logo"} onError={() => setLogoOk(false)} className="h-8 w-auto max-w-[140px] rounded object-contain" />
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
      .catch((err) => { if (err?.name !== "AbortError") setFinalError("We couldn't load the signed copy. Refresh the page to try again."); });
    return () => ctrl.abort();
  }, [view, token, finalRes]);

  const docData = res?.document || null;
  useEffect(() => {
    if (docData?.name) document.title = `${docData.name} · Review and sign`;
  }, [docData?.name]);

  const recipients = useMemo(() => res?.recipients || [], [res?.recipients]);
  const myId = res?.me?.recipient_id || null;
  const myRoleId = res?.me?.role_id || recipients.find((r) => r.id === myId)?.role_id || null;
  const blocks = useMemo(() => docData?.blocks || [], [docData?.blocks]);
  const viewDoc = useMemo(() => (docData ? { ...docData, recipients } : null), [docData, recipients]);
  const values = useMemo(() => ({ ...(res?.values || {}), ...mine }), [res?.values, mine]);
  const progress = useMemo(() => requiredProgress(blocks, myRoleId, values), [blocks, myRoleId, values]);
  const company = res?.company || docData?.company || res?.sender || null;
  const senderName = company?.name || company?.business_name || res?.sender?.name || "The sender";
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
    else setNotice({ tone: "info", text: "All required fields are done. Tick the box and select Finish and sign." });
  };

  const submit = async () => {
    const myFields = fieldsForRole(blocks, myRoleId);
    const errs = validateValues(myFields, values);
    const bad = myFields.filter((f) => errs[f.id]);
    if (bad.length) {
      setErrors(errs);
      setNotice({ tone: "error", text: bad.length === 1 ? "One field still needs your attention." : `${bad.length} fields still need your attention.` });
      jumpTo(bad[0].id);
      return;
    }
    if (!consent) {
      setNotice({ tone: "error", text: "Tick the box to agree to sign electronically." });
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
      else setNotice({ tone: "error", text: err?.status ? err.message : "We couldn't reach the server. Check your connection and try again." });
    } finally {
      setSubmitting(false);
    }
  };

  const decline = async (e) => {
    e.preventDefault();
    const reason = declineReason.trim();
    if (reason.length < 2) {
      setDeclineError("Tell the sender briefly why you're declining.");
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
      setDeclineError(err?.status ? err.message : "We couldn't reach the server. Check your connection and try again.");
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
      setDownloadError("We couldn't create the PDF. Try again in a moment.");
    } finally {
      setDownloading(false);
    }
  };

  /* ------------------------------------------------------------------------------------------ screens */

  if (phase.name === "loading") {
    return (
      <Shell>
        <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-ink-3" role="status">
          <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin" />
          <p className="text-[13.5px]">Opening your document…</p>
        </div>
      </Shell>
    );
  }

  if (phase.name === "error") {
    const st = phase.state;
    const copy = {
      invalid: ["This link isn't valid", "It may have been replaced by a newer link. Check your most recent email or text, or ask the sender to send it again."],
      expired: ["This document has expired", "The signing deadline has passed. Ask the sender to send you a new copy."],
      voided: ["This document was cancelled", "The sender cancelled this document, so it can no longer be signed."],
      declined: ["This document was declined", "Someone declined to sign, so it can no longer be completed."],
      network: ["We couldn't reach the server", "Check your internet connection and try again."],
      error: ["Something went wrong", "We couldn't open this document. Try again in a moment."],
    }[st] || ["Something went wrong", "We couldn't open this document. Try again in a moment."];
    const retry = st === "network" || st === "error";
    return (
      <Shell>
        <div className="mx-auto max-w-lg pt-6 sm:pt-12">
          <StatusCard
            icon={retry ? AlertCircle : FileX2}
            tone={retry ? "amber" : "red"}
            title={copy[0]}
            actions={retry ? <Button variant="outline" onClick={() => load()}><RefreshCw aria-hidden="true" /> Try again</Button> : null}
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
      <p className="text-[12.5px] text-ink-3">{senderName} sent you a document</p>
      <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.01em] text-ink sm:text-[26px]">{docData?.name || "Document"}</h1>
      {view === "sign" && expires ? <p className="text-[12.5px] text-ink-3">Please sign by {expires}.</p> : null}
    </div>
  );

  // Blocked states: nothing to sign here.
  if (["voided", "expired", "declined", "declined_by_me", "unavailable"].includes(view)) {
    const copy = {
      voided: [FileX2, "red", "This document was cancelled", docData?.void_reason ? `${senderName} cancelled it: “${docData.void_reason}”` : `${senderName} cancelled this document, so it can no longer be signed.`],
      expired: [Clock, "amber", "This document has expired", `The signing deadline has passed. Ask ${senderName} to send you a new copy.`],
      declined: [XCircle, "red", "This document was declined", "Someone declined to sign, so it can no longer be completed."],
      declined_by_me: [XCircle, "neutral", "You declined to sign", `We let ${senderName} know. If that was a mistake, ask them to send the document again.`],
      unavailable: [AlertCircle, "amber", "This document isn't available to sign", `Contact ${senderName} if you think this is a mistake.`],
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
            title="This document is complete"
            actions={
              <>
                {safePay ? (
                  <Button asChild>
                    <a href={safePay}><CreditCard aria-hidden="true" /> Pay now</a>
                  </Button>
                ) : null}
                <Button variant={safePay ? "outline" : "default"} onClick={downloadPdf} disabled={downloading}>
                  {downloading ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />}
                  {downloading ? "Preparing PDF…" : "Download PDF"}
                </Button>
              </>
            }
          >
            Everyone has signed. {safePay ? "You can pay now, and download" : "Download"} a signed copy for your records.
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
    const list = others.length ? others.join(", ") : "the other signers";
    return (
      <Shell company={company}>
        {heading}
        <div className="mb-5">
          {view === "signed" ? (
            <StatusCard icon={CheckCircle2} tone="green" title="Thanks, you've signed">
              We're waiting for {list}. Everyone gets a copy by email once all parties have signed.
            </StatusCard>
          ) : (
            <StatusCard icon={Clock} tone="blue" title="It's not your turn yet">
              {list} need{others.length === 1 ? "s" : ""} to sign first. We'll email you when it's your turn.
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
        aria-label="Signing"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-line-2 bg-surface-1/95 px-3 pt-3 backdrop-blur supports-[backdrop-filter]:bg-surface-1/85 sm:px-4"
        style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))" }}
      >
        <div className="mx-auto w-full max-w-[816px] space-y-2.5">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-ink" aria-live="polite">
                {progress.total
                  ? `${progress.done} of ${progress.total} required field${progress.total === 1 ? "" : "s"} done`
                  : "No required fields for you"}
              </p>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden="true">
                <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
              </div>
            </div>
            {!allDone ? (
              <Button type="button" variant="outline" size="sm" onClick={jumpNext}>
                Next field <ArrowDown aria-hidden="true" />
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
            <span>I agree to sign electronically, and that my electronic signature is as legally binding as a handwritten one.</span>
          </label>

          {notice ? (
            <p role={notice.tone === "error" ? "alert" : "status"} className={`text-[12.5px] ${notice.tone === "error" ? "text-red-400" : "text-ink-2"}`}>
              {notice.text}
            </p>
          ) : null}

          <div className="flex items-center justify-between gap-2">
            <Button type="button" variant="ghost" onClick={() => { setDeclineError(""); setDeclineOpen(true); }}>
              Decline
            </Button>
            <Button type="button" onClick={submit} disabled={submitting} className="min-w-[150px]">
              {submitting ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
              {submitting ? "Signing…" : "Finish and sign"}
            </Button>
          </div>
        </div>
      </div>

      <Dialog open={declineOpen} onOpenChange={(o) => { if (!declining) setDeclineOpen(o); }}>
        <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md rounded-xl p-5 sm:p-6">
          <div className="space-y-1 pr-6">
            <DialogTitle>Decline to sign?</DialogTitle>
            <DialogDescription>
              We'll let {senderName} know, with your reason. You won't be able to sign this copy afterwards.
            </DialogDescription>
          </div>
          <form onSubmit={decline} className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="decline-reason" className="block text-[12.5px] font-medium text-ink-2">Reason</label>
              <textarea
                id="decline-reason"
                rows={4}
                maxLength={500}
                value={declineReason}
                onChange={(e) => setDeclineReason(e.target.value)}
                aria-invalid={declineError ? true : undefined}
                aria-describedby={declineError ? "decline-error" : undefined}
                className="w-full rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[16px] text-ink placeholder:text-ink-4 focus-visible:border-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 sm:text-[14px]"
                placeholder="e.g. The start date is wrong"
              />
              {declineError ? <p id="decline-error" role="alert" className="text-[12.5px] text-red-400">{declineError}</p> : null}
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="ghost" onClick={() => setDeclineOpen(false)} disabled={declining}>Cancel</Button>
              <Button type="submit" variant="destructive" disabled={declining}>
                {declining ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                Decline
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </Shell>
  );
}
