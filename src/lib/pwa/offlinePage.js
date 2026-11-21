/**
 * dist/offline.html: what the service worker shows when an app page can't be loaded because there is no connection.
 * Static and self-contained (no app code, no external files), so it works from the cache alone. Neutral wording, no
 * brand name: agencies use the app under their own name. Reloads by itself once the connection is back.
 */
export function renderOfflinePage() {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>You're offline</title>
    <meta name="robots" content="noindex, nofollow" />
    <meta name="theme-color" content="#08090a" />
    <style>
      html { color-scheme: dark; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #08090a; color: #f7f8f8; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
      main { max-width: 26rem; padding: 2rem; text-align: center; }
      h1 { font-size: 1.375rem; margin: 0; letter-spacing: -.01em; }
      p { color: #8a8f98; margin: .5rem 0 0; }
      button { margin-top: 1.5rem; font: inherit; font-size: .9375rem; color: #fff; background: #2563eb; border: 0; border-radius: 8px; padding: .55rem 1.1rem; cursor: pointer; }
      button:focus-visible { outline: 2px solid #93b4f5; outline-offset: 2px; }
    </style>
  </head>
  <body>
    <main>
      <h1>You're offline</h1>
      <p>This page needs an internet connection. Check your Wi-Fi or mobile data. The page opens again by itself when you're back online.</p>
      <button type="button" id="retry">Try again</button>
    </main>
    <script>
      document.getElementById("retry").addEventListener("click", function () { location.reload(); });
      window.addEventListener("online", function () { location.reload(); });
    </script>
  </body>
</html>
`;
}
