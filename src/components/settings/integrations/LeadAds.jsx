import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { AlertTriangle, Facebook, Megaphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonLines } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/app/kit";
import LockedButton from "@/components/access/LockedButton";
import { callLeadAds } from "./leadAdsApi";
import { cardStatus, pageStateView, timeAgo } from "./leadAdsModel";
import LeadAdsManager from "./LeadAdsManager";
import i18n from "@/i18n";
import { useTranslation } from "@/i18n/react";

/**
 * Facebook & Instagram Lead Ads on Settings > Integrations. Leads come in through the same Facebook Page connection as
 * Messenger (integrations/MetaConnect.jsx) once the platform admin has turned Lead Ads on. Everything is read and
 * changed through the `leadAds` callable (functions/src/leadAds/api.js): Page tokens never reach the browser.
 */

const EMPTY = { loading: true, error: null, appConfigured: false, leadAdsEnabled: false, canManage: false, pages: [], forms: [], recent: [], failed_count: 0, last_lead_at: null };

/** The sub-account's Lead Ads status ({ ...status, reload }). */
export function useLeadAds(accountId) {
  const [state, setState] = useState(EMPTY);
  const reload = useCallback(async () => {
    if (!accountId) return;
    try {
      const res = await callLeadAds("status", { accountId });
      setState({ ...EMPTY, ...res, loading: false, error: null });
    } catch (err) {
      setState((s) => ({ ...s, loading: false, error: err?.message || i18n.t("settings:leadAds.card.load_failed") }));
    }
  }, [accountId]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { ...state, reload };
}

/**
 * The integrations-directory card. `meta` is useMetaIntegration (connect / reconnect the Facebook Page), `leads` is
 * useLeadAds.
 */
export function LeadAdsCard({ item, meta, leads }) {
  const { t } = useTranslation("settings");
  const { accountId } = useParams();
  const [open, setOpen] = useState(false);
  const status = cardStatus(leads, t);
  const pages = leads.pages || [];
  const ready = !leads.loading && !leads.error && leads.appConfigured && leads.leadAdsEnabled;

  let body = null;
  if (leads.loading) body = <SkeletonLines lines={2} label={t("leadAds.card.checking")} />;
  else if (leads.error) body = <p role="alert" className="text-[12.5px] text-red-300">{leads.error}</p>;
  else if (!leads.appConfigured) body = <p className="text-[12.5px] text-ink-3">{t("leadAds.card.no_app")}</p>;
  else if (!leads.leadAdsEnabled) body = <p className="text-[12.5px] text-ink-3">{t("leadAds.card.not_enabled")}</p>;
  else if (!pages.length) {
    body = (
      <p className="text-[12.5px] text-ink-3">
        {leads.canManage ? t("leadAds.card.connect_hint") : t("leadAds.card.ask_admin")}
      </p>
    );
  } else {
    body = (
      <div className="space-y-2">
        <ul className="-my-1 divide-y divide-line" aria-label={t("leadAds.card.pages_label")}>
          {pages.map((p) => {
            const v = pageStateView(p.lead_state, t);
            return (
              <li key={p.page_id} className="flex items-center gap-2 py-1.5">
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink" title={p.page_name}>{p.page_name}</span>
                <StatusPill tone={v.tone}>{v.label}</StatusPill>
              </li>
            );
          })}
        </ul>
        <p className="text-[12px] text-ink-3">{leads.last_lead_at ? t("leadAds.card.last_lead", { when: timeAgo(leads.last_lead_at, undefined, t) }) : t("leadAds.card.no_leads")}</p>
        {leads.failed_count > 0 && (
          <p className="flex items-start gap-1 text-[12px] text-amber-300">
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t("leadAds.card.failed", { count: leads.failed_count })}</span>
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="panel p-5 flex flex-col">
      <div className="flex items-center gap-3 mb-3">
        <div className="w-9 h-9 rounded-lg border border-line bg-surface-2 flex items-center justify-center flex-shrink-0">
          <Megaphone aria-hidden="true" className="w-[18px] h-[18px] text-ink-2" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-ink text-[14px] leading-tight">{item.name}</p>
          <div className="mt-1"><StatusPill tone={status.tone} dot={status.dot}>{status.label}</StatusPill></div>
        </div>
      </div>
      <p className="text-[13px] text-ink-3 leading-relaxed mb-3">{item.description}</p>
      <div className="flex-1 mb-4">{body}</div>
      {ready && pages.length > 0 && (
        <Button type="button" size="sm" variant="outline" className="w-full" onClick={() => setOpen(true)}>
          <Megaphone aria-hidden="true" />
          {t("leadAds.card.open_manager")}
        </Button>
      )}
      {ready && !pages.length && (leads.canManage ? (
        <Button type="button" size="sm" className="w-full" disabled={meta.connecting} onClick={meta.connect}>
          <Facebook aria-hidden="true" />
          {t("leadAds.card.connect")}
        </Button>
      ) : (
        <LockedButton size="sm" variant="default" className="w-full" icon={Facebook} label={t("leadAds.card.connect")} requestKey="settings:integrations" accountId={accountId || null} help={t("leadAds.card.admins_only")}>
          {t("leadAds.card.connect")}
        </LockedButton>
      ))}
      {open && <LeadAdsManager open accountId={accountId} leads={leads} meta={meta} onClose={() => setOpen(false)} />}
    </div>
  );
}
