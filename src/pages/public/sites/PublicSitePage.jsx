/**
 * Public funnel / website page: /s/:accountId/:siteSlug/:pageSlug?  (no sign-in, no app shell).
 * Reads the published snapshot (SitePage) through the sitesPublic HTTP function and renders the same block
 * tree the editor shows. Counts one page view per browser session.
 * On a customer's own domain (`host`) it also follows Settings > URL Redirects and adds the sub-account's
 * Settings > External Tracking code. Neither runs on the app's own /s/ links: tracking code is agency-supplied
 * script and must never run on the CRM's origin.
 */
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import SiteRenderer from "@/components/sites/SiteRenderer";
import { fetchPublicPage, trackEvent } from "@/components/sites/publicApi";
import { sitePath } from "@/components/sites/blockLibrary";
import { applySeo, paintPageGround, sitePageJsonLd, sitePageUrl, takeEmbeddedPage } from "./publicDocument";
import { injectChatWidget } from "@/components/settings/subaccount/chatWidgetModel";
import { isAppHost } from "@/lib/publicPaths";
import { APP_ORIGIN } from "@/lib/appUrls";
import { usePublicTranslation } from "@/i18n/usePublicTranslation";

/**
 * Origin that serves the chat window: this one on the app's own hosts (the page the visitor is already on, which also
 * keeps preview channels and localhost working), the app's public origin on a customer's own domain.
 */
function chatAppOrigin() {
  if (isAppHost(window.location.hostname, (import.meta.env || {}).VITE_APP_HOSTS)) return window.location.origin;
  return APP_ORIGIN;
}

let trackingInjected = false;

/** Adds the External Tracking head / body code once per document load (scripts in it run). */
function injectTracking(tracking) {
  if (trackingInjected || !tracking) return;
  trackingInjected = true;
  const insert = (html, parent, atStart) => {
    if (!html) return;
    try {
      const frag = document.createRange().createContextualFragment(html);
      if (atStart) parent.insertBefore(frag, parent.firstChild);
      else parent.appendChild(frag);
    } catch (err) {
      console.warn("Tracking code could not be added:", err?.message);
    }
  };
  insert(tracking.head_html, document.head, false);
  insert(tracking.body_html, document.body, true);
}

export default function PublicSitePage({ host }) {
  const { t } = usePublicTranslation();
  const { accountId, siteSlug, pageSlug } = useParams();
  const navigate = useNavigate();
  // /s/ pages arrive with their data embedded by the server (no second request before the first paint).
  const [data, setData] = useState(() => (host ? null : takeEmbeddedPage({ accountId, siteSlug, pageSlug })));
  const [error, setError] = useState("");

  useEffect(() => {
    if (data && !host && data.account_id === accountId && data.site?.slug === siteSlug && (pageSlug ? data.page?.slug === pageSlug : data.page?.is_home)) return undefined;
    const ctrl = new AbortController();
    setError("");
    fetchPublicPage({ accountId, site: siteSlug, page: pageSlug, host }, { signal: ctrl.signal })
      .then((d) => { setData(d); window.scrollTo(0, 0); })
      .catch((err) => { if (err.name !== "AbortError") { setData(null); setError(err.message); } });
    return () => ctrl.abort();
  }, [accountId, siteSlug, pageSlug, host]); // eslint-disable-line react-hooks/exhaustive-deps

  const theme = data?.site?.theme || {};
  useEffect(() => paintPageGround(data ? theme.background || "#ffffff" : "#ffffff"), [data, theme.background]);

  const redirectUrl = host ? data?.redirect?.url || "" : "";
  useEffect(() => {
    if (redirectUrl) window.location.replace(redirectUrl);
  }, [redirectUrl]);
  useEffect(() => {
    if (host && data?.tracking) injectTracking(data.tracking);
  }, [host, data]);
  // Settings > Chat Widget with "Show on my sites and funnels" on: the chat bubble (once per page load).
  const chatAccount = data && !data.redirect ? data.account_id : "";
  useEffect(() => {
    if (chatAccount) injectChatWidget(chatAccount, { appOrigin: chatAppOrigin() });
  }, [chatAccount]);

  useEffect(() => {
    if (!data || data.redirect) return undefined;
    const seo = data.page.seo || {};
    trackEvent({ accountId: data.account_id, siteId: data.site.id, pageId: data.page.id, event: "view" });
    // Same rule as the server (functions/src/sites/seo.js): a title that is just the page name gets the site name.
    const title = seo.title && seo.title !== data.page.name ? seo.title : [data.page.name, data.site.name].filter((x, i, a) => x && a.indexOf(x) === i).join(" | ");
    const description = seo.description || "";
    const image = seo.og_image || "";
    return applySeo({
      title,
      description,
      image,
      url: sitePageUrl(data),
      siteName: data.site.name || "",
      noindex: seo.noindex === true,
      jsonLd: sitePageJsonLd(data, { title, description, image }),
    });
  }, [data]);

  if (error) {
    return (
      <main className="grid min-h-screen place-items-center bg-white px-6 text-center text-slate-700" style={{ fontFamily: "ui-sans-serif, system-ui, sans-serif" }}>
        <div>
          <p className="text-[20px] font-semibold text-slate-900">{t("sites.page_not_found")}</p>
          <p className="mt-2 text-[15px]">{error}</p>
        </div>
      </main>
    );
  }
  if (!data || data.redirect) return <main className="min-h-screen bg-white" aria-busy="true" />;

  const basePath = host ? "" : sitePath(data.account_id, data.site.slug);
  const nav = data.site.type === "website" && (data.site.nav || []).length > 1 ? data.site.nav : null;

  // Links between pages of this site navigate in place instead of reloading the document.
  const onClickCapture = (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest?.("a[href]");
    const href = a?.getAttribute("href") || "";
    if (!a || a.target || !href.startsWith("/") || (basePath && !href.startsWith(`${basePath}/`))) return;
    e.preventDefault();
    navigate(href);
  };

  return (
    <main onClickCapture={onClickCapture}>
      {nav && (
        <header className="border-b" style={{ background: theme.background, color: theme.text, borderColor: "rgba(127,127,127,0.18)" }}>
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-5 py-4 md:px-8">
            <a href={`${basePath}/${nav[0].slug}`} className="text-[16px] font-semibold">{data.site.name}</a>
            <nav aria-label={t("sites.site_nav")} className="flex flex-wrap gap-x-5 gap-y-1 text-[15px]">
              {nav.map((n) => (
                <a key={n.slug} href={`${basePath}/${n.slug}`} aria-current={n.slug === data.page.slug ? "page" : undefined} className={n.slug === data.page.slug ? "font-semibold" : "opacity-75 hover:opacity-100"}>
                  {n.name}
                </a>
              ))}
            </nav>
          </div>
        </header>
      )}
      <SiteRenderer
        sections={data.page.sections}
        theme={theme}
        accountId={data.account_id}
        ctx={{ basePath, nextSlug: data.page.next_page_slug, siteId: data.site.id, pageId: data.page.id }}
      />
    </main>
  );
}
