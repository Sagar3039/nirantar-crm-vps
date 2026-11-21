/**
 * The `whatsapp` callable (functions/src/conversations/whatsapp/api.js): one function, many ops. Errors carry a
 * message written for people.
 *
 *   whatsappCall("status", { accountId })                         -> { provider, connection, embeddedSignup, twilio, canManage, appConfigured }
 *   whatsappCall("templates", { accountId })                      -> { templates: [...], synced_at }
 *   whatsappCall("send_template", { accountId, contactId, templateId, values, headerMediaUrl }) -> { activityId, wamid, preview }
 *   admin: set_provider, connect_embedded, connect_manual, refresh, disconnect, sync_templates, create_template, delete_template
 *   platform admin: app_status, save_app_config
 */
import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";

export async function whatsappCall(op, data = {}) {
  const res = await httpsCallable(functions, "whatsapp", { timeout: 120000 })({ op, ...data });
  return res.data;
}

let sdkPromise = null;

/**
 * Loads Meta's JavaScript SDK once and initialises it for the platform app. Resolves with window.FB.
 */
export function loadFacebookSdk({ appId, version }) {
  if (typeof window === "undefined") return Promise.reject(new Error("Facebook sign-in needs a browser."));
  if (window.FB) {
    window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version });
    return Promise.resolve(window.FB);
  }
  if (!sdkPromise) {
    sdkPromise = new Promise((resolve, reject) => {
      window.fbAsyncInit = () => {
        window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version });
        resolve(window.FB);
      };
      const s = document.createElement("script");
      s.src = "https://connect.facebook.net/en_US/sdk.js";
      s.async = true;
      s.defer = true;
      s.crossOrigin = "anonymous";
      s.onerror = () => {
        sdkPromise = null;
        reject(new Error("Couldn't load Facebook sign-in. Check that nothing (an ad blocker, a firewall) blocks connect.facebook.net, then try again."));
      };
      document.body.appendChild(s);
    });
  }
  return sdkPromise;
}
