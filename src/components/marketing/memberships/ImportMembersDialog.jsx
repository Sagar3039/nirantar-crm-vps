import { useEffect, useId, useMemo, useRef, useState } from "react";
import { FileUp, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Field, FormDialog, NativeSelect, StatusPill } from "@/components/app/kit";
import { sendImportToServer } from "@/lib/serverImport";
import { followBulkAction } from "@/lib/bulkActions";
import { parseMemberCsv, MAX_IMPORT_ROWS } from "./membershipsModel";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const REASON_KEYS = { "No email address": "noEmail", "Not a valid email address": "badEmail" };

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const PREVIEW_ROWS = 8;
const EMPTY = { fileName: "", parsed: null, offerId: "", sendWelcome: false };

/**
 * Import members from a CSV (email + optional name): preview, pick the offer, optionally send the welcome email.
 * The import runs on the SERVER (functions/src/growth/memberImport.js, a bulkJobs job): this window sends the rows once
 * and can then be closed - closing it or the tab no longer stops the import, which shows under Bulk Actions. While it
 * stays open it follows the job and lists the rows that were not imported, with the reason.
 */
export default function ImportMembersDialog({ open, onOpenChange, accountId, offers, onDone }) {
  const { t } = useTranslation("marketing");
  const n = (count) => ({ count, n: formatNumber(count) });
  const reasonText = (r) => (REASON_KEYS[r] ? t(`memberships.import.reasons.${REASON_KEYS[r]}`) : r);
  const [state, setState] = useState(EMPTY);
  const [running, setRunning] = useState(null); // { phase: "sending" | "server", done, total }
  const [result, setResult] = useState(null); // { granted, problems: [{ label, reason }], more, error? }
  const fileId = useId();
  const watch = useRef(null);
  useEffect(() => () => watch.current?.stop(), []);

  const reset = () => { watch.current?.stop(); watch.current = null; setState(EMPTY); setRunning(null); setResult(null); };
  const close = (o) => {
    if (o) return;
    if (running?.phase === "sending") return; // the rows are still going up: nothing is imported until they all arrived
    const imported = Boolean(result) || running?.phase === "server";
    if (running?.phase === "server") toast.message(t("memberships.import.carriesOn"), { description: t("memberships.import.followBulk") });
    reset();
    onOpenChange(false);
    if (imported) onDone?.();
  };

  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) { toast.error(t("memberships.import.tooBig")); return; }
    try {
      const text = await file.text();
      const parsed = parseMemberCsv(text, { maxRows: MAX_IMPORT_ROWS });
      if (!parsed.rows.length && !parsed.invalid.length) { toast.error(t("memberships.import.noRows")); return; }
      setState((s) => ({ ...s, fileName: file.name, parsed }));
      setResult(null);
    } catch (err) { toast.error(err.message || t("memberships.import.readFailed")); }
  };

  const run = async () => {
    const rows = state.parsed?.rows || [];
    const invalid = state.parsed?.invalid || [];
    if (!rows.length) { toast.error(t("memberships.import.needEmail")); return; }
    if (!state.offerId) { toast.error(t("memberships.import.needOffer")); return; }
    setRunning({ phase: "sending", done: 0, total: rows.length });
    let actionId;
    try {
      const sent = await sendImportToServer({
        accountId,
        kind: "members_import",
        start: {
          fileName: state.fileName, offerId: state.offerId, sendWelcome: state.sendWelcome, rows: rows.length,
          decided: { skipped: invalid.length, sample: invalid.slice(0, 100).map((x) => ({ row: x.line, label: x.value || t("memberships.import.row", { line: x.line }), reason: x.reason, outcome: "skipped" })) },
        },
        rows: rows.map((r) => ({ email: r.email, name: r.name || "" })),
        onSent: (done, total) => setRunning({ phase: "sending", done, total }),
      });
      actionId = sent.actionId;
    } catch (e) {
      setRunning(null);
      setResult({ granted: 0, problems: [], more: 0, error: t("memberships.import.startFailed", { message: e.message || t("memberships.import.couldNotStart") }) });
      return;
    }
    toast.success(t("memberships.import.started"), { description: t("memberships.import.startedBody") });
    setRunning({ phase: "server", done: 0, total: rows.length + invalid.length });
    const follow = followBulkAction(actionId, (a) => setRunning({ phase: "server", done: Number(a.stats?.processed) || 0, total: Number(a.total) || rows.length }));
    watch.current = follow;
    const final = await follow;
    if (watch.current !== follow) return; // the window was closed: the server carries on
    watch.current = null;
    if (!final) return;
    setRunning(null);
    const granted = Number(final.stats?.granted) || 0;
    const problems = (Array.isArray(final.errors) ? final.errors : []).map((x) => ({ label: x.label || (x.row ? t("memberships.import.row", { line: x.row }) : ""), reason: x.reason }));
    const more = Math.max(0, (Number(final.error_count) || 0) - problems.length);
    const error = final.status === "failed" ? final.last_error || t("memberships.import.stopped") : final.status === "cancelled" ? t("memberships.import.cancelled") : null;
    setResult({ granted, problems, more, error });
    if (final.status === "completed" || final.status === "completed_with_errors") {
      toast.success(problems.length + more ? t("memberships.import.doneSome", { ...n(granted), failed: formatNumber(problems.length + more) }) : t("memberships.import.done", n(granted)));
    }
  };

  const p = state.parsed;
  const offer = offers.find((o) => o.id === state.offerId);
  const preview = useMemo(() => (p?.rows || []).slice(0, PREVIEW_ROWS), [p]);

  if (result) {
    return (
      <FormDialog open={open} onOpenChange={close} title={t("memberships.import.finished")} cancelText={t("common:actions.done")} size="lg">
        <div className="flex flex-col gap-3 text-[13px]">
          {result.error && <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-200">{result.error}</p>}
          <p className="text-ink-2" role="status">
            {offer ? t("memberships.import.gotOffer", { ...n(result.granted), offer: offer.name }) : t("memberships.import.gotTheOffer", n(result.granted))}
            {result.problems.length + result.more ? ` ${t("memberships.import.rowsNot", n(result.problems.length + result.more))}` : ""}
          </p>
          {result.problems.length > 0 && (
            <div className="max-h-72 overflow-y-auto rounded-lg border border-line">
              <table className="w-full text-left text-[12.5px]">
                <caption className="sr-only">{t("memberships.import.rowsNotCaption")}</caption>
                <thead className="sticky top-0 bg-surface-2 text-ink-3"><tr><th scope="col" className="px-3 py-2 font-medium">{t("memberships.import.email")}</th><th scope="col" className="px-3 py-2 font-medium">{t("memberships.import.reason")}</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {result.problems.map((s, i) => <tr key={`s-${i}`}><td className="break-all px-3 py-1.5 text-ink-2">{s.label}</td><td className="px-3 py-1.5 text-ink-3">{reasonText(s.reason)}</td></tr>)}
                </tbody>
              </table>
              {result.more > 0 && <p className="border-t border-line px-3 py-1.5 text-[12px] text-ink-4">{t("memberships.import.moreRowsBulk", n(result.more))}</p>}
            </div>
          )}
        </div>
      </FormDialog>
    );
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={close}
      title={t("memberships.import.title")}
      description={t("memberships.import.body")}
      onSubmit={run}
      submitting={Boolean(running)}
      submitDisabled={!p?.rows.length || !state.offerId}
      submitText={running ? (running.phase === "sending" ? t("memberships.import.sending", { done: running.done, total: running.total }) : t("memberships.import.importing", { done: running.done, total: running.total })) : p?.rows.length ? t("memberships.import.submit", n(p.rows.length)) : t("media.importUrl.confirm")}
      size="lg"
    >
      <div className="flex flex-col gap-4">
        <div className="space-y-1.5">
          <label htmlFor={fileId} className="block text-[12.5px] font-medium text-ink-2">{t("memberships.import.csvFile")}</label>
          <div className="flex flex-wrap items-center gap-2">
            <input id={fileId} type="file" accept=".csv,text/csv" onChange={onFile} disabled={Boolean(running)} className="sr-only peer" />
            <Button asChild type="button" variant="outline" size="sm" className="h-9 peer-focus-visible:ring-2 peer-focus-visible:ring-primary/40">
              <label htmlFor={fileId} className="cursor-pointer"><FileUp aria-hidden="true" />{state.fileName ? t("memberships.import.chooseAnother") : t("memberships.import.chooseFile")}</label>
            </Button>
            {state.fileName && <span className="min-w-0 break-all text-[12.5px] text-ink-3">{state.fileName}</span>}
          </div>
          <p className="text-[12px] text-ink-3">{t("memberships.import.limits", n(MAX_IMPORT_ROWS))}</p>
        </div>

        {p && (
          <div className="flex flex-col gap-2" aria-live="polite">
            <div className="flex flex-wrap gap-2">
              <StatusPill tone="green">{t("memberships.import.valid", n(p.rows.length))}</StatusPill>
              {p.invalid.length > 0 && <StatusPill tone="red">{t("memberships.import.invalid", n(p.invalid.length))}</StatusPill>}
              {p.duplicates > 0 && <StatusPill tone="amber">{t("memberships.import.dupes", n(p.duplicates))}</StatusPill>}
              {p.truncated && <StatusPill tone="amber">{t("memberships.import.truncated", n(MAX_IMPORT_ROWS))}</StatusPill>}
            </div>
            {preview.length > 0 && (
              <div className="overflow-x-auto rounded-lg border border-line">
                <table className="w-full text-left text-[12.5px]">
                  <caption className="sr-only">{t("memberships.import.firstRows")}</caption>
                  <thead className="bg-surface-2 text-ink-3"><tr><th scope="col" className="px-3 py-2 font-medium">{t("memberships.import.email")}</th><th scope="col" className="px-3 py-2 font-medium">{t("memberships.import.name")}</th></tr></thead>
                  <tbody className="divide-y divide-line">
                    {preview.map((r) => <tr key={r.email}><td className="break-all px-3 py-1.5 text-ink-2">{r.email}</td><td className="px-3 py-1.5 text-ink-3">{r.name || "—"}</td></tr>)}
                  </tbody>
                </table>
                {p.rows.length > preview.length && <p className="border-t border-line px-3 py-1.5 text-[12px] text-ink-4">{t("memberships.import.moreRows", n(p.rows.length - preview.length))}</p>}
              </div>
            )}
            {p.invalid.length > 0 && (
              <details className="text-[12.5px] text-ink-3">
                <summary className="cursor-pointer text-ink-2">{t("memberships.import.skippedRows")}</summary>
                <ul className="mt-1 max-h-32 overflow-y-auto pl-4">
                  {p.invalid.slice(0, 50).map((x) => <li key={x.line} className="list-disc break-all">{t("memberships.import.skipLine", { line: x.line, value: x.value || t("memberships.import.empty"), reason: reasonText(x.reason).toLowerCase() })}</li>)}
                  {p.invalid.length > 50 && <li>{t("memberships.import.andMore", n(p.invalid.length - 50))}</li>}
                </ul>
              </details>
            )}
          </div>
        )}

        <Field label={t("memberships.import.offer")} required hint={offers.length ? undefined : t("memberships.import.needActiveOffer")}>
          <NativeSelect value={state.offerId} onChange={(e) => setState((s) => ({ ...s, offerId: e.target.value }))} disabled={Boolean(running)}>
            <option value="">{t("memberships.import.chooseOffer")}</option>
            {offers.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </NativeSelect>
        </Field>

        <label className="flex items-start gap-2 text-[13px] text-ink-2">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-blue-600" checked={state.sendWelcome} disabled={Boolean(running)} onChange={(e) => setState((s) => ({ ...s, sendWelcome: e.target.checked }))} />
          <span>
            {t("memberships.import.sendWelcome")}
            <span className="block text-[12px] text-ink-3">{t("memberships.import.sendWelcomeHint")}</span>
          </span>
        </label>

        {running && (
          <div role="status" className="flex items-center gap-2 text-[12.5px] text-ink-3">
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
            {running.phase === "sending"
              ? t("memberships.import.sendingLong", { done: running.done, total: running.total })
              : t("memberships.import.importingLong", { done: running.done, total: running.total })}
          </div>
        )}
      </div>
    </FormDialog>
  );
}
