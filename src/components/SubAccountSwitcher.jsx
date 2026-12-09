import { useState, useEffect, useRef } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { ChevronDown, ChevronUp, Building2, Check, Search, CornerUpLeft, Home, X, Plus, Globe } from "lucide-react";
import { cn } from "@/lib/utils";
import { getMe } from "@/lib/tenancyApi";
import { useAuth } from "@/lib/AuthContext";
import { industryOf } from "@/utils/businessTypes";
import { switchSubAccountPath } from "@/lib/subAccountSwitchPath";
import { sectionAccessIn } from "@/lib/subAccountSwitchAccess";
import { useTranslation } from "@/i18n/react";

/**
 * `openAccount`: the sub-account whose pages are open (SubAccountLayout already loaded it). Shown as the current one
 * even when the switcher's list leaves it out (a platform admin's list is the active agency's sub-accounts), so a
 * sub-account page never reads "Agency View".
 */
export default function SubAccountSwitcher({ collapsed, openAccount = null }) {
  const { t } = useTranslation("shell");
  const { user } = useAuth();
  const [accounts, setAccounts] = useState([]);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState(null);
  const ref = useRef(null);
  const navigate = useNavigate();
  const location = useLocation();
  const { accountId } = useParams();

  const isPlatformAdmin = Boolean(user?.isPlatformAdmin);
  const isAgencyOwner = Boolean(user?.isAgencyOwner);
  const userAgencyId = user?.agency_id || null;
  const hasAgencyAccess = isPlatformAdmin || isAgencyOwner;
  // Every sub-account the person holds a role in, whichever agency it belongs to (one person, several roles).
  const assignedIds = Array.from(new Set([
    ...(Array.isArray(user?.assigned_subaccounts) ? user.assigned_subaccounts : []),
    ...Object.keys(user?.subaccount_access || {}).filter((id) => user.subaccount_access[id]?.status !== "suspended"),
  ]));

  useEffect(() => {
    let isMounted = true;
    const fetchAccounts = async () => {
      try {
        // GET /v1/me returns the switcher list, already filtered by the access rule (server/src/routes/tenancy.js).
        const me = await getMe({ agencyId: isPlatformAdmin ? user?.activeAgencyId || null : null });
        if (isMounted) setAccounts(Array.isArray(me.subAccounts) ? me.subAccounts : []);
      } catch (err) {
        console.warn("Error fetching accounts in switcher:", err);
        if (isMounted) setAccounts([]);
      }
    };

    fetchAccounts();
    return () => {
      isMounted = false;
    };
  }, [isPlatformAdmin, isAgencyOwner, userAgencyId, user?.activeAgencyId, JSON.stringify(assignedIds)]);

  const accessibleAccounts = accounts.filter((a) => {
    if (isPlatformAdmin) return true;
    if (isAgencyOwner && userAgencyId && a.agency_id === userAgencyId) return true;
    if (assignedIds.includes(a.id)) return true;
    if (user?.uid && a.owner_uid === user.uid) return true;
    const cleanUserEmail = user?.email?.toLowerCase().trim();
    if (cleanUserEmail && (a.owner_email?.toLowerCase() === cleanUserEmail || a.email?.toLowerCase() === cleanUserEmail)) return true;
    return false;
  });

  useEffect(() => {
    if (accountId && accessibleAccounts.length > 0) {
      setCurrent(accessibleAccounts.find((a) => a.id === accountId) || (openAccount?.id === accountId ? openAccount : null));
    } else {
      setCurrent(accountId && openAccount?.id === accountId ? openAccount : null);
    }
  }, [accountId, accessibleAccounts, openAccount]);

  useEffect(() => {
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const selectAccount = (acc) => {
    setOpen(false);
    setSearch("");
    // Stay in the same section (Contacts in A -> Contacts in B); a record of A, or a section B can't open, lands on
    // the section's list / B's dashboard (src/lib/subAccountSwitchPath.js). From agency views: B's dashboard.
    navigate(switchSubAccountPath(location, acc.id, sectionAccessIn(user, acc)));
  };

  const goAgency = () => {
    if (!hasAgencyAccess) return;
    setOpen(false);
    setSearch("");
    setCurrent(null);
    navigate("/dashboard");
  };

  const goPlatform = () => {
    if (!isPlatformAdmin) return;
    setOpen(false);
    setSearch("");
    setCurrent(null);
    navigate("/platform/dashboard");
  };

  const filtered = accessibleAccounts.filter((a) => {
    const q = search.toLowerCase().trim();
    if (!q) return true;
    return (
      a.name?.toLowerCase().includes(q) ||
      a.city?.toLowerCase().includes(q) ||
      a.address?.toLowerCase().includes(q)
    );
  });

  const locationLabel = (a) => {
    const parts = [a.city, a.country].filter(Boolean);
    if (parts.length) return parts.join(", ");
    // Industry in words (an old onboarding id such as "marketing_agency" is translated), never a raw stored value.
    return a.address || industryOf(a) || t("switcher.sub_account");
  };

  const initial = (name, fallback = "A") => (name?.[0] || fallback).toUpperCase();

  // Floating account picker, shared by the collapsed and expanded sidebar.
  const panel = open && (
    <div
      role="dialog"
      aria-label={t("switcher.switch_account")}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } }}
      className={cn(
        "absolute left-full top-0 z-50 ml-2 overflow-hidden rounded-xl border border-line-2 bg-surface-1 text-ink shadow-[0_16px_48px_var(--shade-50)] animate-in fade-in-0 zoom-in-95 duration-100",
        collapsed ? "w-80" : "w-[340px] max-md:left-0 max-md:top-full max-md:ml-0 max-md:mt-1 max-md:w-full"
      )}
    >
      {/* Search */}
      <div className="border-b border-line p-2">
        <div className="flex h-8 items-center gap-2 rounded-lg border border-line bg-surface-2 px-2.5 focus-within:border-line-2">
          <Search aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("switcher.search_placeholder")}
            aria-label={t("switcher.search_label")}
            className="w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-4"
            autoFocus
          />
          {search && (
            <button aria-label={t("common:search.clear")} type="button" onClick={() => setSearch("")} className="grid h-5 w-5 place-items-center rounded text-ink-4 hover:text-ink-2">
              <X aria-hidden="true" className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* View jumps */}
      {(isPlatformAdmin || hasAgencyAccess) && (
        <div className="space-y-0.5 border-b border-line p-1">
          {isPlatformAdmin && (
            <button
              type="button"
              onClick={goPlatform}
              className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
            >
              <Globe aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
              {t("switcher.to_platform")}
            </button>
          )}
          {hasAgencyAccess && (
            <button
              type="button"
              onClick={goAgency}
              className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
            >
              <CornerUpLeft aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
              {t("switcher.to_agency")}
            </button>
          )}
        </div>
      )}

      {/* Account list */}
      <p className="eyebrow px-3.5 pb-1 pt-2.5">{hasAgencyAccess ? t("switcher.all_accounts") : t("switcher.assigned_accounts")}</p>
      <div className={cn("space-y-0.5 overflow-y-auto px-1 pb-1", collapsed ? "max-h-64" : "max-h-80")}>
        {filtered.map((acc) => {
          const isActive = current?.id === acc.id;
          return (
            <div
              key={acc.id}
              className={cn(
                "group/acc flex items-center rounded-md transition-colors",
                isActive ? "bg-surface-3" : "hover:bg-surface-2"
              )}
            >
              <button
                type="button"
                onClick={() => selectAccount(acc)}
                aria-current={isActive ? "true" : undefined}
                className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left"
              >
                <span className="grid h-6 w-6 flex-shrink-0 place-items-center rounded-md bg-surface-4 text-[11px] font-semibold text-ink-2 ring-1 ring-line-2">
                  {initial(acc.name)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-ink">{acc.name}</span>
                  <span className="block truncate text-[11.5px] text-ink-3">
                    {locationLabel(acc)}
                  </span>
                </span>
                {isActive && <Check aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-blue-400" />}
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); navigate(`/account/${acc.id}/dashboard`); }}
                className="mr-1 grid h-7 w-7 flex-shrink-0 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-4 hover:text-ink-2"
                title={t("switcher.open_dashboard")}
                aria-label={t("switcher.open_account_dashboard", { name: acc.name })}
              >
                <Home aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
        {filtered.length === 0 && (
          <p className="px-3 py-6 text-center text-[13px] text-ink-3">{t("switcher.no_match")}</p>
        )}
      </div>

      {/* Create account footer */}
      {hasAgencyAccess && (
        <div className="border-t border-line p-1">
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              navigate("/sub-accounts");
            }}
            className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
          >
            <Plus aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
            {t("switcher.create")}
          </button>
        </div>
      )}
    </div>
  );

  // ---- Collapsed: icon trigger, panel opens to the right ----
  if (collapsed) {
    return (
      <div ref={ref} className="relative flex justify-center font-sans">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-label={current ? t("switcher.current_account", { name: current.name }) : t("switcher.switch_account")}
          className="grid h-8 w-8 place-items-center rounded-lg border border-line bg-surface-2 text-ink-2 transition-colors hover:border-line-2 hover:bg-surface-3"
          title={current ? current.name : isPlatformAdmin ? t("switcher.platform_view") : hasAgencyAccess ? t("switcher.agency_view") : t("switcher.select")}
        >
          {current ? (
            <span className="text-[12px] font-semibold">{initial(current.name, "S")}</span>
          ) : isPlatformAdmin ? (
            <Globe aria-hidden="true" className="h-4 w-4 text-ink-3" />
          ) : (
            <Building2 aria-hidden="true" className="h-4 w-4 text-ink-3" />
          )}
        </button>
        {panel}
      </div>
    );
  }

  // ---- Expanded ----
  return (
    <div ref={ref} className="relative font-sans">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="group flex h-11 w-full items-center gap-2.5 rounded-lg border border-line bg-surface-2 px-2.5 text-left transition-colors hover:border-line-2 hover:bg-surface-3"
      >
        <span className="grid h-6 w-6 flex-shrink-0 place-items-center rounded-md bg-surface-4 text-[11px] font-semibold text-ink ring-1 ring-line-2">
          {current ? initial(current.name) : <Building2 aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium leading-4 text-ink">
            {current ? current.name : hasAgencyAccess ? t("switcher.agency_view") : t("switcher.select")}
          </span>
          <span className="block truncate text-[11.5px] leading-4 text-ink-3">
            {current ? locationLabel(current) : hasAgencyAccess ? t("switcher.all_client_accounts") : t("switcher.your_assigned")}
          </span>
        </span>
        {open ? (
          <ChevronUp aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" />
        ) : (
          <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" />
        )}
      </button>
      {panel}
    </div>
  );
}
