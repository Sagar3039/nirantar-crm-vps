/**
 * DLT category labels and hints in the person's language (namespace `lib`, lib/smsDlt.json).
 *
 * src/lib/smsDlt.js has to stay byte-identical to the server copy (functions/src/sms/dlt.js), so its CATEGORIES keep
 * the English text as data; the screens that show a category call these instead. Category keys stay as they are.
 */
import { CATEGORIES, normalizeCategory } from "./smsDlt.js";
import { lt } from "./libText.js";

/** "Service (implicit)" for "Service Implicit", "SI", "service_implicit" ...; "" when it is not a DLT category. */
export function dltCategoryLabel(raw) {
  const key = normalizeCategory(raw);
  const c = key ? CATEGORIES[key] : null;
  return c ? lt(`smsDlt.categories.${key}.label`, {}, c.label) : "";
}

/** The one-line explanation of a category (when it may be sent); "" when it is not a DLT category. */
export function dltCategoryHint(raw) {
  const key = normalizeCategory(raw);
  const c = key ? CATEGORIES[key] : null;
  return c ? lt(`smsDlt.categories.${key}.hint`, {}, c.hint) : "";
}
