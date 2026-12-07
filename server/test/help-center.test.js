/**
 * Help center + support assistant on a real PostgreSQL (src/support/kb, src/support/kbApi.js, 999zzb_help_center.sql,
 * docs/vps/HELP_CENTER.md): the editors' side (drafts, versions, publish, retire, delete, categories, import), the
 * visibility rules (draft / internal / plan-limited articles never reach the public help center, the in-app reader or
 * the assistant of a person without the plan), full-text + trigram search ranking, votes and views, deflection in the
 * support form, the assistant (no model: articles; model: cited answer; unsure / account questions: hand-off offer),
 * "Talk to a person" (a chat case with the transcript for Gold, refused for Free), the reports and data rights.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { supportStore, eraseLoginFromSupport } from "../src/support/index.js";
import { anthropicBotLlm } from "../src/support/kb/bot.js";
import { transcriptText } from "../src/support/kbApi.js";

let db;
let app;
let llm = async () => null; // no model configured until a test sets one
const llmCalls = [];
before(async () => {
  process.env.APP_ORIGIN ??= "https://crm.example.test";
  db = await startPg();
  await seedTenancy(db.pool);
  for (const uid of ["staff", "outsider", "viewer"]) await db.pool.query("UPDATE users SET email = $2 WHERE id = $1", [uid, `${uid}@example.test`]);
  const email = { send: async () => ({ id: "m1" }) };
  app = buildApp({
    pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null,
    config: { logger: false, streamSecret: "s", corsOrigins: [], supportEmail: email, supportDeskSecret: "kb-secret", kbLlm: (args) => { llmCalls.push(args); return llm(args); } },
  });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (uid, body) => app.inject({ method: "POST", url: "/v1/callables/support", headers: auth(uid), payload: body });
const ok = async (uid, body, code = 200) => {
  const r = await call(uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
const pub = (method, url, payload) => app.inject({ method, url, payload, headers: { "x-forwarded-for": "203.0.113.9" } });
const pubJson = async (method, url, payload, code = 200) => {
  const r = await pub(method, url, payload);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};

const ids = {};
const article = (title, extra = {}) => ({ title, body_html: `<p>${title}. ${extra.text || "Steps to follow."}</p>`, category_id: "contacts", ...extra });

describe("editors: drafts, versions, publish", () => {
  test("only platform admins edit; the starting categories exist", async () => {
    assert.equal((await call("staff", { action: "desk_kb_save", article: article("Import contacts from a CSV file") })).statusCode, 403);
    assert.equal((await call("staff", { action: "desk_kb_list" })).statusCode, 403);
    const t = await ok("platform", { action: "desk_kb_taxonomy" });
    assert.ok(t.categories.some((c) => c.id === "contacts" && c.name === "Contacts"));
  });

  test("a draft is invisible: not in public search, its page 404s, not in the sitemap", async () => {
    const r = await ok("platform", {
      action: "desk_kb_save",
      article: article("Import contacts from a CSV file", { text: "Save your spreadsheet as CSV, then open Contacts and click Import. Map the columns.", tags: ["import", "csv"], summary: "Upload a CSV and map its columns." }),
    });
    ids.importId = r.article.id;
    assert.equal(r.article.status, "draft");
    assert.equal(r.article.slug, "import-contacts-from-a-csv-file");
    assert.equal(r.article.version, 1);
    assert.equal((await pubJson("GET", "/v1/public/help/search?q=import%20csv")).results.length, 0);
    assert.equal((await pub("GET", `/v1/public/help/articles/${r.article.slug}`)).statusCode, 404);
    assert.doesNotMatch((await pub("GET", "/v1/public/help/sitemap.xml")).body, /import-contacts/);
    assert.equal((await call("staff", { action: "kb_article", articleId: ids.importId })).statusCode, 404);
  });

  test("publish: found by search, readable, in the sitemap; the HTML is sanitized", async () => {
    await ok("platform", { action: "desk_kb_save", article: { ...article("Import contacts from a CSV file"), id: ids.importId, version: 1, tags: ["import", "csv"], body_html: '<p>Save your spreadsheet as CSV, then open Contacts and click Import.</p><img src="x" onerror="alert(1)"><script>alert(2)</script>' } });
    const p = await ok("platform", { action: "desk_kb_publish", articleId: ids.importId });
    assert.equal(p.article.status, "published");
    assert.equal(p.article.published_version, 2);
    assert.ok(p.article.stale_after > new Date(Date.now() + 179 * 86400000).toISOString(), "stale 180 days after publishing");
    const a = (await pubJson("GET", "/v1/public/help/articles/import-contacts-from-a-csv-file")).article;
    assert.equal(a.title, "Import contacts from a CSV file");
    assert.doesNotMatch(a.html, /onerror|<script/);
    assert.equal(a.category.name, "Contacts");
    const s = await pubJson("GET", "/v1/public/help/search?q=how%20do%20I%20import%20contacts");
    assert.equal(s.results[0]?.id, ids.importId);
    assert.match((await pub("GET", "/v1/public/help/sitemap.xml")).body, /\/help-desk\/articles\/import-contacts-from-a-csv-file/);
  });

  test("editing a published article: readers keep the published copy until the next publish; versions and restore", async () => {
    const cur = (await ok("platform", { action: "desk_kb_get", articleId: ids.importId })).article;
    const saved = await ok("platform", { action: "desk_kb_save", article: { ...cur, title: "Import contacts (CSV)", body_html: "<p>New text about CSV imports.</p>" } });
    assert.equal(saved.article.version, 3);
    assert.equal(saved.article.has_changes, true);
    assert.equal(saved.article.status, "published");
    assert.equal((await pubJson("GET", "/v1/public/help/articles/import-contacts-from-a-csv-file")).article.title, "Import contacts from a CSV file");
    const stale = await call("platform", { action: "desk_kb_save", article: { ...cur, title: "Lost update" } });
    assert.equal(stale.statusCode, 409, "an old version number is refused (someone saved meanwhile)");
    const g = (await ok("platform", { action: "desk_kb_get", articleId: ids.importId })).article;
    assert.deepEqual(g.versions.map((v) => [v.version, v.published]), [[3, false], [2, true], [1, false]]);
    const r = await ok("platform", { action: "desk_kb_restore", articleId: ids.importId, version: 2 });
    assert.equal(r.article.version, 4);
    assert.equal(r.article.title, "Import contacts from a CSV file");
    await ok("platform", { action: "desk_kb_publish", articleId: ids.importId });
  });

  test("more articles: internal, Platinum-only, another topic; related articles", async () => {
    ids.internal = (await ok("platform", { action: "desk_kb_save", article: article("Runbook: restarting the import worker", { internal: true, text: "SECRET-RUNBOOK import worker restart steps." }) })).article.id;
    ids.platinum = (await ok("platform", { action: "desk_kb_save", article: article("Priority import service for large CSV files", { plans: ["platinum"], text: "PLATINUM-ONLY bulk import help for CSV." }) })).article.id;
    ids.tags = (await ok("platform", { action: "desk_kb_save", article: article("Add tags to contacts", { tags: ["tags"], text: "Select contacts, click Add Tags.", related_ids: [ids.importId] }) })).article.id;
    for (const id of [ids.internal, ids.platinum, ids.tags]) await ok("platform", { action: "desk_kb_publish", articleId: id });
    const a = (await pubJson("GET", "/v1/public/help/articles/add-tags-to-contacts")).article;
    assert.deepEqual(a.related.map((r) => r.id), [ids.importId]);
  });
});

describe("visibility: public help center, in-app reader, plans", () => {
  test("public: internal and plan-limited articles never show (page, search, category, home, sitemap)", async () => {
    for (const slug of ["runbook-restarting-the-import-worker", "priority-import-service-for-large-csv-files"]) assert.equal((await pub("GET", `/v1/public/help/articles/${slug}`)).statusCode, 404, slug);
    const s = await pub("GET", "/v1/public/help/search?q=import");
    assert.doesNotMatch(s.body, /SECRET|PLATINUM|Runbook|Priority import/);
    const cat = await pub("GET", "/v1/public/help/categories/contacts");
    assert.equal(cat.statusCode, 200);
    assert.doesNotMatch(cat.body, /Runbook|Priority import/);
    const home = await pubJson("GET", "/v1/public/help/home");
    assert.equal(home.categories.find((c) => c.id === "contacts").count, 2);
    assert.ok(!home.categories.some((c) => c.id === "calendars"), "empty categories are left out");
    assert.doesNotMatch((await pub("GET", "/v1/public/help/sitemap.xml")).body, /runbook|priority-import/);
  });

  test("signed in: a Gold person reads public articles, not Platinum or internal ones; Platinum does; agents read internal", async () => {
    assert.equal((await call("staff", { action: "kb_article", articleId: ids.platinum })).statusCode, 404);
    assert.equal((await call("staff", { action: "kb_article", articleId: ids.internal })).statusCode, 404);
    const s = await ok("staff", { action: "kb_search", q: "import csv" });
    assert.ok(s.results.every((r) => ![ids.platinum, ids.internal].includes(r.id)));
    await ok("platform", { action: "desk_entitlement_save", agencyId: "A1", entitlement: { plan: "platinum" } });
    assert.equal((await ok("staff", { action: "kb_article", articleId: ids.platinum })).article.id, ids.platinum);
    await ok("platform", { action: "desk_entitlement_save", agencyId: "A1", entitlement: { plan: "gold" } });
    const internal = await ok("platform", { action: "kb_article", articleId: ids.internal });
    assert.equal(internal.article.internal, true);
  });

  test("Free plan: reads articles for everyone", async () => {
    await ok("platform", { action: "desk_entitlement_save", agencyId: "A2", entitlement: { plan: "free" } });
    const home = await ok("outsider", { action: "kb_home" });
    assert.ok(home.popular.some((a) => a.id === ids.importId));
    assert.ok(!home.popular.some((a) => a.id === ids.platinum));
  });

  test("retire: readers lose it; a published article cannot be deleted, a never-published draft can", async () => {
    const d = (await ok("platform", { action: "desk_kb_save", article: article("Draft to delete") })).article.id;
    await ok("platform", { action: "desk_kb_delete", articleId: d });
    assert.equal((await call("platform", { action: "desk_kb_get", articleId: d })).statusCode, 404);
    assert.equal((await call("platform", { action: "desk_kb_delete", articleId: ids.tags })).statusCode, 412);
    await ok("platform", { action: "desk_kb_status", articleId: ids.tags, to: "retired", successorId: ids.importId });
    assert.equal((await pub("GET", "/v1/public/help/articles/add-tags-to-contacts")).statusCode, 404);
    const list = await ok("platform", { action: "desk_kb_list", status: "retired" });
    assert.deepEqual(list.items.map((i) => i.id), [ids.tags]);
    assert.equal(list.counts.retired, 1);
    assert.equal(list.items[0].body_html, undefined, "the list leaves the body out");
  });

  test("categories and sections: an article moves into a section; a category with articles cannot be deleted", async () => {
    const sec = (await ok("platform", { action: "desk_kb_section_save", section: { name: "Importing", category_id: "contacts" } })).section;
    const cur = (await ok("platform", { action: "desk_kb_get", articleId: ids.importId })).article;
    await ok("platform", { action: "desk_kb_save", article: { ...cur, section_id: sec.id } });
    const c = await pubJson("GET", "/v1/public/help/categories/contacts");
    assert.equal(c.sections[0].name, "Importing");
    assert.equal(c.sections[0].articles[0].id, ids.importId);
    assert.equal((await call("platform", { action: "desk_kb_category_delete", categoryId: "contacts" })).statusCode, 412);
    const made = (await ok("platform", { action: "desk_kb_category_save", category: { name: "Empty one" } })).category;
    await ok("platform", { action: "desk_kb_category_delete", categoryId: made.id });
  });
});

describe("votes, views, searches", () => {
  test("Was this helpful? one vote per visitor per day, changing it moves the count; views counted", async () => {
    const slug = "import-contacts-from-a-csv-file";
    let r = await pubJson("POST", `/v1/public/help/articles/${slug}/vote`, { helpful: true });
    assert.deepEqual(r.helpful, { yes: 1, no: 0 });
    r = await pubJson("POST", `/v1/public/help/articles/${slug}/vote`, { helpful: false });
    assert.deepEqual(r.helpful, { yes: 0, no: 1 });
    r = await ok("staff", { action: "kb_vote", articleId: ids.importId, helpful: true });
    assert.deepEqual(r.helpful, { yes: 1, no: 1 });
    assert.equal((await pub("POST", "/v1/public/help/articles/runbook-restarting-the-import-worker/vote", { helpful: true })).statusCode, 404);
    const views = (await db.pool.query("SELECT views FROM kb_articles WHERE id = $1", [ids.importId])).rows[0].views;
    assert.ok(views >= 2);
  });

  test("searches with no results are logged", async () => {
    assert.equal((await pubJson("GET", "/v1/public/help/search?q=zebra%20crossing%20quantum")).results.length, 0);
    const rows = (await db.pool.query("SELECT query, results, source FROM kb_searches WHERE results = 0")).rows;
    assert.ok(rows.some((r) => r.query === "zebra crossing quantum" && r.source === "help_center"));
  });
});

describe("deflection in the support form", () => {
  test("suggestions while typing; opening one and leaving is a deflection; sending anyway is a case", async () => {
    const s1 = "sessDeflect000000001";
    const sug = await ok("staff", { action: "kb_suggest", q: "import csv contacts", session: s1 });
    assert.equal(sug.results[0].id, ids.importId);
    await ok("staff", { action: "kb_article", articleId: ids.importId, session: s1 });
    await ok("staff", { action: "kb_deflect", session: s1, solved: true });
    const s2 = "sessDeflect000000002";
    await ok("staff", { action: "kb_suggest", q: "import csv", session: s2 });
    const created = await ok("staff", { action: "create", topic: "question", subject: "Import csv question", message: "Still stuck", kbSession: s2 });
    const rows = (await db.pool.query("SELECT id, opened, solved, case_id FROM kb_deflections ORDER BY id")).rows;
    assert.deepEqual(rows.map((r) => [r.id, r.opened.length, r.solved, r.case_id]), [[s1, 1, true, null], [s2, 0, false, created.request.id]]);
    // another person cannot touch the visit
    await ok("viewer", { action: "kb_deflect", session: s2, solved: true });
    assert.equal((await db.pool.query("SELECT solved FROM kb_deflections WHERE id = $1", [s2])).rows[0].solved, false);
  });
});

describe("the assistant", () => {
  test("no model configured: the matching articles", async () => {
    llm = async () => null;
    const r = await ok("staff", { action: "bot_ask", question: "How do I import contacts from CSV?" });
    assert.equal(r.reply.ai, false);
    assert.equal(r.reply.articles[0].id, ids.importId);
    assert.equal(r.can_handoff, true);
    ids.session = r.session_id;
  });

  test("with the model: a grounded answer that cites the articles; the model only sees articles the person may read", async () => {
    llmCalls.length = 0;
    llm = async () => JSON.stringify({ answer: "Save the file as CSV, then open Contacts and click Import [1].", citations: [1], confident: true });
    const r = await ok("staff", { action: "bot_ask", sessionId: ids.session, question: "import csv steps" });
    assert.equal(r.reply.ai, true);
    assert.equal(r.reply.confident, true);
    assert.match(r.reply.text, /\[1\]/);
    assert.deepEqual(r.reply.articles.map((a) => a.id), [ids.importId]);
    assert.doesNotMatch(llmCalls[0].user, /SECRET-RUNBOOK|PLATINUM-ONLY/);
  });

  test("unsure, failing or refusing model: articles + an offer of a person; account questions are never answered", async () => {
    llm = async () => JSON.stringify({ answer: "Maybe.", citations: [], confident: false });
    let r = await ok("staff", { action: "bot_ask", sessionId: ids.session, question: "import csv duplicates" });
    assert.equal(r.reply.confident, false);
    assert.equal(r.reply.handoff_suggested, true);
    assert.ok(r.reply.articles.length > 0);
    llm = async () => { throw new Error("model down"); };
    r = await ok("staff", { action: "bot_ask", sessionId: ids.session, question: "import csv" });
    assert.equal(r.reply.ai, false);
    assert.ok(r.reply.articles.length > 0);
    llmCalls.length = 0;
    r = await ok("staff", { action: "bot_ask", sessionId: ids.session, question: "Why was I charged twice on my invoice?" });
    assert.equal(r.reply.account_specific, true);
    assert.equal(r.reply.handoff_suggested, true);
    assert.equal(llmCalls.length, 0);
  });

  test("another person's conversation is not reachable", async () => {
    assert.equal((await call("viewer", { action: "bot_ask", sessionId: ids.session, question: "hello there" })).statusCode, 404);
    assert.equal((await call("viewer", { action: "bot_handoff", sessionId: ids.session })).statusCode, 404);
  });

  test("Talk to a person (Gold): a chat case with the whole transcript, through the desk; once only", async () => {
    const r = await ok("staff", { action: "bot_handoff", sessionId: ids.session, message: "Please call me back.", accountId: "S1" });
    assert.ok(r.case.number > 0);
    const c = (await db.pool.query("SELECT channel, requester_uid, sub_account_id, tier, status FROM support_cases WHERE id = $1", [r.request.id])).rows[0];
    assert.deepEqual([c.channel, c.requester_uid, c.sub_account_id, c.tier], ["chat", "staff", "S1", "gold"]);
    const msgs = (await supportStore(db.pool).collection("SupportMessage").where("request_id", "==", r.request.id).get()).docs.map((d) => d.data().body);
    assert.match(msgs[0], /Please call me back\./);
    assert.match(msgs[0], /Customer: How do I import contacts from CSV\?/);
    assert.match(msgs[0], /Assistant: /);
    const s = (await db.pool.query("SELECT status, handoff_case_id FROM kb_bot_sessions WHERE id = $1", [ids.session])).rows[0];
    assert.deepEqual([s.status, s.handoff_case_id], ["handed_off", r.request.id]);
    const again = await ok("staff", { action: "bot_handoff", sessionId: ids.session });
    assert.equal(again.already, true);
    assert.equal((await call("staff", { action: "bot_ask", sessionId: ids.session, question: "one more" })).statusCode, 412);
  });

  test("Talk to a person (Free): articles only, the upgrade answer", async () => {
    llm = async () => null;
    const a = await ok("outsider", { action: "bot_ask", question: "import contacts csv" });
    assert.equal(a.can_handoff, false);
    const r = await call("outsider", { action: "bot_handoff", sessionId: a.session_id });
    assert.equal(r.statusCode, 412);
    assert.equal(r.json().error.details.upgrade, true);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM support_cases WHERE requester_uid = 'outsider'")).rows[0].n, 0);
  });

  test("public help center assistant: visitors' articles only, no hand-off, feedback marks it resolved", async () => {
    llmCalls.length = 0;
    llm = async () => JSON.stringify({ answer: "Open Contacts and click Import [1].", citations: [1], confident: true });
    const r = await pubJson("POST", "/v1/public/help/assistant", { question: "import large csv runbook" });
    assert.equal(r.can_handoff, false);
    assert.ok(r.reply.articles.every((x) => ![ids.internal, ids.platinum].includes(x.id)));
    assert.doesNotMatch(llmCalls[0].user, /SECRET-RUNBOOK|PLATINUM-ONLY/);
    const f = await pubJson("POST", "/v1/public/help/assistant/feedback", { sessionId: r.session_id, helpful: true });
    assert.equal(f.status, "resolved");
    assert.equal((await pub("POST", "/v1/public/help/assistant", { sessionId: ids.session, question: "hi there" })).statusCode, 404, "a signed-in conversation is not reachable from the public page");
    assert.equal((await pub("POST", "/v1/public/help/assistant", {})).statusCode, 400);
  });

  test("public help center assistant: a platform-wide daily cap stops model calls from rotating addresses", async () => {
    // The default cap is 1000 a day across every visitor: fill it, then a new visitor gets 429 and no model call.
    await db.pool.query(
      `INSERT INTO support_daily_limits (bucket, key, day, count) VALUES ('help_assistant', '*all*', current_date, 1000)
       ON CONFLICT (bucket, key, day) DO UPDATE SET count = 1000`);
    llmCalls.length = 0;
    const res = await pub("POST", "/v1/public/help/assistant", { question: "import large csv runbook" });
    assert.equal(res.statusCode, 429);
    assert.equal(llmCalls.length, 0);
    await db.pool.query("DELETE FROM support_daily_limits WHERE bucket = 'help_assistant' AND key = '*all*'");
    assert.equal((await pub("POST", "/v1/public/help/assistant", { question: "import large csv runbook" })).statusCode, 200);
  });

  test("the Anthropic call: AI assist's provider, structured output, low effort", async () => {
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: '{"answer":"Hi [1]","citations":[1],"confident":true}' }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const call1 = anthropicBotLlm({ keyOf: async () => "test-key", fetch: fetchImpl, env: {} });
    const out = await call1({ system: "S", user: "U", schema: { type: "object" } });
    assert.equal(out, '{"answer":"Hi [1]","citations":[1],"confident":true}');
    assert.match(seen[0].url, /\/v1\/messages/);
    assert.equal(seen[0].body.model, "claude-opus-5-5");
    assert.equal(seen[0].body.output_config.effort, "low");
    assert.equal(seen[0].body.output_config.format.type, "json_schema");
    assert.equal(await anthropicBotLlm({ keyOf: async () => "", fetch: fetchImpl })({ system: "S", user: "U", schema: {} }), null, "no key: null (articles fallback)");
  });

  test("transcript text keeps the newest turns when long", () => {
    const turns = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `turn ${i} ${"x".repeat(200)}` }));
    const t = transcriptText(turns, 1200);
    assert.match(t, /^\(earlier messages left out\)/);
    assert.match(t, /turn 39/);
  });
});

describe("reports, case to article, import, data rights", () => {
  test("Help Center report: views, helpful %, no-result searches, deflection rate, assistant outcomes", async () => {
    const r = await ok("platform", { action: "desk_kb_reports" });
    assert.ok(r.views >= 2);
    assert.equal(r.helpful.yes + r.helpful.no >= 2, true);
    assert.ok(r.no_result_queries.some((q) => q.query === "zebra crossing quantum"));
    assert.equal(r.deflection.deflected, 1);
    assert.equal(r.deflection.cases, 1);
    assert.equal(r.deflection.rate, 50);
    assert.ok(r.assistant.sessions >= 3);
    assert.equal(r.assistant.handed_off, 1);
    assert.equal(r.assistant.resolved, 1);
    assert.equal((await call("staff", { action: "desk_kb_reports" })).statusCode, 403);
  });

  test("Create Article from a resolved case; Import Docs Site Articles (idempotent)", async () => {
    const caseId = (await db.pool.query("SELECT id FROM support_cases WHERE channel = 'chat' LIMIT 1")).rows[0].id;
    const a = (await ok("platform", { action: "desk_kb_from_case", caseId })).article;
    assert.equal(a.status, "draft");
    assert.equal(a.source_case_id, caseId);
    const i1 = await ok("platform", { action: "desk_kb_import" });
    assert.ok(i1.created >= 30, JSON.stringify(i1));
    const i2 = await ok("platform", { action: "desk_kb_import" });
    assert.equal(i2.created, 0);
    assert.equal(i2.skipped, i1.created + i1.skipped);
  });

  test("a deleted login leaves the help center data", async () => {
    const out = await eraseLoginFromSupport(db.pool, "staff");
    assert.ok(out.help.sessions >= 1);
    assert.ok(out.help.deflections >= 1);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM kb_bot_sessions WHERE uid = 'staff'")).rows[0].n, 0);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM kb_article_votes WHERE voter = 'u:staff'")).rows[0].n, 0);
  });
});
