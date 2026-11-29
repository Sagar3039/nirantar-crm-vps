/**
 * VPS stand-in for require("./liveChat") in conversations/channels.js: deliverOutbound's website-chat send, answered by
 * the VPS live chat service (src/liveChat/index.js liveChatService(...).send), wired in src/meta/index.js.
 */
"use strict";
const { need } = require("./runtime.cjs");

const send = (args) => need("liveChatSend")(args);

module.exports = { send };
