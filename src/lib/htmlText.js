/**
 * The text of an HTML string, read without running it. DOMParser builds an inert document: no scripts run, no images
 * load and no event handlers (onerror, onload, ...) fire, unlike setting innerHTML on an element of the page, where a
 * stored <img onerror> runs even when the element is never attached.
 */
export function htmlToText(html) {
  const s = String(html ?? "");
  if (!s) return "";
  if (typeof DOMParser === "undefined") return s.replace(/<[^>]*>/g, " ");
  const doc = new DOMParser().parseFromString(s, "text/html");
  return doc.body?.textContent || "";
}
