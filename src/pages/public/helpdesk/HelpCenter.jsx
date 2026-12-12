/**
 * The public help center (no sign-in, docs/vps/HELP_CENTER.md):
 *   /help-desk                      search, the categories, popular articles, the assistant
 *   /help-desk/search?q=            ranked results (not indexed by search engines)
 *   /help-desk/categories/:slug     a category's sections and articles
 *   /help-desk/articles/:slug       an article, "Was this helpful?", related articles, "Still need help?"
 * Only published articles for everyone reach this page (server/src/support/kbApi.js kbPublicRoutes). Articles and
 * categories are indexable (title, description, canonical, JSON-LD); search results and missing pages are noindex.
 * /help-desk/contact and /help-desk/feedback/:token are the support desk's own pages.
 */
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, BookOpen, ChevronRight, MessageCircleQuestion, Search, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton, SkeletonCards, SkeletonGroup, SkeletonList } from "@/components/ui/skeleton";
import { BRAND } from "@/lib/brand";
import { articlePath, categoryPath, HELP_CENTER_PATH, searchPath, setPageSeo } from "@/lib/helpCenterModel";
import { helpArticle, helpAsk, helpAssistantFeedback, helpCategory, helpHome, helpSearch, helpVote } from "@/lib/helpCenterApi";
import ArticleContent from "@/components/support/kb/ArticleContent";
import AssistantChat from "@/components/support/kb/AssistantChat";
import HelpfulVote from "@/components/support/kb/HelpfulVote";
import { Trans, useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";

// The help center is the CRM's own (its readers are Inasuitcase users), so it follows the CRM's language rule, not the
// visitor rule of the sub-account's public pages (docs/vps/I18N.md "Public pages").
const helpTitle = (t) => t("help.title", { brand: BRAND.name });
const origin = () => (typeof window !== "undefined" ? window.location.origin : "");

/** Loads once per key. -> { data, error, loading } */
function useLoad(key, load) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  useEffect(() => {
    let live = true;
    setState({ data: null, error: null, loading: true });
    load().then((data) => { if (live) setState({ data, error: null, loading: false }); }, (error) => { if (live) setState({ data: null, error, loading: false }); });
    return () => { live = false; };
  }, [key]);
  return state;
}

function SearchBox({ initial = "", large = false }) {
  const { t } = useTranslation("public");
  const navigate = useNavigate();
  const [q, setQ] = useState(initial);
  useEffect(() => { setQ(initial); }, [initial]);
  return (
    <form role="search" aria-label={t("help.search.label")} className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (q.trim().length >= 2) navigate(searchPath(q)); }}>
      <label htmlFor="hc-search" className="sr-only">{t("help.search.label")}</label>
      <div className="relative flex-1">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-4" />
        <Input id="hc-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("help.search.placeholder")} className={large ? "h-11 pl-9 text-[15px]" : "pl-9"} maxLength={200} />
      </div>
      <Button type="submit" className={large ? "h-11" : ""}>{t("help.search.submit")}</Button>
    </form>
  );
}

function Shell({ children }) {
  const { t } = useTranslation("public");
  // Back in the CRM, the browser tab must not keep the article's name.
  useEffect(() => () => { document.title = BRAND.name; }, []);
  return (
    <div className="min-h-screen bg-canvas text-ink">
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-[1040px] flex-wrap items-center gap-3 px-4 py-3">
          <Link to={HELP_CENTER_PATH} className="flex items-center gap-2 text-[15px] font-semibold"><BookOpen aria-hidden="true" className="h-5 w-5 text-primary" /> {helpTitle(t)}</Link>
          <nav aria-label={t("help.nav.label")} className="ml-auto flex items-center gap-4 text-[13px] text-ink-3">
            <a href="/help-desk/contact" className="hover:text-ink">{t("help.nav.contact")}</a>
            <a href="/login" className="hover:text-ink">{t("help.nav.sign_in")}</a>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-[1040px] px-4 py-8">{children}</main>
      <footer className="border-t border-line py-6 text-center text-[12px] text-ink-4">© {BRAND.name}</footer>
    </div>
  );
}

function Problem({ title, body, robots = true }) {
  const { t } = useTranslation("public");
  useEffect(() => { if (robots) setPageSeo({ title: `${title} | ${helpTitle(t)}`, robots: "noindex, follow" }); }, [title, robots, t]);
  return (
    <div className="panel px-6 py-10 text-center" role="alert">
      <TriangleAlert aria-hidden="true" className="mx-auto h-6 w-6 text-amber-300" />
      <h1 className="mt-3 text-[18px] font-semibold">{title}</h1>
      <p className="mt-1 text-[13.5px] text-ink-3">{body}</p>
      <Button asChild variant="outline" className="mt-5"><Link to={HELP_CENTER_PATH}>{t("help.back")}</Link></Button>
    </div>
  );
}
/** In grey, what is on its way. `shape`: "list" (articles), "category" or "article". */
function Loading({ label, shape = "list" }) {
  if (shape === "list") return <SkeletonList rows={5} avatar={false} trailing={false} className="panel" label={label} />;
  if (shape === "category") return (
    <SkeletonGroup label={label} className="flex flex-col gap-6">
      <Skeleton className="h-2.5 w-40 opacity-60" />
      <div className="space-y-3"><Skeleton className="h-6 w-64 max-w-full" /><Skeleton className="h-3 w-96 max-w-full opacity-60" /></div>
      <div className="panel space-y-6 px-5 py-5">{["w-1/2", "w-2/5", "w-3/5", "w-1/3"].map((w) => <div key={w} className="space-y-2.5"><Skeleton className={`h-3.5 ${w}`} /><Skeleton className="h-2.5 w-4/5 opacity-60" /></div>)}</div>
    </SkeletonGroup>
  );
  return (
    <SkeletonGroup label={label} className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="min-w-0">
        <Skeleton className="h-2.5 w-48 opacity-60" />
        <Skeleton className="mt-4 h-7 w-4/5" />
        <Skeleton className="mt-4 h-3 w-3/5 opacity-60" />
        <div className="mt-9 space-y-3.5">{["w-full", "w-[94%]", "w-full", "w-3/5", "w-full", "w-[88%]", "w-full", "w-2/5"].map((w, i) => <Skeleton key={i} className={`h-3 ${w}`} />)}</div>
      </div>
      <div className="panel hidden h-fit space-y-4 px-4 py-4 lg:block"><Skeleton className="h-3.5 w-32" />{["w-4/5", "w-3/5", "w-2/3"].map((w) => <Skeleton key={w} className={`h-3 ${w}`} />)}</div>
    </SkeletonGroup>
  );
}

function ArticleList({ items, label }) {
  return (
    <ul className="divide-y divide-line" aria-label={label}>
      {items.map((a) => (
        <li key={a.id}>
          <Link to={articlePath(a.slug)} className="group flex items-start gap-3 px-1 py-3">
            <BookOpen aria-hidden="true" className="mt-0.5 h-4 w-4 flex-shrink-0 text-ink-4" />
            <span className="min-w-0">
              <span className="block text-[14px] font-medium text-ink group-hover:underline">{a.title}</span>
              {a.summary && <span className="mt-0.5 block text-[12.5px] text-ink-3">{a.summary}</span>}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The assistant for visitors: articles for everyone; a person only after signing in (or the contact form). */
function PublicAssistant() {
  const { t } = useTranslation("public");
  const link = (a, children) => <Link to={articlePath(a.slug)} className="text-primary underline-offset-2 hover:underline">{children}</Link>;
  return (
    <section className="panel px-5 py-5" aria-labelledby="hc-assistant">
      <h2 id="hc-assistant" className="flex items-center gap-2 text-[15px] font-semibold"><MessageCircleQuestion aria-hidden="true" className="h-4 w-4 text-primary" /> {t("help.assistant.title")}</h2>
      <AssistantChat
        className="mt-3"
        ask={helpAsk}
        feedback={helpAssistantFeedback}
        articleLink={link}
        noHandoff={<StillNeedHelp compact />}
      />
    </section>
  );
}

function StillNeedHelp({ compact = false }) {
  const { t } = useTranslation("public");
  return (
    <div className={compact ? "text-[12.5px] text-ink-3" : "panel px-5 py-5"}>
      {!compact && <h2 className="text-[15px] font-semibold">{t("help.still.title")}</h2>}
      <p className={compact ? "" : "mt-1 text-[13px] text-ink-3"}>
        <Trans
          t={t}
          i18nKey="help.still.body"
          components={{
            support: <a href="/support" className="text-primary underline-offset-2 hover:underline" />,
            form: <a href="/help-desk/contact" className="text-primary underline-offset-2 hover:underline" />,
          }}
        />
      </p>
    </div>
  );
}

function Home() {
  const { t } = useTranslation("public");
  const s = useLoad("home", helpHome);
  useEffect(() => {
    setPageSeo({
      title: helpTitle(t), description: t("help.home.seo_description", { brand: BRAND.name }),
      canonical: `${origin()}${HELP_CENTER_PATH}`,
    });
  }, [t]);
  return (
    <div className="space-y-8">
      <section className="text-center">
        <h1 className="text-[26px] font-semibold tracking-[-0.02em]">{t("help.home.title")}</h1>
        <p className="mt-1 text-[14px] text-ink-3">{t("help.home.subtitle", { brand: BRAND.name })}</p>
        <div className="mx-auto mt-5 max-w-[620px]"><SearchBox large /></div>
      </section>
      {s.loading ? (
        <section>
          <h2 className="text-[16px] font-semibold">{t("help.home.browse")}</h2>
          <SkeletonCards count={6} grid="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3" label={t("help.home.loading")} />
        </section>
      ) : s.error ? <Problem title={t("help.home.load_failed")} body={s.error.message} robots={false} /> : (
        <>
          {s.data.categories.length === 0 ? (
            <p className="text-center text-[13.5px] text-ink-3">{t("help.home.empty")}</p>
          ) : (
            <section aria-labelledby="hc-categories">
              <h2 id="hc-categories" className="text-[16px] font-semibold">{t("help.home.browse")}</h2>
              <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {s.data.categories.map((c) => (
                  <li key={c.id}>
                    <Link to={categoryPath(c.slug)} className="panel block h-full px-4 py-4 hover:border-primary/40">
                      <span className="block text-[14.5px] font-semibold text-ink">{c.name}</span>
                      {c.description && <span className="mt-1 block text-[12.5px] text-ink-3">{c.description}</span>}
                      <span className="mt-2 block text-[12px] text-ink-4">{t("help.home.article_count", { count: c.count })}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
            {s.data.popular.length > 0 && (
              <section aria-labelledby="hc-popular" className="panel px-5 py-4">
                <h2 id="hc-popular" className="text-[15px] font-semibold">{t("help.home.popular")}</h2>
                <ArticleList items={s.data.popular} label={t("help.home.popular")} />
              </section>
            )}
            <PublicAssistant />
          </div>
        </>
      )}
    </div>
  );
}

function SearchResults() {
  const { t } = useTranslation("public");
  const [params] = useSearchParams();
  const q = params.get("q") || "";
  const s = useLoad(`search:${q}`, () => (q.trim().length >= 2 ? helpSearch(q) : Promise.resolve({ results: [] })));
  useEffect(() => { setPageSeo({ title: t("help.search.seo_title", { q, title: helpTitle(t) }), robots: "noindex, follow" }); }, [q, t]);
  return (
    <div className="space-y-6">
      <SearchBox initial={q} />
      <h1 className="text-[20px] font-semibold">{t("help.search.results_for", { q })}</h1>
      {s.loading ? <Loading label={t("help.search.searching")} /> : s.error ? <Problem title={t("help.search.failed")} body={s.error.message} robots={false} /> : s.data.results.length ? (
        <section className="panel px-5 py-2"><ArticleList items={s.data.results} label={t("help.search.results")} /></section>
      ) : (
        <div className="space-y-4">
          <p className="text-[13.5px] text-ink-3" role="status">{t("help.search.none")}</p>
          <PublicAssistant />
        </div>
      )}
    </div>
  );
}

function CategoryPage() {
  const { t } = useTranslation("public");
  const { slug } = useParams();
  const s = useLoad(`cat:${slug}`, () => helpCategory(slug));
  useEffect(() => {
    if (s.data) setPageSeo({ title: `${s.data.category.name} | ${helpTitle(t)}`, description: s.data.category.description || t("help.category.seo_description", { name: s.data.category.name }), canonical: `${origin()}${categoryPath(s.data.category.slug)}` });
  }, [s.data, t]);
  if (s.loading) return <Loading shape="category" label={t("help.category.loading")} />;
  if (s.error) return s.error.status === 404 ? <Problem title={t("help.category.missing")} body={t("help.category.missing_body")} /> : <Problem title={t("help.category.load_failed")} body={s.error.message} robots={false} />;
  const { category, sections, articles } = s.data;
  return (
    <div className="space-y-6">
      <nav aria-label={t("help.breadcrumb")} className="flex items-center gap-1 text-[12.5px] text-ink-3"><Link to={HELP_CENTER_PATH} className="hover:text-ink">{t("help.home_link")}</Link><ChevronRight aria-hidden="true" className="h-3.5 w-3.5" /><span aria-current="page">{category.name}</span></nav>
      <header>
        <h1 className="text-[24px] font-semibold tracking-[-0.02em]">{category.name}</h1>
        {category.description && <p className="mt-1 text-[14px] text-ink-3">{category.description}</p>}
      </header>
      {sections.map((sec) => (
        <section key={sec.id} className="panel px-5 py-4" aria-labelledby={`sec-${sec.id}`}>
          <h2 id={`sec-${sec.id}`} className="text-[15px] font-semibold">{sec.name}</h2>
          {sec.description && <p className="text-[12.5px] text-ink-3">{sec.description}</p>}
          <ArticleList items={sec.articles} label={sec.name} />
        </section>
      ))}
      {articles.length > 0 && <section className="panel px-5 py-2"><ArticleList items={articles} label={t("help.category.articles", { name: category.name })} /></section>}
    </div>
  );
}

function ArticlePage() {
  const { t } = useTranslation("public");
  const { slug } = useParams();
  const s = useLoad(`art:${slug}`, () => helpArticle(slug));
  const a = s.data?.article;
  useEffect(() => {
    if (!a) return;
    const url = `${origin()}${articlePath(a.slug)}`;
    setPageSeo({
      title: `${a.title} | ${helpTitle(t)}`, description: a.summary || a.title, canonical: url,
      jsonLd: {
        "@context": "https://schema.org", "@type": "Article", headline: a.title, description: a.summary || undefined, url,
        ...(a.published_at ? { dateModified: a.published_at } : {}), publisher: { "@type": "Organization", name: BRAND.name },
      },
    });
  }, [a, t]);
  if (s.loading) return <Loading shape="article" label={t("help.article.loading")} />;
  if (s.error) return s.error.status === 404 ? <Problem title={t("help.article.missing")} body={t("help.article.missing_body")} /> : <Problem title={t("help.article.load_failed")} body={s.error.message} robots={false} />;
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
      <article className="min-w-0">
        <nav aria-label={t("help.breadcrumb")} className="flex flex-wrap items-center gap-1 text-[12.5px] text-ink-3">
          <Link to={HELP_CENTER_PATH} className="hover:text-ink">{t("help.home_link")}</Link>
          {a.category && <><ChevronRight aria-hidden="true" className="h-3.5 w-3.5" /><Link to={categoryPath(a.category.slug)} className="hover:text-ink">{a.category.name}</Link></>}
        </nav>
        <h1 className="mt-3 text-[26px] font-semibold leading-tight tracking-[-0.02em]">{a.title}</h1>
        {a.summary && <p className="mt-2 text-[14.5px] text-ink-3">{a.summary}</p>}
        {a.published_at && <p className="mt-2 text-[12px] text-ink-4">{t("help.article.updated", { date: formatDate(a.published_at, { year: "numeric", month: "long", day: "numeric" }) })}</p>}
        <ArticleContent html={a.html} className="mt-6" />
        <div className="mt-8"><HelpfulVote key={a.id} vote={(helpful) => helpVote(a.slug, helpful)} /></div>
      </article>
      <aside className="space-y-4" aria-label={t("help.article.more_help")}>
        {a.related?.length > 0 && (
          <section className="panel px-4 py-3" aria-labelledby="hc-related">
            <h2 id="hc-related" className="text-[14px] font-semibold">{t("help.article.related")}</h2>
            <ArticleList items={a.related} label={t("help.article.related")} />
          </section>
        )}
        <StillNeedHelp />
        <Link to={HELP_CENTER_PATH} className="inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink"><ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" /> {t("help.article.all_topics")}</Link>
      </aside>
    </div>
  );
}

export default function HelpCenter({ view = "home" }) {
  return (
    <Shell>
      {view === "search" ? <SearchResults /> : view === "category" ? <CategoryPage /> : view === "article" ? <ArticlePage /> : <Home />}
    </Shell>
  );
}
