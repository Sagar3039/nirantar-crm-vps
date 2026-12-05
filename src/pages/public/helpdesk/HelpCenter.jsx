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
import { ArrowLeft, BookOpen, ChevronRight, Loader2, MessageCircleQuestion, Search, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BRAND } from "@/lib/brand";
import { articlePath, categoryPath, HELP_CENTER_PATH, searchPath, setPageSeo } from "@/lib/helpCenterModel";
import { helpArticle, helpAsk, helpAssistantFeedback, helpCategory, helpHome, helpSearch, helpVote } from "@/lib/helpCenterApi";
import ArticleContent from "@/components/support/kb/ArticleContent";
import AssistantChat from "@/components/support/kb/AssistantChat";
import HelpfulVote from "@/components/support/kb/HelpfulVote";

const TITLE = `${BRAND.name} Help Center`;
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
  const navigate = useNavigate();
  const [q, setQ] = useState(initial);
  useEffect(() => { setQ(initial); }, [initial]);
  return (
    <form role="search" aria-label="Search the help center" className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (q.trim().length >= 2) navigate(searchPath(q)); }}>
      <label htmlFor="hc-search" className="sr-only">Search the help center</label>
      <div className="relative flex-1">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-4" />
        <Input id="hc-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search for answers, e.g. import contacts" className={large ? "h-11 pl-9 text-[15px]" : "pl-9"} maxLength={200} />
      </div>
      <Button type="submit" className={large ? "h-11" : ""}>Search</Button>
    </form>
  );
}

function Shell({ children }) {
  return (
    <div className="min-h-screen bg-canvas text-ink">
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-[1040px] flex-wrap items-center gap-3 px-4 py-3">
          <Link to={HELP_CENTER_PATH} className="flex items-center gap-2 text-[15px] font-semibold"><BookOpen aria-hidden="true" className="h-5 w-5 text-primary" /> {TITLE}</Link>
          <nav aria-label="Help center" className="ml-auto flex items-center gap-4 text-[13px] text-ink-3">
            <a href="/help-desk/contact" className="hover:text-ink">Contact Support</a>
            <a href="/login" className="hover:text-ink">Sign In</a>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-[1040px] px-4 py-8">{children}</main>
      <footer className="border-t border-line py-6 text-center text-[12px] text-ink-4">© {BRAND.name}</footer>
    </div>
  );
}

function Problem({ title, body, robots = true }) {
  useEffect(() => { if (robots) setPageSeo({ title: `${title} | ${TITLE}`, robots: "noindex, follow" }); }, [title, robots]);
  return (
    <div className="panel px-6 py-10 text-center" role="alert">
      <TriangleAlert aria-hidden="true" className="mx-auto h-6 w-6 text-amber-300" />
      <h1 className="mt-3 text-[18px] font-semibold">{title}</h1>
      <p className="mt-1 text-[13.5px] text-ink-3">{body}</p>
      <Button asChild variant="outline" className="mt-5"><Link to={HELP_CENTER_PATH}>Back to the Help Center</Link></Button>
    </div>
  );
}
const Loading = ({ label }) => <div className="flex justify-center py-16" role="status" aria-label={label}><Loader2 aria-hidden="true" className="h-6 w-6 animate-spin text-ink-3" /></div>;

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
  const link = (a, children) => <Link to={articlePath(a.slug)} className="text-primary underline-offset-2 hover:underline">{children}</Link>;
  return (
    <section className="panel px-5 py-5" aria-labelledby="hc-assistant">
      <h2 id="hc-assistant" className="flex items-center gap-2 text-[15px] font-semibold"><MessageCircleQuestion aria-hidden="true" className="h-4 w-4 text-primary" /> Ask the Assistant</h2>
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
  return (
    <div className={compact ? "text-[12.5px] text-ink-3" : "panel px-5 py-5"}>
      {!compact && <h2 className="text-[15px] font-semibold">Still need help?</h2>}
      <p className={compact ? "" : "mt-1 text-[13px] text-ink-3"}>
        To talk to a person, <a href="/support" className="text-primary underline-offset-2 hover:underline">sign in and open Customer Support</a>{" "}
        (Gold and Platinum plans), or <a href="/help-desk/contact" className="text-primary underline-offset-2 hover:underline">use the contact form</a> if you cannot sign in.
      </p>
    </div>
  );
}

function Home() {
  const s = useLoad("home", helpHome);
  useEffect(() => {
    setPageSeo({
      title: TITLE, description: `Guides and answers for every part of ${BRAND.name}: contacts, conversations, calendars, workflows, sites, payments and more.`,
      canonical: `${origin()}${HELP_CENTER_PATH}`,
    });
  }, []);
  return (
    <div className="space-y-8">
      <section className="text-center">
        <h1 className="text-[26px] font-semibold tracking-[-0.02em]">How can we help?</h1>
        <p className="mt-1 text-[14px] text-ink-3">Search the {BRAND.name} help articles or ask the assistant.</p>
        <div className="mx-auto mt-5 max-w-[620px]"><SearchBox large /></div>
      </section>
      {s.loading ? <Loading label="Loading the help center" /> : s.error ? <Problem title="The help center could not load" body={s.error.message} robots={false} /> : (
        <>
          {s.data.categories.length === 0 ? (
            <p className="text-center text-[13.5px] text-ink-3">No articles are published yet.</p>
          ) : (
            <section aria-labelledby="hc-categories">
              <h2 id="hc-categories" className="text-[16px] font-semibold">Browse by topic</h2>
              <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {s.data.categories.map((c) => (
                  <li key={c.id}>
                    <Link to={categoryPath(c.slug)} className="panel block h-full px-4 py-4 hover:border-primary/40">
                      <span className="block text-[14.5px] font-semibold text-ink">{c.name}</span>
                      {c.description && <span className="mt-1 block text-[12.5px] text-ink-3">{c.description}</span>}
                      <span className="mt-2 block text-[12px] text-ink-4">{c.count === 1 ? "1 article" : `${c.count} articles`}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
            {s.data.popular.length > 0 && (
              <section aria-labelledby="hc-popular" className="panel px-5 py-4">
                <h2 id="hc-popular" className="text-[15px] font-semibold">Popular articles</h2>
                <ArticleList items={s.data.popular} label="Popular articles" />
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
  const [params] = useSearchParams();
  const q = params.get("q") || "";
  const s = useLoad(`search:${q}`, () => (q.trim().length >= 2 ? helpSearch(q) : Promise.resolve({ results: [] })));
  useEffect(() => { setPageSeo({ title: `Search: ${q} | ${TITLE}`, robots: "noindex, follow" }); }, [q]);
  return (
    <div className="space-y-6">
      <SearchBox initial={q} />
      <h1 className="text-[20px] font-semibold">Results for “{q}”</h1>
      {s.loading ? <Loading label="Searching" /> : s.error ? <Problem title="Search did not work" body={s.error.message} robots={false} /> : s.data.results.length ? (
        <section className="panel px-5 py-2"><ArticleList items={s.data.results} label="Search results" /></section>
      ) : (
        <div className="space-y-4">
          <p className="text-[13.5px] text-ink-3" role="status">No articles match your search. Try other words, or ask the assistant.</p>
          <PublicAssistant />
        </div>
      )}
    </div>
  );
}

function CategoryPage() {
  const { slug } = useParams();
  const s = useLoad(`cat:${slug}`, () => helpCategory(slug));
  useEffect(() => {
    if (s.data) setPageSeo({ title: `${s.data.category.name} | ${TITLE}`, description: s.data.category.description || `${s.data.category.name} help articles.`, canonical: `${origin()}${categoryPath(s.data.category.slug)}` });
  }, [s.data]);
  if (s.loading) return <Loading label="Loading the category" />;
  if (s.error) return s.error.status === 404 ? <Problem title="This topic is not available" body="It may have moved. Search the help center instead." /> : <Problem title="This topic could not load" body={s.error.message} robots={false} />;
  const { category, sections, articles } = s.data;
  return (
    <div className="space-y-6">
      <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-[12.5px] text-ink-3"><Link to={HELP_CENTER_PATH} className="hover:text-ink">Help Center</Link><ChevronRight aria-hidden="true" className="h-3.5 w-3.5" /><span aria-current="page">{category.name}</span></nav>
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
      {articles.length > 0 && <section className="panel px-5 py-2"><ArticleList items={articles} label={`${category.name} articles`} /></section>}
    </div>
  );
}

function ArticlePage() {
  const { slug } = useParams();
  const s = useLoad(`art:${slug}`, () => helpArticle(slug));
  const a = s.data?.article;
  useEffect(() => {
    if (!a) return;
    const url = `${origin()}${articlePath(a.slug)}`;
    setPageSeo({
      title: `${a.title} | ${TITLE}`, description: a.summary || a.title, canonical: url,
      jsonLd: {
        "@context": "https://schema.org", "@type": "Article", headline: a.title, description: a.summary || undefined, url,
        ...(a.published_at ? { dateModified: a.published_at } : {}), publisher: { "@type": "Organization", name: BRAND.name },
      },
    });
  }, [a]);
  if (s.loading) return <Loading label="Loading the article" />;
  if (s.error) return s.error.status === 404 ? <Problem title="This article is not available" body="It may have moved or been retired. Search the help center instead." /> : <Problem title="This article could not load" body={s.error.message} robots={false} />;
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
      <article className="min-w-0">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-[12.5px] text-ink-3">
          <Link to={HELP_CENTER_PATH} className="hover:text-ink">Help Center</Link>
          {a.category && <><ChevronRight aria-hidden="true" className="h-3.5 w-3.5" /><Link to={categoryPath(a.category.slug)} className="hover:text-ink">{a.category.name}</Link></>}
        </nav>
        <h1 className="mt-3 text-[26px] font-semibold leading-tight tracking-[-0.02em]">{a.title}</h1>
        {a.summary && <p className="mt-2 text-[14.5px] text-ink-3">{a.summary}</p>}
        {a.published_at && <p className="mt-2 text-[12px] text-ink-4">Updated {new Date(a.published_at).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })}</p>}
        <ArticleContent html={a.html} className="mt-6" />
        <div className="mt-8"><HelpfulVote key={a.id} vote={(helpful) => helpVote(a.slug, helpful)} /></div>
      </article>
      <aside className="space-y-4" aria-label="More help">
        {a.related?.length > 0 && (
          <section className="panel px-4 py-3" aria-labelledby="hc-related">
            <h2 id="hc-related" className="text-[14px] font-semibold">Related articles</h2>
            <ArticleList items={a.related} label="Related articles" />
          </section>
        )}
        <StillNeedHelp />
        <Link to={HELP_CENTER_PATH} className="inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink"><ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" /> All topics</Link>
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
