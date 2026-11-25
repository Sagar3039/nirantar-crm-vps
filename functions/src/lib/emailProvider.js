/**
 * Which provider an EmailSettings record sends with, and the client for it. Only lib/emailSender.js decides whose record
 * carries an email; nothing else in the codebase picks a provider.
 */
const SesV2EmailProvider = require("./sesProvider");
const SendGridEmailProvider = require("./sendgridProvider");
const { roleCredentials, ROLE_ARN } = require("./awsRequest");

const hasSesKeys = (r) => Boolean(r?.ses?.access_key_id && r?.ses?.secret_access_key);
const hasSesRole = (r) => r?.ses?.auth_mode === "role" && ROLE_ARN.test(String(r?.ses?.role_arn || ""));
const named = (r) => String(r?.provider || "").trim().toLowerCase();

/** A workspace's or agency's OWN account: "ses" (own AWS keys) | "sendgrid" (own key) | null (sends with the default). */
function ownProvider(record) {
  if (!record || record.mode === "platform") return null;
  const provider = named(record);
  if (provider === "ses") return hasSesKeys(record) ? "ses" : null;
  if (provider === "sendgrid") return record.api_key ? "sendgrid" : null;
  if (record.api_key) return "sendgrid";
  return hasSesKeys(record) ? "ses" : null;
}

/** The PLATFORM's account: AWS SES (IAM role or keys), else the older SendGrid key, else null. */
function platformProvider(record) {
  if (hasSesRole(record) || hasSesKeys(record)) return "ses";
  return record?.api_key || process.env.SENDGRID_API_KEY ? "sendgrid" : null;
}

/** The client that sends with this record. `platform`: the platform's record (role sign-in, its configuration sets). */
function providerFor(kind, record, { platform = false } = {}) {
  if (kind === "sendgrid") return new SendGridEmailProvider({ apiKey: record?.api_key || (platform ? process.env.SENDGRID_API_KEY : null) });
  const s = record?.ses || {};
  const region = s.region || SesV2EmailProvider.DEFAULT_REGION;
  const sets = {
    configurationSet: s.configuration_set || SesV2EmailProvider.TRACKING_SET,
    privateConfigurationSet: s.private_configuration_set || (platform ? SesV2EmailProvider.PRIVATE_SET : null),
  };
  if (platform && hasSesRole(record)) {
    return new SesV2EmailProvider({ region, ...sets, credentials: roleCredentials({ roleArn: s.role_arn, region }), cacheKey: s.role_arn });
  }
  return new SesV2EmailProvider({ region, ...sets, accessKeyId: s.access_key_id, secretAccessKey: s.secret_access_key });
}

module.exports = { ownProvider, platformProvider, providerFor, hasSesKeys, hasSesRole, SesV2EmailProvider, SendGridEmailProvider };
