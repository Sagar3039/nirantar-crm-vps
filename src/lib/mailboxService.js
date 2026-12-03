import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";

/**
 * Per-user mailbox synchronization (Gmail / Outlook). All OAuth and token handling happens on the VPS
 * (server/src/email/mailbox.js: POST /v1/callables/startMailboxOAuth, listMailboxConnections, setDefaultMailbox,
 * disconnectMailbox, and the callback GET /hooks/mailbox/callback); the browser only receives the provider consent
 * URL and non-secret metadata (provider, connected address, status). Refresh / access tokens and client secrets never
 * reach the frontend.
 */

export const MAILBOX_PROVIDERS = {
  google: { id: "google", label: "Gmail" },
  microsoft: { id: "microsoft", label: "Outlook" },
};

/** @returns {Promise<{connections: Array, configured: {google: boolean, microsoft: boolean}}>} */
export async function listMailboxConnections() {
  const res = await httpsCallable(functions, "listMailboxConnections")({});
  return res.data;
}

/**
 * Starts the real OAuth flow: asks the backend for the provider's consent
 * URL and navigates there. The provider redirects back to the backend,
 * which stores the tokens and then returns the user to `returnUrl` with
 * ?mailbox_connected=<provider> or ?mailbox_error=<message>.
 */
export async function connectMailbox(provider, returnUrl = window.location.href) {
  const res = await httpsCallable(functions, "startMailboxOAuth")({ provider, returnUrl });
  if (!res.data?.url) throw new Error("Could not start the connection. Please try again.");
  window.location.assign(res.data.url);
}

export async function disconnectMailbox(provider) {
  const res = await httpsCallable(functions, "disconnectMailbox")({ provider });
  return res.data;
}

export async function setDefaultMailbox(provider) {
  const res = await httpsCallable(functions, "setDefaultMailbox")({ provider });
  return res.data;
}
