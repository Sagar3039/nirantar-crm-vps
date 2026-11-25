/**
 * Cloud Storage access for conversation attachments (Admin SDK, server only).
 *   - loadAttachmentFiles: downloads files the client uploaded to accounts/{accountId}/conversations/** so they can be
 *     attached to an outgoing email. Paths are validated by helpers.cleanAttachments first.
 *   - saveInboundFile: stores an inbound email attachment under the same prefix and returns a token download URL,
 *     the same kind of URL the web SDK's getDownloadURL produces.
 */
const crypto = require("node:crypto");
const { admin } = require("../lib/admin");
const { conversationStoragePrefix, MAX_ATTACHMENT_BYTES } = require("./helpers");

function bucket() {
  return admin.storage().bucket();
}

async function loadAttachmentFiles(attachments) {
  const out = [];
  let total = 0;
  for (const a of attachments || []) {
    const [data] = await bucket().file(a.path).download();
    total += data.length;
    if (total > MAX_ATTACHMENT_BYTES) throw new Error("Attachments are limited to 10 MB in total.");
    out.push({ filename: a.name, content_type: a.content_type, data });
  }
  return out;
}

function safeName(name) {
  return String(name || "file").replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "file";
}

/** The sender's own words for the file's type: a real type or plain bytes. */
function safeType(contentType) {
  const type = String(contentType || "").trim().slice(0, 100);
  return /^[a-z0-9][\w.+-]*\/[\w.+-]+(\s*;[\x20-\x7e]*)?$/i.test(type) ? type : "application/octet-stream";
}

// Pages, scripts and drawings with scripts that someone sends us are downloaded, never shown as a web page.
const ACTIVE_TYPE = /^(text\/(html|xml|javascript)|application\/(xhtml|xml|javascript|x-javascript|ecmascript)|image\/svg)/i;

async function saveInboundFile(accountId, folder, filename, contentType, data) {
  const b = bucket();
  const token = crypto.randomUUID();
  const type = safeType(contentType);
  const path = `${conversationStoragePrefix(accountId)}inbound/${folder}/${Date.now()}_${token.slice(0, 6)}_${safeName(filename)}`;
  await b.file(path).save(data, {
    resumable: false,
    metadata: { contentType: type, ...(ACTIVE_TYPE.test(type) ? { contentDisposition: "attachment" } : {}), metadata: { firebaseStorageDownloadTokens: token } },
  });
  const url = `https://firebasestorage.googleapis.com/v0/b/${b.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
  return { path, url, name: filename, content_type: type, size: data.length };
}

module.exports = { loadAttachmentFiles, saveInboundFile };
