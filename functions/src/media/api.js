/**
 * Media Storage Cloud Functions (GoHighLevel-style library: stock images, link import, Google Drive, Canva, AI images,
 * replace, zip download). The logic is media/service.js; this file is permissions, rate limits and wiring.
 *
 *   mediaLibrary({ accountId, action, ... })      callable, one action per call:
 *     status | usage | stock_search | download_link | used_in                         any member of the sub-account
 *     stock_import | import_url | replace | ai_generate                              media write permission
 *     drive_start | drive_token | drive_import | drive_disconnect                     the caller's own Google Drive
 *     canva_start | canva_designs | canva_import | canva_disconnect                   the caller's own Canva
 *     platform_apps | platform_apps_save                                              platform admin: Media Storage apps
 *                                                                                     (Canva app, Picker key; no accountId)
 *   mediaZip({ accountId, fileIds, folderIds })    callable: one zip (24 hours) of the chosen files / folders
 *   mediaOAuthCallback                            onRequest: Google / Canva redirect back here after consent
 *
 * Writes need the sub-account's "general" create / edit permission (the rule MediaFile uses in firestore.rules), the
 * Media Storage module in the plan, and an account that is not locked. Keys: media/config.js and DEPLOY.md.
 */
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { admin, db } = require("../lib/admin");
const guard = require("../lib/guard");
const { enforceRateLimit } = require("../lib/rateLimit");
const { directFunctionUrl } = require("../lib/functionUrl");
const { encryptToken, decryptToken, randomUrlSafe, pkceChallenge } = require("../lib/tokenCrypto");
const { mediaConfig, missingSetup, mediaSecretParams, loadPlatformApps } = require("./config");
const platformApps = require("./platformApps");
const { writeAudit } = require("../lib/audit");
const { createMediaService } = require("./service");
const { MediaError } = require("./remote");

const lazyMailbox = () => require("../mailbox");
const hooks = () => require("../billing/hooks");

const WRITE_ACTIONS = {
  stock_import: "create", import_url: "create", replace: "edit", ai_generate: "create",
  drive_start: "create", drive_token: "create", drive_import: "create",
  canva_start: "create", canva_designs: "create", canva_import: "create",
};
const OWN_CONNECTION_ACTIONS = new Set(["drive_disconnect", "canva_disconnect"]);
const READ_ACTIONS = new Set(["status", "usage", "stock_search", "download_link", "used_in"]);
const PLATFORM_ACTIONS = new Set(["platform_apps", "platform_apps_save"]);
const RATE = {
  stock_search: ["media_stock", 60], stock_import: ["media_import", 30], import_url: ["media_import", 30], drive_import: ["media_import", 30],
  canva_import: ["media_import", 30], canva_designs: ["media_canva", 60], ai_generate: ["media_ai", 10], used_in: ["media_scan", 20],
  replace: ["media_replace", 30], zip: ["media_zip", 6],
};

function oauthRedirect() {
  return String(process.env.MEDIA_OAUTH_REDIRECT_URI || "").trim() || directFunctionUrl("mediaOAuthCallback");
}

// Per instance: the plan's storage limit for a sub-account (billing reads several documents), kept a minute.
const limitCache = new Map();
async function limitBytes(accountId) {
  const hit = limitCache.get(accountId);
  if (hit && hit.until > Date.now()) return hit.value;
  let value = null;
  const sub = await guard.loadSubAccount(accountId);
  if (sub?.agency_id) {
    const access = await hooks().billingService().getAccess({ agencyId: sub.agency_id, accountId });
    const gb = Number(access?.limits?.media_storage_gb);
    value = gb > 0 ? Math.round(gb * 1024 * 1024 * 1024) : null;
  }
  limitCache.set(accountId, { value, until: Date.now() + 60000 });
  return value;
}

let _svc = null;
function service() {
  if (!_svc) {
    _svc = createMediaService({
      db,
      bucket: admin.storage().bucket(),
      config: () => mediaConfig(),
      missingSetup,
      redirectUri: oauthRedirect,
      tokens: { encrypt: encryptToken, decrypt: decryptToken, random: randomUrlSafe, challenge: pkceChallenge },
      billing: {
        limitBytes,
        authorizeAiImage: (accountId, ref, meta) => hooks().authorizeAiImage(accountId, ref, meta),
        captureAiImage: (accountId, ref) => hooks().recordAiImage(accountId, ref),
        releaseAiImage: (accountId, ref) => hooks().releaseAiImage(accountId, ref),
      },
    });
  }
  return _svc;
}

function displayNameOf(caller) {
  const p = caller.profile || {};
  const full = `${p.first_name || ""} ${p.last_name || ""}`.trim();
  return String(p.display_name || p.full_name || full || p.name || p.email || caller.token?.email || "").slice(0, 120) || null;
}

/** Who is calling, on which sub-account, allowed to do `action`. */
async function contextFor(request, action) {
  const data = request.data || {};
  let caller;
  if (WRITE_ACTIONS[action]) {
    caller = await guard.requirePermission(request, data.accountId, "general", WRITE_ACTIONS[action]);
  } else {
    const accId = await guard.requireAccountAccess(request, data.accountId);
    caller = await guard.requireActiveUser(request);
    caller.accountId = accId;
  }
  const accountId = caller.accountId;
  if (guard.isAgencyDefaultKey(accountId) || accountId === "validate") throw new HttpsError("invalid-argument", "Open a sub-account's Media Storage first.");
  const sub = await guard.loadSubAccount(accountId);
  if (!sub) throw new HttpsError("not-found", "Sub-account not found.");
  if (WRITE_ACTIONS[action]) {
    await hooks().checkModule(accountId, "media_storage", "Media Storage");
    await hooks().checkNotLocked(accountId);
  }
  return { accountId, agencyId: sub.agency_id || null, uid: caller.uid, userName: displayNameOf(caller) };
}

function toHttps(err, where) {
  if (err instanceof HttpsError) return err;
  if (err instanceof MediaError) return new HttpsError(err.code, err.message);
  console.error(`[media] ${where} failed:`, err);
  return new HttpsError("internal", "Something went wrong in Media Storage. Try again in a moment.");
}

const tokenKeySet = () => {
  try {
    return String(lazyMailbox().encKey() || "").length >= 16;
  } catch {
    return false;
  }
};

/** Platform Settings -> Media Storage apps (platform admin only, no sub-account). */
async function platformAction(request, action) {
  const caller = await guard.requirePlatformAdmin(request);
  const deps = { db, env: process.env, redirectUri: oauthRedirect(), hasTokenKey: tokenKeySet() };
  if (action === "platform_apps") return platformApps.platformAppsView(deps);
  const input = request.data || {};
  let view;
  try {
    const key = lazyMailbox().encKey;
    view = await platformApps.savePlatformApps(input, { ...deps, uid: caller.uid, encrypt: (plain) => encryptToken(plain, key()) });
  } catch (err) {
    throw new HttpsError("invalid-argument", err.message);
  }
  const what = input.app === "remove" ? `Removed the Media Storage ${String(input.target || "")} app` : `Saved the Media Storage ${String(input.app || "")} app settings`;
  await writeAudit({ agencyId: "platform", actor: request.auth, action: "platform.media_app_saved", summary: what }).catch((e) => console.warn("[media] audit failed:", e?.message));
  return view;
}

const mediaLibrary = onCall(
  { timeoutSeconds: 300, memory: "1GiB", secrets: [...lazyMailbox().MAILBOX_SECRETS, ...mediaSecretParams()] },
  async (request) => {
    const data = request.data || {};
    const action = String(data.action || "");
    if (PLATFORM_ACTIONS.has(action)) return platformAction(request, action);
    if (!WRITE_ACTIONS[action] && !READ_ACTIONS.has(action) && !OWN_CONNECTION_ACTIONS.has(action)) {
      throw new HttpsError("invalid-argument", `Unknown Media Storage action "${action}".`);
    }
    const ctx = await contextFor(request, action);
    await loadPlatformApps(); // the Canva app / Picker key saved in Platform Settings (cached a minute)
    if (RATE[action]) await enforceRateLimit(RATE[action][0], ctx.accountId, RATE[action][1]);
    const svc = service();
    try {
      switch (action) {
        case "status": return await svc.status(ctx);
        case "usage": return await svc.usage(ctx);
        case "stock_search": return await svc.stockSearch(ctx, data);
        case "stock_import": return await svc.stockImport(ctx, data);
        case "import_url": return await svc.importUrl(ctx, data);
        case "replace": return await svc.replace(ctx, data);
        case "download_link": return await svc.downloadLink(ctx, data);
        case "used_in": return await svc.usedIn(ctx, data);
        case "ai_generate": return await svc.aiGenerate(ctx, data);
        case "drive_start": return await svc.startOAuth(ctx, "drive", lazyMailbox().validateReturnUrl(data.returnUrl));
        case "canva_start": return await svc.startOAuth(ctx, "canva", lazyMailbox().validateReturnUrl(data.returnUrl));
        case "drive_token": return await svc.driveToken(ctx);
        case "drive_import": return await svc.driveImport(ctx, data);
        case "drive_disconnect": return await svc.disconnect(ctx, "drive");
        case "canva_designs": return await svc.canvaDesigns(ctx, data);
        case "canva_import": return await svc.canvaImport(ctx, data);
        case "canva_disconnect": return await svc.disconnect(ctx, "canva");
        default: throw new HttpsError("invalid-argument", "Unknown action.");
      }
    } catch (err) {
      throw toHttps(err, action);
    }
  }
);

// Streams every file through one function call: a full vCPU-second budget and up to 9 minutes for 2 GB.
const mediaZip = onCall({ timeoutSeconds: 540, memory: "512MiB", maxInstances: 5 }, async (request) => {
  const ctx = await contextFor(request, "zip");
  await enforceRateLimit(RATE.zip[0], ctx.accountId, RATE.zip[1]);
  try {
    return await service().zip(ctx, request.data || {});
  } catch (err) {
    throw toHttps(err, "zip");
  }
});

const escapeHtml = (s) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** The popup page after consent: tells the Media Storage page (postMessage) and closes, or goes back to it. */
function callbackPage(res, { returnUrl, ok, provider, label, email, error }) {
  const payload = JSON.stringify({ type: ok ? "MEDIA_OAUTH_SUCCESS" : "MEDIA_OAUTH_ERROR", provider: provider || "", email: email || "", error: error || null });
  let back = "";
  if (returnUrl) {
    try {
      const u = new URL(returnUrl);
      u.searchParams.set(ok ? "media_connected" : "media_error", ok ? provider || "" : String(error || "Connection failed").slice(0, 200));
      back = u.toString();
    } catch { /* no way back */ }
  }
  res.status(ok || returnUrl ? 200 : 400).set("Content-Type", "text/html; charset=utf-8").set("Cache-Control", "no-store").send(`<!doctype html>
<html><head><meta charset="utf-8"><title>${ok ? `${escapeHtml(label)} connected` : "Connection error"}</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8fafc;color:#1e293b;text-align:center}.card{background:#fff;padding:32px;border-radius:16px;box-shadow:0 4px 6px -1px rgba(0,0,0,.1);max-width:420px}</style>
</head><body><div class="card"><h3>${ok ? `${escapeHtml(label)} connected` : "Connection error"}</h3>
<p>${ok ? "You can close this window." : escapeHtml(error || "Connection failed")}</p></div>
<script>
try {
  if (window.opener && window.opener !== window) { window.opener.postMessage(${payload}, ${JSON.stringify(back ? new URL(back).origin : "*")}); setTimeout(function () { window.close(); }, 600); }
  else if (${JSON.stringify(back)}) { window.location.replace(${JSON.stringify(back)}); }
} catch (e) { if (${JSON.stringify(back)}) window.location.replace(${JSON.stringify(back)}); }
</script></body></html>`);
}

const mediaOAuthCallback = onRequest(
  { timeoutSeconds: 60, secrets: [...lazyMailbox().MAILBOX_SECRETS, ...mediaSecretParams()] },
  async (req, res) => {
    const q = req.query || {};
    try {
      await loadPlatformApps();
      const out = await service().oauthCallback({ state: q.state, code: q.code, error: q.error, errorDescription: q.error_description });
      callbackPage(res, { returnUrl: out.returnUrl, ok: true, provider: out.provider, label: out.label, email: out.email });
    } catch (err) {
      console.warn("[media] OAuth callback failed:", err?.message);
      callbackPage(res, { returnUrl: err?.returnUrl || null, ok: false, provider: err?.provider, error: err?.message || "Connection failed" });
    }
  }
);

module.exports = { mediaLibrary, mediaZip, mediaOAuthCallback, WRITE_ACTIONS, READ_ACTIONS, PLATFORM_ACTIONS, _limitBytes: limitBytes };
