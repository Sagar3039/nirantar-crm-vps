/**
 * VPS stand-in for functions/src/lib/functionUrl.js (Meta / WhatsApp / social planner): the public URLs of the API's
 * own webhook and OAuth endpoints. PUBLIC_API_URL = the API's public origin + prefix, e.g.
 * https://srv2214325.hstgr.cloud/api (staging: .../staging/api). docs/vps/META.md lists what to register at Meta.
 */
"use strict";
const { rt } = require("./runtime.cjs");

const PATHS = Object.freeze({
  metaWebhook: "/hooks/meta",
  whatsappWebhook: "/hooks/whatsapp",
  metaOAuthCallback: "/hooks/meta/oauth",
  socialOAuthCallback: "/hooks/social/oauth",
});

const base = () => String(rt.env?.PUBLIC_API_URL || rt.config?.publicApiUrl || "").replace(/\/+$/, "");

function directFunctionUrl(funcName, query) {
  const url = `${base()}${PATHS[funcName] || `/hooks/${funcName}`}`;
  if (!query) return url;
  const qs = typeof query === "string" ? query : new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString();
  return qs ? `${url}?${qs}` : url;
}

/** OAuth redirect URIs as registered with each provider (VPS_<KIND>_OAUTH_REDIRECT_URI pins one). */
const OAUTH_CALLBACKS = Object.freeze({ meta: ["VPS_META_OAUTH_REDIRECT_URI", "metaOAuthCallback"], social: ["VPS_SOCIAL_OAUTH_REDIRECT_URI", "socialOAuthCallback"] });

function oauthRedirectUri(kind) {
  const entry = OAUTH_CALLBACKS[kind];
  if (!entry) throw new Error(`Unknown OAuth callback "${kind}" on the VPS`);
  return String(rt.env?.[entry[0]] || "").trim() || directFunctionUrl(entry[1]);
}

module.exports = { directFunctionUrl, oauthRedirectUri, OAUTH_CALLBACKS, PATHS };
