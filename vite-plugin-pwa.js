/**
 * Build step for the installable app (PWA). Writes, next to the bundle:
 *
 *   dist/manifest.webmanifest  the default web app manifest (src/lib/pwa/manifest.js). The app links it only on its
 *                              own pages (src/components/pwa/PwaHost.jsx), never on customers' sites or visitor pages.
 *   dist/sw.js                 the service worker (src/lib/pwa/serviceWorkerSource.js), stamped with the build id so
 *                              every deploy is a new version, and told which start-up files to download on install
 *   dist/offline.html          shown when an app page can't load without a connection (src/lib/pwa/offlinePage.js)
 *
 * The icons it points at are committed in public/icons (scripts/generate-pwa-icons.mjs). In `vite dev` the manifest
 * is served from memory and no service worker is used.
 */
import fs from "node:fs";
import path from "node:path";
import { buildManifest, manifestProblems, MANIFEST_PATH } from "./src/lib/pwa/manifest.js";
import { renderServiceWorker } from "./src/lib/pwa/serviceWorkerSource.js";
import { renderOfflinePage } from "./src/lib/pwa/offlinePage.js";

/** Same-origin start-up files referenced by the built index.html (entry script, preloaded chunks, styles, fonts). */
export function shellAssets(html) {
  const out = new Set();
  for (const m of String(html).matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="(\/assets\/[^"?#]+)"/g)) out.add(m[1]);
  return [...out];
}

export default function pwaPlugin() {
  let outDir = "dist";
  let buildId = "dev";
  const manifest = buildManifest();
  const problems = manifestProblems(manifest);
  if (problems.length) throw new Error(`vite-plugin-pwa: the web app manifest is not installable: ${problems.join("; ")}`);
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  return {
    name: "nirantar-pwa",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
      try {
        buildId = JSON.parse(config.define?.__APP_BUILD_ID__ || '"dev"');
      } catch {
        buildId = "dev";
      }
    },
    configureServer(server) {
      server.middlewares.use(MANIFEST_PATH, (req, res) => {
        res.setHeader("Content-Type", "application/manifest+json");
        res.end(manifestJson);
      });
    },
    // After vite-plugin-seo.js has written app.html (the plain app shell every app URL is served).
    writeBundle: {
      sequential: true,
      order: "post",
      handler() {
        const appShell = path.join(outDir, "app.html");
        const shell = fs.readFileSync(fs.existsSync(appShell) ? appShell : path.join(outDir, "index.html"), "utf8");
        const precache = [...shellAssets(shell), "/icons/icon-192.png", "/icons/badge-96.png"];
        fs.writeFileSync(path.join(outDir, MANIFEST_PATH.slice(1)), manifestJson);
        fs.writeFileSync(path.join(outDir, "offline.html"), renderOfflinePage());
        fs.writeFileSync(path.join(outDir, "sw.js"), renderServiceWorker({ buildId, precache }));
      },
    },
  };
}
