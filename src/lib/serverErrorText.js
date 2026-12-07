/**
 * The text of an API error in the person's language. The API adds `error.key` (and `params`) to the messages people
 * see most (server/src/lib/errorKeys.js); the i18n runtime registers the translator at start-up (src/i18n/index.js),
 * so this module stays plain (node tests import the API models directly). Without a key or a translator: the English
 * `message` from the server, else `fallback`.
 */
let translate = null;

/** fn(key, params, englishMessage) -> text */
export function setServerErrorTranslator(fn) { translate = typeof fn === "function" ? fn : null; }

export function serverErrorText(error, fallback = "") {
  const message = error?.message || fallback || "";
  if (!error?.key || !translate) return message;
  try {
    return translate(String(error.key), error.params && typeof error.params === "object" ? error.params : {}, message) || message;
  } catch {
    return message;
  }
}

/** key / params / the English message copied onto an Error built from an API error body. */
export function withServerKey(err, error) {
  if (error?.key) {
    err.key = String(error.key);
    if (error.params && typeof error.params === "object") err.params = error.params;
  }
  if (error?.message) err.serverMessage = error.message;
  return err;
}
