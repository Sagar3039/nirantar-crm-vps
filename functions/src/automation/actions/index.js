/**
 * Action handlers that live outside runner.js (GoHighLevel parity). runner.executeAction / previewAction look a step
 * type up here first:
 *
 *   HANDLERS[type] = { run(cfg, run, H, ctx, action) -> log message, preview(cfg, run, H, ctx, action) -> { outcome, detail, preview? } }
 *
 * `run` executes for real (throws a step failure - H.failStep / err.isStepFailure - on problems; transient errors carry
 * `retryable: true` or are classified by engine.isRetryableError). `preview` is the dry run: no message is sent and
 * nothing is written - it may update the in-memory run.contact so later steps of the dry run see the change.
 * H = runner helpers (failStep, workflowStamp, renderFor, mergeContextFor, loadDoc, db, ...), handed in by the runner
 * so these files never require runner.js (no require cycle).
 */
const types = require("./types");
const flow = require("./flow");
const messaging = require("./messaging");
const contact = require("./contact");
const tasks = require("./tasks");
const webhooks = require("./webhooks");
const ai = require("./ai");
const commerce = require("./commerce");
const documents = require("./documents");
const whatsappTemplate = require("./whatsappTemplate");

const T = types.EXTRA_ACTION_TYPES;

const HANDLERS = Object.freeze({
  // existing types, now with more options (older configs keep working)
  update_contact_field: { run: contact.runUpdateField, preview: contact.previewUpdateField },
  assign_user: { run: contact.runAssignUser, preview: contact.previewAssignUser },
  create_task: { run: tasks.runCreateTask, preview: tasks.previewCreateTask },
  internal_notification: { run: tasks.runInternalNotification, preview: tasks.previewInternalNotification },
  custom_webhook: { run: webhooks.runWebhook, preview: webhooks.previewWebhook },
  // new types
  [T.SEND_WHATSAPP]: { run: messaging.runWhatsApp, preview: messaging.previewWhatsApp },
  [T.SEND_WHATSAPP_TEMPLATE]: { run: whatsappTemplate.runWhatsAppTemplate, preview: whatsappTemplate.previewWhatsAppTemplate },
  [T.END_WORKFLOW]: { run: contact.runEndWorkflow, preview: contact.previewEndWorkflow },
  [T.COPY_CONTACT]: { run: contact.runCopyContact, preview: contact.previewCopyContact },
  [T.UPDATE_CUSTOM_VALUE]: { run: contact.runUpdateCustomValue, preview: contact.previewUpdateCustomValue },
  [T.AI_GENERATE]: { run: ai.runAi, preview: ai.previewAi },
  [T.SLACK_MESSAGE]: { run: webhooks.runSlack, preview: webhooks.previewSlack },
  [T.GOOGLE_SHEETS_ROW]: { run: webhooks.runSheets, preview: webhooks.previewSheets },
  [T.SEND_OTP]: { run: commerce.runOtp, preview: commerce.previewOtp },
  [T.MEMBERSHIP_ACCESS]: { run: commerce.runMembership, preview: commerce.previewMembership },
  [T.SEND_INVOICE]: { run: commerce.runInvoice, preview: commerce.previewInvoice },
  [T.SEND_DOCUMENT]: { run: documents.runSendDocument, preview: documents.previewSendDocument },
  [T.CREATE_CONTACT]: { run: contact.runCreateContact, preview: contact.previewCreateContact },
  [T.FIND_CONTACT]: { run: contact.runFindContact, preview: contact.previewFindContact },
  [T.DELETE_CONTACT]: { run: contact.runDeleteContact, preview: contact.previewDeleteContact },
  // Drip is handled by runner.advance (it parks the run); this only covers a direct call (manual retry).
  [T.DRIP]: { run: () => "Released from the drip.", preview: () => ({ outcome: "would_run", detail: "Drip step." }) },
});

const handlerFor = (type) => (Object.prototype.hasOwnProperty.call(HANDLERS, type) ? HANDLERS[type] : null);

module.exports = { ...types, HANDLERS, handlerFor, flow, messaging, contact, tasks, webhooks, ai, commerce, documents, whatsappTemplate };
