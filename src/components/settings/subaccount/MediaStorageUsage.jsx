import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { HardDrive } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonStats, SkeletonTable } from "@/components/ui/skeleton";
import { Section, StatGrid, StatCard, EmptyState } from "@/components/app/kit";
import { formatBytes, errorText } from "./api";
import { mediaCall } from "@/components/marketing/media/mediaApi";
import { UsageMeter } from "@/components/marketing/media/MediaParts";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

/**
 * Real storage usage of this sub-account, computed server-side from MediaFile docs (mediaLibrary "usage"), with the
 * plan's Media Storage limit (billing plan limits.media_storage_gb; -1 = no limit) as a bar.
 */
export default function MediaStorageUsage({ accountId }) {
  const { t } = useTranslation("settings");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await mediaCall(accountId, "usage"));
    } catch (err) {
      setError(errorText(err, t("subMedia.load_failed")));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [accountId]);

  if (loading) {
    return (
      <>
        <SkeletonStats count={2} label={t("common:status.loading")} />
        <Section flush title={t("subMedia.by_type")}><SkeletonTable rows={4} cols={2} header={false} label={t("common:status.loading")} /></Section>
      </>
    );
  }
  if (error) {
    return (
      <Section>
        <div className="flex items-center justify-between gap-4">
          <p role="alert" className="text-[13px] text-red-300">{error}</p>
          <Button variant="outline" size="sm" onClick={load}>{t("subMedia.try_again")}</Button>
        </div>
      </Section>
    );
  }

  const byType = Object.entries(data?.byType || {})
    .map(([type, v]) => ({ type, bytes: typeof v === "number" ? v : Number(v?.bytes) || 0, files: typeof v === "number" ? null : Number(v?.files) || 0 }))
    .filter((ft) => ft.bytes > 0 || ft.files > 0)
    .sort((a, b) => b.bytes - a.bytes);
  const total = Number(data?.totalBytes) || 0;

  return (
    <>
      <StatGrid>
        <StatCard label={t("subMedia.storage_used")} value={formatBytes(total)} hint={data?.limitBytes ? t("subMedia.of_limit", { limit: formatBytes(data.limitBytes) }) : t("subMedia.no_limit")} />
        <StatCard label={t("subMedia.files")} value={formatNumber(Number(data?.fileCount || 0))} />
      </StatGrid>
      {data?.limitBytes ? (
        <Section><UsageMeter usedBytes={total} limitBytes={data.limitBytes} /></Section>
      ) : null}
      <Section
        flush
        title={t("subMedia.by_type")}
        actions={<Button variant="outline" size="sm" asChild><Link to={`/account/${accountId}/media-storage`}>{t("subMedia.open_media")}</Link></Button>}
      >
        {byType.length === 0 ? (
          <EmptyState icon={HardDrive} title={t("subMedia.empty_title")} body={t("subMedia.empty_body")} />
        ) : (
          <ul className="divide-y divide-line">
            {byType.map((ft) => (
              <li key={ft.type} className="px-5 py-3">
                <div className="flex items-center justify-between gap-4 text-[13px]">
                  <span className="capitalize text-ink">{ft.type}</span>
                  <span className="tabular-nums text-ink-3">{formatBytes(ft.bytes)}{ft.files !== null ? ` · ${t("subMedia.file_count", { count: ft.files, n: formatNumber(ft.files) })}` : ""}</span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden="true">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${total ? Math.max(2, Math.round((ft.bytes / total) * 100)) : 0}%` }} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
