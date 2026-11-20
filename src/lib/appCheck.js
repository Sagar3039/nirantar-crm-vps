/**
 * Firebase App Check for the web client: proof to the backend that a request comes from this app in a real browser.
 * Off unless the build has VITE_APPCHECK_SITE_KEY (see appCheckConfig.js for every setting, DEPLOY.md for turning
 * it on). The server side of the switch is functions/src/lib/appCheck.js.
 */
import { initializeAppCheck, ReCaptchaEnterpriseProvider, ReCaptchaV3Provider } from 'firebase/app-check';
import { appCheckPlan } from './appCheckConfig.js';

// The debug token only counts in the dev server (a build with it set is refused in vite.config.js).
const plan = typeof window === 'undefined' ? null : appCheckPlan({
  VITE_APPCHECK_SITE_KEY: import.meta.env.VITE_APPCHECK_SITE_KEY,
  VITE_APPCHECK_PROVIDER: import.meta.env.VITE_APPCHECK_PROVIDER,
  VITE_APPCHECK_CUSTOM_DOMAINS: import.meta.env.VITE_APPCHECK_CUSTOM_DOMAINS,
  VITE_APPCHECK_DEBUG_TOKEN: import.meta.env.DEV ? import.meta.env.VITE_APPCHECK_DEBUG_TOKEN : undefined,
  VITE_USE_FIREBASE_EMULATOR: import.meta.env.VITE_USE_FIREBASE_EMULATOR,
  VITE_APP_HOSTS: import.meta.env.VITE_APP_HOSTS,
  DEV: import.meta.env.DEV,
}, { hostname: window.location.hostname });

/**
 * Start App Check for one Firebase app. Call it right after initializeApp, before any other Firebase service is
 * used, so every request of that app carries a token. Without a site key this does nothing.
 */
export function startAppCheck(app) {
  if (!plan) return null;
  try {
    if (plan.debugToken) self.FIREBASE_APPCHECK_DEBUG_TOKEN = plan.debugToken;
    const provider = plan.provider === 'v3' ? new ReCaptchaV3Provider(plan.siteKey) : new ReCaptchaEnterpriseProvider(plan.siteKey);
    return initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
  } catch (err) {
    console.warn('App Check could not start:', err);
    return null;
  }
}
