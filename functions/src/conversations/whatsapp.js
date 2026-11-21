/**
 * WhatsApp Business Platform (Meta Cloud API) for Conversations, next to the original Twilio WhatsApp channel.
 * Each sub-account picks its provider (Settings → WhatsApp); twilioMessaging.deliverSms asks whatsapp/send.js first,
 * so every existing WhatsApp send path (inbox, scheduled, workflows, Conversation AI, bulk) follows that choice.
 *
 *   whatsapp/model.js      pure rules: 24-hour window, provider pick, inbound parsing, status order, error codes
 *   whatsapp/templates.js  pure template helpers: variables, send components, previews, the create payload
 *   whatsapp/store.js      server-only collections (WhatsAppConnection, WhatsAppTemplate, WhatsAppThread), token crypto
 *   whatsapp/cloud.js      Cloud API calls (through meta/graph.js) + media download
 *   whatsapp/send.js       routeWhatsApp (free-form, window enforced), sendTemplateMessage, bulk helpers
 *   whatsapp/webhook.js    whatsappWebhook (signature, inbound messages, statuses, template events)
 *   whatsapp/api.js        whatsapp callable (status, connect, templates, send_template, platform settings)
 */
const api = require("./whatsapp/api");
const webhook = require("./whatsapp/webhook");

module.exports = { cloudFunctions: { ...api.cloudFunctions, ...webhook.cloudFunctions } };
