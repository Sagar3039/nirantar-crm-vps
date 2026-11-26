import { useState, useEffect } from "react";
import {
  Shield, Building2, Users, ArrowRight, RefreshCw, Zap
} from "lucide-react";
import { collection, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { getPlatformStatus } from "@/lib/agencyApi";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { Page, PageHeader, Section, StatCard, StatGrid, EmptyState } from "@/components/app/kit";
import { isActiveSubAccount } from "@/lib/subAccountScope";

export default function PlatformDashboard() {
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
        getDocs(collection(db, "Agency")).catch(() => ({ docs: [] })),
        getDocs(collection(db, "SubAccount")).catch(() => ({ docs: [] })),
        getDocs(collection(db, "Users")).catch(() => ({ docs: [] })),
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

  const avatar = (name, fallback) => (
    <span className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-md bg-surface-3 text-[11px] font-semibold text-ink-2 ring-1 ring-line-2">
      {(name?.[0] || fallback).toUpperCase()}
    </span>
  );

  return (
    <Page>
      <PageHeader
        title="Platform Overview"
        description="Every agency, client sub-account and user on the platform."
        actions={
          <>
            <Button
              variant="ghost"
              size="icon"
              onClick={loadMetrics}
              disabled={loading}
              aria-label="Refresh"
              title="Refresh"
              className="h-8 w-8 text-ink-3"
            >
              <RefreshCw className={cn(loading && "animate-spin")} aria-hidden="true" />
            </Button>
            <Button size="sm" onClick={() => navigate("/platform/agencies")}>
              <Shield aria-hidden="true" />
              Manage Agencies
            </Button>
          </>
        }
      />

      <StatGrid>
        <StatCard
          label="Agencies"
          value={agencies.length}
          hint={`${activeAgenciesCount} active · ${suspendedAgenciesCount} suspended`}
          icon={Shield}
          to="/platform/agencies"
        />
        <StatCard
          label="Sub-Accounts"
          value={subAccounts.length}
          hint={`${activeSubAccountsCount} active`}
          icon={Building2}
          to="/platform/sub-accounts"
        />
        <StatCard
          label="Users"
          value={usersList.length}
          hint={`${activeUsersCount} active · ${pendingUsersCount} pending`}
          icon={Users}
          to="/platform/users"
        />
        <StatCard
          label="Platform Status"
          value={platformStatus === null ? "…" : platformStatus.maintenanceMode
            ? <span className="flex items-center gap-2 text-amber-300"><span aria-hidden="true" className="h-2 w-2 rounded-full bg-amber-400" />Maintenance</span>
            : <span className="flex items-center gap-2 text-emerald-300"><span aria-hidden="true" className="h-2 w-2 rounded-full bg-emerald-400" />Open</span>}
          hint={platformStatus?.allowSelfRegistration === false ? "New agency sign-ups are closed" : "New agency sign-ups are open"}
          to="/platform/settings?section=access"
          icon={Zap}
        />
      </StatGrid>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Section
          title="Agencies"
          flush
          actions={
            <Link to="/platform/agencies" className="flex items-center gap-1 text-[12.5px] font-medium text-ink-3 transition-colors hover:text-ink">
              View All ({agencies.length}) <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
        >
          {agencies.length === 0 ? (
            <EmptyState compact icon={Shield} title="No agencies yet" body="Agencies appear here once they sign up." />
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
                        {ag.owner_email || "System"} · {agencySubCount} sub-accounts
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
                      Open Agency
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section
          title="Sub-Accounts"
          flush
          actions={
            <Link to="/platform/sub-accounts" className="flex items-center gap-1 text-[12.5px] font-medium text-ink-3 transition-colors hover:text-ink">
              View All ({subAccounts.length}) <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
        >
          {subAccounts.length === 0 ? (
            <EmptyState compact icon={Building2} title="No sub-accounts yet" body="Sub-accounts appear here once agencies create them." />
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {subAccounts.slice(0, 5).map((acc) => {
                const parentAgency = agencies.find((a) => a.id === acc.agency_id);
                return (
                  <li key={acc.id} className="flex items-center gap-3 px-5 py-2.5">
                    {avatar(acc.name, "S")}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-medium text-ink">{acc.name}</p>
                      <p className="truncate text-[12px] text-ink-3">{parentAgency?.name || acc.agency_id || "No agency"}</p>
                    </div>
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => navigate(`/account/${acc.id}/dashboard`)}>
                      Open Account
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
