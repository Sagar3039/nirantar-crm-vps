/**
 * Wave module "growth": Cloud Functions added by the growth build agent. Every export here is
 * re-exported from functions/index.js automatically (see the wave block at the bottom of index.js).
 *
 * Each feature lives in its own module under functions/src/growth/ (or src/automation/) and exposes
 * a `cloudFunctions` object; this file only merges them so names stay unique in one place.
 */
const modules = [
  require("../automation/growthTriggers"), // form_submitted, email_*, call_*, payment_received, invoice_paid
  require("../growth/reputation"), // sendReviewRequest, reviewWidget
  require("../growth/emailEvents"), // sendgridEvents webhook, A/B subject winner scheduler
  require("../growth/sesEvents"), // sesEvents webhook (AWS SES delivery/bounce/complaint/click/open via SNS)
  require("../growth/memberships"), // courses, offers, member portal
  require("../growth/aiAgents"), // Conversation AI
];

const merged = {};
for (const mod of modules) {
  for (const [name, fn] of Object.entries(mod.cloudFunctions || {})) {
    if (merged[name]) throw new Error(`Duplicate growth Cloud Function "${name}".`);
    merged[name] = fn;
  }
}

module.exports = merged;
