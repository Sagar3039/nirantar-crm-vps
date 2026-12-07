/**
 * Sub-account shell extras driven by the agency: white-label branding, custom menu links,
 * announcements (dismissible banner) and the platform maintenance banner.
 */
import { useEffect, useMemo, useState } from "react";
import { Megaphone, AlertTriangle, X } from "lucide-react";
import { readAgency, writeOwnProfile } from "@/lib/tenancyWrites";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { getPlatformStatus } from "./api";

const DISMISS_KEY = "nirantar_dismissed_announcements";

function readLocalDismissed() {
  try {
    const v = JSON.parse(localStorage.getItem(DISMISS_KEY) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Loads the agency doc (branding, links, announcements) and the public platform status. Never throws. */
export function useAgencyShell(agencyId) {
  const [agency, setAgency] = useState(null);
  const [platform, setPlatform] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setAgency(null);
    if (!agencyId) return undefined;
    readAgency(agencyId)
      .then((a) => { if (!cancelled) setAgency(a ? { id: agencyId, ...a } : null); })
      .catch(() => {}); // users invited from another agency cannot read it: fall back to defaults
    return () => { cancelled = true; };
  }, [agencyId]);

  useEffect(() => {
    let cancelled = false;
    getPlatformStatus()
      .then((s) => { if (!cancelled) setPlatform(s || null); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const branding = agency?.company_settings?.white_label || {};
  return { agency, branding, platform };
}

/** Custom menu links the agency shows inside sub-accounts. */
export function subAccountMenuLinks(agency, accountId) {
  const links = Array.isArray(agency?.custom_menu_links) ? agency.custom_menu_links : [];
  return links.filter((l) => {
    if (!l?.id || !l?.label || !l?.url) return false;
    if (!["sub_accounts", "both"].includes(l.show_in || "agency")) return false;
    const ids = Array.isArray(l.sub_account_ids) ? l.sub_account_ids : [];
    return ids.length === 0 || ids.includes(accountId);
  });
}

/** Active announcements addressed to this sub-account, newest first. */
export function activeAnnouncements(agency, accountId) {
  const list = Array.isArray(agency?.announcements) ? agency.announcements : [];
  return list
    .filter((a) => a?.id && a.active !== false && (a.audience === "all" || !a.audience || (Array.isArray(a.audience) && a.audience.includes(accountId))))
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
}

/** Dismissed announcement ids: the user's Users doc (synced across devices) plus a local fallback. */
export function useDismissedAnnouncements(user) {
  const [local, setLocal] = useState(readLocalDismissed);
  const dismissed = useMemo(
    () => new Set([...(Array.isArray(user?.dismissed_announcements) ? user.dismissed_announcements : []), ...local]),
    [user?.dismissed_announcements, local]
  );
  const dismiss = (id) => {
    const next = Array.from(new Set([...local, id])).slice(-100);
    setLocal(next);
    try { localStorage.setItem(DISMISS_KEY, JSON.stringify(next)); } catch { /* storage full or blocked */ }
    if (user?.uid) {
      const all = Array.from(new Set([...(Array.isArray(user?.dismissed_announcements) ? user.dismissed_announcements : []), ...next])).slice(-100);
      writeOwnProfile(user.uid, { dismissed_announcements: all }).catch(() => {});
    }
  };
  return { dismissed, dismiss };
}

export function MaintenanceBanner({ platform }) {
  const { t } = useTranslation("settings");
  if (!platform?.maintenanceMode) return null;
  return (
    <div role="status" className="flex flex-shrink-0 items-center gap-2.5 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-[13px] text-amber-200 sm:px-6">
      <AlertTriangle aria-hidden="true" className="h-4 w-4 flex-shrink-0 text-amber-400" />
      <p className="min-w-0">{platform.maintenanceMessage || t("subShell.maintenance_default")}</p>
    </div>
  );
}

export function AnnouncementBanner({ announcements, dismissed, onDismiss }) {
  const { t } = useTranslation("settings");
  const current = announcements.find((a) => !dismissed.has(a.id));
  if (!current) return null;
  const warn = current.tone === "warning";
  return (
    <div
      role="status"
      className={cn(
        "flex flex-shrink-0 items-start gap-2.5 border-b px-4 py-2.5 text-[13px] sm:px-6",
        warn ? "border-amber-500/25 bg-amber-500/10" : "border-line bg-surface-1"
      )}
    >
      <Megaphone aria-hidden="true" className={cn("mt-0.5 h-4 w-4 flex-shrink-0", warn ? "text-amber-400" : "text-ink-3")} />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-ink">{current.title}</p>
        {current.body && <p className="mt-0.5 whitespace-pre-line text-ink-2">{current.body}</p>}
      </div>
      <button
        type="button"
        aria-label={t("subShell.dismiss_announcement", { title: current.title })}
        onClick={() => onDismiss(current.id)}
        className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
      >
        <X aria-hidden="true" className="h-4 w-4" />
      </button>
    </div>
  );
}
