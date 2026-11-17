/**
 * Facebook Messenger + Instagram DMs (Meta Graph API) for Conversations. See ./channels.js for the shared contract.
 *
 *   meta/graph.js    the only Graph API client (fetch + 10 s timeout; tests stub it with setTransport)
 *   meta/config.js   platform Meta app config (PlatformSecret/meta) and the signed OAuth state
 *   meta/store.js    server-only collections: MetaConnection, MetaPendingConnect, MetaSeen, MetaThread
 *   meta/connect.js  metaSaveAppConfig, metaAppStatus, metaConnectUrl, metaOAuthCallback, metaPendingPages,
 *                    metaConnectPages, metaConnections, metaDisconnect
 *   meta/webhook.js  metaWebhook (verify + inbound messages -> contacts + Activities)
 *   meta/send.js     send() used by channels.deliverOutbound (24-hour rule, HUMAN_AGENT, error mapping)
 */
const connect = require("./meta/connect");
const webhook = require("./meta/webhook");
const { send } = require("./meta/send");

module.exports = {
  send,
  cloudFunctions: { ...connect.cloudFunctions, ...webhook.cloudFunctions },
};
