/**
 * Whether, and how, this page starts Firebase App Check. Pure, so it can be tested without a browser; the caller
 * (src/lib/appCheck.js) passes the build's env values.
 *
 *   VITE_APPCHECK_SITE_KEY        the reCAPTCHA site key registered for the web app under Firebase > App Check.
 *                                 Not set (today): App Check is not started at all.
 *   VITE_APPCHECK_PROVIDER        "recaptcha-enterprise" (default) or "recaptcha-v3": the kind of key that is.
 *   VITE_APPCHECK_CUSTOM_DOMAINS  "true": also start on customers' own domains (published sites and the booking
 *                                 pages opened there). Only for a key that accepts every domain: on a domain the
 *                                 key does not list, reCAPTCHA shows an error badge on the customer's site.
 *   VITE_APPCHECK_DEBUG_TOKEN     `npm run dev` only (.env.development.local; vite.config.js refuses a build with it):
 *                                 a debug token registered in the Firebase console, or "true" to have the SDK print a
 *                                 new one in the browser console.
 *
 * Returns null (do nothing) or { siteKey, provider: "enterprise" | "v3", debugToken: string | true | null }.
 */
import { isAppHost } from './publicPaths.js';

export function appCheckPlan(env, { hostname = '', appHosts = env?.VITE_APP_HOSTS } = {}) {
  const siteKey = String(env?.VITE_APPCHECK_SITE_KEY || '').trim();
  if (!siteKey) return null;
  // The emulators accept every request, and a "demo-" project has no App Check to ask for a token.
  if (env.VITE_USE_FIREBASE_EMULATOR === 'true') return null;
  if (!isAppHost(hostname, appHosts) && env.VITE_APPCHECK_CUSTOM_DOMAINS !== 'true') return null;
  const provider = /v3/i.test(String(env.VITE_APPCHECK_PROVIDER || '')) ? 'v3' : 'enterprise';
  const debug = String(env.VITE_APPCHECK_DEBUG_TOKEN || '').trim();
  const debugToken = debug && env.DEV ? (debug === 'true' ? true : debug) : null;
  return { siteKey, provider, debugToken };
}
