/**
 * Firebase App Check for callables: one switch for every onCall function (functions/index.js applies it).
 *
 *   APPCHECK_ENFORCE  "true": a callable answers "unauthenticated" unless the request carries a valid App Check token
 *                     (setGlobalOptions enforceAppCheck, read by each onCall when its module loads).
 *                     Unset / anything else (default): nothing is required. Tokens that do arrive are still verified
 *                     and logged by firebase-functions ("callable-request-verification" log entries), which is how
 *                     the share of real traffic that would pass is measured before turning enforcement on.
 *   APPCHECK_EXEMPT   comma-separated callable names that keep working without a token while enforcement is on.
 *
 * Both are runtime settings (functions/.env or functions/.env.<project id>); enforceAppCheck is not part of what the
 * CLI deploys, so the functions only need a redeploy for the new environment to reach them.
 * onRequest functions (Twilio / Stripe / SendGrid webhooks, OAuth callbacks, public pages and the API) never check
 * App Check: firebase-functions only applies enforceAppCheck to onCall.
 */

const ON = /^(true|1|on|yes|enforce)$/i;

function appCheckEnforced(env = process.env) {
  return ON.test(String(env.APPCHECK_ENFORCE || "").trim());
}

/** Spread into the one setGlobalOptions call; {} when off, so nothing changes. */
function appCheckGlobalOptions(env = process.env) {
  return appCheckEnforced(env) ? { enforceAppCheck: true } : {};
}

function exemptNames(env = process.env) {
  return String(env.APPCHECK_EXEMPT || "").split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * Enforcement on: re-creates each APPCHECK_EXEMPT callable without it, around the same handler and with the same
 * deployment settings. Safe because no callable here sets its own cors, heartbeat or auth policy (onCall's runtime
 * options besides enforceAppCheck); the rebuilt one gets the defaults, as before. Returns the names exempted.
 */
function applyAppCheckExemptions(exportsObj, env = process.env, log = console) {
  if (!appCheckEnforced(env)) return [];
  const { onCall } = require("firebase-functions/v2/https");
  const done = [];
  for (const name of exemptNames(env)) {
    const fn = exportsObj[name];
    if (!fn || !fn.__endpoint || !fn.__endpoint.callableTrigger || typeof fn.run !== "function") {
      log.error(`APPCHECK_EXEMPT: "${name}" is not a callable function of this codebase; ignored.`);
      continue;
    }
    const open = onCall({ enforceAppCheck: false }, fn.run);
    open.__endpoint = fn.__endpoint;
    exportsObj[name] = open;
    done.push(name);
  }
  return done;
}

module.exports = { appCheckEnforced, appCheckGlobalOptions, applyAppCheckExemptions, exemptNames };
