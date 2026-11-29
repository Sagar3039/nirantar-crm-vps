/* The three helpers of functions/src/sites/forms.js that blocks.cjs needs (copied unchanged; the rest of forms.js is
 * server/src/lib/formModel.js). */
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_TEXT = 500;

function cleanStr(v, max = MAX_TEXT) {
  if (v === undefined || v === null) return "";
  // eslint-disable-next-line no-control-regex
  return String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
}

function isId(v) {
  return typeof v === "string" && ID_RE.test(v);
}

function sanitizeColor(v, fallback) {
  const s = String(v || "").trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : fallback;
}

module.exports = { cleanStr, isId, sanitizeColor };
