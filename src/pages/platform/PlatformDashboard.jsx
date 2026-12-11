import { useState, useEffect } from "react";
import { listAgencyDocs, listSubAccountDocs, listUserDocs, docsSnap } from "@/lib/tenancyApi";
import {
  Shield, Building2, Users, ArrowRight, RefreshCw, Zap
} from "lucide-react";
import { getPlatformStatus } from "@/lib/agencyApi";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { Page, PageHeader, Section, StatCard, StatGrid, EmptyState } from "@/components/app/kit";
import { SkeletonInline, SkeletonList } from "@/components/ui/skeleton";
import { isActiveSubAccount } from "@/lib/subAccountScope";
import { useTranslation } from "@/i18n/react";

export default function PlatformDashboard() {
  const { t } = useTranslation("platform");
  const navigate = useNavigate();
  const { setActiveAgencyId } = useAuth();
  const [agencies, setAgencies] = useState([]);
  const [subAccounts, setSubAccounts] = useState([]);
  const [usersList, setUsersList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [platformStatus, setPlatformStatus] = useState(null);

  useEffect(() => {
    getPlatformStatus()
      .then(setPlatformStatus)
      .catch(() => setPlatformStatus({ maintenanceMode: false, allowSelfRegistration: true }));
  }, []);

  const loadMetrics = async () => {
    setLoading(true);
    try {
      const [agSnap, subSnap, uSnap] = await Promise.all([
        listAgencyDocs().then(docsSnap).catch(() => ({ docs: [] })),
        listSubAccountDocs().then(docsSnap).catch(() => ({ docs: [] })),
        listUserDocs().then(docsSnap).catch(() => ({ docs: [] })),
      ]);

      setAgencies((agSnap.docs || []).map((d) => ({ id: d.id, ...d.data() })));
      setSubAccounts((subSnap.docs || []).map((d) => ({ id: d.id, ...d.data() })));
      setUsersList((uSnap.docs || []).map((d) => ({ id: d.id, ...d.data() })));
    } catch (err) {
      console.error("Error loading platform metrics:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMetrics();
  }, []);

  const activeAgenciesCount = agencies.filter((a) => a.status !== "suspended").length;
  const suspendedAgenciesCount = agencies.filter((a) => a.status === "suspended").length;
  // Paused and scheduled-for-deletion accounts (lifecycle_status) are not active either.
  const activeSubAccountsCount = subAccounts.filter(isActiveSubAccount).length;
  const activeUsersCount = usersList.filter((u) => u.status === "active").length;
  const pendingUsersCount = usersList.filter((u) => u.status === "pending").length;

  const waiting = loading && !(agencies.length || subAccounts.length || usersList.length); // nothing has come yet: grey instead of zeros

  const avatar = (name, fallback) => (
    <span className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-md bg-surface-3 text-[11px] font-semibold text-ink-2 ring-1 ring-line-2">
      {(name?.[0] || fallback).toUpperCase()}
    </span>
  );

  return (
    <Page>
      <PageHeader
        title={t("dashboard.title")}
        description={t("dashboard.description")}
        actions={
          <>
            <Button
              variant="ghost"
              size="icon"
              onClick={loadMetrics}
              disabled={loading}
              aria-label={t("common:actions.refresh")}
              title={t("common:actions.refresh")}
              className="h-8 w-8 text-ink-3"
            >
              <RefreshCw className={cn(loading && "animate-spin")} aria-hidden="true" />
            </Button>
            <Button size="sm" onClick={() => navigate("/platform/agencies")}>
              <Shield aria-hidden="true" />
              {t("dashboard.manage_agencies")}
            </Button>
          </>
        }
      />

      <StatGrid>
        <StatCard
          label={t("dashboard.stats.agencies")}
          value={waiting ? <SkeletonInline /> : agencies.length}
          hint={waiting ? <SkeletonInline className="w-32" /> : t("dashboard.stats.agencies_hint", { active: activeAgenciesCount, suspended: suspendedAgenciesCount })}
          icon={Shield}
          to="/platform/agencies"
        />
        <StatCard
          label={t("dashboard.stats.subaccounts")}
          value={waiting ? <SkeletonInline /> : subAccounts.length}
          hint={waiting ? <SkeletonInline className="w-20" /> : t("dashboard.stats.subaccounts_hint", { active: activeSubAccountsCount })}
          icon={Building2}
          to="/platform/sub-accounts"
        />
        <StatCard
          label={t("dashboard.stats.users")}
          value={waiting ? <SkeletonInline /> : usersList.length}
          hint={waiting ? <SkeletonInline className="w-32" /> : t("dashboard.stats.users_hint", { active: activeUsersCount, pending: pendingUsersCount })}
          icon={Users}
          to="/platform/users"
        />
        <StatCard
          label={t("dashboard.stats.status")}
          value={platformStatus === null ? <SkeletonInline className="w-24" /> : platformStatus.maintenanceMode
            ? <span className="flex items-center gap-2 text-amber-300"><span aria-hidden="true" className="h-2 w-2 rounded-full bg-amber-400" />{t("dashboard.stats.maintenance")}</span>
            : <span className="flex items-center gap-2 text-emerald-300"><span aria-hidden="true" className="h-2 w-2 rounded-full bg-emerald-400" />{t("dashboard.stats.open")}</span>}
          hint={platformStatus === null ? <SkeletonInline className="w-28" /> : platformStatus.allowSelfRegistration === false ? t("dashboard.stats.signups_closed") : t("dashboard.stats.signups_open")}
          to="/platform/settings?section=access"
          icon={Zap}
        />
      </StatGrid>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Section
          title={t("dashboard.stats.agencies")}
          flush
          actions={
            <Link to="/platform/agencies" className="flex items-center gap-1 text-[12.5px] font-medium text-ink-3 transition-colors hover:text-ink">
              {t("dashboard.view_all", { count: agencies.length })} <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
        >
          {waiting ? (
            <SkeletonList rows={5} dense avatar="square" className="border-t border-line" label={t("common:status.loading")} />
          ) : agencies.length === 0 ? (
            <EmptyState compact icon={Shield} title={t("dashboard.agencies_empty.title")} body={t("dashboard.agencies_empty.body")} />
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {agencies.slice(0, 5).map((ag) => {
                const agencySubCount = subAccounts.filter((s) => s.agency_id === ag.id).length;
                return (
                  <li key={ag.id} className="flex items-center gap-3 px-5 py-2.5">
                    {avatar(ag.name, "A")}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-medium text-ink">{ag.name}</p>
                      <p className="truncate text-[12px] text-ink-3">
                        {t("dashboard.agency_line", { owner: ag.owner_email || t("dashboard.system"), count: agencySubCount })}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7"
                      onClick={() => {
                        setActiveAgencyId(ag.id);
                        navigate("/dashboard");
                      }}
                    >
                      {t("dashboard.open_agency")}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section
          title={t("dashboard.stats.subaccounts")}
          flush
          actions={
            <Link to="/platform/sub-accounts" className="flex items-center gap-1 text-[12.5px] font-medium text-ink-3 transition-colors hover:text-ink">
              {t("dashboard.view_all", { count: subAccounts.length })} <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
        >
          {waiting ? (
            <SkeletonList rows={5} dense avatar="square" className="border-t border-line" label={t("common:status.loading")} />
          ) : subAccounts.length === 0 ? (
            <EmptyState compact icon={Building2} title={t("dashboard.subaccounts_empty.title")} body={t("dashboard.subaccounts_empty.body")} />
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {subAccounts.slice(0, 5).map((acc) => {
                const parentAgency = agencies.find((a) => a.id === acc.agency_id);
                return (
                  <li key={acc.id} className="flex items-center gap-3 px-5 py-2.5">
                    {avatar(acc.name, "S")}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-medium text-ink">{acc.name}</p>
                      <p className="truncate text-[12px] text-ink-3">{parentAgency?.name || acc.agency_id || t("dashboard.no_agency")}</p>
                    </div>
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => navigate(`/account/${acc.id}/dashboard`)}>
                      {t("dashboard.open_account")}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      </div>
    </Page>
  );
}
