import React from 'react'
import ReactDOM from 'react-dom/client'
import App from '@/App.jsx'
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
ReactDOM.createRoot(document.getElementById('root')).render(
  <PageErrorBoundary fullScreen>
    <App />
  </PageErrorBoundary>
)