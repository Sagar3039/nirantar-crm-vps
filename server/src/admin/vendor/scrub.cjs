/* Vendored unchanged from functions/src/dataRights/scrub.js. Re-copy when the Firebase file changes. */
/**
 * Makes a Firestore document safe to hand to a customer: secrets are replaced by REMOVED, Firestore value types
 * become plain JSON.
 *
 * A field is a secret when its NAME says so (password, pass, pwd, PIN, token, secret, API / access key, JWT, session,
 * key/token hash, nonce, credentials, Authorization header ...) and it holds text or a nested object. Numbers and
 * booleans under such names are counters and flags ("tokens_used": 1200, "token_count": 3, "has_password": true) and
 * are kept, except under a name that IS a secret ("pin": 4321, "otp": 123456, "login_pin": 9999).
 *
 * Name / value pairs - the headers, query and form fields of a workflow webhook step ({ key: "X-API-Key", value: ... },
 * { name: "Authorization", value: ... }) - lose their value when the key or name is a secret.
 *
 * Inside any text: a key that LOOKS like a provider key (Stripe sk_live_..., SendGrid SG...., Google ya29....,
 * "Bearer ...") is blanked wherever it appears, so a key pasted into a note or a workflow step does not leave with the
 * export either; so are the user:password part of a URL (https://user:pass@host) and the value of a secret-named query
 * parameter (?api_key=, &access_token=, &token=, &key=, &secret=, &signature=, &sig=, &password=, ...).
 */
const REMOVED = "[removed: secret]";

// Tested against the field name lower-cased with separators dropped ("Auth-Token" -> "authtoken").
const SECRET_NAME = new RegExp([
  "password", "passwd", "passphrase", "passcode", "secret", "token", "apikey", "accesskey", "privatekey", "signingkey",
  "encryptionkey", "pwd", "jwt",
  "(key|token|password|pass|secret|pin|otp)hash", "nonce", "credential", "authorization", "authheader", "cookie",
  "^otp$", "otpcode", "^pin$", "pincode",
].join("|"));
// Short words that would match too much inside other words ("passenger", "shipping", "session_id"): a secret only as
// the last word of the name ("smtp_pass", "door_pin", "sms_otp", "user_session", "pass").
const SECRET_LAST_WORDS = new Set(["pass", "pin", "otp", "session"]);
// A number under one of these is a secret too (normalized whole names, or the last word of the name).
const SECRET_NUMBER_NAMES = new Set([
  "password", "passwd", "passcode", "passphrase", "pass", "pwd", "pin", "pincode", "otp", "otpcode", "secret", "token",
  "apikey", "accesskey", "authtoken", "accesstoken", "refreshtoken", "privatekey", "jwt",
]);
const SECRET_NUMBER_LAST_WORDS = new Set(["password", "passwd", "passcode", "passphrase", "pass", "pwd", "pin", "pincode", "otp", "secret"]);
// Query parameters (and pair names) that hold a secret although the field-name rules alone would not say so.
const SECRET_PARAMS = new Set(["key", "sig", "signature"]);

const normalized = (key) => String(key).toLowerCase().replace(/[^a-z0-9]/g, "");
const words = (key) => String(key).replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const lastWord = (key) => { const w = words(key); return w[w.length - 1] || ""; };

const isSecretName = (key) => SECRET_NAME.test(normalized(key)) || SECRET_LAST_WORDS.has(lastWord(key));
const isSecretNumberName = (key) => SECRET_NUMBER_NAMES.has(normalized(key)) || SECRET_NUMBER_LAST_WORDS.has(lastWord(key));
/** A query parameter, header or form field whose value is a secret ("api_key", "X-API-Key", "Authorization", "sig"). */
const isSecretParam = (name) => isSecretName(name) || SECRET_PARAMS.has(normalized(name));

const SECRET_VALUES = [
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/g, // Stripe secret / restricted keys
  /\bwhsec_[A-Za-z0-9]{10,}/g, // Stripe webhook signing secret
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, // SendGrid API key
  /\bya29\.[A-Za-z0-9._-]{20,}/g, // Google OAuth access token
  /\b1\/\/[A-Za-z0-9_-]{30,}/g, // Google OAuth refresh token
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack token
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g, // GitHub token
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/g,
  /\bBasic\s+[A-Za-z0-9+/=]{20,}/g,
];

// scheme://userinfo@ - the userinfo (user, user:password, or a token used as the user name) is removed.
const URL_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)([^\s/?#@"'<>]+)@/gi;
// ?name=value, &name=value, #name=value (OAuth puts tokens in the fragment).
const URL_PARAM = /([?&#])([A-Za-z0-9_.~%[\]-]+)=([^&#\s"'<>]*)/g;
const PLACEHOLDER = /^(\{|%7B|\$\{|\$%7B|\[removed)/i;

function decodeName(name) {
  try { return decodeURIComponent(name); } catch { return name; }
}

function cleanString(s, stats) {
  let out = s;
  let removed = 0;
  for (const re of SECRET_VALUES) {
    re.lastIndex = 0;
    if (re.test(out)) {
      re.lastIndex = 0;
      out = out.replace(re, REMOVED);
      removed += 1;
    }
  }
  if (out.includes("@")) {
    out = out.replace(URL_USERINFO, (m, scheme) => { removed += 1; return `${scheme}${REMOVED}@`; });
  }
  if (out.includes("=")) {
    out = out.replace(URL_PARAM, (m, sep, name, value) => {
      // A template placeholder (?token={{contact.token}}, ${key}) is not a secret: email templates keep working.
      if (!value || PLACEHOLDER.test(value) || !isSecretParam(decodeName(name))) return m;
      removed += 1;
      return `${sep}${name}=${REMOVED}`;
    });
  }
  if (stats) stats.removed += removed;
  return out;
}

/** Is this value worth blanking under a secret name? Empty text and null stay as they are (nothing to hide). */
function hasContent(v, key) {
  if (typeof v === "string") return v.length > 0;
  if (typeof v === "number" || typeof v === "bigint") return isSecretNumberName(key);
  return v !== null && v !== undefined && typeof v === "object";
}

/** { key: "X-API-Key", value: "..." } / { name: "Authorization", value: "..." }: the value is a secret. */
function isSecretPair(v) {
  if (!Object.prototype.hasOwnProperty.call(v, "value")) return false;
  return [v.key, v.name].some((n) => typeof n === "string" && n.trim() !== "" && isSecretParam(n.trim()));
}
const pairValueHasContent = (x) => (typeof x === "string" ? x.length > 0 : typeof x === "number" || typeof x === "bigint" || (x !== null && typeof x === "object"));

/** scrub(value, stats?) -> JSON-safe copy. `stats.removed` counts the values that were blanked. */
function scrub(v, stats = null, depth = 0) {
  if (v === null || v === undefined) return v === undefined ? undefined : null;
  if (typeof v === "string") return cleanString(v, stats);
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v;
  if (typeof v === "bigint") return v.toString();
  if (typeof v !== "object") return null; // functions, symbols
  if (depth > 40) return null;
  if (typeof v.toDate === "function") {
    try { return v.toDate().toISOString(); } catch { return null; }
  }
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return Buffer.from(v).toString("base64");
  // DocumentReference: its path, never its internals (they hold the whole Firestore client).
  if (typeof v.path === "string" && v.firestore && typeof v.firestore === "object") return v.path;
  if (typeof v.latitude === "number" && typeof v.longitude === "number" && Object.keys(v).length <= 2) {
    return { latitude: v.latitude, longitude: v.longitude };
  }
  if (Array.isArray(v)) return v.map((x) => { const y = scrub(x, stats, depth + 1); return y === undefined ? null : y; });
  const secretPair = isSecretPair(v);
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if ((isSecretName(k) && hasContent(x, k)) || (secretPair && k === "value" && pairValueHasContent(x))) {
      out[k] = REMOVED;
      if (stats) stats.removed += 1;
      continue;
    }
    const y = scrub(x, stats, depth + 1);
    if (y !== undefined) out[k] = y;
  }
  return out;
}

module.exports = { scrub, isSecretName, isSecretParam, REMOVED };
