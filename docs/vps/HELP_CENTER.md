# Help center and support assistant (master plan Phase 5)

Self-service for Inasuitcase customers: a knowledge base that the support team writes, a public help center at
`/help-desk`, article suggestions in the support form (deflection) and an assistant that answers from the articles and
can hand the conversation to a person. It sits on top of the support desk (`docs/vps/SUPPORT_DESK.md`).

## Where the code is

| What | Where |
| --- | --- |
| Tables, search trigger, 12 starting categories, the `chat` case channel | `server/migrations/999zzb_help_center.sql` |
| Pure rules: statuses, who can read what, search ranking, deflection numbers, the assistant's prompt and answer check, HTML cleaning | `server/src/support/kb/model.js` |
| Database work: reading, search, views, votes, deflection, editing, versions, reports, erasure | `server/src/support/kb/service.js` |
| The assistant (retrieval, then a grounded answer) | `server/src/support/kb/bot.js` |
| Callable actions (`support` callable) and the public routes | `server/src/support/kbApi.js`, wired in `server/src/support/index.js` and `server/src/app.js` |
| Docs-site import | `server/src/support/kb/buildDocsSeed.mjs` builds `docsSeed.json` from `docs-site/content` |
| Browser model and API | `src/lib/helpCenterModel.js`, `src/lib/helpCenterApi.js` (public), `src/lib/supportApi.js` (`kb`, `kbDesk`) |
| Public help center | `src/pages/public/helpdesk/HelpCenter.jsx` (routes in `src/main.jsx` and `src/App.jsx`) |
| Shared pieces | `src/components/support/kb/` (article text, "Was this helpful?", the assistant, suggestions, the article dialog, the editor) |
| Editor | `src/components/support/desk/KnowledgeBase.jsx` (Platform → Support Desk → Knowledge Base) |
| Reports | `src/components/support/desk/DeskReports.jsx` ("Help Center" section) |

## Tables

| Table | Holds |
| --- | --- |
| `kb_categories`, `kb_sections` | Topics and the sections inside them (name, slug, description, order). |
| `kb_articles` | The draft (title, slug, summary, body, category, section, tags, plans, internal flag, related articles, product module) and the published copy (`published_*`). `search_vector` is computed from the published copy only, so drafts never show up in search. |
| `kb_article_versions` | Every saved version, for "Versions" and Restore. |
| `kb_article_votes` | "Was this helpful?" answers. One per login per article; a visitor's vote is keyed by IP address and day. |
| `kb_article_views` | Views per day, by place (help center, app). |
| `kb_searches` | Searches with their result count, for "Searches with no results". |
| `kb_deflections` | One row per support-form visit: articles shown, opened, "This Answers My Question", and the case if one was sent anyway. |
| `kb_bot_sessions` | Assistant conversations: the transcript, the outcome (resolved, handed off) and the case it became. |

## Articles

- **Statuses.** Draft → In Review → Published → Retired. A published article is marked **Needs Review** 180 days after it
  was last published or reviewed ("Mark as Reviewed" adds another 180 days). Editing a published article keeps the live
  copy until it is published again ("unpublished changes"). Unpublish returns it to Draft. Retire takes it out of the help
  center and the assistant and can name a successor. Only drafts that were never published can be deleted.
- **Versions.** Each save is a version. "Save Draft" sends the version it started from; if someone else saved in between,
  the save is refused (409) and the editor says so. Restore copies an old version into the draft.
- **Who can read it** (the "Who can read it" box):
  - *Everyone*: the public help center, the app and the assistant.
  - *Selected plans*: signed-in people whose plan is one of those chosen, in the app and the assistant. Never public.
  - *Support team only*: internal. Never public and never used by the assistant. Platform admins see everything.
- **Text.** The editor is the app's rich-text editor (react-quill, as in Documents) with headings, bold, italic,
  underline, lists, quotes, code and links. HTML is cleaned by the same allowlist sanitizer on the server when it is
  saved and in the browser when it is shown.
- **Tags and related articles.** Up to 12 tags (search and the assistant use them) and up to 8 related articles.
- **From a case.** A resolved or closed case has "Create Article", which opens a draft with the case's subject as the
  problem and its resolution summary as the solution.
- **Import.** "Import Docs Site Articles" imports the 38 pages of the docs site as drafts (pages whose address exists are
  skipped). An admin runs it once; nothing is imported automatically.

## Search

PostgreSQL full-text search (`websearch_to_tsquery` over a weighted `tsvector`: title A, summary and tags B, text C)
plus trigram similarity on the title for typos and partial words. Results are ranked in `rankArticles`:

`score = 1.2·rank + 0.6·similarity + 0.5·(words in title) + 0.15·(in summary) + 0.25·(tag match) + 0.4·(exact phrase) + 0.04·helpful`

Results under 0.08 are dropped. Every search is logged with its result count.

## Public help center

| Page | Indexing |
| --- | --- |
| `/help-desk` home: search, "Browse by topic", "Popular articles", "Ask the Assistant" | indexable, canonical |
| `/help-desk/categories/:slug` | indexable, canonical |
| `/help-desk/articles/:slug` (breadcrumb, "Updated …", "Was this helpful?", "Related articles", "Still need help?") | indexable, canonical, Article JSON-LD |
| `/help-desk/search?q=` | noindex |
| Missing or retired article | noindex |
| `/help-desk/contact`, `/help-desk/feedback/:token` (support desk) | noindex (firebase.json headers and page tags) |

Drafts are never served publicly. `/help-desk/sitemap.xml` (Caddy forwards it to `GET /v1/public/help/sitemap.xml`)
lists the home, the categories and the published public articles. `robots.txt` allows `/api/v1/public/help/` so crawlers
that render the page can load the article, and names the sitemap.

Public routes (no sign-in, listed in `server/test/helpers/routeAllowlist.js`), each limited per IP:

| Route | Limit |
| --- | --- |
| `GET /v1/public/help/home`, `/categories/:slug`, `/articles/:slug` | 120 a minute |
| `GET /v1/public/help/search` | 60 a minute |
| `POST /v1/public/help/articles/:slug/vote`, `POST /v1/public/help/assistant/feedback` | 20 a minute |
| `POST /v1/public/help/assistant` | 10 a minute and 60 a day |
| `GET /v1/public/help/sitemap.xml` | 30 a minute |

On top of the per-IP limits, the public assistant has one platform-wide cap: `HELP_ASSISTANT_DAILY_LIMIT` model calls a
day for all visitors together (default 1000, `0` turns the cap off), counted in `support_daily_limits` as key `*all*`.
When it is reached visitors get 429 "The assistant is busy today" until midnight (database time); articles and search
keep working.

## Deflection in the support form

While the subject is typed in the Customer Support form, "These articles might answer your question" lists matching
articles (`kb_suggest`, after a short pause). Each visit of the form has a session id. The server records what was shown,
which articles were opened (`kb_article` with the session) and "This Answers My Question" (`kb_deflect`). When the form is
sent anyway, the case is joined to the session (`kbSession` on `create`).

**Deflection rate** = visits that ended with "This Answers My Question" / (those visits + visits that sent a case after
seeing suggestions).

## The assistant

"Ask the Assistant" is on the Customer Support page and on the public help center.

1. The question is searched like any search, limited to what this person may read (visitors: everyone articles only;
   signed-in: their plan; internal articles never).
2. Questions about the person's own account (their invoices, their data, "my account") get the matching articles and a
   suggestion to talk to a person. No results also suggests a person.
3. Otherwise Claude answers from the top 3 articles only, citing them as [1], [2], [3]; the citations link the articles.
   It uses the same provider and key as AI assist (`server/src/ai/client.js`, `aiApiKey`: `ANTHROPIC_API_KEY`, else the
   saved key), structured output and low effort. An answer without citations, a refusal or a failed call falls back to
   the article list. A "not confident" answer suggests a person.
4. Without a configured key the assistant shows the top matching articles.

"Did this answer your question?" Yes / No is recorded. **Talk to a Person** (signed in, Gold and Platinum) opens a case
with channel `chat` ("Assistant hand-off") through the desk service: the same plan check and the daily case limit as the
form, the transcript as the first message, and an optional note. A second hand-off of the same conversation returns the
same case. The Free plan and visitors get articles only ("Talking to a person comes with Gold and Platinum support…" in
the app; sign-in or the contact form on the public site).

Limits per login: `kb_*` 120 a minute, `bot_ask` and `bot_feedback` 12 a minute, `bot_handoff` 4 a minute.

## Reports

The desk's Reports tab has a **Help Center** section for the chosen period: Article views, Helpful (%), Searches with no
results (%), Deflection rate, Assistant resolved (%), Assistant handed off (%), plus "Top articles" and "Searches with no
results" (the gaps to write next).

## Privacy

Votes, deflections, searches and assistant sessions store the login id when signed in. Public votes are keyed by IP
address and day; public searches and assistant sessions have no login. Erasing a login (`eraseLoginFromSupport`)
deletes its votes (and their counts), deflections and assistant sessions, and unlinks its searches.

## Tests

| File | Covers |
| --- | --- |
| `tests/help-center-model.test.js` | Search ranking, visibility, deflection numbers, the assistant's answer check, slugs, citations, SEO tags (unit). |
| `server/test/help-center.test.js` | The KB API on PostgreSQL: editing and versions, visibility rules, votes and searches, deflection, the assistant (fake model), hand-off on Gold and Free, the public routes, the Anthropic call shape, reports, "Create Article" from a case, the docs import, erasure. |
| `tests/integration/help-center.integration.mjs` | Page tests (in `npm run test:pages`): the public help center, the support-form suggestions and deflection, the assistant and hand-off, the Knowledge Base editor and the Reports section. |
| `tests/seo.test.js` | Help center pages are indexable; contact, feedback and search stay noindex; robots.txt and the sitemap. |

## Release notes

- The migration adds the tables and seeds 12 empty categories. Nothing is published until an admin writes or imports
  articles.
- `deploy/vps/caddy/Caddyfile` (sitemap) and `public/robots.txt` change with the release.

## Not done yet

- Vector (embedding) search. Full-text plus trigram is used for now.
- Live chat with an agent, and an agent copilot that drafts replies from articles.
- Automatic "gap" cases or a weekly report from searches with no results.
- Articles in more than one language.
- The "?" help menu still opens docs.inasuitcase.com; point it at `/help-desk` once the articles are imported.
- Server-side rendering of article HTML for crawlers that do not run JavaScript.
