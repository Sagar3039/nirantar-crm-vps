/**
 * Email Provider Factory & Router.
 * Dynamically resolves AWS SES or Twilio SendGrid based on tenant configuration,
 * platform defaults, or emergency environment overrides.
 */
const SesV2EmailProvider = require("./sesProvider");
const SendGridEmailProvider = require("./sendgridProvider");

/**
 * Determine which provider to use given EmailSettings document and environment overrides.
 *
 * @param {Object} [settings] - EmailSettings document from Firestore
 * @returns {"ses" | "sendgrid"}
 */
function determineProvider(settings = {}) {
  // Emergency global killswitch / override
  const forced = (process.env.FORCE_EMAIL_PROVIDER || "").trim().toLowerCase();
  if (forced === "sendgrid" || forced === "ses") {
    return forced;
  }

  // Explicit provider in tenant settings
  if (settings?.provider) {
    const p = String(settings.provider).trim().toLowerCase();
    if (p === "ses" || p === "sendgrid") return p;
  }

  // If tenant has explicit SendGrid key but no provider field, treat as SendGrid
  if (settings?.api_key) {
    return "sendgrid";
  }

  // If tenant has explicit SES credentials configured
  if (settings?.ses?.access_key_id || settings?.ses?.auth_mode === "byo_keys") {
    return "ses";
  }

  // Default platform preference (default to AWS SES if AWS credentials exist, else SendGrid)
  const defaultProvider = (process.env.DEFAULT_EMAIL_PROVIDER || "").trim().toLowerCase();
  if (defaultProvider === "sendgrid" || defaultProvider === "ses") {
    return defaultProvider;
  }

  // If SENDGRID_API_KEY is present and no AWS credentials, fallback to SendGrid, otherwise SES
  if (process.env.SENDGRID_API_KEY && !process.env.AWS_ACCESS_KEY_ID && !process.env.AWS_SES_REGION) {
    return "sendgrid";
  }

  return "ses";
}

/**
 * Instantiate the correct EmailProvider instance.
 *
 * @param {Object} [settings] - EmailSettings document
 * @returns {SesV2EmailProvider | SendGridEmailProvider}
 */
function resolveEmailProvider(settings = {}) {
  const providerType = determineProvider(settings);

  if (providerType === "ses") {
    return new SesV2EmailProvider({
      accessKeyId: settings?.ses?.access_key_id,
      secretAccessKey: settings?.ses?.secret_access_key,
      region: settings?.ses?.region || process.env.AWS_SES_REGION || process.env.AWS_REGION,
      configurationSet: settings?.ses?.configuration_set || process.env.AWS_SES_CONFIGURATION_SET,
    });
  }

  return new SendGridEmailProvider({
    apiKey: settings?.api_key || process.env.SENDGRID_API_KEY,
  });
}

/**
 * Direct send helper that resolves provider and dispatches.
 */
async function dispatchEmail(settings, sendParams) {
  const provider = resolveEmailProvider(settings);
  return provider.send(sendParams);
}

module.exports = {
  determineProvider,
  resolveEmailProvider,
  dispatchEmail,
  SesV2EmailProvider,
  SendGridEmailProvider,
};
