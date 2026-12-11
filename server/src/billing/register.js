/**
 * Wiring of platform billing (src/billing) and sub-account payments (src/payments) into the API and the worker.
 * src/app.js and src/worker.js only call these (registration lines).
 *
 * Environment (server/.env.example):
 *   APP_ORIGIN                  web app origin for links in e-mails (/pay/..., Settings -> Billing); default PUBLIC_BASE_URL
 *   BILLING_BRAND               sender / product name in billing e-mails (default BRAND.name, server/src/lib/brand.cjs)
 *   BILLING_PURGE=on            the daily sweep really deletes data after the retention period (default: listed only)
 *   REQUESTED_DELETIONS=off     the daily sweep only lists sub-accounts / agencies people asked to delete (default: it
 *                               deletes them once their undo window is over)
 *   BILLING_SWEEP_HOUR_IST      hour of the daily billing + payments sweep (default 2)
 *   PAYMENTS_RAZORPAY_ENABLED, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET   (payments/providers.js; off by default)
 * E-mail goes through the workflow SES service (WORKFLOW_EMAIL_FROM + AWS credentials), SMS through the registered
 * workflow "sms" service (conversations module).
 */
import { BRAND } from "../lib/brand.js";
import { workflowServices } from "../workflows/services.js";
import { billingRoutes } from "./routes.js";
import { billingSweep } from "./lifecycle.js";
import { sendPendingNotices } from "./notices.js";
import { sweepStaleAuthorizations } from "./metering.js";
import { createProviders } from "../payments/providers.js";
import { createPaymentsService } from "../payments/service.js";
import { paymentsRoutes, paymentsPublicRoutes } from "../payments/routes.js";
import { paymentsSweep } from "../payments/sweeps.js";
import { createMarketingContext } from "../email/register.js";
import { writeBuffer, signPath, filesConfig } from "../files/store.js";

const contexts = new WeakMap();

export function billingContext(pool, config = {}, env = process.env) {
  const byConfig = contexts.get(pool) || new WeakMap();
  contexts.set(pool, byConfig);
  if (byConfig.has(config)) return byConfig.get(config);
  const services = config.workflowServices ? workflowServices(config.workflowServices, env) : workflowServices({}, env);
  const appUrl = String(env.APP_ORIGIN || config.publicBaseUrl || "").replace(/\/+$/, "");
  const brand = env.BILLING_BRAND || BRAND.name;
  // The one SES send path (src/email/service.js: quota, pacing, idempotency, attachments) and the files store
  // (src/files/store.js) for invoice PDFs. Tests pass billingMailer / paymentsNotify.
  const mk = createMarketingContext({ pool, config, env });
  const mailer = config.billingMailer !== undefined ? config.billingMailer : mk.email || (services.email && typeof services.email.send === "function" ? services.email : null);
  const files = mk.files;
  const notify = config.paymentsNotify || {
    email: mailer ? ({ accountId, to, subject, html, text, replyTo, senderName, category, attachments }) => mailer.send({ accountId, to, subject, html, text, replyTo, fromName: senderName, category: `payments_${category || "invoice"}`, tags: { category: `payments_${category || "invoice"}` }, attachments, skipSuppression: true }) : null,
    sms: services.sms ? ({ accountId, to, message, contactId }) => services.sms.send({ accountId, contactId, to, message, channel: "sms", idempotencyKey: null }) : null,
  };
  /** Stores a PDF under the files root; -> a short-lived signed link (null when the files module is not set up). */
  const storePdf = async (objectPath, buf) => {
    if (!files?.dir || !files?.secret) return null;
    try {
      await writeBuffer(files, objectPath, buf, { maxBytes: 10 * 1024 * 1024 });
      return signPath(files, objectPath).url;
    } catch { return null; }
  };
  const providers = config.paymentProviders || createProviders(env);
  const payments = createPaymentsService({ pool, providers, notify, appUrl, storePdf, clock: config.clock || (() => Date.now()) });
  const ctx = { appUrl, brand, mailer, notify, providers, payments, storePdf, files };
  byConfig.set(config, ctx);
  return ctx;
}

/** Public routes (no sign-in): the hosted pay page and the Razorpay webhook. */
export function registerBillingPublic(app, { pool, config, HttpError }) {
  const c = billingContext(pool, config);
  paymentsPublicRoutes(app, { pool, HttpError, svc: c.payments, providers: c.providers, log: (m) => app.log.warn(m) });
}

/** Authenticated routes (inside /v1). */
export function registerBillingApi(api, { pool, guard, HttpError, identity, config }) {
  const c = billingContext(pool, config);
  billingRoutes(api, { pool, identity, HttpError, brand: c.brand, appUrl: c.appUrl, storePdf: c.storePdf, now: config.clock || (() => Date.now()) });
  paymentsRoutes(api, { pool, guard, HttpError, svc: c.payments });
}

/**
 * Worker timers: notices every 2 minutes, stale usage authorizations every 10 minutes, the daily billing + payments
 * sweep once a day at BILLING_SWEEP_HOUR_IST under an advisory lock (one worker runs it). -> { stop() }
 */
export function startBillingWorker(pool, { config = {}, log = () => {}, env = process.env } = {}) {
  const c = billingContext(pool, config, env);
  const hour = Number(env.BILLING_SWEEP_HOUR_IST ?? 2);
  let lastDay = null;
  let busy = false;
  const timers = [];
  const daily = async () => {
    if (busy) return;
    const ist = new Date(Date.now() + 5.5 * 3600000);
    const day = ist.toISOString().slice(0, 10);
    if (ist.getUTCHours() < hour || lastDay === day) return;
    busy = true;
    const client = await pool.connect();
    try {
      const { rows } = await client.query("SELECT pg_try_advisory_lock(727601) AS ok");
      if (!rows[0].ok) return;
      try {
        const done = await client.query("SELECT data FROM billing_config WHERE id = 'sweep_state'");
        if (done.rows[0]?.data?.day === day) { lastDay = day; return; }
        const b = await billingSweep(pool, { purge: env.BILLING_PURGE === "on", purgeRequested: env.REQUESTED_DELETIONS !== "off", brand: c.brand, appUrl: c.appUrl, log, files: { ...filesConfig(env), ...(config.files || {}) } });
        const p = await paymentsSweep(pool, c.payments, { log });
        await client.query("INSERT INTO billing_config (id, data) VALUES ('sweep_state', $1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()", [{ day, at: new Date().toISOString(), billing: { ...b, results: b.results.length }, payments: p }]);
        lastDay = day;
        log(`[billing] daily sweep ${JSON.stringify({ billing: { ...b, results: b.results.length }, payments: p })}`);
      } finally {
        await client.query("SELECT pg_advisory_unlock(727601)").catch(() => {});
      }
    } catch (err) {
      log(`[billing] daily sweep failed: ${err.message}`);
    } finally {
      client.release();
      busy = false;
    }
  };
  const every = (ms, fn) => { const t = setInterval(() => fn().catch((e) => log(`[billing] ${e.message}`)), ms); t.unref?.(); timers.push(t); };
  every(2 * 60000, () => sendPendingNotices(pool, c.mailer, { log, brand: c.brand }));
  every(10 * 60000, () => sweepStaleAuthorizations(pool));
  every(10 * 60000, daily);
  setTimeout(() => daily(), 30000).unref?.();
  return { stop() { for (const t of timers) clearInterval(t); } };
}
