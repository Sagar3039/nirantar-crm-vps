/**
 * Cloud Storage access for conversation attachments (Admin SDK, server only).
 *   - loadAttachmentFiles: downloads files the client uploaded to accounts/{accountId}/conversations/** so they can be
 *     attached to an outgoing email (SendGrid / Gmail / Outlook). Paths are validated by helpers.cleanAttachments first.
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

async function saveInboundFile(accountId, folder, filename, contentType, data) {
  const b = bucket();
  const token = crypto.randomUUID();
  const path = `${conversationStoragePrefix(accountId)}inbound/${folder}/${Date.now()}_${safeName(filename)}`;
  await b.file(path).save(data, {
    resumable: false,
    metadata: { contentType: contentType || "application/octet-stream", metadata: { firebaseStorageDownloadTokens: token } },
  });
  const url = `https://firebasestorage.googleapis.com/v0/b/${b.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
  return { path, url, name: filename, content_type: contentType || "application/octet-stream", size: data.length };
}

module.exports = { loadAttachmentFiles, saveInboundFile };
