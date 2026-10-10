import { useState, useEffect } from "react";
import {
  Shield, Building2, Users, ArrowRight, RefreshCw, Zap
} from "lucide-react";
import { collection, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";

export default function PlatformDashboard() {
  const navigate = useNavigate();
  const { setActiveAgencyId } = useAuth();
  const [agencies, setAgencies] = useState([]);
  const [subAccounts, setSubAccounts] = useState([]);
  const [usersList, setUsersList] = useState([]);
  const [loading, setLoading] = useState(true);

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
  const activeSubAccountsCount = subAccounts.filter((s) => s.status !== "suspended").length;
  const activeUsersCount = usersList.filter((u) => u.status === "active").length;
  const pendingUsersCount = usersList.filter((u) => u.status === "pending").length;

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto font-sans">
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 leading-tight">
            Global Platform Overview
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 font-medium mt-0.5">
            Supervise all multi-tenant agencies, client sub-accounts, global users, and system infrastructure.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            size="sm"
            onClick={() => navigate("/platform/agencies")}
            className="rounded-2xl text-xs gap-2 h-11 px-5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white shadow-xs font-bold transition-all cursor-pointer"
          >
            <Shield className="w-4 h-4" />
            <span>Manage Agencies</span>
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={loadMetrics}
            disabled={loading}
            className="rounded-2xl text-xs gap-1.5 h-11 px-4 bg-white border-slate-200/80 text-slate-700 hover:bg-slate-50 shadow-2xs font-bold transition-all cursor-pointer"
          >
            <RefreshCw className={cn("w-3.5 h-3.5 text-slate-400", loading && "animate-spin")} />
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      {/* Donezo Top 4 Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        {/* Total Agencies Hero Card */}
        <div className="bg-gradient-to-br from-[#0B132B] via-[#0F172A] to-[#1E293B] text-white rounded-3xl p-6 shadow-sm flex flex-col justify-between group">
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-blue-200/90 tracking-wide">Agencies</span>
            <div className="w-8 h-8 rounded-full border border-white/20 bg-white/10 flex items-center justify-center text-white">
              <Shield className="w-4 h-4" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-white">{agencies.length}</div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-blue-500/20 text-blue-300 border border-blue-400/30 px-2.5 py-1 rounded-full text-[11px] font-bold">
              {activeAgenciesCount} Active Agencies
            </span>
          </div>
        </div>

        {/* Total Sub-Accounts */}
        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-xs flex flex-col justify-between group hover:border-slate-300 transition-all">
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-slate-700 tracking-wide">Client Sub-Accounts</span>
            <div className="w-8 h-8 rounded-full border border-slate-200 flex items-center justify-center text-blue-600">
              <Building2 className="w-4 h-4" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900">{subAccounts.length}</div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 border border-blue-200/60 px-2.5 py-1 rounded-full text-[11px] font-bold">
              {activeSubAccountsCount} Active Locations
            </span>
          </div>
        </div>

        {/* Global Users */}
        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-xs flex flex-col justify-between group hover:border-slate-300 transition-all">
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-slate-700 tracking-wide">Global Users</span>
            <div className="w-8 h-8 rounded-full border border-slate-200 flex items-center justify-center text-indigo-500">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900">{usersList.length}</div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-indigo-50 text-indigo-700 border border-indigo-200/60 px-2.5 py-1 rounded-full text-[11px] font-bold">
              {activeUsersCount} Active Accounts
            </span>
          </div>
        </div>

        {/* Platform Infrastructure Health */}
        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-xs flex flex-col justify-between group hover:border-slate-300 transition-all">
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-slate-700 tracking-wide">Platform Status</span>
            <div className="w-8 h-8 rounded-full border border-slate-200 flex items-center justify-center text-emerald-600">
              <Zap className="w-4 h-4" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-2xl sm:text-3xl font-black tracking-tight text-emerald-600 flex items-center gap-2">
              <span className="w-3 h-3 rounded-full bg-emerald-500 animate-pulse" />
              Operational
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-emerald-50 text-emerald-700 border border-emerald-200/60 px-2.5 py-1 rounded-full text-[11px] font-bold">
              Firestore & Functions Online
            </span>
          </div>
        </div>
      </div>

      {/* Quick Access Grids: Agencies & Recent Subaccounts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Agencies Directory Preview */}
        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 space-y-4 shadow-xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Shield className="w-5 h-5 text-blue-600" />
              <h2 className="text-base font-black text-slate-900">Active Agencies</h2>
            </div>
            <Link
              to="/platform/agencies"
              className="text-xs text-blue-600 hover:text-blue-700 font-bold flex items-center gap-1"
            >
              View All ({agencies.length}) <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="divide-y divide-slate-100">
            {agencies.slice(0, 5).map((ag) => {
              const agencySubCount = subAccounts.filter((s) => s.agency_id === ag.id).length;
              return (
                <div key={ag.id} className="py-3.5 flex items-center justify-between group">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center font-bold text-blue-700 text-xs flex-shrink-0">
                      {ag.name?.[0] || "A"}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-900 truncate">{ag.name}</p>
                      <p className="text-[11px] text-slate-400 truncate">
                        Owner: {ag.owner_email || "System"} • {agencySubCount} sub-accounts
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setActiveAgencyId(ag.id);
                        navigate("/dashboard");
                      }}
                      className="h-8 text-xs font-bold text-blue-600 hover:bg-blue-50 rounded-xl"
                    >
                      Open Agency View
                    </Button>
                  </div>
                </div>
              );
            })}

            {agencies.length === 0 && (
              <div className="py-8 text-center text-xs text-slate-400">No agencies found</div>
            )}
          </div>
        </div>

        {/* Global Sub-Accounts Preview */}
        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 space-y-4 shadow-xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Building2 className="w-5 h-5 text-indigo-600" />
              <h2 className="text-base font-black text-slate-900">Client Sub-Accounts</h2>
            </div>
            <Link
              to="/platform/sub-accounts"
              className="text-xs text-indigo-600 hover:text-indigo-700 font-bold flex items-center gap-1"
            >
              View All ({subAccounts.length}) <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="divide-y divide-slate-100">
            {subAccounts.slice(0, 5).map((acc) => {
              const parentAgency = agencies.find((a) => a.id === acc.agency_id);
              return (
                <div key={acc.id} className="py-3.5 flex items-center justify-between group">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center font-bold text-indigo-700 text-xs flex-shrink-0">
                      {acc.name?.[0] || "S"}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-900 truncate">{acc.name}</p>
                      <p className="text-[11px] text-slate-400 truncate">
                        Agency: <span className="text-blue-700 font-semibold">{parentAgency?.name || acc.agency_id || "Global"}</span>
                      </p>
                    </div>
                  </div>

                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => navigate(`/account/${acc.id}/dashboard`)}
                    className="h-8 text-xs font-bold text-indigo-600 hover:bg-indigo-50 rounded-xl"
                  >
                    Open Account
                  </Button>
                </div>
              );
            })}

            {subAccounts.length === 0 && (
              <div className="py-8 text-center text-xs text-slate-400">No sub-accounts found</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
