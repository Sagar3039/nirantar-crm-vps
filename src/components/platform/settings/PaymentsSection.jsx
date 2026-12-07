import { useCallback, useEffect, useState } from "react";
import { Section, StatusPill } from "@/components/app/kit";
import { Notice } from "@/components/settings/email/parts";
import { functionsBaseUrl } from "@/lib/functionsBaseUrl";
import { getPlatformHealth } from "@/lib/agencyApi";
import { catalog as loadCatalog } from "@/lib/billingApi";
import { overviewCards, relativeTime } from "@/lib/platformSettingsModel";
import { CopyRow, LoadError, LoadingRows, SetupGuide } from "./parts";
import { Trans, useTranslation } from "@/i18n/react";

/** The events the platform's Razorpay webhook must send (DEPLOY.md, "Razorpay"). */
export const RAZORPAY_EVENTS = [
  "payment.captured", "payment.failed", "order.paid", "refund.processed", "refund.failed",
  "payment.dispute.created", "payment.dispute.action_required", "payment.dispute.under_review", "payment.dispute.won", "payment.dispute.lost", "payment.dispute.closed",
  "token.confirmed", "token.rejected", "token.cancelled", "token.paused",
];

// Set-up steps: platform:settings.payments.steps.<n> (with <b> and <code>).
const STEP_KEYS = ["keys", "env", "webhook", "prices", "check"];

/** The Razorpay webhook on the VPS API (server/src/payments/routes.js; Firebase-zero, no razorpayWebhook function). */
function razorpayWebhookUrl() {
  return `${functionsBaseUrl()}/v1/hooks/payments/razorpay`;
}

/**
 * Payments (Razorpay): how agencies pay the platform. Keys live only in the functions' environment and Secret Manager
 * (functions/src/billing/providers/registry.js), so this section shows their state, never a key: the provider and its
 * mode from the billing catalog, and recent webhook failures from platformHealth.
 */
export default function PaymentsSection() {
  const { t } = useTranslation("platform");
  const { t: tm } = useTranslation("settings"); // model texts: settings:platformModel.*
  const [data, setData] = useState({ catalog: null, health: null });
  const [state, setState] = useState({ loading: true, error: "" });

  const load = useCallback(async () => {
    setState({ loading: true, error: "" });
    const [c, h] = await Promise.allSettled([loadCatalog(), getPlatformHealth()]);
    setData({ catalog: c.status === "fulfilled" ? c.value : null, health: h.status === "fulfilled" ? h.value : null });
    setState({ loading: false, error: c.status === "rejected" && h.status === "rejected" ? c.reason?.message || t("settings.payments.load_failed") : "" });
  }, [t]);
  useEffect(() => { load(); }, [load]);

  const cards = overviewCards({ ...data, t: tm });
  const pay = cards.find((c) => c.id === "payments");
  const hooks = cards.find((c) => c.id === "webhooks");
  const p = data.catalog?.provider || null;
  const rec = data.health?.reconciliation && !data.health.reconciliation.error ? data.health.reconciliation : null;
  const webhookUrl = razorpayWebhookUrl();

  const rows = [
    [t("settings.payments.rows.provider"), p ? (p.name === "razorpay" ? "Razorpay" : p.name === "stripe" ? t("settings.payments.stripe_legacy") : t("settings.payments.no_provider")) : t("settings.payments.not_known")],
    [t("settings.payments.rows.mode"), p ? (p.mode === "live" ? t("settings.payments.modes.live") : p.mode === "test" ? t("settings.payments.modes.test") : p.mode === "mock" ? t("settings.payments.modes.demo") : t("settings.payments.modes.unavailable")) : t("settings.payments.not_known")],
    [t("settings.payments.rows.key_id"), p?.keyId ? <span translate="no" className="font-mono">{p.keyId}</span> : t("settings.payments.not_set")],
    [t("settings.payments.rows.currency"), data.catalog?.currency || t("settings.payments.not_known")],
    [t("settings.payments.rows.last_webhook"), data.health?.webhooks?.last_received_at ? relativeTime(data.health.webhooks.last_received_at, Date.now(), tm) : t("settings.payments.none_received")],
    [t("settings.payments.rows.last_check"), rec?.date ? (rec.findings ? t("settings.payments.check_differences", { date: rec.date, count: rec.findings }) : t("settings.payments.check_matched", { date: rec.date })) : t("settings.payments.not_run")],
  ];

  return (
    <Section
      title={t("settings.payments.title")}
      description={t("settings.payments.description")}
      actions={state.loading || !pay ? null : <StatusPill tone={pay.tone}>{pay.status}</StatusPill>}
      flush
    >
      {state.error ? <LoadError message={state.error} onRetry={load} /> : state.loading ? <LoadingRows rows={3} /> : (
        <>
          <dl className="grid gap-x-6 gap-y-3 border-t border-line px-5 py-4 sm:grid-cols-2 lg:grid-cols-3">
            {rows.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-[12px] text-ink-3">{label}</dt>
                <dd className="mt-0.5 break-words text-[13px] text-ink">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="space-y-3 px-5 pb-4">
            {pay && pay.tone !== "green" && <Notice tone={pay.tone === "red" ? "red" : "amber"}><p>{pay.detail}</p></Notice>}
            {hooks && hooks.tone === "red" && <Notice tone="red"><p>{t("settings.payments.webhooks_failing", { detail: hooks.detail })}</p></Notice>}
            {p?.warning && pay?.tone === "green" && <Notice tone="amber"><p>{p.warning}</p></Notice>}
          </div>
          <div className="space-y-4 border-t border-line px-5 py-4">
            <CopyRow label={t("settings.payments.webhook_url")} value={webhookUrl} hint={t("settings.payments.webhook_url_hint")} />
            <div>
              <p className="text-[12.5px] font-medium text-ink-2">{t("settings.payments.events_to_tick")}</p>
              <ul className="mt-1.5 flex flex-wrap gap-1.5">
                {RAZORPAY_EVENTS.map((e) => <li key={e}><code translate="no" className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[11.5px] text-ink-2">{e}</code></li>)}
              </ul>
            </div>
          </div>
          <SetupGuide steps={STEP_KEYS.map((k) => <Trans key={k} t={t} i18nKey={`settings.payments.steps.${k}`} components={{ b: <b />, code: <code /> }} />)} open={!p || p.mode === "mock" || p.mode === "unavailable"} />
        </>
      )}
    </Section>
  );
}
