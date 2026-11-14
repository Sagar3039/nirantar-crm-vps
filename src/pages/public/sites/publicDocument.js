/**
 * Small helpers for public site/form pages: page title + meta tags, and a light page ground
 * (the app's index.css paints html/body dark for the signed-in UI).
 */
function setMeta(attr, key, content) {
  let el = document.head.querySelector(`meta[${attr}="${key}"]`);
  if (!content) {
    if (el && el.dataset.sites === "1") el.remove();
    return;
  }
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attr, key);
    el.dataset.sites = "1";
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

/** Applies title / description / og tags. Re-applied shortly after, because main.jsx re-brands the tab once on boot. */
export function applySeo({ title, description, image, url }) {
  const apply = () => {
    if (title) document.title = title;
    setMeta("name", "description", description);
    setMeta("property", "og:title", title);
    setMeta("property", "og:description", description);
    setMeta("property", "og:image", image);
    setMeta("property", "og:url", url);
    setMeta("name", "twitter:card", image ? "summary_large_image" : "summary");
  };
  apply();
  const t = setTimeout(apply, 700);
  return () => clearTimeout(t);
}

/** Paints html/body with the page's own background while a public page is mounted. */
export function paintPageGround(color) {
  const html = document.documentElement;
  const prev = { html: html.style.background, body: document.body.style.background, scheme: html.style.colorScheme };
  html.style.background = color;
  document.body.style.background = color;
  html.style.colorScheme = "light";
  return () => {
    html.style.background = prev.html;
    document.body.style.background = prev.body;
    html.style.colorScheme = prev.scheme;
  };
}
