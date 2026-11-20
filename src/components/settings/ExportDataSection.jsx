import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Download, Loader2, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/app/kit";
import { exportDownloadLink, exportStatus, runExport, startExport } from "@/lib/dataRightsApi";
import { exportDownloadable, exportInProgress, exportPercent, exportRetryDelay, exportStatusText } from "@/lib/dataRightsModel";

const BUSY_RETRY_MS = 4000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * "Export everything": the server builds one zip of the whole workspace in the background (functions/src/accountExport.js);
 * this screen keeps it going, shows progress, and offers the download when it is ready. Admins only (the server checks).
 * `compact` drops the section frame (used on the lock screen of a workspace waiting to be deleted).
 */
export default function ExportDataSection({ accountId, compact = false }) {
  const [job, setJob] = useState(null);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  // The server could not be reached for a while: the export waits on the server, and "Continue Export" carries on.
  const [stalled, setStalled] = useState(false);
  const alive = useRef(true);
  const running = useRef(false);

  useEffect(() => {
    alive.current = true;
    setLoading(true);
    exportStatus(accountId)
      .then((j) => alive.current && setJob(j))
      .catch(() => {})
      .finally(() => alive.current && setLoading(false));
    return () => { alive.current = false; };
  }, [accountId]);

  // Asks the server to carry on until the file is ready. Leaving the page pauses the export; coming back resumes it.
  // When the server is busy (every instance taken by other exports), unreachable or has a passing error, it waits and
  // asks again, longer each time (exportRetryDelay), instead of giving up on the first error.
  const drive = useCallback(async (current) => {
    if (running.current) return;
    running.current = true;
    setWorking(true);
    setStalled(false);
    let j = current;
    let failures = 0;
    try {
      while (alive.current && exportInProgress(j)) {
        let res;
        try {
          res = await runExport(accountId, j.id);
        } catch (e) {
          failures += 1;
          const delay = exportRetryDelay(e, failures);
          if (delay === null) throw e;
          await wait(delay);
          continue;
        }
        failures = 0;
        j = res.job;
        if (!alive.current) break;
        setJob(j);
        if (res.busy) await wait(BUSY_RETRY_MS);
      }
      if (alive.current && j?.status === "ready") toast.success("Your export is ready to download");
      if (alive.current && j?.status === "failed") toast.error(j.error || "The export stopped.");
    } catch (e) {
      if (alive.current) {
        setStalled(true);
        toast.error(e?.message || "The export stopped. Choose Continue Export to carry on where it left off.");
      }
    } finally {
      running.current = false;
      if (alive.current) setWorking(false);
    }
  }, [accountId]);

  useEffect(() => {
    if (!loading && !stalled && exportInProgress(job) && !running.current) drive(job);
  }, [loading, stalled, job, drive]);

  const start = async (fresh = false) => {
    setWorking(true);
    try {
      const res = await startExport(accountId, { fresh });
      setJob(res.job);
      if (exportInProgress(res.job)) await drive(res.job);
      else setWorking(false);
    } catch (e) {
      toast.error(e?.message || "Could not start the export");
      setWorking(false);
    }
  };

  const download = async () => {
    setDownloading(true);
    try {
      const link = await exportDownloadLink(accountId, job.id);
      const a = Object.assign(document.createElement("a"), { href: link.url, download: link.file_name || "workspace-export.zip", rel: "noopener" });
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      toast.error(e?.message || "Could not get the download link");
    } finally {
      setDownloading(false);
    }
  };

  const inProgress = (exportInProgress(job) && !stalled) || (working && !exportDownloadable(job));
  const canContinue = stalled && !working && exportInProgress(job);
  const ready = exportDownloadable(job);
  const pct = exportPercent(job);
  const status = exportStatusText(job);

  const body = (
    <div className="space-y-3 text-[13px] text-ink-2">
      <p className="text-[12.5px] leading-5 text-ink-3">
        One zip file with every contact, company, opportunity, conversation, appointment, task, form submission, workflow,
        invoice and payment record, membership, site and more, one file per kind of record. It also lists every uploaded file
        and every call recording. Passwords, API keys and other secrets are never included. The file is deleted 24 hours after
        the export starts.
      </p>
      {inProgress && (
        <div aria-live="polite">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Export progress">
            <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${Math.max(pct, 3)}%` }} />
          </div>
          <p className="mt-1.5 text-[12.5px] text-ink-3">{status || "Starting the export."} Keep this page open until it is ready.</p>
        </div>
      )}
      {!inProgress && status && <p className="text-[12.5px] text-ink-3" aria-live="polite">{status}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {ready ? (
          <>
            <Button disabled={downloading} onClick={download}>
              {downloading ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />}
              Download Export
            </Button>
            <Button variant="ghost" disabled={working} onClick={() => start(true)}>
              <RotateCw aria-hidden="true" /> Export Again
            </Button>
          </>
        ) : canContinue ? (
          <Button onClick={() => drive(job)}>
            <RotateCw aria-hidden="true" /> Continue Export
          </Button>
        ) : (
          <Button disabled={loading || inProgress} onClick={() => start(false)}>
            {inProgress ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />}
            {inProgress ? "Exporting…" : job?.status === "failed" ? "Try Again" : "Export Everything"}
          </Button>
        )}
      </div>
    </div>
  );

  if (compact) return body;
  return (
    <Section title="Export all data" description="Your data is always yours to take." className="mt-6">
      {body}
    </Section>
  );
}
