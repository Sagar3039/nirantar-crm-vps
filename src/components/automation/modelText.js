/**
 * Words of the workflow catalogs (trigger / action names, field labels, run statuses, recipe descriptions) in the
 * person's language.
 *
 * The catalogs are plain modules that node tests import, so they keep their English text and never load the app's
 * i18n setup. localizeTexts() turns each English label into a getter that asks i18next for
 * "automation:model.s.<key of the English text>" when it is read: once the app has started i18next (src/i18n) the
 * screens get Spanish, while node tests (i18next never started) keep reading the English. The dictionary is
 * src/i18n/resources/<lng>/automation/model.json, regenerated from the catalogs by scripts/i18n-automation-model.mjs.
 */
import i18next from "i18next";

/** Properties that hold words a person reads. Not "title": steps carry task titles the customer typed. */
export const TEXT_PROPS = ["label", "desc", "description", "placeholder", "hint", "operandLabel", "shortLabel"];

/** Text -> stable key: "Send email" -> "send_email"; long, non-ASCII or mixed-case text gets a short hash so keys never collide. */
export function textKey(text) {
  const s = String(text);
  const slug = s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  const short = slug.slice(0, 40).replace(/_+$/, "");
  return short === slug && slug && /^[\x20-\x7e]*$/.test(s) && !/[A-Z]/.test(s.slice(1)) ? short : `${short || "t"}_${h.toString(36)}`;
}

/** The English text in the person's language (English until i18next has started; node tests). */
export function modelText(text) {
  if (typeof text !== "string" || !/\p{L}{2,}/u.test(text)) return text;
  if (!i18next.isInitialized) return text;
  return i18next.t(`automation:model.s.${textKey(text)}`, { defaultValue: text, skipInterpolation: true });
}

const seen = new WeakSet();
/**
 * Make every TEXT_PROPS string in these objects / arrays (walked deep, except into `skip` keys) read through
 * modelText. Returns the same value. Values stay enumerable, so spreads and JSON copies still carry the text.
 */
export function localizeTexts(value, { skip = [] } = {}) {
  if (!value || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const v of value) localizeTexts(v, { skip });
    return value;
  }
  for (const key of Object.keys(value)) {
    if (skip.includes(key)) continue;
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !("value" in desc)) continue;
    const v = desc.value;
    if (TEXT_PROPS.includes(key) && typeof v === "string") {
      if (!desc.configurable) continue;
      Object.defineProperty(value, key, { enumerable: true, configurable: true, get: () => modelText(v), set(next) { Object.defineProperty(this, key, { value: next, enumerable: true, configurable: true, writable: true }); } });
    } else if (v && typeof v === "object") {
      localizeTexts(v, { skip });
    }
  }
  return value;
}

/** Every English text localizeTexts would translate in these values (for the dictionary script). */
export function collectTexts(value, { skip = [] } = {}, out = new Set(), walked = new WeakSet()) {
  if (!value || typeof value !== "object" || walked.has(value)) return out;
  walked.add(value);
  if (Array.isArray(value)) { for (const v of value) collectTexts(v, { skip }, out, walked); return out; }
  for (const key of Object.keys(value)) {
    if (skip.includes(key)) continue;
    const desc = Object.getOwnPropertyDescriptor(value, key);
    const v = desc && "get" in desc && desc.get ? undefined : value[key];
    if (TEXT_PROPS.includes(key) && typeof value[key] === "string" && /\p{L}{2,}/u.test(value[key])) out.add(rawOf(value, key));
    else if (v && typeof v === "object") collectTexts(v, { skip }, out, walked);
  }
  return out;
}
/** The English behind a localized getter (i18next is never started in node, so reading it gives the English). */
const rawOf = (obj, key) => obj[key];
