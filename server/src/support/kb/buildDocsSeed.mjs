/**
 * Builds docsSeed.json: the help site's pages (docs-site/content, nav.json order) as knowledge base articles, so the
 * help center and the assistant have content on day one. Editors import it from Platform > Support Desk > Knowledge
 * Base > "Import Docs Site Articles" (desk_kb_import); it never overwrites an article that already exists.
 *
 *   node server/src/support/kb/buildDocsSeed.mjs      (from the repository root, after the docs change)
 *
 * Links between docs pages (/contacts/tags/) become help center links (/help-desk/articles/tags). The leading "# Title"
 * line is dropped (the help center prints the title itself).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderMarkdown, frontMatter } from "../../../../docs-site/lib/markdown.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../../../docs-site/content");
const nav = JSON.parse(fs.readFileSync(path.join(root, "nav.json"), "utf8"));
const CATEGORY = {
  "Getting started": "getting-started", Contacts: "contacts", Conversations: "conversations", "Phone System": "phone-system", Calendars: "calendars",
  Opportunities: "opportunities", Workflows: "workflows", Marketing: "marketing", Sites: "sites", Memberships: "sites", Payments: "payments",
  Documents: "payments", Reputation: "marketing", Reporting: "settings", "Settings & billing": "settings", "Public API": "settings", Help: "help",
};
const MODULE = {
  "getting-started": "other", contacts: "contacts", conversations: "conversations", "phone-system": "phone", calendars: "calendars", opportunities: "opportunities",
  workflows: "automation", marketing: "marketing", sites: "sites", payments: "payments", settings: "settings", help: "other",
};
const slugOf = (page) => page.split("/").pop();
const pages = new Set(nav.flatMap((g) => g.pages));

const articles = [];
for (const group of nav) {
  group.pages.forEach((page, i) => {
    const src = fs.readFileSync(path.join(root, `${page}.md`), "utf8");
    const { data, body } = frontMatter(src);
    const md = body.replace(/^\s*#\s+[^\n]*\n/, "");
    let { html } = renderMarkdown(md);
    html = html.replace(/ ?<a class="anchor"[^>]*>#<\/a>/g, "");
    html = html.replace(/href="\/([a-z0-9-]+\/[a-z0-9-]+)\/?(#[^"]*)?"/g, (m, p, hash = "") => (pages.has(p) ? `href="/help-desk/articles/${slugOf(p)}${hash}"` : m));
    const category = CATEGORY[group.title] || "help";
    articles.push({
      slug: slugOf(page), title: data.title || slugOf(page), summary: data.description || "", body_html: html,
      category_id: category, module: MODULE[category] || "other", tags: [group.title.toLowerCase()], position: i + 1, source: `docs-site/${page}.md`,
    });
  });
}
fs.writeFileSync(path.join(here, "docsSeed.json"), `${JSON.stringify({ built_from: "docs-site/content", articles }, null, 1)}\n`);
console.log(`docsSeed.json: ${articles.length} articles`);
