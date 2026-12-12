import { lazy } from 'react';

const RELOAD_FLAG = 'nirantar:chunk-reload';

/** True when an error looks like "the JS file for this page could not be downloaded" (usually a stale tab after a deploy). */
export const isChunkLoadError = (error) => {
  const msg = String(error?.message || error || '');
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\w-]+ failed|ChunkLoadError/i.test(msg);
};

/** Page key (src/lib/pageShapes.js) -> what downloads that page. */
const pages = new Map();

/** Fetches a page's code ahead of the click. Once, quietly: opening the page is what reports a problem. */
export function preloadPage(key) {
  const load = pages.get(key);
  if (!load) return;
  pages.delete(key);
  load().catch(() => pages.set(key, load));
}

/**
 * React.lazy for route pages. After a new deploy, an already-open tab still points at old file names that no longer
 * exist, so the first page it has not loaded yet fails to download. We reload once to pick up the new build; if it
 * fails again the error boundary shows a "Reload" panel instead of looping.
 * `key` is the page it opens (pageKey in src/lib/pageShapes.js): the sidebar fetches it ahead with preloadPage.
 */
export default function lazyWithRetry(factory, key) {
  if (key) pages.set(key, factory);
  return lazy(async () => {
    try {
      const mod = await factory();
      try { sessionStorage.removeItem(RELOAD_FLAG); } catch (e) { console.debug("lazyWithRetry storage unavailable:", e); }
      return mod;
    } catch (error) {
      if (isChunkLoadError(error)) {
        let alreadyReloaded = true;
        try {
          alreadyReloaded = sessionStorage.getItem(RELOAD_FLAG) === '1';
          if (!alreadyReloaded) sessionStorage.setItem(RELOAD_FLAG, '1');
        } catch (e) { console.debug("lazyWithRetry storage unavailable on chunk error:", e); }
        if (!alreadyReloaded && typeof window !== 'undefined') {
          window.location.reload();
          return new Promise(() => {}); // keep the spinner up while the reload happens
        }
      }
      throw error;
    }
  });
}
