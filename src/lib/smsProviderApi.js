/**
 * SMS provider (Twilio / MSG91) and India DLT registry: the browser side of the smsSettings callable
 * (functions/src/sms/api.js). Secrets never come back; admins get the delivery-report URL to paste into MSG91.
 *
 * useSmsProvider(accountId) is shared by the composers (Conversations, workflow Send SMS, bulk SMS): one request per
 * sub-account per minute, the active DLT templates included, so they can show which template a message matches.
 */
import { useEffect, useState } from "react";
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";

const call = async (data) => (await httpsCallable(functions, "smsSettings")(data)).data;

export const getSmsSettings = (accountId, { includeTemplates = false } = {}) =>
  call({ accountId, action: "status", include_templates: includeTemplates });
export const saveSmsProvider = (accountId, { provider, authKey, defaultCountryCode }) =>
  call({ accountId, action: "save_provider", provider, ...(authKey ? { auth_key: authKey } : {}), ...(defaultCountryCode ? { default_country_code: defaultCountryCode } : {}) });
export const testMsg91Connection = (accountId, authKey) => call({ accountId, action: "test_connection", ...(authKey ? { auth_key: authKey } : {}) });
export const disconnectMsg91 = (accountId) => call({ accountId, action: "disconnect_msg91" });
export const rotateMsg91Webhook = (accountId) => call({ accountId, action: "rotate_webhook" });
export const saveDltRegistry = (accountId, { entityId, headers }) => call({ accountId, action: "save_registry", entity_id: entityId, headers });
export const listDltTemplates = (accountId) => call({ accountId, action: "list_templates" });
export const saveDltTemplate = (accountId, template) => call({ accountId, action: "save_template", template });
export const deleteDltTemplate = (accountId, id) => call({ accountId, action: "delete_template", id });
export const importDltCsv = (accountId, csv) => call({ accountId, action: "import_csv", csv });

// ---- shared, cached status for the composers ------------------------------------------------------------------------

const TTL_MS = 60 * 1000;
const cache = new Map(); // accountId -> { at, promise, value }
const listeners = new Map(); // accountId -> Set(fn)

function load(accountId, force = false) {
  const hit = cache.get(accountId);
  if (!force && hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  const entry = { at: Date.now(), value: hit?.value || null, promise: null };
  entry.promise = getSmsSettings(accountId, { includeTemplates: true })
    .then((value) => {
      entry.value = value;
      for (const fn of listeners.get(accountId) || []) fn(value);
      return value;
    })
    .catch((err) => {
      cache.delete(accountId);
      throw err;
    });
  cache.set(accountId, entry);
  return entry.promise;
}

/** After a settings change: the composers of this sub-account load the new provider / templates. */
export function refreshSmsProvider(accountId) {
  if (!accountId) return Promise.resolve(null);
  return load(accountId, true).catch(() => null);
}

/**
 * { loading, error, provider ("twilio" | "msg91" | null while loading), templates, dlt, isMsg91 }.
 * `error` is set when the settings could not be read (e.g. functions not deployed yet): composers then behave as before.
 */
export function useSmsProvider(accountId) {
  const [state, setState] = useState(() => {
    const v = accountId ? cache.get(accountId)?.value : null;
    return { loading: Boolean(accountId) && !v, error: null, value: v || null };
  });
  useEffect(() => {
    if (!accountId) { setState({ loading: false, error: null, value: null }); return undefined; }
    let alive = true;
    const onValue = (value) => { if (alive) setState({ loading: false, error: null, value }); };
    if (!listeners.has(accountId)) listeners.set(accountId, new Set());
    listeners.get(accountId).add(onValue);
    load(accountId).then(onValue).catch((error) => { if (alive) setState({ loading: false, error, value: null }); });
    return () => { alive = false; listeners.get(accountId)?.delete(onValue); };
  }, [accountId]);
  const v = state.value;
  return {
    loading: state.loading,
    error: state.error,
    provider: v?.provider || null,
    isMsg91: v?.provider === "msg91",
    templates: Array.isArray(v?.templates) ? v.templates : [],
    dlt: v?.dlt || null,
    msg91: v?.msg91 || null,
  };
}
