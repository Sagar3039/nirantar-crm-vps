/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/automation/actions/types.js on 2026-11-29.
 * Pure logic shared with the Firebase engine, so both decide triggers / conditions / waits identically.
 * Update by copying the file again; do not edit the logic here. */
/**
 * Workflow action types added for GoHighLevel parity (on top of engine.ACTION_TYPES) and the contact fields a workflow
 * may write. Pure constants (no Firestore, no heavy requires) so the builder tests can import them too.
 */

const EXTRA_ACTION_TYPES = Object.freeze({
  SEND_WHATSAPP: "send_whatsapp",
  SEND_WHATSAPP_TEMPLATE: "send_whatsapp_template", // approved WhatsApp Business Platform template (any time)
  END_WORKFLOW: "end_workflow",
  COPY_CONTACT: "copy_contact",
  UPDATE_CUSTOM_VALUE: "update_custom_value",
  AI_GENERATE: "ai_generate",
  SLACK_MESSAGE: "slack_message",
  GOOGLE_SHEETS_ROW: "google_sheets_row",
  SEND_OTP: "send_otp",
  MEMBERSHIP_ACCESS: "membership_access",
  SEND_INVOICE: "send_invoice",
  SEND_DOCUMENT: "send_document",
  DRIP: "drip",
  CREATE_CONTACT: "create_contact",
  FIND_CONTACT: "find_contact",
  DELETE_CONTACT: "delete_contact",
});

const EXTRA_ACTIONS = new Set(Object.values(EXTRA_ACTION_TYPES));

/** Standard contact fields the "Update contact field" action (and Math & formatter, webhook mapping) may write. */
const CONTACT_WRITABLE_FIELDS = Object.freeze([
  "first_name", "last_name", "email", "phone", "date_of_birth", "address", "city", "state", "postal_code", "country",
  "website", "timezone", "source", "status", "company", "job_title",
]);

const CONTACT_STATUSES = Object.freeze(["lead", "prospect", "customer", "churned", "unqualified"]);

/** Wait step modes added here (the engine knows duration / until / reply / click / event_time). */
const WAIT_EVENT_KINDS = Object.freeze(["tag_added", "email_opened", "email_clicked", "appointment_booked", "replied", "condition"]);

module.exports = { EXTRA_ACTION_TYPES, EXTRA_ACTIONS, CONTACT_WRITABLE_FIELDS, CONTACT_STATUSES, WAIT_EVENT_KINDS };
