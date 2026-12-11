/**
 * What workflow steps call outside PostgreSQL, behind small interfaces so other modules plug in their own and tests
 * use fakes:
 *
 *   sms    { idempotent?, send({ accountId, contactId, to, from, message, mediaUrls, channel: "sms" | "whatsapp",
 *            attachments (the same files, for the conversation entry), idempotencyKey }) -> { id, to, from, status: "sent" | "queued", provider, notice? } }
 *          The conversations module (Twilio / MSG91 / WhatsApp, its own message log) registers it:
 *            registerWorkflowService("sms", conversations.smsService)
 *          `idempotent: true` = the same idempotencyKey never sends twice (then a step interrupted mid-send is
 *          simply sent again after a crash; otherwise it is failed for a manual Retry, like Firebase).
 *   email  { idempotent?, send({ accountId, to, from, fromName, subject, text, html, headers, tags, attachments, idempotencyKey }) -> { id, from, provider } }
 *          The one email service of the VPS (src/email/service.js: suppression list, 24 h quota + pacing, idempotency
 *          keys, verified From) is registered by the email module in both processes (email/register.js
 *          registerWorkflowEmail in app.js, startEmailWorker in worker.js). There is no second SES path: unregistered
 *          (SES not set up) -> the step fails "not set up".
 *   http   { request({ url, method, headers, body }) -> { status, headers, text, truncated } }
 *          Default: public http(s) only, pinned address, no redirects, 10 s, 256 kB (vendored netGuard / webhooks).
 *   templates (optional) { get(kind: "email" | "sms", id, accountId) -> { id, sub_account_id, subject, body, body_format, name } | null }
 *          Email / SMS templates are not on PostgreSQL yet; steps written in the step itself work without it.
 *
 * Errors: throw with `.retryable = true` for "try later" (429, 5xx, timeouts): the runner retries after 1 min, 5 min,
 * 15 min, 1 h (Firebase RETRY_BACKOFF_MS). Anything else fails the step.
 */
import { createRequire } from "node:module";
import { filesConfig } from "../files/store.js";

const require = createRequire(import.meta.url);
const netGuard = require("./vendor/netGuard.cjs");
const webhooks = require("./vendor/webhooks.cjs");

const registered = {};

/** Modules register their implementation at start-up (worker.js / index.js registration lines). */
export function registerWorkflowService(name, impl) {
  registered[name] = impl || null;
}

/**
 * The registered implementation itself (null when none), for a person's own sends that are not workflow automation
 * (member portal login links): the same one email service, without the AUTOMATED_SENDS switch.
 */
export const registeredWorkflowService = (name) => registered[name] || null;

const notSetUp = (what) => ({
  idempotent: true,
  async send() {
    const err = new Error(`${what} is not set up yet.`);
    err.isStepFailure = true;
    throw err;
  },
});

/** The default public-internet HTTP client of webhook steps. */
export const guardedHttp = {
  async request({ url, method = "POST", headers = {}, body }) {
    const checked = await netGuard.assertPublicUrl(String(url));
    return webhooks.pinnedRequest({ url: checked.url, address: checked.address, family: checked.family, method, headers, body });
  },
};

/**
 * AUTOMATED_SENDS=off (staging: a copy of real customer data with real Twilio / SES credentials): workflow texts and
 * emails fail with a clear step message instead of reaching a customer. A person's own send is not affected.
 */
export const automatedSendsOff = (env = process.env) => String(env.AUTOMATED_SENDS || "").toLowerCase() === "off";
const switchedOff = (what) => ({
  idempotent: true,
  async send() {
    const err = new Error(`${what} is turned off in this environment (AUTOMATED_SENDS=off, staging) - nothing was sent.`);
    err.isStepFailure = true;
    throw err;
  },
});

/** Services for a runner: explicit ones (tests) over registered ones over the defaults. */
export function workflowServices(overrides = {}, env = process.env) {
  const off = automatedSendsOff(env);
  return {
    sms: off ? switchedOff("Automated SMS / WhatsApp") : overrides.sms || registered.sms || notSetUp("SMS / WhatsApp sending"),
    email: off ? switchedOff("Automated email") : overrides.email || registered.email || notSetUp("Email sending"), // EMAIL_FROM / WORKFLOW_EMAIL_FROM and the AWS credentials
    http: overrides.http || registered.http || guardedHttp,
    templates: overrides.templates || registered.templates || null,
    files: overrides.files || filesConfig(env), // Media Storage, for attachments (./attachments.js)
    now: overrides.now || (() => Date.now()),
  };
}
