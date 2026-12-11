/**
 * Sites / memberships settings from the environment (server/.env.example "Sites"). Nothing secret.
 *   SITES_PUBLIC_ORIGIN    origin of /s/ links and member-portal links (default APP_ORIGIN, else PUBLIC_BASE_URL)
 *   SITES_SHELL_FILE       path of the web release's app.html the API can read (optional)
 *   SITES_SHELL_URL        else fetched from here (default <origin>/app.html)
 *   SITES_DOMAIN_TARGETS   this server's public IPv4 / IPv6 addresses: a custom domain is verified when its DNS
 *                          answers one of them (comma list)
 *   SITES_APP_HOSTS        hosts that are the app itself, never a customer's domain (default: the origin's host and
 *                          PUBLIC_BASE_URL's host)
 */
const list = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);

export function sitesConfig(env = process.env) {
  const origin = String(env.SITES_PUBLIC_ORIGIN || env.APP_ORIGIN || env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ""; } };
  return {
    origin,
    shellFile: env.SITES_SHELL_FILE || "",
    shellUrl: env.SITES_SHELL_URL || (origin ? `${origin}/app.html` : ""),
    domainTargets: list(env.SITES_DOMAIN_TARGETS),
    appHosts: [...new Set([...list(env.SITES_APP_HOSTS), hostOf(origin), hostOf(env.APP_ORIGIN), hostOf(env.PUBLIC_BASE_URL), "localhost", "127.0.0.1"].filter(Boolean).map((h) => h.toLowerCase()))],
    trackPerIpPerMinute: 60,
  };
}
