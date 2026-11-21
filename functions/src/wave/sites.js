/**
 * Wave module "sites": Cloud Functions added by the sites build agent. Every export here is
 * re-exported from functions/index.js automatically (see the wave block at the bottom of index.js).
 *
 *  sitesPublic   (HTTP, public)  GET /form, GET /page, POST /track
 *  submitForm    (HTTP, public)  POST form submissions -> Contact upsert + FormSubmission + Activity
 *  publishSite   (callable)      publish a funnel/website (writes SitePage snapshots)
 *  unpublishSite (callable)      take a funnel/website offline
 *  sitesOnSiteWrite (trigger)    Site/{id} deleted or domain changed -> release its custom-domain claim
 */
const api = require("../sites/api");

module.exports = {
  sitesPublic: api.sitesPublic,
  submitForm: api.submitForm,
  publishSite: api.publishSite,
  unpublishSite: api.unpublishSite,
  sitesOnSiteWrite: require("../sites/triggers").sitesOnSiteWrite,
};
