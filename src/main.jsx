import React, { Suspense, lazy, useEffect, useState } from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom'
import { preloadLandingAssets } from '@/pages/landing/assets'
import PageErrorBoundary from '@/components/PageErrorBoundary'
import '@/index.css'

// Force neutral Nirantar branding (overrides platform-injected "Base44" title/favicon)
const FAVICON_HREF = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%232563eb'/%3E%3Cpath d='M9 23V9h3.2l7.6 9.4V9H23v14h-3.2l-7.6-9.4V23H9z' fill='white'/%3E%3C/svg%3E";

const applyBranding = () => {
  if (document.title !== "Nirantar") document.title = "Nirantar";
  let icon = document.querySelector("link[rel='icon']");
  if (!icon) {
    icon = document.createElement("link");
    icon.rel = "icon";
    document.head.appendChild(icon);
  }
  if (!icon.href.includes("data:image/svg")) icon.href = FAVICON_HREF;
};

applyBranding();
// Re-apply once after the platform runtime script finishes injecting
setTimeout(applyBranding, 0);
setTimeout(applyBranding, 500);

// Outermost safety net: a crash in a provider, the router or anything above the layouts shows a reload panel
// instead of a blank screen. (Each layout has its own boundary below this one, so most crashes never get this far.)
// Fast start for the public landing page: on "/" only React + the landing chunk download. The full app
// (Firebase, auth, the logged-in shell) is fetched in the background once the page is idle, and takes over
// the moment the visitor navigates anywhere else. Every other URL boots the full app straight away.
const loadApp = () => import('@/App.jsx');
const App = lazy(loadApp);
const LandingPage = lazy(() => import('@/pages/LandingPage'));
const startsOnLanding = window.location.pathname === '/';
if (!startsOnLanding) loadApp(); // start the download before React even renders
else {
  // Every Taste kit file the landing page uses starts downloading now, in parallel.
  preloadLandingAssets();
  // The moment a visitor points at, focuses or taps an in-app link, fetch the app so the click is instant.
  const onIntent = (e) => {
    const a = e.target?.closest?.("a[href^='/']");
    if (!a || a.getAttribute('href') === '/') return;
    loadApp();
    for (const t of ['pointerover', 'focusin', 'touchstart']) document.removeEventListener(t, onIntent, true);
  };
  for (const t of ['pointerover', 'focusin', 'touchstart']) document.addEventListener(t, onIntent, { capture: true, passive: true });
}

function LeaveLanding({ onLeave }) {
  const { pathname } = useLocation();
  useEffect(() => { if (pathname !== '/') onLeave(); }, [pathname, onLeave]);
  return null;
}

function Root() {
  const [full, setFull] = useState(!startsOnLanding);
  useEffect(() => {
    if (full) return undefined;
    // Warm the app chunk only after the landing page is fully up (its own scripts loaded), then wait for an
    // idle moment, so the download and parse never compete with what the visitor is looking at.
    // Fallback: 6 s after start if the ready signal never comes.
    const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 300));
    let timer = 0;
    const warm = () => { window.removeEventListener('landing:ready', warm); clearTimeout(fallback); timer = setTimeout(() => idle(() => { loadApp(); }, { timeout: 4000 }), 1500); };
    const fallback = setTimeout(warm, 6000);
    window.addEventListener('landing:ready', warm);
    return () => { window.removeEventListener('landing:ready', warm); clearTimeout(fallback); clearTimeout(timer); };
  }, [full]);

  if (full) {
    return (
      <Suspense fallback={null}>
        <App />
      </Suspense>
    );
  }
  return (
    <BrowserRouter>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="*" element={<LeaveLanding onLeave={() => setFull(true)} />} />
        </Routes>
      </Suspense>
      <LeaveLanding onLeave={() => setFull(true)} />
    </BrowserRouter>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <PageErrorBoundary fullScreen>
    <Root />
  </PageErrorBoundary>
)