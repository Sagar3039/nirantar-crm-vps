/**
 * The VPS side of the Firebase stand-ins in this folder (guard, tokenCrypto, billingHooks, rateLimit, audit, ...):
 * one object per process, filled by src/meta/index.js configureMeta() (and by tests with fakes). The stand-ins are
 * CommonJS (the vendored files require them synchronously) and only call `impl` at run time, so the ESM modules of the
 * API stay the single implementation of permissions, billing, files and sending.
 *
 *   pool      the PostgreSQL pool
 *   box()     the CREDENTIALS_KEY secret box (src/lib/secretBox.js) that seals stored tokens
 *   env       the environment (PUBLIC_API_URL, APP_ORIGIN, ...)
 *   impl      { billing, rateLimit, writeAudit, twilioCred, saveFile, optKeyword, processLeadgen, liveChatSend, mergeContext }
 */
"use strict";

const rt = {
  pool: null,
  env: process.env,
  config: {},
  box: () => null,
  impl: {},
};

function need(name) {
  const fn = rt.impl[name];
  if (typeof fn !== "function") throw new Error(`${name} is not set up on the VPS (src/meta/index.js configureMeta).`);
  return fn;
}

module.exports = { rt, need };
