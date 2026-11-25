/**
 * Browser Back / Forward, offered to a guard before the router sees it (components/import/useAbandonGuard.js).
 * Window listeners run in the order they were added - in Chrome a capture listener too - and the router's own unmounts
 * the page at once. So this module must be loaded before <BrowserRouter> mounts: components/contacts/
 * BackgroundImportPopup.jsx, which App.jsx imports, loads it.
 */
const guards = [];

if (typeof window !== "undefined") {
  window.addEventListener("popstate", (e) => guards[guards.length - 1]?.(e), true);
}

/** fn(event) is asked about every Back / Forward until the returned function is called. */
export function holdBack(fn) {
  guards.push(fn);
  return () => {
    const i = guards.indexOf(fn);
    if (i >= 0) guards.splice(i, 1);
  };
}
