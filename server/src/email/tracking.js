/**
 * Tracking pieces of a marketing email, a port of functions/src/tracking.js (instrumentEmail, unsubscribeHeaders,
 * newToken, isScanner, isImageProxy). The public endpoints (open pixel, click redirect, unsubscribe page) are in
 * ./publicRoutes.js. URLs hang off PUBLIC_API_URL (Caddy strips /api):
 *   open         <api>/t/o/<recipientId>.gif
 *   click        <api>/t/c/<recipientId>/<n>          n = index into the recipient row's `links` (no ?url=: no open redirect)
 *   unsubscribe  <api>/unsubscribe/<token>            GET asks, POST (and RFC 8058 one-click) unsubscribes
 */
import { randomBytes } from "node:crypto";

export const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

/** Link scanners / previewers fetch every URL in a message; counting them would show clicks that never happened. */
const SCANNER_UA = /bot|crawl|spider|scan|preview|barracuda|proofpoint|mimecast|safelinks|office|facebookexternalhit|slackbot|whatsapp|telegram|curl|wget|python-requests|headless|monitor|check_http/i;
export const isScannerAgent = (ua) => SCANNER_UA.test(String(ua || ""));
export const isScanner = (method, ua) => method === "HEAD" || isScannerAgent(ua);

/** Image proxies (Apple Mail Privacy Protection, Gmail, Yahoo): one fetch counts as an open, a repeat does not. */
const IMAGE_PROXY_UA = /GoogleImageProxy|ggpht\.com|YahooMailProxy|DuckDuckGo-Favicons|ImageProxy/i;
export const isImageProxy = (ua) => String(ua || "").trim() === "Mozilla/5.0" || IMAGE_PROXY_UA.test(String(ua || ""));

export const newToken = () => randomBytes(18).toString("hex");

export function isHttpUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function trackingUrls(apiUrl) {
  const base = String(apiUrl || "").replace(/\/+$/, "");
  return {
    base,
    open: (rid) => `${base}/t/o/${rid}.gif`,
    click: (rid, n) => `${base}/t/c/${rid}/${n}`,
    unsubscribe: (token) => `${base}/unsubscribe/${token}`,
  };
}

/** Headers of every marketing email: the mail program's own Unsubscribe button works with one click (RFC 2369 / 8058). */
export const unsubscribeHeaders = (apiUrl, token) => ({ "List-Unsubscribe": `<${trackingUrls(apiUrl).unsubscribe(token)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });

/**
 * One recipient's email: every http(s) link goes through the click redirect, an unsubscribe link and an open pixel
 * are added. -> { html, text, links } (links = destinations, stored on the recipient row). track: false adds the
 * unsubscribe link only.
 */
export function instrumentEmail({ html, text, recipientId, unsubToken, apiUrl, track = true }) {
  const u = trackingUrls(apiUrl);
  const own = [`${u.base}/t/`, `${u.base}/unsubscribe/`];
  const links = [];
  const unsubUrl = u.unsubscribe(unsubToken);
  let out = String(html || "");
  if (track) {
    out = out.replace(/(<a\b[^>]*?\bhref\s*=\s*)(["'])(.*?)\2/gi, (match, pre, quote, url) => {
      const decoded = url.replace(/&amp;/g, "&").trim();
      if (!isHttpUrl(decoded) || own.some((p) => decoded.startsWith(p)) || links.length >= 50) return match;
      links.push(decoded);
      return `${pre}${quote}${u.click(recipientId, links.length - 1)}${quote}`;
    });
  }
  const hasTag = /\{\{\s*unsubscribe_link\s*\}\}/i.test(out);
  out = out.replace(/\{\{\s*unsubscribe_link\s*\}\}/gi, unsubUrl);
  const footer = hasTag ? "" : `<p style="margin-top:24px;font-size:12px;color:#64748b">Don't want these emails? <a href="${unsubUrl}">Unsubscribe</a>.</p>`;
  const pixel = track ? `<img src="${u.open(recipientId)}" width="1" height="1" alt="" style="display:none">` : "";
  out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, `${footer}${pixel}</body>`) : `${out}${footer}${pixel}`;
  const plain = `${String(text || "").replace(/\{\{\s*unsubscribe_link\s*\}\}/gi, unsubUrl)}${hasTag ? "" : `\n\nUnsubscribe: ${unsubUrl}`}`;
  return { html: out, text: plain, links };
}
