/**
 * Who a server-side write is made for, carried through the async work of one request (AsyncLocalStorage), so the
 * helpers that write records can stamp them without every function signature growing an `actor` parameter:
 *
 *   const auditContext = require("../audit/context");
 *   return auditContext.runAs(auditContext.callerActor(caller, { tenantAgencyId }), () => doTheWork());
 *   ...
 *   await ref.update({ ...patch, ...auditContext.currentStamp() });   // {} outside runAs: the trigger says "System"
 *
 * The record triggers (functions/src/wave/audit.js) read the stamp (model.freshStamp) and name that actor.
 */
const { AsyncLocalStorage } = require("node:async_hooks");
const { normalizeActor, stampFields, userActor } = require("./model");

const store = new AsyncLocalStorage();

/** Runs fn with `actor` as the current actor (normalized). Returns fn's result. */
function runAs(actor, fn) {
  return store.run({ actor: actor ? normalizeActor(actor) : null }, fn);
}

function currentActor() {
  return store.getStore()?.actor || null;
}

/** Stamp fields for the current actor, or {} when no request set one. */
function currentStamp(now = new Date()) {
  const a = currentActor();
  return a ? stampFields(a, now) : {};
}

/** A callable's caller ({ uid, profile, token }) as an actor. */
function callerActor(caller, { source = "web", tenantAgencyId = null } = {}) {
  if (!caller?.uid) return null;
  return userActor(caller.uid, caller.profile || null, { source, tenantAgencyId, email: caller.token?.email || null });
}

/** { ip, user_agent } of a callable / HTTP request (cut to sane lengths), or null. */
function requestInfo(request) {
  const raw = request?.rawRequest || request;
  const h = raw?.headers || {};
  const fwd = String(h["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = fwd || raw?.ip || raw?.socket?.remoteAddress || null;
  const ua = h["user-agent"] || null;
  if (!ip && !ua) return null;
  return { ip: ip ? String(ip).slice(0, 64) : null, user_agent: ua ? String(ua).slice(0, 300) : null };
}

module.exports = { runAs, currentActor, currentStamp, callerActor, requestInfo };
