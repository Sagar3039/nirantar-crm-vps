import { useCallback, useEffect, useState } from "react";
import { Section, StatusPill } from "@/components/app/kit";
import { Notice } from "@/components/settings/email/parts";
import app, { firebaseConfig } from "@/lib/firebase";
import { functionsBaseUrl } from "@/lib/functionsBaseUrl";
import { getPlatformHealth } from "@/lib/agencyApi";
import { catalog as loadCatalog } from "@/lib/billingApi";
import { overviewCards, relativeTime } from "@/lib/platformSettingsModel";
import { CopyRow, LoadError, LoadingRows, SetupGuide } from "./parts";

/** The events the platform's Razorpay webhook must send (DEPLOY.md, "Razorpay"). */
export const RAZORPAY_EVENTS = [
  "payment.captured", "payment.failed", "order.paid", "refund.processed", "refund.failed",
  "payment.dispute.created", "payment.dispute.action_required", "payment.dispute.under_review", "payment.dispute.won", "payment.dispute.lost", "payment.dispute.closed",
  "token.confirmed", "token.rejected", "token.cancelled", "token.paused",
];

const STEPS = [
  <>In the Razorpay dashboard (Test Mode first), open <b>Account &amp; Settings → API Keys</b> and generate a key. Ask Razorpay support to turn on <b>Recurring Payments</b>.</>,
  <>Put the Key ID in the functions&apos; settings as <code>RAZORPAY_KEY_ID</code>, with <code>BILLING_PROVIDER=razorpay</code>. Store the Key Secret and the webhook secret as the secrets <code>RAZORPAY_KEY_SECRET</code> and <code>RAZORPAY_WEBHOOK_SECRET</code>. Keys are never typed into this page.</>,
  <>In <b>Webhooks → Add New Webhook</b>, paste the URL below, use the webhook secret, and tick the events listed below.</>,
  <>Set the INR prices in <code>BillingConfig/prices</code>, then deploy the billing functions with the secrets.</>,
  <>Check here: Payments shows <b>Test mode</b> and webhooks show <b>Working</b> after a test payment. Going live is the same with <code>rzp_live_</code> keys and a live webhook.</>,
];

/** razorpayWebhook is an HTTP function in us-central1 (webhooks stay there; functionRegions.json). */
function razorpayWebhookUrl() {
  if (import.meta.env?.VITE_USE_FIREBASE_EMULATOR === "true") return `${functionsBaseUrl()}/razorpayWebhook`;
  return `https://us-central1-${app?.options?.projectId || firebaseConfig.projectId}.cloudfunctions.net/razorpayWebhook`;
}

/**
 * Payments (Razorpay): how agencies pay the platform. Keys live only in the functions' environment and Secret Manager
 * (functions/src/billing/providers/registry.js), so this section shows their state, never a key: the provider and its
 * mode from the billing catalog, and recent webhook failures from platformHealth.
 */
export default function PaymentsSection() {
  const [data, setData] = useState({ catalog: null, health: null });
  const [state, setState] = useState({ loading: true, error: "" });

  const load = useCallback(async () => {
    setState({ loading: true, error: "" });
    const [c, h] = await Promise.allSettled([loadCatalog(), getPlatformHealth()]);
    setData({ catalog: c.status === "fulfilled" ? c.value : null, health: h.status === "fulfilled" ? h.value : null });
    setState({ loading: false, error: c.status === "rejected" && h.status === "rejected" ? c.reason?.message || "Could not load the payment status." : "" });
  }, []);
  useEffect(() => { load(); }, [load]);

  const cards = overviewCards(data);
  const pay = cards.find((c) => c.id === "payments");
  const hooks = cards.find((c) => c.id === "webhooks");
  const p = data.catalog?.provider || null;
  const rec = data.health?.reconciliation && !data.health.reconciliation.error ? data.health.reconciliation : null;
  const webhookUrl = razorpayWebhookUrl();

  const rows = [
    ["Provider", p ? (p.name === "razorpay" ? "Razorpay" : p.name === "stripe" ? "Stripe (legacy)" : "None (demo payments)") : "Not known"],
    ["Mode", p ? (p.mode === "live" ? "Live" : p.mode === "test" ? "Test" : p.mode === "mock" ? "Demo" : "Unavailable") : "Not known"],
    ["Key ID", p?.keyId ? <span translate="no" className="font-mono">{p.keyId}</span> : "Not set"],
    ["Currency", data.catalog?.currency || "Not known"],
    ["Last webhook event", data.health?.webhooks?.last_received_at ? relativeTime(data.health.webhooks.last_received_at) : "None received yet"],
    ["Last billing check", rec?.date ? `${rec.date}: ${rec.findings ? `${rec.findings} difference${rec.findings === 1 ? "" : "s"}` : "all matched"}` : "Not run yet"],
  ];

  return (
    <Section
      title="Payments (Razorpay)"
      description="How agencies pay for their plan, add-ons and wallet top-ups. Keys stay in the server's settings; this page only shows whether they work."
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
            {hooks && hooks.tone === "red" && <Notice tone="red"><p>Webhooks: {hooks.detail} Razorpay retries failed events; the daily billing check catches what is left.</p></Notice>}
            {p?.warning && pay?.tone === "green" && <Notice tone="amber"><p>{p.warning}</p></Notice>}
          </div>
          <div className="space-y-4 border-t border-line px-5 py-4">
            <CopyRow label="Webhook URL" value={webhookUrl} hint="Razorpay dashboard → Webhooks. Use the same URL in Test and Live mode." />
            <div>
              <p className="text-[12.5px] font-medium text-ink-2">Events to tick</p>
              <ul className="mt-1.5 flex flex-wrap gap-1.5">
                {RAZORPAY_EVENTS.map((e) => <li key={e}><code translate="no" className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[11.5px] text-ink-2">{e}</code></li>)}
              </ul>
            </div>
          </div>
          <SetupGuide steps={STEPS} open={!p || p.mode === "mock" || p.mode === "unavailable"} />
        </>
      )}
    </Section>
  );
}
