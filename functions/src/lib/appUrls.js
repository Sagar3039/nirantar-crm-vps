/**
 * The public addresses of this deployment, in one place: the web app's origin and the Cloud Functions base URL per
 * region. Moving to a custom domain (or another brand) is env config, not a code change.
 *
 *   APP_ORIGIN        the web app's public origin: links in emails / SMS (invoices, booking, portal, notifications),
 *                     canonical links of published /s/ sites, OAuth "return to the app" pages.
 *                     Default: https://<project>.web.app (today https://nirantarcrm.web.app).
 *   APP_BASE_URL      older name, still honoured: a comma list of the app's origins. Its first entry is the origin
 *                     when APP_ORIGIN is unset; every entry is accepted as one of our own web origins.
 *   FUNCTIONS_ORIGIN  base of the direct function URLs, with an optional {region} placeholder, e.g.
 *                     https://{region}-api.example.com. Default: https://<region>-<project>.cloudfunctions.net.
 *                     It changes every URL handed to third parties: Twilio webhooks, tracking links, and the OAuth
 *                     redirect URIs (Google, Microsoft, Stripe Connect, Meta) unless those are pinned with
 *                     MAILBOX_OAUTH_REDIRECT_URI / CALENDAR_OAUTH_REDIRECT_URI / STRIPE_CONNECT_REDIRECT_URI /
 *                     META_OAUTH_REDIRECT_URI. Register the new URIs with each provider before setting it.
 *
 * The project id comes from the runtime (GCLOUD_PROJECT, set by Firebase on every function, or FIREBASE_CONFIG), so
 * a staging project gets its own URLs with no config. Every function takes an optional env (tests).
 *
 * functions/test/app-urls.test.js pins the defaults to today's production URLs, including the registered OAuth
 * redirect URIs.
 */

const DEFAULT_PROJECT_ID = "nirantarcrm";
const DEFAULT_REGION = "us-central1";

const clean = (value) => String(value ?? "").trim().replace(/\/+$/, "");
const list = (value) => String(value ?? "").split(",").map(clean).filter(Boolean);

function firebaseConfigProjectId(env) {
  try {
    const cfg = JSON.parse(env.FIREBASE_CONFIG || "{}");
    return cfg && typeof cfg.projectId === "string" ? cfg.projectId : "";
  } catch {
    return ""; // FIREBASE_CONFIG can also be a file path; GCLOUD_PROJECT is set alongside it anyway
  }
}

/** The Firebase / Google Cloud project these functions run in. */
function projectId(env = process.env) {
  return (
    env.GCLOUD_PROJECT ||
    env.GCP_PROJECT ||
    env.GOOGLE_CLOUD_PROJECT ||
    env.PROJECT_ID ||
    firebaseConfigProjectId(env) ||
    DEFAULT_PROJECT_ID
  );
}

/** The project's Firebase Hosting origins: https://<project>.web.app and https://<project>.firebaseapp.com. */
function hostingOrigins(env = process.env) {
  const project = projectId(env);
  return [`https://${project}.web.app`, `https://${project}.firebaseapp.com`];
}

/** Origins configured for the app: APP_ORIGIN, then every APP_BASE_URL entry (no trailing slash, no duplicates). */
function configuredAppOrigins(env = process.env) {
  return [...new Set([clean(env.APP_ORIGIN), ...list(env.APP_BASE_URL)].filter(Boolean))];
}

/** The web app's public origin (no trailing slash): APP_ORIGIN, else APP_BASE_URL's first entry, else <project>.web.app. */
function appOrigin(env = process.env) {
  return configuredAppOrigins(env)[0] || hostingOrigins(env)[0];
}

/** "/pay/invoice/x" -> "https://nirantarcrm.web.app/pay/invoice/x". */
function appUrl(path = "/", env = process.env) {
  const p = String(path || "/");
  return appOrigin(env) + (p.startsWith("/") ? p : `/${p}`);
}

/** Every origin that is our own web app: the configured ones first, then the project's hosting domains. */
function ownWebOrigins(env = process.env) {
  return [...new Set([...configuredAppOrigins(env), ...hostingOrigins(env)])];
}

/**
 * `raw` when it is a page of our own web app, else null. Where a link in an email lands may come from the browser, but
 * it is never somebody else's site.
 */
function ownAppUrl(raw, env = process.env) {
  let url;
  try {
    url = new URL(String(raw || ""));
  } catch {
    return null;
  }
  if (url.username || url.password || url.href.length > 1000) return null;
  const local = env.FUNCTIONS_EMULATOR === "true" && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(url.origin);
  const own = ownWebOrigins(env).some((o) => {
    try {
      return new URL(o).origin === url.origin;
    } catch {
      return false;
    }
  });
  return local || own ? url.href : null;
}

/** Base URL of the functions deployed in `region` (no trailing slash). */
function functionsOrigin(region = DEFAULT_REGION, env = process.env) {
  const r = String(region || DEFAULT_REGION);
  const template = clean(env.FUNCTIONS_ORIGIN);
  if (template) return template.replace(/\{region\}/g, r);
  return `https://${r}-${projectId(env)}.cloudfunctions.net`;
}

module.exports = {
  DEFAULT_PROJECT_ID,
  DEFAULT_REGION,
  projectId,
  hostingOrigins,
  configuredAppOrigins,
  appOrigin,
  appUrl,
  ownWebOrigins,
  ownAppUrl,
  functionsOrigin,
};
