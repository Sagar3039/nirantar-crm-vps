/**
 * Wave module "conversations": Cloud Functions added by the conversations build agent. Every export here is
 * re-exported from functions/index.js automatically (see the wave block at the bottom of index.js).
 *
 *   scheduleMessage        callable  - create / update / cancel a ScheduledMessage (composer "Schedule Send")
 *   sendScheduledMessages  scheduler - every minute, sends due ScheduledMessages via the live send paths
 *   emailInbound           HTTPS     - SendGrid Inbound Parse webhook (contact email replies -> Conversations)
 *   sesInbound             HTTPS     - AWS SES email receiving, through SNS (contact email replies -> Conversations)
 *   pollMailboxInbound     scheduler - every 5 minutes, pulls contacts' emails from synced Gmail / Outlook inboxes
 *
 * The feature code lives in functions/src/conversations/; this file only merges the exports.
 */
const modules = [
  require("../conversations/scheduled"),
  require("../conversations/inboundEmail"),
  require("../conversations/sesInbound"),
  require("../conversations/channels"), // sendChannelMessage: inbox replies on website chat / Facebook / Instagram
  require("../conversations/liveChat"), // website chat widget endpoints
  require("../conversations/meta"), // Facebook + Instagram connect, webhook
  require("../conversations/whatsapp"), // WhatsApp Business Platform (Meta Cloud API): whatsapp callable, whatsappWebhook
];

const merged = {};
for (const mod of modules) {
  for (const [name, fn] of Object.entries(mod.cloudFunctions || {})) {
    if (merged[name]) throw new Error(`Duplicate conversations Cloud Function "${name}".`);
    merged[name] = fn;
  }
}

module.exports = merged;
