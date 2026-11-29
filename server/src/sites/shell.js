/**
 * The SPA shell (dist/app.html) the page HTML is built on (functions/src/sites/api.js loadShell). Two sources:
 *   SITES_SHELL_FILE  a path the API can read (e.g. the web release mounted read-only); re-read when its mtime changes
 *   SITES_SHELL_URL   fetched with If-None-Match on every use (default PUBLIC_BASE_URL + /app.html), so a new web
 *                     release is picked up at once; the last good copy is used while the fetch fails.
 * A shell is accepted only when it has the empty `<div id="root"></div>` the renderer fills.
 */
import { readFile, stat } from "node:fs/promises";

const usable = (html) => typeof html === "string" && html.includes('<div id="root"></div>');

export function createShellLoader({ file = "", url = "", fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  let cache = { key: "", html: "" };
  return {
    async load() {
      if (file) {
        try {
          const s = await stat(file);
          const key = `${s.mtimeMs}:${s.size}`;
          if (cache.key === key && cache.html) return cache.html;
          const html = await readFile(file, "utf8");
          if (usable(html)) { cache = { key, html }; return html; }
        } catch (err) {
          log(`shell file ${file}: ${err.message}`);
        }
        return cache.html || null;
      }
      if (!url) return null;
      try {
        const headers = cache.html && cache.key ? { "if-none-match": cache.key } : {};
        const r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(4000) });
        if (r.status === 304 && cache.html) return cache.html;
        if (r.ok) {
          const html = await r.text();
          if (usable(html)) { cache = { key: r.headers.get("etag") || "", html }; return html; }
        }
      } catch (err) {
        log(`shell fetch failed: ${err?.message}`);
      }
      return cache.html || null;
    },
    reset() { cache = { key: "", html: "" }; },
  };
}
