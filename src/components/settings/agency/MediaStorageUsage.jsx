import { useCallback, useEffect, useState } from "react";
import { HardDrive, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { Page, PageHeader, Section, StatGrid, StatCard, EmptyState } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { SkeletonInline, SkeletonTable } from "@/components/ui/skeleton";
import { getStorageUsage, formatBytes } from "@/lib/agencyApi";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

/**
 * Real media usage from the `getStorageUsage` callable (MediaFile docs / Storage metadata).
 * Agency level: pass agencyId; sub-account level: pass accountId.
 */
export default function MediaStorageUsage({ agencyId, accountId, embedded = false }) {
  const { t } = useTranslation("settings");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await getStorageUsage(accountId ? { accountId } : { agencyId }));
    } catch (err) {
      setError(err.message || t("agency.media.load_failed"));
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
        <Section><EmptyState compact icon={HardDrive} title={t("agency.media.load_failed_title")} body={error} action={<Button size="sm" variant="outline" onClick={load}>{t("agency.media.try_again")}</Button>} /></Section>
      ) : (
        <>
          <StatGrid>
            <StatCard label={t("agency.media.storage_used")} value={loading ? <SkeletonInline className="w-20" /> : formatBytes(data?.totalBytes)} />
            <StatCard label={t("agency.media.files")} value={loading ? <SkeletonInline /> : formatNumber(data?.fileCount ?? 0)} />
            {!accountId && <StatCard label={t("agency.media.subs_with_files")} value={loading ? <SkeletonInline /> : subs.filter((s) => (s.files || 0) > 0).length} />}
          </StatGrid>

          <Section flush title={t("agency.media.by_type")}>
            {loading ? <SkeletonTable rows={4} cols={2} header={false} label={t("common:status.loading")} className="border-t border-line" /> : byType.length === 0 ? (
              <EmptyState compact icon={HardDrive} title={t("agency.media.empty_title")} body={t("agency.media.empty_body")} />
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {byType.map(([type, v]) => (
                  <li key={type} className="flex h-11 items-center justify-between px-5 text-[13px]">
                    <span className="capitalize text-ink-2">{type}</span>
                    <span className="tabular-nums text-ink-3">{formatBytes(typeBytes(v))}{typeFiles(v) != null ? ` · ${t("agency.media.file_count", { count: typeFiles(v), n: formatNumber(typeFiles(v)) })}` : ""}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {!accountId && (
            <Section flush title={t("agency.media.by_sub")}>
              {loading ? <SkeletonTable rows={5} cols={3} label={t("common:status.loading")} className="border-t border-line" /> : subs.length === 0 ? (
                <EmptyState compact icon={HardDrive} title={t("agency.media.no_subs_title")} body={t("agency.media.no_subs_body")} />
              ) : (
                <table className="w-full border-t border-line text-left">
                  <thead>
                    <tr className="border-b border-line">
                      <th scope="col" className="px-5 py-2 text-[12px] font-medium text-ink-3">{t("agency.media.col_sub")}</th>
                      <th scope="col" className="px-3 py-2 text-right text-[12px] font-medium text-ink-3">{t("agency.media.files")}</th>
                      <th scope="col" className="px-5 py-2 text-right text-[12px] font-medium text-ink-3">{t("agency.media.col_used")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {subs.map((s) => (
                      <tr key={s.id} className="h-11 border-b border-line last:border-0 hover:bg-surface-2">
                        <td className="px-5 text-[13px] text-ink"><Link to={`/account/${s.id}/media-storage`} className="hover:underline">{s.name || s.id}</Link></td>
                        <td className="px-3 text-right text-[12.5px] tabular-nums text-ink-3">{formatNumber(s.files || 0)}</td>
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
        title={t("agency.media.title")}
        description={t("agency.media.description")}
        actions={<Button size="sm" variant="outline" onClick={load} disabled={loading}><RefreshCw aria-hidden="true" className={loading ? "animate-spin" : undefined} /> {t("common:actions.refresh")}</Button>}
      />
      {body}
    </Page>
  );
}
