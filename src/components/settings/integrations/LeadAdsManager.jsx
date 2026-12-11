import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { AlertTriangle, ExternalLink, Loader2, Power, RefreshCw, RotateCcw, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonList } from "@/components/ui/skeleton";
import { FormDialog, StatusPill } from "@/components/app/kit";
import { callLeadAds } from "./leadAdsApi";
import { TESTING_TOOL_URL, formStatusLabel, leadStatusView, pageFix, pageStateView, timeAgo } from "./leadAdsModel";
import LeadAdsFormDialog from "./LeadAdsFormDialog";
import { Trans, useTranslation } from "@/i18n/react";

/**
 * "Lead forms & leads": the connected Pages and what they need, every lead form on them (live from Facebook) with its
 * settings, the latest leads (with why one wasn't saved), Retry, and how to send a test lead.
 * Admins change things; everyone else in the sub-account can look.
 */

const h3 = "text-[13px] font-semibold text-ink";

function PageRow({ page, canManage, onEnable, onReconnect, busy }) {
  const { t } = useTranslation("settings");
  const v = pageStateView(page.lead_state, t);
  const fix = canManage ? pageFix(page.lead_state) : null;
  return (
    <li className="flex flex-wrap items-start gap-2 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-medium text-ink">{page.page_name}</p>
        <p className="text-[12px] text-ink-3">{page.last_lead_at ? t("leadAds.manager.page_last_lead", { when: timeAgo(page.last_lead_at, undefined, t) }) : t("leadAds.manager.page_no_leads")}</p>
        {page.lead_message && (
          <p className="mt-1 flex items-start gap-1 text-[12px] text-amber-300">
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{page.lead_message}</span>
          </p>
        )}
      </div>
      <StatusPill tone={v.tone}>{v.label}</StatusPill>
      {fix === "enable" && (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onEnable(page)}>
          {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Power aria-hidden="true" />}
          {t("leadAds.manager.turn_on")}
        </Button>
      )}
      {fix === "reconnect" && (
        <Button type="button" size="sm" variant="outline" onClick={onReconnect}>
          <RefreshCw aria-hidden="true" />
          {t("leadAds.manager.reconnect")}
        </Button>
      )}
    </li>
  );
}

function FormsList({ accountId, canManage, onEdit, version }) {
  const { t } = useTranslation("settings");
  const [state, setState] = useState({ loading: true, error: null, pages: [] });
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    callLeadAds("forms", { accountId })
      .then((res) => alive && setState({ loading: false, error: null, pages: res?.pages || [] }))
      .catch((err) => alive && setState({ loading: false, error: err?.message || t("leadAds.manager.forms_failed"), pages: [] }));
    return () => { alive = false; };
  }, [accountId, version, t]);

  if (state.loading) {
    return <SkeletonList rows={3} avatar={false} dense label={t("leadAds.manager.forms_loading")} className="rounded-lg border border-line" />;
  }
  if (state.error) return <p role="alert" className="text-[13px] text-red-300">{state.error}</p>;
  return (
    <div className="space-y-4">
      {state.pages.map((p) => (
        <div key={p.page_id}>
          <p className="mb-1 text-[12px] font-medium uppercase tracking-[0.06em] text-ink-4">{p.page_name}</p>
          {p.error ? (
            <p className="text-[12.5px] text-amber-300">{p.error}</p>
          ) : !p.forms.length ? (
            <p className="text-[12.5px] text-ink-3">{t("leadAds.manager.no_forms")}</p>
          ) : (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {p.forms.map((f) => {
                const s = f.settings;
                return (
                  <li key={f.form_id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium text-ink" title={f.form_name}>{f.form_name}</p>
                      <p className="text-[12px] text-ink-3">
                        {[formStatusLabel(f.status, t), f.leads_count != null ? t("leadAds.manager.form_leads", { count: f.leads_count }) : null, s?.last_lead_at ? t("leadAds.manager.form_last", { when: timeAgo(s.last_lead_at, undefined, t) }) : null].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    {s && s.enabled === false ? <StatusPill tone="neutral" dot={false}>{t("leadAds.manager.form_off")}</StatusPill> : s?.configured ? <StatusPill tone="green" dot={false}>{t("leadAds.manager.form_set_up")}</StatusPill> : <StatusPill tone="neutral" dot={false}>{t("leadAds.manager.form_default")}</StatusPill>}
                    {canManage && (
                      <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-[12px]" onClick={() => onEdit(p, f)} aria-label={t("leadAds.manager.set_up_form", { name: f.form_name })}>
                        <Settings2 aria-hidden="true" />
                        {t("leadAds.manager.set_up")}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

function RecentLeads({ accountId, recent }) {
  const { t } = useTranslation("settings");
  if (!recent.length) return <p className="text-[12.5px] text-ink-3">{t("leadAds.manager.recent_empty")}</p>;
  return (
    <ul className="divide-y divide-line rounded-lg border border-line">
      {recent.map((l) => {
        const v = leadStatusView(l, t);
        const name = l.contact_name || (l.status === "error" ? t("leadAds.manager.lead_not_saved") : t("leadAds.manager.new_lead"));
        return (
          <li key={l.leadgen_id} className="px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                {l.contact_id ? (
                  <Link to={`/account/${accountId}/contacts/${l.contact_id}`} className="truncate text-[13px] font-medium text-ink hover:underline">{name}</Link>
                ) : (
                  <span className="truncate text-[13px] font-medium text-ink">{name}</span>
                )}
                <p className="truncate text-[12px] text-ink-3">
                  {[l.form_name || t("leadAds.manager.lead_form"), l.platform === "instagram" ? "Instagram" : "Facebook", l.source === "import" ? t("leadAds.manager.imported") : null, timeAgo(l.received_at, undefined, t)].filter(Boolean).join(" · ")}
                </p>
              </div>
              <StatusPill tone={v.tone}>{v.label}</StatusPill>
            </div>
            {l.error && <p className="mt-1 text-[12px] text-amber-300">{l.error}</p>}
          </li>
        );
      })}
    </ul>
  );
}

export default function LeadAdsManager({ open, accountId, leads, meta, onClose }) {
  const { t } = useTranslation("settings");
  const [busyPage, setBusyPage] = useState(null);
  const [retrying, setRetrying] = useState(false);
  const [editing, setEditing] = useState(null); // { page, form }
  const [formsVersion, setFormsVersion] = useState(0);
  const canManage = Boolean(leads.canManage);

  const enable = useCallback(async (page) => {
    setBusyPage(page.page_id);
    try {
      await callLeadAds("enablePage", { accountId, pageId: page.page_id });
      toast.success(t("leadAds.manager.toasts.enabled", { name: page.page_name }));
      await leads.reload();
    } catch (err) {
      toast.error(err?.message || t("leadAds.manager.toasts.enable_failed"));
      await leads.reload();
    } finally {
      setBusyPage(null);
    }
  }, [accountId, leads, t]);

  const retry = async () => {
    setRetrying(true);
    try {
      const r = await callLeadAds("retry", { accountId });
      if (r.saved && !r.failed) toast.success(t("leadAds.manager.toasts.saved", { count: r.saved }));
      else if (r.saved) toast.warning(t("leadAds.manager.toasts.partly_saved", { saved: r.saved, failed: r.failed }));
      else if (r.failed) toast.error(t("leadAds.manager.toasts.still_failed"));
      if (r.remaining) toast.message(t("leadAds.manager.toasts.remaining", { count: r.remaining }));
      await leads.reload();
    } catch (err) {
      toast.error(err?.message || t("leadAds.manager.toasts.retry_failed"));
    } finally {
      setRetrying(false);
    }
  };

  return (
    <>
      <FormDialog
        open={open}
        onOpenChange={(v) => { if (!v) onClose?.(); }}
        title={t("leadAds.manager.title")}
        description={t("leadAds.manager.description")}
        size="xl"
        cancelText={t("common:actions.close")}
      >
        <div className="space-y-6">
          <section aria-labelledby="la-pages" className="space-y-1">
            <h3 id="la-pages" className={h3}>{t("leadAds.manager.pages_heading")}</h3>
            <ul className="divide-y divide-line">
              {(leads.pages || []).map((p) => (
                <PageRow key={p.page_id} page={p} canManage={canManage} busy={busyPage === p.page_id} onEnable={enable} onReconnect={meta.connect} />
              ))}
            </ul>
            {canManage && (
              <p className="text-[12px] text-ink-3">{t("leadAds.manager.add_page_hint")}</p>
            )}
          </section>

          <section aria-labelledby="la-forms" className="space-y-2">
            <h3 id="la-forms" className={h3}>{t("leadAds.manager.forms_heading")}</h3>
            <p className="text-[12.5px] text-ink-3">
              {t("leadAds.manager.forms_intro")}
              {canManage ? ` ${t("leadAds.manager.forms_intro_admin")}` : ""}
            </p>
            <FormsList accountId={accountId} canManage={canManage} version={formsVersion} onEdit={(page, form) => setEditing({ page, form })} />
          </section>

          <section aria-labelledby="la-recent" className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="la-recent" className={`${h3} mr-auto`}>{t("leadAds.manager.recent_heading")}</h3>
              {canManage && leads.failed_count > 0 && (
                <Button type="button" size="sm" variant="outline" disabled={retrying} onClick={retry}>
                  {retrying ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RotateCcw aria-hidden="true" />}
                  {t("leadAds.manager.retry", { count: leads.failed_count })}
                </Button>
              )}
              <Button type="button" size="sm" variant="ghost" onClick={() => leads.reload()}>
                <RefreshCw aria-hidden="true" />
                {t("common:actions.refresh")}
              </Button>
            </div>
            <RecentLeads accountId={accountId} recent={leads.recent || []} />
          </section>

          <section aria-labelledby="la-test" className="space-y-2 rounded-lg border border-line bg-surface-2 p-3">
            <h3 id="la-test" className={h3}>{t("leadAds.manager.test_heading")}</h3>
            <ol className="list-decimal space-y-1 pl-5 text-[12.5px] leading-5 text-ink-2">
              <li>
                <Trans
                  t={t}
                  i18nKey="leadAds.manager.test_step1"
                  components={{
                    tool: (
                      <a href={TESTING_TOOL_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-blue-300 underline-offset-2 hover:underline" />
                    ),
                    icon: <ExternalLink aria-hidden="true" className="h-3 w-3" />,
                  }}
                />
              </li>
              <li><Trans t={t} i18nKey="leadAds.manager.test_step2" components={{ b: <b /> }} /></li>
              <li><Trans t={t} i18nKey="leadAds.manager.test_step3" components={{ b: <b /> }} /></li>
              <li><Trans t={t} i18nKey="leadAds.manager.test_step4" components={{ b: <b /> }} /></li>
            </ol>
            <p className="text-[12px] text-ink-3">
              {t("leadAds.manager.not_arriving")}
            </p>
          </section>
        </div>
      </FormDialog>
      {editing && (
        <LeadAdsFormDialog
          open
          accountId={accountId}
          page={editing.page}
          form={editing.form}
          onClose={() => setEditing(null)}
          onSaved={() => { setFormsVersion((v) => v + 1); leads.reload(); }}
        />
      )}
    </>
  );
}
