import { BRAND } from "@/lib/brand";
import React, { Suspense, lazy, useEffect, useState } from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom'
import { preloadLandingAssets } from '@/pages/landing/assets'
import PageErrorBoundary from '@/components/PageErrorBoundary'
import { isAppHost, isVisitorPath, isMarketingPath, MARKETING_PATHS } from '@/lib/publicPaths'
import { clearManagedHead } from '@/lib/seo'
import { installErrorReporting } from '@/lib/errorReporting'
import '@/index.css'
import { loadBackendConfig, startBackendConfigRefresh } from '@/lib/backendEnv'

// First thing, so a crash while the app is starting is reported too.
installErrorReporting();

// Force neutral Inasuitcase branding (overrides platform-injected "Base44" title/favicon)
const FAVICON_HREF = "/favicon.svg";

const applyBranding = () => {
  // Only replace a missing or platform-injected title; pages that set their own (e.g. /pricing) keep it.
  if (!document.title || /base44/i.test(document.title)) document.title = BRAND.name;
  let icon = document.querySelector("link[rel='icon']");
  if (!icon) {
    icon = document.createElement("link");
    icon.rel = "icon";
    document.head.appendChild(icon);
  }
  if (!/\/favicon[^/]*\.(svg|png|ico)$|^data:image\/svg/.test(icon.href)) icon.href = FAVICON_HREF;
};

const path = window.location.pathname;
// A host that is not one of the app's own (see isAppHost / VITE_APP_HOSTS) may be a customer's custom domain
// pointed at a published funnel or website. Only "/" and "/<page-slug>" can be site pages there.
const onUnknownHost = !isAppHost(window.location.hostname, import.meta.env.VITE_APP_HOSTS);
const mayBeCustomDomainSite = onUnknownHost && /^\/[^/]*$/.test(path);
// The build prerenders the marketing pages (vite-plugin-seo.js): their content is already in #root.
const rootEl = document.getElementById('root');
const prerenderedRoute = rootEl?.getAttribute('data-prerendered') || null;
if (prerenderedRoute && onUnknownHost) {
  // A customer's domain that shares a path with a marketing page ("/", "/pricing", ...): that content and its head
  // tags are Inasuitcase's, not the customer's (the inline guard already hid it). Drop it before the site renders.
  rootEl.replaceChildren();
  rootEl.removeAttribute('data-prerendered');
  clearManagedHead();
  document.querySelectorAll('[data-taste]').forEach((el) => el.remove());
  for (const a of ['data-type', 'data-radius', 'data-buttons', 'data-ground', 'data-motion']) document.documentElement.removeAttribute(a);
  document.title = '';
}

// Published funnels / forms (and custom-domain sites) set their own title and favicon.
const ownBranding = mayBeCustomDomainSite || path.startsWith('/f/') || path.startsWith('/s/');

if (!ownBranding) {
  applyBranding();
  // Re-apply once after the platform runtime script finishes injecting
  setTimeout(applyBranding, 0);
  setTimeout(applyBranding, 500);
}

// Fast start for public pages. On the marketing pages ("/", product pages, pricing, FAQ, legal) and on visitor pages (hosted checkout, booking,
// appointment manage links, forms, published sites, member portal) only React + that page's chunk download.
// The full app (auth, the signed-in shell, every provider) is fetched only when needed and takes over the moment
// the visitor navigates anywhere else. Every other URL boots the full app straight away.
const loadApp = () => import('@/App.jsx');
const App = lazy(loadApp);
const MarketingPage = lazy(() => import('@/pages/LandingPage').then((m) => ({ default: m.MarketingPage })));
// Set before the first render when the page arrived prerendered: rendering it straight away (no Suspense
// fallback) means React replaces the prerendered markup with identical markup, with no blank frame between.
let EagerMarketingPage = null;
const PublicPay = lazy(() => import('@/pages/PublicPay'));
const PublicBooking = lazy(() => import('@/pages/PublicBooking'));
const AppointmentManage = lazy(() => import('@/pages/public/AppointmentManage'));
const PublicForm = lazy(() => import('@/pages/public/sites/PublicForm'));
const PublicSitePage = lazy(() => import('@/pages/public/sites/PublicSitePage'));
const SignDocument = lazy(() => import('@/pages/public/SignDocument'));
const SocialConnectInvite = lazy(() => import('@/pages/public/SocialConnectInvite'));
const HelpDeskContact = lazy(() => import('@/pages/public/helpdesk/HelpDeskContact'));
const HelpDeskFeedback = lazy(() => import('@/pages/public/helpdesk/HelpDeskFeedback'));
const HelpCenter = lazy(() => import('@/pages/public/helpdesk/HelpCenter'));
const MemberPortal = lazy(() => import('@/pages/portal/MemberPortal'));
// Toasts for visitor pages (the full app mounts its own). Fetched only on a visitor path, never on marketing pages.
const CutoverFreezeNotice = lazy(() => import('@/components/app/CutoverFreezeNotice'));
const SonnerToaster = lazy(() => import('@/components/ui/sonner').then((m) => ({ default: m.Toaster })));
// In-app confirmation dialogs (confirmAction) for visitor pages that ask before acting (the social connect invite page).
const VisitorConfirmHost = lazy(() => import('@/components/app/confirm').then((m) => ({ default: m.ConfirmHost })));

const startsOnLanding = isMarketingPath(path) && !onUnknownHost;
const startsOnVisitorPage = isVisitorPath(path);
const startsLight = startsOnLanding || startsOnVisitorPage || mayBeCustomDomainSite;
const isLightPath = (p) => isMarketingPath(p) || isVisitorPath(p);

if (!startsLight) loadApp(); // start the download before React even renders
else if (startsOnLanding) {
  // Every Taste kit file the landing page uses starts downloading now, in parallel (a prerendered page links them already).
  if (!prerenderedRoute) preloadLandingAssets();
  // The moment a visitor points at, focuses or taps an in-app link, fetch the app so the click is instant.
  const onIntent = (e) => {
    const a = e.target?.closest?.("a[href^='/']");
    if (!a || isMarketingPath(a.getAttribute('href').split('#')[0])) return;
    loadApp();
    for (const t of ['pointerover', 'focusin', 'touchstart']) document.removeEventListener(t, onIntent, true);
  };
  for (const t of ['pointerover', 'focusin', 'touchstart']) document.addEventListener(t, onIntent, { capture: true, passive: true });
}

function LeaveLight({ onLeave }) {
  const { pathname } = useLocation();
  useEffect(() => { if (!isLightPath(pathname)) onLeave(); }, [pathname, onLeave]);
  return null;
}

/** Hands over to the full app as soon as it renders (a URL the light router does not know). */
function Leave({ onLeave }) {
  useEffect(() => { onLeave(); }, [onLeave]);
  return null;
}

function VisitorToaster() {
  const { pathname } = useLocation();
  if (!isVisitorPath(pathname)) return null;
  return (
    <Suspense fallback={null}>
      <SonnerToaster richColors position="top-right" />
      <VisitorConfirmHost />
    </Suspense>
  );
}

/** Marketing pages and visitor pages without App.jsx. */
function LightRoutes({ onLeave }) {
  const Marketing = EagerMarketingPage || MarketingPage;
  return (
    <BrowserRouter>
      <Suspense fallback={null}>
        <Routes>
          {MARKETING_PATHS.map((p) => <Route key={p} path={p} element={<Marketing key={p} path={p} />} />)}
          <Route path="/pay/:type/:token" element={<PublicPay />} />
          <Route path="/sign/:token" element={<SignDocument />} />
          <Route path="/social-connect/:token" element={<SocialConnectInvite />} />
          <Route path="/help-desk/contact" element={<HelpDeskContact />} />
          <Route path="/help-desk/feedback/:token" element={<HelpDeskFeedback />} />
          <Route path="/help-desk" element={<HelpCenter view="home" />} />
          <Route path="/help-desk/search" element={<HelpCenter view="search" />} />
          <Route path="/help-desk/categories/:slug" element={<HelpCenter view="category" />} />
          <Route path="/help-desk/articles/:slug" element={<HelpCenter view="article" />} />
          <Route path="/book/:accountId/:slug" element={<PublicBooking />} />
          <Route path="/book/:slug" element={<PublicBooking />} />
          <Route path="/booking/:accountId/:slug" element={<PublicBooking />} />
          <Route path="/booking/:slug" element={<PublicBooking />} />
          <Route path="/appointment/:token" element={<AppointmentManage />} />
          <Route path="/f/:accountId/:formId" element={<PublicForm />} />
          <Route path="/s/:accountId/:siteSlug" element={<PublicSitePage />} />
          <Route path="/s/:accountId/:siteSlug/:pageSlug" element={<PublicSitePage />} />
          <Route path="/portal/:accountId" element={<MemberPortal />} />
          {/* Anything else (an unknown /f/... shape included) is the full app's job. */}
          <Route path="*" element={<Leave onLeave={onLeave} />} />
        </Routes>
      </Suspense>
      <LeaveLight onLeave={onLeave} />
      <VisitorToaster />
    </BrowserRouter>
  );
}

/** A customer's own domain: "/" and "/<page-slug>" of the site published on it. */
function CustomDomainSite({ onLeave }) {
  const host = window.location.hostname;
  return (
    <BrowserRouter>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/" element={<PublicSitePage host={host} />} />
          <Route path="/:pageSlug" element={<PublicSitePage host={host} />} />
          <Route path="*" element={<Leave onLeave={onLeave} />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}

function Root() {
  // 'app' = the full app; 'light' = landing / visitor pages; 'probe' -> 'site' = checking the host for a site.
  const [mode, setMode] = useState(() => {
    if (mayBeCustomDomainSite) return 'probe';
    if (startsOnLanding || startsOnVisitorPage) return 'light';
    return 'app';
  });
  const toApp = React.useCallback(() => setMode('app'), []);

  // Unknown host: is a published site connected to it? If not (e.g. the app itself on a domain missing from
  // VITE_APP_HOSTS) boot the app as usual.
  useEffect(() => {
    if (mode !== 'probe') return undefined;
    const ctrl = new AbortController();
    import('@/components/sites/publicApi')
      .then(({ fetchPublicPage }) => fetchPublicPage({ host: window.location.hostname }, { signal: ctrl.signal }))
      .then(() => setMode('site'))
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        loadApp();
        applyBranding();
        setMode(isMarketingPath(path) || isVisitorPath(path) ? 'light' : 'app');
      });
    return () => ctrl.abort();
  }, [mode]);

  useEffect(() => {
    if (mode !== 'light' || !startsOnLanding) return undefined;
    // Warm the app chunk only after the landing page is fully up (its own scripts loaded), then wait for an
    // idle moment, so the download and parse never compete with what the visitor is looking at.
    // Fallback: 6 s after start if the ready signal never comes.
    const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 300));
    let timer = 0;
    const warm = () => { window.removeEventListener('landing:ready', warm); clearTimeout(fallback); timer = setTimeout(() => idle(() => { loadApp(); }, { timeout: 4000 }), 1500); };
    const fallback = setTimeout(warm, 6000);
    window.addEventListener('landing:ready', warm);
    return () => { window.removeEventListener('landing:ready', warm); clearTimeout(fallback); clearTimeout(timer); };
  }, [mode]);

  if (mode === 'app') {
    return (
      <Suspense fallback={null}>
        <App />
      </Suspense>
    );
  }
  if (mode === 'probe') return null;
  if (mode === 'site') return <CustomDomainSite onLeave={toApp} />;
  return <LightRoutes onLeave={toApp} />;
}

const mount = () => ReactDOM.createRoot(document.getElementById('root')).render(
  <PageErrorBoundary fullScreen>
    <Root />
    {import.meta.env.VITE_CRM_API_URL ? <Suspense fallback={null}><CutoverFreezeNotice /></Suspense> : null}
  </PageErrorBoundary>
);

if (prerenderedRoute && startsOnLanding && isMarketingPath(path)) {
  import('@/pages/LandingPage')
    .then((m) => { EagerMarketingPage = m.MarketingPage; })
    .catch(() => {})
    .finally(mount);
  loadBackendConfig().finally(() => startBackendConfigRefresh());
} else {
  // Which sub-accounts run on the VPS (one runtime list for every module, src/lib/backendEnv.js) is known before the
  // first screen reads data; at most 3 s, then the last known list (or the build-time one).
  loadBackendConfig().finally(() => { mount(); startBackendConfigRefresh(); });
}
