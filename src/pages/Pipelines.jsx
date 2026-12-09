import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import PipelineBoard from "@/components/pipeline/PipelineBoard";
import { NativeSelect } from "@/components/app/kit";
import { listScoped } from "@/lib/tenantScope";
import { useTranslation } from "@/i18n/react";

/**
 * Agency-level pipelines. Opportunities and pipelines always belong to one sub-account, so the
 * agency view asks which sub-account to open (kept in ?account=) instead of writing tenant-less data.
 */
export default function Pipelines() {
  const { t } = useTranslation("pages");
  const [searchParams, setSearchParams] = useSearchParams();
  const [subAccounts, setSubAccounts] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const selected = searchParams.get("account") || "";

  useEffect(() => {
    let cancelled = false;
    listScoped("SubAccount")
      .then((list) => {
        if (cancelled) return;
        const sorted = (list || []).sort((a, b) => String(a.name || a.business_name || "").localeCompare(String(b.name || b.business_name || "")));
        setSubAccounts(sorted);
        setLoaded(true);
        if (!searchParams.get("account") && sorted.length === 1) {
          setSearchParams({ account: sorted[0].id }, { replace: true });
        }
      })
      .catch(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const picker = (
    <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-3">
      <span className="sr-only sm:not-sr-only">{t("agency.pipelines.account")}</span>
      <NativeSelect
        size="sm"
        className="w-56"
        aria-label={t("agency.pipelines.account")}
        value={selected}
        onChange={(e) => setSearchParams(e.target.value ? { account: e.target.value } : {})}
        disabled={!loaded}
      >
        <option value="">{loaded ? (subAccounts.length ? t("agency.pipelines.choose") : t("agency.pipelines.none")) : t("common:status.loading")}</option>
        {subAccounts.map((s) => (
          <option key={s.id} value={s.id}>{s.name || s.business_name || s.id}</option>
        ))}
      </NativeSelect>
    </label>
  );

  return (
    <PipelineBoard
      key={selected || "none"}
      accountId={selected || null}
      title={t("agency.pipelines.title")}
      accountPicker={picker}
    />
  );
}
