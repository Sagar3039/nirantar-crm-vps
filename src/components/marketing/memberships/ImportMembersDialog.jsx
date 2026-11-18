import { useId, useMemo, useState } from "react";
import { FileUp, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Field, FormDialog, NativeSelect, StatusPill } from "@/components/app/kit";
import { staffCall } from "./membershipsApi";
import { chunk, parseMemberCsv, plural, skipReasonLabel, IMPORT_CHUNK, MAX_IMPORT_ROWS } from "./membershipsModel";

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const PREVIEW_ROWS = 8;
const EMPTY = { fileName: "", parsed: null, offerId: "", sendWelcome: false };
const RATE_WAIT_MS = 61000; // importMembers allows 400 rows a minute per account
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

/**
 * Import members from a CSV (email + optional name): preview, pick the offer, optionally send the welcome email,
 * then grant in batches of 200 through membershipsStaff `importMembers`. Rows the server skips are listed with
 * the reason.
 */
export default function ImportMembersDialog({ open, onOpenChange, accountId, offers, onDone }) {
  const [state, setState] = useState(EMPTY);
  const [running, setRunning] = useState(null); // { done, total, waiting? }
  const [result, setResult] = useState(null); // { granted, skipped: [{ email, reason }], stoppedAt?, error? }
  const fileId = useId();

  const reset = () => { setState(EMPTY); setRunning(null); setResult(null); };
  const close = (o) => {
    if (o) return;
    if (running) return; // don't drop an import half way
    const imported = Boolean(result);
    reset();
    onOpenChange(false);
    if (imported) onDone?.();
  };

  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) { toast.error("That file is larger than 2 MB. Split it into smaller files."); return; }
    try {
      const text = await file.text();
      const parsed = parseMemberCsv(text, { maxRows: MAX_IMPORT_ROWS });
      if (!parsed.rows.length && !parsed.invalid.length) { toast.error("No rows found. The file needs an email column."); return; }
      setState((s) => ({ ...s, fileName: file.name, parsed }));
      setResult(null);
    } catch (err) { toast.error(err.message || "Could not read that file."); }
  };

  const run = async () => {
    const rows = state.parsed?.rows || [];
    if (!rows.length) { toast.error("Choose a CSV with at least one valid email."); return; }
    if (!state.offerId) { toast.error("Choose the offer to grant."); return; }
    const batches = chunk(rows, IMPORT_CHUNK);
    let granted = 0;
    const skipped = [];
    setRunning({ done: 0, total: rows.length });
    for (let i = 0; i < batches.length; i++) {
      try {
        let res;
        for (let attempt = 0; ; attempt++) {
          try {
            res = await staffCall(accountId, "importMembers", { offerId: state.offerId, rows: batches[i], sendWelcome: state.sendWelcome });
            break;
          } catch (e) {
            const limited = /resource-exhausted/.test(String(e.code || "")) || /too many|rate limit|try again (in|later)/i.test(e.message || "");
            if (!limited || attempt >= 3) throw e;
            setRunning({ done: i * IMPORT_CHUNK, total: rows.length, waiting: true });
            await wait(RATE_WAIT_MS);
            setRunning({ done: i * IMPORT_CHUNK, total: rows.length });
          }
        }
        granted += typeof res?.granted === "number" ? res.granted : Array.isArray(res?.granted) ? res.granted.length : 0;
        if (Array.isArray(res?.skipped)) skipped.push(...res.skipped);
        setRunning({ done: Math.min(rows.length, (i + 1) * IMPORT_CHUNK), total: rows.length });
      } catch (e) {
        const notSent = rows.length - i * IMPORT_CHUNK;
        setResult({ granted, skipped, error: `${e.message || "The import stopped."} ${plural(notSent, "row")} were not imported; fix the problem and import the file again (members already added are skipped).` });
        setRunning(null);
        if (granted) toast.message(`${plural(granted, "member")} imported before the error.`);
        return;
      }
    }
    setRunning(null);
    setResult({ granted, skipped });
    toast.success(`${plural(granted, "member")} imported${skipped.length ? `, ${skipped.length} skipped` : ""}.`);
  };

  const p = state.parsed;
  const offer = offers.find((o) => o.id === state.offerId);
  const preview = useMemo(() => (p?.rows || []).slice(0, PREVIEW_ROWS), [p]);

  if (result) {
    return (
      <FormDialog open={open} onOpenChange={close} title="Import Finished" cancelText="Done" size="lg">
        <div className="flex flex-col gap-3 text-[13px]">
          {result.error && <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-200">{result.error}</p>}
          <p className="text-ink-2" role="status">
            {plural(result.granted, "member")} got {offer ? `“${offer.name}”` : "the offer"}.
            {result.skipped.length ? ` ${plural(result.skipped.length, "row")} skipped.` : ""}
            {p?.invalid.length ? ` ${plural(p.invalid.length, "row")} had no valid email.` : ""}
          </p>
          {(result.skipped.length > 0 || p?.invalid.length > 0) && (
            <div className="max-h-72 overflow-y-auto rounded-lg border border-line">
              <table className="w-full text-left text-[12.5px]">
                <caption className="sr-only">Rows not imported</caption>
                <thead className="sticky top-0 bg-surface-2 text-ink-3"><tr><th scope="col" className="px-3 py-2 font-medium">Email</th><th scope="col" className="px-3 py-2 font-medium">Reason</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {result.skipped.map((s, i) => <tr key={`s-${i}`}><td className="break-all px-3 py-1.5 text-ink-2">{s.email}</td><td className="px-3 py-1.5 text-ink-3">{skipReasonLabel(s.reason)}</td></tr>)}
                  {(p?.invalid || []).map((s, i) => <tr key={`i-${i}`}><td className="break-all px-3 py-1.5 text-ink-2">{s.value || `Row ${s.line}`}</td><td className="px-3 py-1.5 text-ink-3">{s.reason} (row {s.line})</td></tr>)}
                </tbody>
              </table>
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
      title="Import Members"
      description="Give everyone in a CSV access to one offer. The file needs an email column; a name column is optional."
      onSubmit={run}
      submitting={Boolean(running)}
      submitDisabled={!p?.rows.length || !state.offerId}
      submitText={running ? `Importing ${running.done} of ${running.total}…` : p?.rows.length ? `Import ${plural(p.rows.length, "Member")}` : "Import"}
      size="lg"
    >
      <div className="flex flex-col gap-4">
        <div className="space-y-1.5">
          <label htmlFor={fileId} className="block text-[12.5px] font-medium text-ink-2">CSV File</label>
          <div className="flex flex-wrap items-center gap-2">
            <input id={fileId} type="file" accept=".csv,text/csv" onChange={onFile} disabled={Boolean(running)} className="sr-only peer" />
            <Button asChild type="button" variant="outline" size="sm" className="h-9 peer-focus-visible:ring-2 peer-focus-visible:ring-primary/40">
              <label htmlFor={fileId} className="cursor-pointer"><FileUp aria-hidden="true" />{state.fileName ? "Choose Another File" : "Choose File"}</label>
            </Button>
            {state.fileName && <span className="min-w-0 break-all text-[12.5px] text-ink-3">{state.fileName}</span>}
          </div>
          <p className="text-[12px] text-ink-3">Up to {plural(MAX_IMPORT_ROWS, "row")}, 2 MB. Imported in batches of {IMPORT_CHUNK}.</p>
        </div>

        {p && (
          <div className="flex flex-col gap-2" aria-live="polite">
            <div className="flex flex-wrap gap-2">
              <StatusPill tone="green">{plural(p.rows.length, "valid email")}</StatusPill>
              {p.invalid.length > 0 && <StatusPill tone="red">{plural(p.invalid.length, "invalid row")}</StatusPill>}
              {p.duplicates > 0 && <StatusPill tone="amber">{plural(p.duplicates, "duplicate")} removed</StatusPill>}
              {p.truncated && <StatusPill tone="amber">Only the first {plural(MAX_IMPORT_ROWS, "row")} are used</StatusPill>}
            </div>
            {preview.length > 0 && (
              <div className="overflow-x-auto rounded-lg border border-line">
                <table className="w-full text-left text-[12.5px]">
                  <caption className="sr-only">First rows of the file</caption>
                  <thead className="bg-surface-2 text-ink-3"><tr><th scope="col" className="px-3 py-2 font-medium">Email</th><th scope="col" className="px-3 py-2 font-medium">Name</th></tr></thead>
                  <tbody className="divide-y divide-line">
                    {preview.map((r) => <tr key={r.email}><td className="break-all px-3 py-1.5 text-ink-2">{r.email}</td><td className="px-3 py-1.5 text-ink-3">{r.name || "—"}</td></tr>)}
                  </tbody>
                </table>
                {p.rows.length > preview.length && <p className="border-t border-line px-3 py-1.5 text-[12px] text-ink-4">and {plural(p.rows.length - preview.length, "more row")}</p>}
              </div>
            )}
            {p.invalid.length > 0 && (
              <details className="text-[12.5px] text-ink-3">
                <summary className="cursor-pointer text-ink-2">Rows that will be skipped</summary>
                <ul className="mt-1 max-h-32 overflow-y-auto pl-4">
                  {p.invalid.slice(0, 50).map((x) => <li key={x.line} className="list-disc break-all">Row {x.line}: {x.value || "(empty)"}, {x.reason.toLowerCase()}</li>)}
                  {p.invalid.length > 50 && <li>and {plural(p.invalid.length - 50, "more")}</li>}
                </ul>
              </details>
            )}
          </div>
        )}

        <Field label="Offer" required hint={offers.length ? undefined : "Create an active offer first."}>
          <NativeSelect value={state.offerId} onChange={(e) => setState((s) => ({ ...s, offerId: e.target.value }))} disabled={Boolean(running)}>
            <option value="">Choose an offer</option>
            {offers.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </NativeSelect>
        </Field>

        <label className="flex items-start gap-2 text-[13px] text-ink-2">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-blue-600" checked={state.sendWelcome} disabled={Boolean(running)} onChange={(e) => setState((s) => ({ ...s, sendWelcome: e.target.checked }))} />
          <span>
            Send each new member the welcome email with their sign-in link
            <span className="block text-[12px] text-ink-3">Leave off to add them quietly; they can still sign in at the member portal with their email.</span>
          </span>
        </label>

        {running && (
          <div role="status" className="flex items-center gap-2 text-[12.5px] text-ink-3">
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
            {running.waiting ? `Imported ${running.done} of ${running.total}. Pausing a minute for the import limit, then continuing.` : `Imported ${running.done} of ${running.total}.`} Keep this window open.
          </div>
        )}
      </div>
    </FormDialog>
  );
}
