/** VPS stand-in for functions/src/conversations/storage.js saveInboundFile: files on the VPS disk (src/files). */
"use strict";
const { need } = require("./runtime.cjs");

/** -> { path, url, name, content_type, size } */
function saveInboundFile(accountId, folder, name, contentType, buffer) {
  return need("saveFile")(accountId, folder, name, contentType, buffer);
}

module.exports = { saveInboundFile };
