import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { HardDrive } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, StatGrid, StatCard, EmptyState } from "@/components/app/kit";
import { formatBytes, errorText } from "./api";
import { mediaCall } from "@/components/marketing/media/mediaApi";
import { UsageMeter } from "@/components/marketing/media/MediaParts";

/**
 * Real storage usage of this sub-account, computed server-side from MediaFile docs (mediaLibrary "usage"), with the
 * plan's Media Storage limit (billing plan limits.media_storage_gb; -1 = no limit) as a bar.
 */
export default function MediaStorageUsage({ accountId }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await mediaCall(accountId, "usage"));
    } catch (err) {
      setError(errorText(err, "Could not load storage usage."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [accountId]);

  if (loading) return <Section><p className="text-[13px] text-ink-3">Loading…</p></Section>;
  if (error) {
    return (
      <Section>
        <div className="flex items-center justify-between gap-4">
          <p role="alert" className="text-[13px] text-red-300">{error}</p>
          <Button variant="outline" size="sm" onClick={load}>Try Again</Button>
        </div>
      </Section>
    );
  }

  const byType = Object.entries(data?.byType || {})
    .map(([type, v]) => ({ type, bytes: typeof v === "number" ? v : Number(v?.bytes) || 0, files: typeof v === "number" ? null : Number(v?.files) || 0 }))
    .filter((t) => t.bytes > 0 || t.files > 0)
    .sort((a, b) => b.bytes - a.bytes);
  const total = Number(data?.totalBytes) || 0;

  return (
    <>
      <StatGrid>
        <StatCard label="Storage used" value={formatBytes(total)} hint={data?.limitBytes ? `of ${formatBytes(data.limitBytes)} on your plan` : "No limit on your plan"} />
        <StatCard label="Files" value={Number(data?.fileCount || 0).toLocaleString()} />
      </StatGrid>
      {data?.limitBytes ? (
        <Section><UsageMeter usedBytes={total} limitBytes={data.limitBytes} /></Section>
      ) : null}
      <Section
        flush
        title="By file type"
        actions={<Button variant="outline" size="sm" asChild><Link to={`/account/${accountId}/media-storage`}>Open Media Storage</Link></Button>}
      >
        {byType.length === 0 ? (
          <EmptyState icon={HardDrive} title="No files stored yet" body="Images, videos and documents you upload to Media Storage count toward this total." />
        ) : (
          <ul className="divide-y divide-line">
            {byType.map((t) => (
              <li key={t.type} className="px-5 py-3">
                <div className="flex items-center justify-between gap-4 text-[13px]">
                  <span className="capitalize text-ink">{t.type}</span>
                  <span className="tabular-nums text-ink-3">{formatBytes(t.bytes)}{t.files !== null ? ` · ${t.files.toLocaleString()} files` : ""}</span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden="true">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${total ? Math.max(2, Math.round((t.bytes / total) * 100)) : 0}%` }} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
