/**
 * Sites: the Firestore trigger, kept apart from ./api.js so the public endpoints (sitesPublic, submitForm) don't load
 * the Firestore-trigger SDK on a cold start (about 0.1-0.2 s of a 1 s start on a laptop; more on a small instance).
 *
 *  sitesOnSiteWrite  Site/{id} written: releases the site's custom-domain claim when its domain is removed / changed,
 *                    and takes a deleted site offline (slug, pages, domain claim). See api.js onSiteWritten.
 */
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { _internal } = require("./api");

const sitesOnSiteWrite = onDocumentWritten({ document: "Site/{siteId}", retry: false }, async (event) => {
  const before = event.data?.before?.exists ? event.data.before.data() : null;
  const after = event.data?.after?.exists ? event.data.after.data() : null;
  try {
    await _internal.onSiteWritten(event.params.siteId, before, after);
  } catch (err) {
    console.error("[sitesOnSiteWrite] failed", event.params?.siteId, err);
  }
});

module.exports = { sitesOnSiteWrite };
