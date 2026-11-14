import { useCallback, useEffect, useState } from "react";
import { HardDrive, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { Page, PageHeader, Section, StatGrid, StatCard, EmptyState } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { getStorageUsage, formatBytes } from "@/lib/agencyApi";

/**
 * Real media usage from the `getStorageUsage` callable (MediaFile docs / Storage metadata).
 * Agency level: pass agencyId; sub-account level: pass accountId.
 */
export default function MediaStorageUsage({ agencyId, accountId, embedded = false }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await getStorageUsage(accountId ? { accountId } : { agencyId }));
    } catch (err) {
      setError(err.message || "Could not load storage usage.");
    } finally {
      setLoading(false);
    }
  }, [agencyId, accountId]);

  useEffect(() => { load(); }, [load]);

  const byType = Object.entries(data?.byType || {}).filter(([, v]) => (typeof v === "object" ? v?.bytes || v?.files : v)).sort((a, b) => (b[1]?.bytes ?? b[1] ?? 0) - (a[1]?.bytes ?? a[1] ?? 0));
  const subs = Array.isArray(data?.subAccounts) ? [...data.subAccounts].sort((a, b) => (b.bytes || 0) - (a.bytes || 0)) : [];
  const typeBytes = (v) => (typeof v === "object" ? v?.bytes || 0 : Number(v) || 0);
  const typeFiles = (v) => (typeof v === "object" ? v?.files ?? v?.count ?? null : null);

  const body = (
    <>
      {error ? (
        <Section><EmptyState compact icon={HardDrive} title="Could not load storage usage" body={error} action={<Button size="sm" variant="outline" onClick={load}>Try Again</Button>} /></Section>
      ) : (
        <>
          <StatGrid>
            <StatCard label="Storage used" value={loading ? "…" : formatBytes(data?.totalBytes)} />
            <StatCard label="Files" value={loading ? "…" : (data?.fileCount ?? 0).toLocaleString()} />
            {!accountId && <StatCard label="Sub-accounts with files" value={loading ? "…" : subs.filter((s) => (s.files || 0) > 0).length} />}
          </StatGrid>

          <Section flush title="By file type">
            {loading ? <p className="px-5 py-4 text-[13px] text-ink-3">Loading…</p> : byType.length === 0 ? (
              <EmptyState compact icon={HardDrive} title="No media uploaded yet" body="Files uploaded to Media Storage, email templates and sites are counted here." />
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {byType.map(([type, v]) => (
                  <li key={type} className="flex h-11 items-center justify-between px-5 text-[13px]">
                    <span className="capitalize text-ink-2">{type}</span>
                    <span className="tabular-nums text-ink-3">{formatBytes(typeBytes(v))}{typeFiles(v) != null ? ` · ${typeFiles(v)} files` : ""}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {!accountId && (
            <Section flush title="By sub-account">
              {loading ? <p className="px-5 py-4 text-[13px] text-ink-3">Loading…</p> : subs.length === 0 ? (
                <EmptyState compact icon={HardDrive} title="No sub-accounts yet" body="Usage for each client account appears here." />
              ) : (
                <table className="w-full border-t border-line text-left">
                  <thead>
                    <tr className="border-b border-line">
                      <th scope="col" className="px-5 py-2 text-[12px] font-medium text-ink-3">Sub-account</th>
                      <th scope="col" className="px-3 py-2 text-right text-[12px] font-medium text-ink-3">Files</th>
                      <th scope="col" className="px-5 py-2 text-right text-[12px] font-medium text-ink-3">Used</th>
                    </tr>
                  </thead>
                  <tbody>
                    {subs.map((s) => (
                      <tr key={s.id} className="h-11 border-b border-line last:border-0 hover:bg-surface-2">
                        <td className="px-5 text-[13px] text-ink"><Link to={`/account/${s.id}/media-storage`} className="hover:underline">{s.name || s.id}</Link></td>
                        <td className="px-3 text-right text-[12.5px] tabular-nums text-ink-3">{(s.files || 0).toLocaleString()}</td>
                        <td className="px-5 text-right text-[12.5px] tabular-nums text-ink-2">{formatBytes(s.bytes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Section>
          )}
        </>
      )}
    </>
  );

  if (embedded) return body;
  return (
    <Page width="narrow">
      <PageHeader
        title="Media Storage Usage"
        description="How much space uploaded files take, across your agency and per sub-account."
        actions={<Button size="sm" variant="outline" onClick={load} disabled={loading}><RefreshCw aria-hidden="true" className={loading ? "animate-spin" : undefined} /> Refresh</Button>}
      />
      {body}
    </Page>
  );
}
