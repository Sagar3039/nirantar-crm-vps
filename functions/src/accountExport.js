/**
 * Full workspace export ("export anytime, no lock-in"). Admins of the workspace only.
 *
 *   exportAccountData({ accountId, action: "start", fresh? })   -> { job, created }   begins (or returns) the export
 *   exportAccountData({ accountId, action: "run", exportId })   -> { job, busy }      does the next 30 seconds of work
 *   exportAccountData({ accountId, action: "status" })          -> { job | null }     the latest export, if any
 *   exportAccountData({ accountId, action: "download", exportId }) -> { url, expires_at, file_name, size_bytes }
 *
 * The browser calls "run" until job.status is "ready", then "download". The export is one zip in Cloud Storage
 * (dataRights/exportService.js); the files are deleted 24 hours after the export was started (accountExportCleanup).
 * Starting an export and every download link are written to the audit log. No document ever travels in a callable
 * answer, and no work happens without an export that was started (and audited) first.
 *
 * Works while the workspace is locked, paused or scheduled for deletion: getting your data out must not depend on
 * the subscription.
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { admin, db } = require("./lib/admin");
const guard = require("./lib/guard");
const { enforceRateLimit } = require("./lib/rateLimit");
const { writeAudit } = require("./lib/audit");
const { createExportService, ExportError } = require("./dataRights/exportService");
const { exportNames } = require("./dataRights/collections");
const { scrub } = require("./dataRights/scrub");

let _svc = null;
function exportService() {
  if (!_svc) _svc = createExportService({ db, bucket: admin.storage().bucket() });
  return _svc;
}

const wrap = (fn) => async (request) => {
  try {
    return await fn(request);
  } catch (err) {
    if (err instanceof ExportError) throw new HttpsError(err.code, err.message);
    throw err;
  }
};

// Capacity: every export in progress keeps asking "run" (about 30 s of work each), so with one request per instance
// and 2 instances the third export waited for a slot, and the browser gave up on the first "busy" answer. A full vCPU
// lets one instance serve several calls at once (each call works on its own job under its own lease; the module keeps
// no per-call state), and 2 GiB leaves room for 4 calls holding a page of large documents each. The browser also
// waits and retries when the function is busy (src/components/settings/ExportDataSection.jsx). 8 calls at a time in
// all, for 2 vCPU of the region's Cloud Run quota (was 2 x ~0.6).
const exportAccountData = onCall({ timeoutSeconds: 120, memory: "2GiB", cpu: 1, concurrency: 4, maxInstances: 2 }, wrap(async (request) => {
  const data = request.data || {};
  if (guard.isAgencyDefaultKey(data.accountId)) throw new HttpsError("invalid-argument", "Choose a workspace to export.");
  const caller = await guard.requireSubAccountAdmin(request, data.accountId);
  const accountId = caller.accountId;
  if (!caller.subAccount) throw new HttpsError("not-found", "Sub-account not found.");
  const action = String(data.action || "");
  // The page that shipped with the first version of this function asked for documents directly.
  if (!action) throw new HttpsError("failed-precondition", "The export has changed. Reload this page, then export again.");
  await enforceRateLimit("account_export", accountId, 60);
  const svc = exportService();
  const audit = (auditAction, summary, metadata) => writeAudit({
    agencyId: caller.subAccount.agency_id || null, subAccountId: accountId, actor: caller,
    action: auditAction, targetType: "sub_account", targetId: accountId, summary, metadata,
  });

  switch (action) {
    case "start": {
      const who = { uid: caller.uid, email: caller.token?.email || caller.profile?.email || null };
      const res = await svc.start(accountId, who, caller.subAccount, { fresh: data.fresh === true });
      if (res.created) await audit("subaccount.data_export_started", "Started a full data export", { export_id: res.job.id });
      return res;
    }
    case "run": {
      const res = await svc.run(accountId, data.exportId);
      if (res.job?.status === "ready") await mailReady(data.exportId, accountId);
      return res;
    }
    case "status":
      return { job: await svc.status(accountId) };
    case "download": {
      const res = await svc.download(accountId, data.exportId);
      await audit("subaccount.data_export_downloaded", "Got a download link for a full data export", { export_id: data.exportId, size_bytes: res.size_bytes });
      return { url: res.url, expires_at: res.expires_at, file_name: res.file_name, size_bytes: res.size_bytes };
    }
    default:
      throw new HttpsError("invalid-argument", "Unknown action.");
  }
}));

/**
 * "Your export is ready" to whoever asked for it, once. From the platform, without the file or a download link: the
 * download stays behind the sign-in, and is audited. Never throws.
 */
async function mailReady(exportId, accountId) {
  try {
    const ref = db.collection("AccountExport").doc(String(exportId));
    const job = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const d = snap.exists ? snap.data() : null;
      if (!d || d.sub_account_id !== accountId || d.status !== "ready" || d.ready_email_at || !d.requested_by_email) return null;
      tx.update(ref, { ready_email_at: new Date().toISOString() });
      return d;
    });
    if (!job) return false;
    const { renderEmail, platformBrand } = require("./lib/emailLayout");
    const { appUrl } = require("./lib/appUrls");
    const name = job.account_name || "your workspace";
    await require("./email").sendEmailInternal({
      to: job.requested_by_email, platformSender: true, disableTracking: true, category: "account_export",
      subject: "Your data export is ready",
      ...renderEmail({
        title: "Your data export is ready",
        intro: [`The full export of ${name} is ready to download.`, "It can be downloaded for 24 hours after it was started, then it is deleted."],
        button: { label: "Download the Export", url: appUrl(`/account/${accountId}/settings-account?tab=data`) },
        footer: "If you didn't ask for this export, tell another administrator of the workspace.",
        brand: platformBrand(),
      }),
    });
    return true;
  } catch (err) {
    require("./lib/transactionalEmail").logNotSent("account export", err);
    return false;
  }
}

/** Hourly: removes export files 24 hours after their export started, and old export records 30 days later. */
const accountExportCleanup = onSchedule({ schedule: "every 60 minutes", maxInstances: 1, timeoutSeconds: 300 }, async () => {
  const out = await exportService().cleanup();
  console.log("[accountExportCleanup]", JSON.stringify(out));
});

module.exports = { exportAccountData, accountExportCleanup, exportService, mailReady, EXPORT_COLLECTIONS: exportNames(), scrub };
