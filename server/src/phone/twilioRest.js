/**
 * Twilio REST for the Phone System (numbers, TwiML apps, API keys, subaccounts, Messaging Services, pricing), with
 * fetch only (no `twilio` package). Every call goes through `fetchImpl`, so tests use a fake Twilio and nothing leaves
 * the machine. Provisioning calls (keys, subaccounts) need the account's Auth Token: an API key cannot create keys.
 *
 *   createPhoneClient({ accountSid, authToken, apiKeySid, apiSecret, fetchImpl, timeoutMs })
 */
import { TwilioError } from "../conversations/twilio.js";

const API = "https://api.twilio.com/2010-04-01";
const MESSAGING = "https://messaging.twilio.com/v1";
const PRICING = "https://pricing.twilio.com/v1";
export const NUMBER_TYPES = { local: "Local", toll_free: "TollFree", mobile: "Mobile" };

function form(params) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) v.forEach((x) => body.append(k, String(x)));
    else body.append(k, String(v));
  }
  return body;
}

export function createPhoneClient({ accountSid, authToken = null, apiKeySid = null, apiSecret = null, fetchImpl = fetch, timeoutMs = 15000 }) {
  if (!accountSid) throw new TwilioError("Twilio is not configured (no Account SID).");
  const useKey = !authToken && apiKeySid && apiSecret;
  const user = useKey ? apiKeySid : accountSid;
  const pass = useKey ? apiSecret : authToken;
  if (!pass) throw new TwilioError("Twilio is not configured (no Auth Token or API Key).");
  const authHeader = `Basic ${Buffer.from(`${String(user).trim()}:${String(pass).trim()}`).toString("base64")}`;
  const acct = `${API}/Accounts/${encodeURIComponent(String(accountSid).trim())}`;

  async function call(method, url, params = null) {
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { authorization: authHeader, accept: "application/json", ...(params ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
        body: params ? form(params).toString() : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new TwilioError(err?.name === "TimeoutError" || err?.name === "AbortError" ? "Twilio request timed out." : `Twilio could not be reached: ${err?.message}`, { code: "ETIMEDOUT" });
    }
    if (res.status === 204) return {};
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new TwilioError(data?.message || `Twilio answered ${res.status}.`, { status: res.status, code: data?.code ?? null });
    return data;
  }
  const qs = (o) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(o || {})) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
    const s = q.toString();
    return s ? `?${s}` : "";
  };
  const enc = encodeURIComponent;

  return {
    accountSid,
    fetchAccount: () => call("GET", `${acct}.json`),
    /** Numbers of the account (one page, up to 1000). */
    listNumbers: async ({ phoneNumber = null, pageSize = 1000 } = {}) =>
      (await call("GET", `${acct}/IncomingPhoneNumbers.json${qs({ PhoneNumber: phoneNumber, PageSize: pageSize })}`)).incoming_phone_numbers || [],
    updateNumber: (sid, params) => call("POST", `${acct}/IncomingPhoneNumbers/${enc(sid)}.json`, params),
    buyNumber: (params) => call("POST", `${acct}/IncomingPhoneNumbers.json`, params),
    releaseNumber: (sid) => call("DELETE", `${acct}/IncomingPhoneNumbers/${enc(sid)}.json`),
    /** AvailablePhoneNumbers search. type: local | toll_free | mobile. */
    searchAvailable: async (country, type, filters = {}) => {
      const t = NUMBER_TYPES[type] || "Local";
      const r = await call("GET", `${acct}/AvailablePhoneNumbers/${enc(String(country).toUpperCase())}/${t}.json${qs(filters)}`);
      return r.available_phone_numbers || [];
    },
    createKey: (friendlyName) => call("POST", `${acct}/Keys.json`, { FriendlyName: friendlyName }),
    listApplications: async (friendlyName = null) => (await call("GET", `${acct}/Applications.json${qs({ FriendlyName: friendlyName, PageSize: 50 })}`)).applications || [],
    fetchApplication: (sid) => call("GET", `${acct}/Applications/${enc(sid)}.json`),
    createApplication: (params) => call("POST", `${acct}/Applications.json`, params),
    updateApplication: (sid, params) => call("POST", `${acct}/Applications/${enc(sid)}.json`, params),
    /** A Twilio subaccount of this (main) account: { sid, auth_token, friendly_name, status }. */
    createSubaccount: (friendlyName) => call("POST", `${API}/Accounts.json`, { FriendlyName: friendlyName }),
    listMessagingServices: async () => (await call("GET", `${MESSAGING}/Services${qs({ PageSize: 50 })}`)).services || [],
    listServiceNumbers: async (serviceSid) => (await call("GET", `${MESSAGING}/Services/${enc(serviceSid)}/PhoneNumbers${qs({ PageSize: 1000 })}`)).phone_numbers || [],
    /** Monthly number prices of a country: { phone_number_prices: [{ number_type, base_price, current_price }], price_unit }. */
    numberPricing: (iso) => call("GET", `${PRICING}/PhoneNumbers/Countries/${enc(String(iso).toUpperCase())}`),
  };
}
