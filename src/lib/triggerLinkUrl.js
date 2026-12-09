/**
 * A trigger link's destination may carry merge tags after the site's address ({{contact.first_name}},
 * {{custom_values.promo}}): the VPS fills them in for the contact who clicks (server/src/conversations/triggerLinks.js
 * renderTargetUrl). Pure, unit-tested in tests/inbox-sla.test.js.
 *
 * checkTriggerTargetUrl(input, normalize) -> { url } | { error }   `normalize` = functionsBaseUrl.normalizeTargetUrl;
 * error "tag_in_host" when a tag sits in the address itself (the page shows its own text for it).
 */
const TAG = /\{\{[^}]*\}\}/g;

export function checkTriggerTargetUrl(input, normalize) {
  const raw = String(input || "").trim();
  if (!raw.includes("{{")) return normalize(raw);
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*\{\{/i.test(withScheme)) return { error: "tag_in_host" };
  const probe = normalize(withScheme.replace(TAG, "x"));
  if (probe.error) return probe;
  return { url: withScheme };
}
