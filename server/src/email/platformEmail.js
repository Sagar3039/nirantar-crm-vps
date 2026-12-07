/**
 * Platform Settings > Email on the VPS: the Firebase `platformEmail` callable (functions/src/platformEmail.js), platform
 * admins only, same `{ action, ... }` payload and answers for what the VPS can do.
 *
 *   POST /v1/callables/platformEmail
 *     get         -> the settings view (configured, provider, auth_mode, region, from_email, events, inbound, ...)
 *     check       -> { valid, sending_enabled, production_access, max_24h, max_rate, sent_24h, ... } (SES GetAccount)
 *     send_test   { to? } -> { sent, id, to, provider, from }
 *     verify_domain { domain? } -> the SES identity of the domain (default: the From address's): { identity, name,
 *                 verified, dkim_status, records, type }; CreateEmailIdentity only when SES does not have it yet.
 *     `check` also carries `identity`: the From domain's real SES status, read with the identity client
 *     (src/email/identities.js: identity key, else the platform's keyless role), so "Sending domain" is not "Not added".
 *     save · disconnect · setup_events · setup_inbound
 *                 -> 412: on the VPS the platform's AWS SES account is server configuration, not a database record:
 *                    AWS_ROLE_ARN + AWS_WEB_IDENTITY_TOKEN_FILE (keyless) or AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY,
 *                    SES_REGION, EMAIL_FROM, EMAIL_FROM_NAME, SES_CONFIGURATION_SET, SES_SNS_TOPIC_ARNS in
 *                    /etc/nirantar/api.env (docs/vps/FIREBASE_ZERO.md). Keys never come back from the API.
 * Every answer carries `managed_by: "server"` so the screen can say where the settings live.
 */
import { activeCaller, isPlatformAdmin } from "../admin/people.js";
import { DOMAIN_RE, IdentityError, createSesIdentityClient, dnsRecords } from "./identities.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SERVER_MANAGED = "On the VPS the platform's AWS SES account is set on the server (/etc/nirantar/api.env: AWS role or keys, SES_REGION, EMAIL_FROM, SES_CONFIGURATION_SET, SES_SNS_TOPIC_ARNS), not here. Change it there and restart the API.";

export function platformEmailView(env = process.env, transport = null) {
  const role = String(env.AWS_ROLE_ARN || "").trim();
  const keyId = String(env.AWS_ACCESS_KEY_ID || "").trim();
  const from = String(env.EMAIL_FROM || env.WORKFLOW_EMAIL_FROM || "").trim();
  const topics = String(env.SES_SNS_TOPIC_ARNS || "").split(",").map((s) => s.trim()).filter(Boolean);
  return {
    configured: Boolean(transport && EMAIL.test(from)),
    provider: "ses",
    managed_by: "server",
    auth_mode: role ? "role" : keyId ? "keys" : null,
    role_arn: role,
    trust: null,
    has_keys: Boolean(keyId),
    key_hint: keyId ? keyId.slice(-4) : "",
    region: env.SES_REGION || "ap-southeast-2",
    from_email: from,
    sender_name: String(env.EMAIL_FROM_NAME || env.WORKFLOW_EMAIL_FROM_NAME || ""),
    reply_to: String(env.EMAIL_REPLY_TO || ""),
    events: { configuration_set: String(env.SES_CONFIGURATION_SET || ""), private_configuration_set: String(env.SES_PRIVATE_CONFIGURATION_SET || ""), topic_arn: topics[0] || "", last_event_at: null },
    inbound: { domain: String(env.SES_INBOUND_DOMAIN || ""), topic_arn: String(env.SES_INBOUND_TOPIC_ARN || ""), last_email_at: null },
    updated_at: null,
  };
}

/** An SES identity (identities.js getIdentity) -> what Platform Settings > Email reads (emailModel.domainState). */
export const identityView = (domain, ses) => (ses
  ? { identity: domain, name: domain, type: "DOMAIN", verified: ses.verified === true, verifiedForSendingStatus: ses.verified === true, dkim_status: ses.dkim_status || null, records: dnsRecords(domain, ses.dkim_tokens || [], null) }
  : null);

export function platformEmailRoutes(api, { pool, HttpError, transport = null, env = process.env, rateLimit = null, identityClient = undefined }) {
  const ids = identityClient !== undefined ? identityClient : createSesIdentityClient(env);
  const fromDomain = () => String(env.EMAIL_FROM || env.WORKFLOW_EMAIL_FROM || "").split("@")[1]?.trim().toLowerCase() || "";
  const sesState = async (domain) => (ids && domain ? identityView(domain, await ids.getIdentity(domain)) : null);
  api.post("/callables/platformEmail", async (req) => {
    let c;
    try { c = await activeCaller(pool, req); } catch (err) {
      if (err?.code && !err.statusCode) throw new HttpError(err.code === "unauthenticated" ? 401 : 403, err.code, err.message);
      throw err;
    }
    if (!isPlatformAdmin(c.profile)) throw new HttpError(403, "permission-denied", "This action requires a platform admin.");
    const data = req.body && typeof req.body === "object" ? req.body : {};
    switch (data.action) {
      case "get":
        return platformEmailView(env, transport);
      case "check": {
        if (!transport) return { valid: false, error: "Amazon SES is not set up on this server (AWS credentials and EMAIL_FROM).", code: "not_configured" };
        try {
          const a = await transport.account();
          // the From domain's real SES status; a failed lookup says why instead of looking like "Not added"
          let identity = null;
          let identityError = null;
          try { identity = await sesState(fromDomain()); } catch (err) { identityError = String(err?.message || "Amazon SES did not answer.").slice(0, 300); }
          if (!ids && fromDomain()) identityError = "The server has no AWS credentials to read the domain's status.";
          return {
            valid: true, error: null, sending_enabled: a?.sendingEnabled !== false, production_access: a?.productionAccess === true, review_status: null,
            max_24h: a?.max24h ?? null, max_rate: a?.maxRate ?? null, sent_24h: a?.sentLast24h ?? 0, identity, identity_error: identityError, configuration_sets: null,
          };
        } catch (err) {
          return { valid: false, error: String(err?.message || "AWS did not answer.").slice(0, 300), code: "aws" };
        }
      }
      case "send_test": {
        const to = String(data.to || c.profile?.email || c.token?.email || "").trim();
        if (!EMAIL.test(to)) throw new HttpError(400, "invalid-argument", "Enter the email address the test should go to.");
        if (rateLimit && !rateLimit.take(`platform_email_test:${c.uid}`, 5)) throw new HttpError(429, "resource-exhausted", "Too many test emails. Try again in a minute.");
        if (!transport) throw new HttpError(412, "failed-precondition", "Amazon SES is not set up on this server (AWS credentials and EMAIL_FROM).");
        try {
          const r = await transport.send({
            to, subject: "Test email from your platform",
            html: "<p>This is a test email. If you can read it, platform email works.</p>",
            text: "This is a test email. If you can read it, platform email works.",
            tags: { category: "test" },
          });
          return { sent: true, id: r?.id || null, to, provider: r?.provider || "ses", from: r?.from || null };
        } catch (err) {
          throw new HttpError(412, "failed-precondition", String(err?.message || "The test email could not be sent."));
        }
      }
      case "verify_domain": {
        if (!ids) throw new HttpError(412, "failed-precondition", "Domain checks aren't set up on this server (no AWS role or identity key).");
        const domain = String(data.domain || fromDomain()).trim().toLowerCase();
        if (!DOMAIN_RE.test(domain)) throw new HttpError(400, "invalid-argument", "Enter a domain, like example.com.");
        try {
          const ses = (await ids.getIdentity(domain)) || (await ids.createIdentity(domain));
          return identityView(domain, ses);
        } catch (err) {
          if (err instanceof IdentityError) throw new HttpError(err.code === "unavailable" ? 503 : 412, err.code, err.message);
          throw err;
        }
      }
      case "save": case "disconnect": case "setup_events": case "setup_inbound":
        throw new HttpError(412, "failed-precondition", SERVER_MANAGED);
      default:
        throw new HttpError(400, "invalid-argument", "Unknown action.");
    }
  });
}
