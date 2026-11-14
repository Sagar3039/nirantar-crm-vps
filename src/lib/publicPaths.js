/**
 * Pages for customers and visitors (not the team): hosted checkout, booking, appointment manage links, forms,
 * published funnels/websites and the member portal. They never read the staff login state, so src/main.jsx boots
 * them without the signed-in app (App.jsx) and App.jsx lets them skip the auth gate.
 *
 * Kept dependency-free on purpose: main.jsx imports it before anything else.
 */
export const VISITOR_PREFIXES = ['/pay/', '/book/', '/booking/', '/appointment/', '/f/', '/s/', '/portal/'];

export function isVisitorPath(pathname = '') {
  return VISITOR_PREFIXES.some((p) => pathname.startsWith(p));
}

/**
 * Hosts that serve the app itself. Any other host is a customer's custom domain pointed at a published site.
 * VITE_APP_HOSTS (comma-separated) adds hosts; Firebase Hosting defaults and preview channels are always app hosts.
 */
export function isAppHost(hostname = '', extra = '') {
  const host = String(hostname).toLowerCase();
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.web.app') || host.endsWith('.firebaseapp.com')) return true;
  // Private / LAN addresses used while developing.
  if (/^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+(\.\d+)?$/.test(host)) return true;
  return String(extra || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
    .includes(host);
}
