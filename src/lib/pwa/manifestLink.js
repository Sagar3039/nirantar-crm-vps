/**
 * The <link rel="manifest"> of the app's own pages, and its white-label variant.
 *
 * The static HTML has no manifest link: only the app (PwaHost) adds it, so a customer's published site, a payment
 * page or a booking page is never offered as an installable Inasuitcase app.
 *
 * White label: the app is served from one address for every agency, so the manifest can't be chosen by domain (an
 * agency has no app domain of its own; custom domains serve published sites). Instead, after sign-in, the agency's
 * name, accent colour and app icon replace the defaults through a blob: manifest (brandedManifest), and the iPhone
 * home-screen title / icon follow. Installing before signing in uses the default Inasuitcase manifest.
 */
import { MANIFEST_PATH, brandedManifest } from "./manifest";

const APPLE_TITLE = "apple-mobile-web-app-title";

function linkEl() {
  return typeof document === "undefined" ? null : document.querySelector("link[rel='manifest']");
}

/** Adds (or points back to) the default manifest. */
export function ensureManifestLink(href = MANIFEST_PATH) {
  if (typeof document === "undefined") return;
  let link = linkEl();
  if (!link) {
    link = document.createElement("link");
    link.rel = "manifest";
    document.head.appendChild(link);
  }
  if (link.getAttribute("href") !== href) link.setAttribute("href", href);
}

export function removeManifestLink() {
  linkEl()?.remove();
}

function setMeta(name, content) {
  let el = document.querySelector(`meta[name='${name}']`);
  const prev = el?.getAttribute("content") ?? null;
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute("name", name);
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
  return () => {
    if (prev === null) el.remove();
    else el.setAttribute("content", prev);
  };
}

function setAppleIcon(href) {
  const el = document.querySelector("link[rel='apple-touch-icon']");
  if (!el) return () => {};
  const prev = el.getAttribute("href");
  el.setAttribute("href", href);
  return () => (prev ? el.setAttribute("href", prev) : el.removeAttribute("href"));
}

/**
 * Applies an agency's branded manifest (agency doc data). Returns an undo function (back to the default manifest),
 * or null when the agency has no branding for the app.
 */
export function applyBrandedManifest(agency) {
  if (typeof document === "undefined" || typeof URL?.createObjectURL !== "function") return null;
  const manifest = brandedManifest(agency, window.location.origin);
  if (!manifest) return null;
  const url = URL.createObjectURL(new Blob([JSON.stringify(manifest)], { type: "application/manifest+json" }));
  ensureManifestLink(url);
  const undo = [setMeta(APPLE_TITLE, manifest.short_name)];
  const icon = manifest.icons.find((i) => !String(i.src).includes("/icons/"));
  if (icon) undo.push(setAppleIcon(icon.src));
  return () => {
    undo.forEach((fn) => fn());
    if (linkEl()?.getAttribute("href") === url) ensureManifestLink();
    URL.revokeObjectURL(url);
  };
}
