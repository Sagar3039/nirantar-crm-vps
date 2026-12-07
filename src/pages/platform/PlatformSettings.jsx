import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CornerDownLeft, SearchX } from "lucide-react";
import { Page, PageHeader, SearchInput } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import useAbandonGuard from "@/components/import/useAbandonGuard";
import { DirtyContext, LoadError, LoadingRows, useDirtyRegistry } from "@/components/platform/settings/parts";
import { usePlatformConfig } from "@/components/platform/settings/usePlatformConfig";
import { DEFAULT_SECTION, groupedSections, groupsList, searchSections, sectionFromParam, sectionsList } from "@/lib/platformSettingsModel";
import OverviewSection from "@/components/platform/settings/OverviewSection";
import AccessSection from "@/components/platform/settings/AccessSection";
import SupportSection from "@/components/platform/settings/SupportSection";
import LegalSection from "@/components/platform/settings/LegalSection";
import AgencyDefaultsSection from "@/components/platform/settings/AgencyDefaultsSection";
import SmsSection from "@/components/platform/settings/SmsSection";
import PaymentsSection from "@/components/platform/settings/PaymentsSection";
import ChangeHistorySection from "@/components/platform/settings/ChangeHistorySection";
import SystemWorkflowsSection from "@/components/platform/settings/SystemWorkflowsSection";
import BroadcastsSection from "@/components/platform/settings/BroadcastsSection";
import DeliveryLogSection from "@/components/platform/settings/DeliveryLogSection";
import PlatformEmailSettings from "@/components/platform/PlatformEmailSettings";
import MetaConnectAppSettings from "@/components/settings/integrations/MetaConnectAppSettings";
import WhatsAppPlatformSettings from "@/components/settings/integrations/WhatsAppPlatformSettings";
import LeadAdsAppSettings from "@/components/settings/integrations/LeadAdsAppSettings";
import SocialAppsSettings from "@/components/settings/integrations/SocialAppsSettings";
import MediaAppsSettings from "@/components/settings/integrations/MediaAppsSettings";
import PlatformTaxProfile from "@/components/billing/PlatformTaxProfile";
import { Trans, useTranslation } from "@/i18n/react";

/** Sections that keep their data in SystemSettings/platform_config (loaded once for the page). */
const CONFIG_SECTIONS = new Set(["access", "legal", "support"]);

/**
 * Platform Settings: everything the platform owner sets up, one section at a time, with a grouped menu and a search box
 * (?section=<id> deep-links each one). The Overview shows the health of every service. Sections keep their own forms and
 * saves; unsaved changes are asked about before switching section or leaving the page.
 *   platform_config sections   SystemSettings/platform_config (usePlatformConfig): sign-ups, legal links, support;
 *                              read again and enforced by the server (functions/src/agency/platform.js, support/model.js)
 *   service sections           their own callables (platformHealth, platformEmail, getTwilioStatus, metaAppStatus,
 *                              whatsapp, leadAds, socialPlanner, mediaLibrary, billing); secrets are write-only and never come back
 */
export default function PlatformSettings() {
  const { t } = useTranslation("platform");
  const { t: tm } = useTranslation("settings"); // section labels: settings:platformModel.*
  const sections = useMemo(() => sectionsList(tm), [tm]);
  const menuGroups = useMemo(() => groupsList(tm), [tm]);
  const [params, setParams] = useSearchParams();
  const active = sectionFromParam(params.get("section") || params.get("tab"));
  const [query, setQuery] = useState("");
  const registry = useDirtyRegistry();
  const config = usePlatformConfig();
  const mainRef = useRef(null);
  const { confirmLeave } = useAbandonGuard({
    active: registry.any,
    title: t("settings.leave.title"),
    description: t("settings.leave.description"),
    confirmText: t("settings.leave.confirm"),
    cancelText: t("settings.leave.cancel"),
  });

  const found = useMemo(() => searchSections(query, sections), [query, sections]);
  const groups = useMemo(() => groupedSections(found, menuGroups), [found, menuGroups]);
  const current = sections.find((s) => s.id === active) || sections.find((s) => s.id === DEFAULT_SECTION);

  const open = useCallback(async (id, { focus = true } = {}) => {
    if (id === active) return;
    if (registry.any && !(await confirmLeave())) return;
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.delete("tab");
      if (id === DEFAULT_SECTION) next.delete("section"); else next.set("section", id);
      return next;
    }, { replace: false });
    if (focus) requestAnimationFrame(() => mainRef.current?.focus({ preventScroll: false }));
  }, [active, registry.any, confirmLeave, setParams]);

  useEffect(() => { document.title = t("settings.document_title", { section: current.label }); }, [current.label, t]);

  const onSearchKey = (e) => {
    if (e.key === "Enter" && found[0]) { e.preventDefault(); open(found[0].id); setQuery(""); }
    if (e.key === "Escape") setQuery("");
  };

  const sectionBody = () => {
    if (CONFIG_SECTIONS.has(active)) {
      if (config.error) return <div className="panel"><LoadError message={config.error} onRetry={config.reload} /></div>;
      if (config.loading || !config.data) return <div className="panel"><LoadingRows /></div>;
    }
    switch (active) {
      case "overview": return <OverviewSection onOpen={open} />;
      case "access": return <AccessSection config={config} />;
      case "legal": return <LegalSection config={config} />;
      case "support": return <SupportSection config={config} />;
      case "defaults": return <AgencyDefaultsSection onOpen={open} />;
      case "email": return <PlatformEmailSettings />;
      case "sms": return <SmsSection config={config} />;
      case "whatsapp": return <WhatsAppPlatformSettings />;
      case "system-workflows": return <SystemWorkflowsSection />;
      case "broadcasts": return <BroadcastsSection />;
      case "delivery-log": return <DeliveryLogSection />;
      case "meta": return <MetaConnectAppSettings />;
      case "lead-ads": return <LeadAdsAppSettings />;
      case "social": return <SocialAppsSettings />;
      case "media": return <MediaAppsSettings />;
      case "payments": return <PaymentsSection />;
      case "gst": return <PlatformTaxProfile />;
      case "history": return <ChangeHistorySection />;
      default: return null;
    }
  };

  return (
    <DirtyContext.Provider value={registry}>
      <Page width="wide">
        <PageHeader
          title={t("settings.title")}
          description={t("settings.description")}
        />

        <div className="grid gap-6 lg:grid-cols-[236px_minmax(0,1fr)] lg:gap-8">
          {/* Section menu: a search box and the grouped list (phones: the search box and a picker). */}
          <nav aria-label={t("settings.sections_label")} className="lg:sticky lg:top-4 lg:self-start">
            <SearchInput
              size="md"
              value={query}
              onChange={setQuery}
              onKeyDown={onSearchKey}
              placeholder={t("settings.search_placeholder")}
              aria-label={t("settings.search_label")}
              aria-controls="ps-section-list"
              className="w-full"
            />
            {query && (
              <p role="status" className="mt-2 px-1 text-[12px] text-ink-3">
                {found.length ? <>{t("settings.found", { count: found.length })} <span className="hidden lg:inline"><Trans t={t} i18nKey="settings.press_enter" components={{ enter: <CornerDownLeft aria-label={t("settings.enter_key")} className="inline h-3 w-3" /> }} /></span></> : t("settings.no_match")}
              </p>
            )}

            <div className="mt-3 lg:hidden">
              <label htmlFor="ps-section-picker" className="sr-only">{t("settings.section")}</label>
              <select
                id="ps-section-picker"
                value={active}
                onChange={(e) => open(e.target.value, { focus: false })}
                className="h-10 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13.5px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                {groupedSections(sections, menuGroups).map((g) => (
                  <optgroup key={g.id} label={g.label}>
                    {g.items.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                  </optgroup>
                ))}
              </select>
            </div>

            <div id="ps-section-list" className={cn("mt-3", query ? "block" : "hidden lg:block")}>
              {groups.length === 0 ? (
                <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-line px-3 py-6 text-center">
                  <SearchX aria-hidden="true" className="h-4 w-4 text-ink-4" />
                  <p className="text-[12.5px] text-ink-3">{t("settings.try_another")}</p>
                </div>
              ) : groups.map((g) => (
                <div key={g.id} className="mt-4 first:mt-0">
                  <p className="eyebrow px-2 pb-1">{g.label}</p>
                  <ul className="space-y-px">
                    {g.items.map((s) => {
                      const on = s.id === active;
                      const unsaved = registry.dirty[s.id];
                      return (
                        <li key={s.id}>
                          <button
                            type="button"
                            onClick={() => { open(s.id); if (query) setQuery(""); }}
                            aria-current={on ? "page" : undefined}
                            className={cn(
                              "flex min-h-8 w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors",
                              on ? "bg-surface-3 font-medium text-ink" : "text-ink-3 hover:bg-surface-2 hover:text-ink-2"
                            )}
                          >
                            <span className="min-w-0">
                              <span className="block truncate">{s.label}</span>
                              {query && <span className="block truncate text-[11.5px] font-normal text-ink-4">{s.summary}</span>}
                            </span>
                            {unsaved && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" aria-label={t("settings.unsaved")} />}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </nav>

          <section ref={mainRef} tabIndex={-1} aria-label={current.label} className="min-w-0 focus:outline-none">
            <Suspense fallback={<div className="panel"><LoadingRows /></div>}>
              {sectionBody()}
            </Suspense>
          </section>
        </div>
      </Page>
    </DirtyContext.Provider>
  );
}

