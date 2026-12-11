/**
 * Pages for customers and visitors (not the team): hosted checkout, booking, appointment manage links, forms,
 * published funnels/websites and the member portal. They never read the staff login state, so src/main.jsx boots
 * them without the signed-in app (App.jsx) and App.jsx lets them skip the auth gate.
 *
 * Kept dependency-free on purpose: main.jsx imports it before anything else.
 */
export const VISITOR_PREFIXES = ['/pay/', '/book/', '/booking/', '/appointment/', '/f/', '/s/', '/portal/', '/sign/', '/social-connect/', '/help-desk/'];

export function isVisitorPath(pathname = '') {
  // /help-desk itself is the public help center's home (its pages are under /help-desk/).
  return VISITOR_PREFIXES.some((p) => pathname.startsWith(p)) || pathname === '/help-desk';
}

/**
 * Public marketing pages (home, product pages, pricing, FAQ, legal). Their content is registered in
 * src/pages/landing/pages.js; they boot without the signed-in app, like the home page.
 */
export const MARKETING_PATHS = [
  '/',
  '/product/inbox',
  '/product/bookings',
  '/product/payments',
  '/product/workflows',
  '/product/team-roles',
  '/product/saas-mode',
  '/product/sites',
  '/product/marketing',
  '/product/crm',
  '/product/documents',
  '/product/reputation',
  '/product/memberships',
  '/product/ai-agents',
  '/product/reporting',
  '/integrations',
  '/pricing',
  '/holiday-offer',
  '/faq',
  '/privacy',
  '/terms',
  '/features',
  '/compare',
];

export function isMarketingPath(pathname = '') {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return MARKETING_PATHS.includes(p);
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
