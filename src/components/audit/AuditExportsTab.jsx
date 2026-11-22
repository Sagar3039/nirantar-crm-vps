import { useCallback, useEffect, useState } from "react";
import { Download, FileDown, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, Section, StatusPill } from "@/components/app/kit";
import catalog from "@/lib/auditCatalog";
import { downloadAuditExport, listAuditExports } from "@/lib/auditLogApi";
import { exportStatus, formatAuditTime, formatBytes, moduleLabel } from "@/lib/auditLogModel";

/** What an export covered, in a few words. */
function filtersText(f = {}, timeZone) {
  const parts = [];
  if (f.from || f.to) parts.push(`${f.from ? formatAuditTime(f.from, timeZone).date : "start"} – ${f.to ? formatAuditTime(f.to, timeZone).date : "now"}`);
  if (f.module) parts.push(moduleLabel(catalog, f.module));
  if (f.action) parts.push(catalog.actions[f.action]?.label || f.action);
  if (f.actors?.length) parts.push(`${f.actors.length} user${f.actors.length === 1 ? "" : "s"}`);
  if (f.documentId) parts.push(`ID ${f.documentId}`);
  return parts.join(" · ") || "Everything";
}

/** The Exports tab: CSV exports of this log, newest first, with a download link while the file exists. */
export default function AuditExportsTab({ target, timeZone, refreshKey = 0 }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(null);

  const targetKey = JSON.stringify(target);
  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      const res = await listAuditExports(JSON.parse(targetKey));
      setItems(Array.isArray(res.exports) ? res.exports : []);
    } catch (err) {
      setError(err?.message || "Could not load exports.");
    } finally {
      setLoading(false);
    }
  }, [targetKey]);

  useEffect(() => { load(); }, [load, refreshKey]);

  // While an export is being built, check again every few seconds.
  const pending = items.some((e) => e.status === "queued" || e.status === "running");
  useEffect(() => {
    if (!pending) return undefined;
    const t = setInterval(() => load({ quiet: true }), 4000);
    return () => clearInterval(t);
  }, [pending, load]);

  const download = async (e) => {
    setBusy(e.id);
    try {
      const res = await downloadAuditExport(target, e.id);
      if (res?.url) window.open(res.url, "_blank", "noopener");
    } catch (err) {
      toast.error(err?.message || "Could not get the download link.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section flush title="Exports" description="CSV files of the audit log. Files are kept for 7 days; download links work for 15 minutes." actions={
      <Button variant="outline" size="sm" onClick={() => load()} aria-label="Refresh exports"><RefreshCw aria-hidden="true" className={loading ? "animate-spin" : undefined} /> Refresh</Button>
    }>
      {error ? (
        <EmptyState compact icon={FileDown} title="Could not load exports" body={error} action={<Button size="sm" variant="outline" onClick={() => load()}>Try Again</Button>} />
      ) : loading && !items.length ? (
        <p className="px-5 py-6 text-[13px] text-ink-3">Loading…</p>
      ) : !items.length ? (
        <EmptyState compact icon={FileDown} title="No exports yet" body="Use Export on the Audit Logs tab to make a CSV of the entries your filters show." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left" aria-label="Audit log exports">
            <thead>
              <tr className="border-b border-line text-[12px] text-ink-3">
                <th scope="col" className="px-5 py-2.5 font-medium">Created</th>
                <th scope="col" className="px-3 py-2.5 font-medium">Created by</th>
                <th scope="col" className="px-3 py-2.5 font-medium">Covers</th>
                <th scope="col" className="px-3 py-2.5 text-right font-medium">Rows</th>
                <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
                <th scope="col" className="px-5 py-2.5 text-right font-medium"><span className="sr-only">Download</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => {
                const st = exportStatus(e);
                const t = formatAuditTime(e.created_at, timeZone);
                return (
                  <tr key={e.id} className="border-b border-line last:border-0 text-[12.5px]">
                    <td className="px-5 py-2.5 align-top text-ink"><span className="block tabular-nums">{t.date}</span><span className="block text-[11.5px] text-ink-3">{t.time}</span></td>
                    <td className="px-3 py-2.5 align-top text-ink-2">{e.created_by?.name || e.created_by?.email || "—"}</td>
                    <td className="px-3 py-2.5 align-top text-ink-2">{filtersText(e.filters, timeZone)}</td>
                    <td className="px-3 py-2.5 text-right align-top tabular-nums text-ink">{e.status === "ready" || e.status === "expired" ? Number(e.row_count || 0).toLocaleString("en-US") : "—"}{e.truncated ? "+" : ""}</td>
                    <td className="px-3 py-2.5 align-top">
                      <StatusPill tone={st.tone}>{st.label}</StatusPill>
                      {e.error && <p className="mt-1 text-[11.5px] text-red-300">{e.error}</p>}
                    </td>
                    <td className="px-5 py-2.5 text-right align-top">
                      {e.status === "ready" ? (
                        <Button variant="outline" size="sm" disabled={busy === e.id} onClick={() => download(e)} aria-label={`Download export from ${t.full}`}>
                          <Download aria-hidden="true" /> {formatBytes(e.size_bytes)}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
