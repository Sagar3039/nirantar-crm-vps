/**
 * Public funnel / website page: /s/:accountId/:siteSlug/:pageSlug?  (no sign-in, no app shell).
 * Reads the published snapshot (SitePage) through the sitesPublic HTTP function and renders the same block
 * tree the editor shows. Counts one page view per browser session.
 */
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import SiteRenderer from "@/components/sites/SiteRenderer";
import { fetchPublicPage, trackEvent } from "@/components/sites/publicApi";
import { sitePath } from "@/components/sites/blockLibrary";
import { applySeo, paintPageGround } from "./publicDocument";

export default function PublicSitePage({ host }) {
  const { accountId, siteSlug, pageSlug } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const ctrl = new AbortController();
    setError("");
    fetchPublicPage({ accountId, site: siteSlug, page: pageSlug, host }, { signal: ctrl.signal })
      .then((d) => { setData(d); window.scrollTo(0, 0); })
      .catch((err) => { if (err.name !== "AbortError") { setData(null); setError(err.message); } });
    return () => ctrl.abort();
  }, [accountId, siteSlug, pageSlug, host]);

  const theme = data?.site?.theme || {};
  useEffect(() => paintPageGround(data ? theme.background || "#ffffff" : "#ffffff"), [data, theme.background]);

  useEffect(() => {
    if (!data) return undefined;
    const seo = data.page.seo || {};
    trackEvent({ accountId: data.account_id, siteId: data.site.id, pageId: data.page.id, event: "view" });
    return applySeo({ title: seo.title || data.page.name || data.site.name, description: seo.description, image: seo.og_image, url: window.location.href });
  }, [data]);

  if (error) {
    return (
      <main className="grid min-h-screen place-items-center bg-white px-6 text-center text-slate-700" style={{ fontFamily: "ui-sans-serif, system-ui, sans-serif" }}>
        <div>
          <p className="text-[20px] font-semibold text-slate-900">Page not found</p>
          <p className="mt-2 text-[15px]">{error}</p>
        </div>
      </main>
    );
  }
  if (!data) return <main className="min-h-screen bg-white" aria-busy="true" />;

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
            <nav aria-label="Site" className="flex flex-wrap gap-x-5 gap-y-1 text-[15px]">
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
