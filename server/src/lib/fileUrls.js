/**
 * File URLs handed to browsers that are not signed in to the app (member portal lessons, course covers), behind one
 * small interface so the files module (DECISIONS.md #7: VPS disk, signed URLs; built on its own branch) plugs in:
 *
 *   registerFileUrlResolver((url, { accountId, purpose }) => string)
 *       called for every stored file reference; returns the URL to send (e.g. a signed, expiring
 *       /api/v1/files/<path>?sig=... link). Registered once at start-up (index.js registration line).
 *
 * Without a resolver: absolute http(s) URLs pass unchanged, and an app-relative reference (the importer rewrites
 * Firebase Storage links to `/api/v1/files/<path>`) is made absolute on the public origin. Anything else -> "".
 */
let resolver = null;

export function registerFileUrlResolver(fn) {
  resolver = typeof fn === "function" ? fn : null;
}

export function fileUrl(url, { accountId = null, purpose = "member_portal", origin = "" } = {}) {
  const s = String(url ?? "").trim();
  if (!s) return "";
  if (resolver) {
    try { return String(resolver(s, { accountId, purpose }) || ""); } catch { return ""; }
  }
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith("/") && !s.startsWith("//") && origin) return `${String(origin).replace(/\/+$/, "")}${s}`;
  return "";
}

/**
 * The resolver backed by the files module (src/files/store.js), registered by app.js: a stored
 * `/api/v1/files/<path>` (or `/v1/files/<path>`, or an absolute link to either on this API) becomes
 *   public / link objects      the stable absolute URL (anyone may read them anyway)
 *   private objects of `accountId`   a short-lived signed URL (members are not signed in to the app's file session)
 *   anything else              "" (another account's or platform files are never handed out)
 * Other absolute http(s) URLs pass unchanged.
 */
export function createFilesUrlResolver(cfg, F, { origin = "" } = {}) {
  const api = String(cfg?.publicApiUrl || "").replace(/\/+$/, "");
  const base = String(origin || "").replace(/\/+$/, "");
  const abs = (u) => (/^https?:\/\//i.test(u) ? u : `${api ? new URL(api).origin : base}${u}`);
  return (url, { accountId = null } = {}) => {
    let rel = url;
    for (const prefix of [api, base].filter(Boolean)) if (rel.startsWith(`${prefix}/`)) rel = rel.slice(prefix.length);
    const m = /^(?:\/api)?\/v1\/files\/([^?#]+)/.exec(rel);
    if (!m) return /^https?:\/\//i.test(url) ? url : "";
    let objectPath;
    try { objectPath = m[1].split("/").map(decodeURIComponent).join("/"); } catch { return ""; }
    const c = F.classify(objectPath);
    if (!c) return "";
    if (c.kind === "public" || c.kind === "link") return abs(F.stableUrl(cfg, c.path, { absolute: true }));
    if (c.kind === "private" && accountId && c.accountId === accountId && cfg.secret) return abs(F.signPath(cfg, c.path, { ttlS: Math.max(cfg.signTtlS || 900, 3600) }).url);
    return "";
  };
}
