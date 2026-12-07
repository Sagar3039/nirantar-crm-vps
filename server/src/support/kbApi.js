/**
 * Help center and the support assistant on the VPS (docs/vps/HELP_CENTER.md): wiring of src/support/kb/* into the
 * `support` callable and the public help center routes.
 *
 *   getKb(pool, opts)                  one knowledge base + assistant per pool
 *   kbCallables({ kb, bot, desk, day })  the `support` callable's actions:
 *       USER (signed in): kb_home, kb_category, kb_search, kb_article, kb_vote, kb_suggest, kb_deflect,
 *                         bot_ask, bot_feedback, bot_handoff (a case with the transcript, Gold / Platinum only)
 *       TEAM (platform admins): desk_kb_* (articles, versions, publish, categories, sections, reports, import)
 *   kbPublicRoutes(app, ...)           GET/POST /v1/public/help/* : the public help center (no sign-in)
 *
 * What a person may read is decided per call from their plan (the desk's entitlement): internal articles are for the
 * support team only, an article limited to plans is for signed-in people on those plans, the public help center shows
 * only articles for everyone. Drafts never leave the editors' actions.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { createKb } from "./kb/service.js";
import { createBot, anthropicBotLlm } from "./kb/bot.js";
import * as K from "./kb/model.js";
import * as DM from "./desk/model.js";
import { aiApiKey } from "../aiAgents/index.js";
import { getSubAccountDoc } from "../repo/tenancy.js";
import { clientIp, ipHash, hit } from "../lib/rateLimit.js";

const require = createRequire(import.meta.url);
const guard = require("./guardShim.cjs");
const LM = require("./vendor/model.cjs");
const SM = require("./vendor/suggestionModel.cjs");
const { appOrigin } = require("../apps/fb/appUrls.cjs");

const kbs = new WeakMap();

/** One knowledge base + assistant per pool. opts: { config (kbLlm: tests' model; aiFetch), env, log } */
export function getKb(pool, { config = {}, env = process.env, log = (m) => console.warn(m) } = {}) {
  if (kbs.has(pool)) return kbs.get(pool);
  const kb = createKb({ pool, log });
  const llm = config.kbLlm !== undefined
    ? (config.kbLlm || (async () => null))
    : anthropicBotLlm({ keyOf: () => aiApiKey(pool, config).catch(() => ""), fetch: config.aiFetch, env });
  const bot = createBot({ kb, llm, log });
  const out = { kb, bot };
  kbs.set(pool, out);
  return out;
}

const actorOf = (uid, profile) => ({ uid: uid || null, name: (profile && SM.profileName(profile)) || null });

/** The transcript as the first message of the case (newest turns kept when it is long). */
export function transcriptText(transcript, max = 3800) {
  const lines = [];
  let size = 0;
  for (const t of [...(Array.isArray(transcript) ? transcript : [])].reverse()) {
    const links = t.role === "assistant" && t.articles?.length ? `\n  Articles: ${t.articles.map((a) => `${a.title} (/help-desk/articles/${a.slug})`).join("; ")}` : "";
    const line = `${t.role === "user" ? "Customer" : "Assistant"}: ${String(t.text || "").replace(/\s+/g, " ").slice(0, 800)}${links}`;
    if (size + line.length > max) { lines.push("(earlier messages left out)"); break; }
    lines.push(line);
    size += line.length + 1;
  }
  return lines.reverse().join("\n");
}

/* ---- the `support` callable --------------------------------------------------------------------------------------- */

export function kbCallables({ kb, bot, desk, pool, day = async () => null }) {
  /** The reader: the person's plan (the desk's entitlement, per sub-account when given), platform admins as agents. */
  async function viewerFor({ viewer, profile, data }) {
    const e = await desk.entitlementForProfile(profile, viewer.uid, data.accountId);
    return K.viewerOf({ staff: Boolean(e.staff), signedIn: true, tier: e.tier });
  }
  const notFound = () => new K.KbError("not-found", "This article is not available.");
  const ownSession = async (uid, id) => {
    const s = await kb.botSession(id);
    if (!s || s.uid !== uid) throw new K.KbError("not-found", "This conversation no longer exists. Start a new one.");
    return s;
  };

  const USER = {
    kb_home: async (ctx) => kb.home(await viewerFor(ctx)),
    kb_category: async (ctx) => {
      const out = await kb.category(await viewerFor(ctx), String(ctx.data.slug || ""));
      if (!out) throw new K.KbError("not-found", "This category is not available.");
      return out;
    },
    kb_search: async (ctx) => {
      const v = await viewerFor(ctx);
      return { query: K.normalizeQuery(ctx.data.q), results: await kb.search(v, ctx.data.q, { limit: 20, source: "widget", uid: ctx.viewer.uid }) };
    },
    kb_article: async (ctx) => {
      const a = await kb.article(await viewerFor(ctx), String(ctx.data.articleId || ctx.data.slug || ""));
      if (!a) throw notFound();
      if (ctx.data.session) await kb.deflect(ctx.data.session, ctx.viewer.uid, { articleId: a.id });
      return { article: a };
    },
    kb_vote: async (ctx) => ({ helpful: await kb.vote(await viewerFor(ctx), String(ctx.data.articleId || ""), `u:${ctx.viewer.uid}`, ctx.data.helpful === true, SM.plainText(ctx.data.comment || "").slice(0, 1000)) }),
    /** Deflection: matching articles while the subject is typed, before the case exists. */
    kb_suggest: async (ctx) => {
      const v = await viewerFor(ctx);
      return { results: await kb.suggest(v, ctx.data.q, { session: ctx.data.session, uid: ctx.viewer.uid }) };
    },
    kb_deflect: (ctx) => kb.deflect(ctx.data.session, ctx.viewer.uid, { articleId: ctx.data.articleId || null, solved: ctx.data.solved === true }),

    bot_ask: async (ctx) => {
      if (String(ctx.data.question ?? "").trim().length < 2) throw K.bad("Type a question.");
      const v = await viewerFor(ctx);
      const s = ctx.data.sessionId ? await ownSession(ctx.viewer.uid, ctx.data.sessionId) : await kb.openBotSession({ uid: ctx.viewer.uid, channel: "in_app", tier: v.tier });
      const { reply } = await bot.ask({ viewer: v, session: s, question: ctx.data.question, uid: ctx.viewer.uid });
      const e = await desk.entitlementForProfile(ctx.profile, ctx.viewer.uid, ctx.data.accountId);
      return { session_id: s.id, reply, can_handoff: Boolean(e.capabilities?.open_case) };
    },
    bot_feedback: async (ctx) => {
      await ownSession(ctx.viewer.uid, ctx.data.sessionId);
      const s = await kb.botFeedback(ctx.data.sessionId, ctx.data.helpful === true);
      return { status: s.status };
    },
    /** "Talk to a person": the conversation becomes a case (channel chat) with the whole transcript. Free: refused. */
    bot_handoff: async (ctx) => {
      const { viewer, caller, profile, data } = ctx;
      const s = await ownSession(viewer.uid, data.sessionId);
      if (s.status === "handed_off" && s.handoff_case_id) {
        const c = await desk.findCase(s.handoff_case_id);
        return { request: { id: s.handoff_case_id }, case: c ? { number: Number(c.number), severity: c.severity, status: c.status } : null, already: true };
      }
      const turns = Array.isArray(s.transcript) ? s.transcript : [];
      if (!turns.some((t) => t.role === "user")) throw K.bad("Ask the assistant your question first.");
      await desk.assertCanOpen(profile, viewer.uid, data.accountId);
      await day("support_create", viewer.uid, 5, { message: "You can send 5 new requests a day. Reply in one of your open requests, or try again tomorrow." });
      const firstQuestion = turns.find((t) => t.role === "user")?.text || "Question for support";
      const subjectRaw = String(data.subject || firstQuestion).replace(/\s+/g, " ").trim();
      const subject = (subjectRaw.length >= LM.LIMITS.subjectMin ? subjectRaw : `Question: ${subjectRaw}`).slice(0, LM.LIMITS.subjectMax);
      const note = SM.plainText(data.message || "", { multiline: true }).slice(0, 1000).trim();
      const message = `${note ? `${note}\n\n` : ""}Conversation with the Inasuitcase assistant:\n${transcriptText(turns)}`.slice(0, LM.LIMITS.messageMax);
      let sub = null;
      if (K.idOk(data.accountId)) {
        const doc = await getSubAccountDoc(pool, data.accountId).catch(() => null);
        if (doc && guard.canReachSubAccount(profile, { ...doc, id: data.accountId }, viewer.uid)) sub = { id: data.accountId, name: doc.name || "" };
      }
      const agency = profile?.agency_id ? (await pool.query("SELECT name FROM agencies WHERE id = $1", [profile.agency_id])).rows[0]?.name : "";
      const requestId = await desk.createRequestDoc({
        subject, message, topic: "question",
        requester: { uid: viewer.uid, name: SM.profileName(profile) || "", email: caller?.token?.email || profile?.email || "", role: profile?.role || "" },
        agencyId: profile?.agency_id || null, agencyName: agency || "", subAccountId: sub?.id || null, subAccountName: sub?.name || "",
      });
      const c = await desk.openCase(requestId, { channel: "chat", actor: { type: "customer", ...actorOf(viewer.uid, profile) }, profile, module: DM.cleanModule(data.module) });
      await kb.botHandedOff(s.id, c.id);
      return { request: { id: requestId }, case: { number: Number(c.number), severity: c.severity, status: c.status } };
    },
  };

  const agentOf = ({ viewer, profile }) => actorOf(viewer.uid, profile);
  const TEAM = {
    desk_kb_list: (ctx) => kb.list(ctx.data),
    desk_kb_get: async (ctx) => ({ article: await kb.get(ctx.data.articleId) }),
    desk_kb_taxonomy: async () => ({ categories: await kb.categories(), statuses: K.STATUSES }),
    desk_kb_save: async (ctx) => ({ article: await kb.save(ctx.data.article || {}, agentOf(ctx)) }),
    desk_kb_publish: async (ctx) => ({ article: await kb.publish(ctx.data.articleId, agentOf(ctx)) }),
    desk_kb_status: async (ctx) => ({ article: await kb.setStatus(ctx.data.articleId, ctx.data.to, { successor_id: ctx.data.successorId || null }, agentOf(ctx)) }),
    desk_kb_reviewed: async (ctx) => ({ article: await kb.markReviewed(ctx.data.articleId, agentOf(ctx)) }),
    desk_kb_restore: async (ctx) => ({ article: await kb.restore(ctx.data.articleId, ctx.data.version, agentOf(ctx)) }),
    desk_kb_delete: (ctx) => kb.remove(ctx.data.articleId),
    desk_kb_category_save: async (ctx) => ({ category: await kb.saveCategory(ctx.data.category || {}) }),
    desk_kb_category_delete: (ctx) => kb.deleteCategory(ctx.data.categoryId),
    desk_kb_section_save: async (ctx) => ({ section: await kb.saveSection(ctx.data.section || {}) }),
    desk_kb_section_delete: (ctx) => kb.deleteSection(ctx.data.sectionId),
    desk_kb_reports: (ctx) => kb.reports({ from: ctx.data.from, to: ctx.data.to }),
    /** "Create Article": a draft from a resolved case (subject + resolution summary), linked to the case. */
    desk_kb_from_case: async (ctx) => {
      const c = await desk.caseOf(ctx.data.caseId);
      const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const body = c.resolution_summary
        ? `<h2>Problem</h2><p>${esc(c.subject)}</p><h2>Solution</h2><p>${esc(c.resolution_summary).replace(/\n+/g, "</p><p>")}</p>`
        : `<h2>Problem</h2><p>${esc(c.subject)}</p><h2>Solution</h2><p>Describe the steps that solved it.</p>`;
      const title = String(c.subject || "").length >= K.LIMITS.titleMin ? c.subject : `Case #${c.number}`;
      return { article: await kb.save({ title, body_html: body, internal: false, module: c.product_module, source_case_id: c.id }, agentOf(ctx)) };
    },
    /** "Import Docs Site Articles": the help site's pages as articles (skips addresses that exist). publish: true -> live. */
    desk_kb_import: async (ctx) => {
      const seed = JSON.parse(readFileSync(new URL("./kb/docsSeed.json", import.meta.url), "utf8"));
      const cats = new Set((await kb.categories()).map((c) => c.id));
      const out = { created: 0, skipped: 0, published: 0 };
      for (const a of seed.articles) {
        if (await kb.findRow(a.slug)) { out.skipped += 1; continue; }
        const saved = await kb.save({ ...a, category_id: cats.has(a.category_id) ? a.category_id : null, note: `Imported from ${a.source}` }, agentOf(ctx));
        out.created += 1;
        if (ctx.data.publish === true) { await kb.publish(saved.id, agentOf(ctx)); out.published += 1; }
      }
      return out;
    },
  };
  return { USER, TEAM };
}

/* ---- the public help center ---------------------------------------------------------------------------------------- */

const xmlEscape = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * No sign-in. Visitors read the articles that are for everyone (no plan limit, not internal, published); per-IP
 * limits keep scrapers and the assistant's model calls in check.
 *   GET  /v1/public/help/home                     categories with counts + popular articles
 *   GET  /v1/public/help/categories/:slug         the category's sections and articles
 *   GET  /v1/public/help/search?q=                ranked results (logged for the "no results" report)
 *   GET  /v1/public/help/articles/:slug           the article (counts a view), related articles
 *   POST /v1/public/help/articles/:slug/vote      { helpful, comment }  one vote per visitor address per day
 *   POST /v1/public/help/assistant                { sessionId?, question } -> { session_id, reply }
 *   POST /v1/public/help/assistant/feedback       { sessionId, helpful }
 *   GET  /v1/public/help/sitemap.xml              the published articles for everyone
 */
export function kbPublicRoutes(app, { pool, config = {}, env = process.env }) {
  const parts = () => getKb(pool, { config, env });
  const visitor = K.viewerOf({});
  const fail = (reply, code, message, errCode) => reply.code(code).send({ error: { code: errCode || (code === 429 ? "resource-exhausted" : code === 404 ? "not-found" : "invalid-argument"), message } });
  const ipOf = (req) => ipHash(clientIp(req) || "unknown");
  async function limited(req, reply, bucket, perMinute) {
    const r = await hit(pool, `help_${bucket}`, ipOf(req), perMinute);
    if (!r.ok) { fail(reply, 429, "Too many requests. Wait a minute and try again."); return true; }
    return false;
  }
  async function perDay(key, limit) {
    const { rows } = await pool.query(
      `INSERT INTO support_daily_limits AS l (bucket, key, day, count) VALUES ('help_assistant', $1, current_date, 1)
       ON CONFLICT (bucket, key, day) DO UPDATE SET count = l.count + 1 WHERE l.count + 1 <= $2 RETURNING count`, [key, limit]);
    return Boolean(rows[0]);
  }
  // Whole-platform daily cap on the anonymous assistant's model calls, on top of the per-IP limits: someone rotating
  // addresses cannot run up the AI bill. HELP_ASSISTANT_DAILY_LIMIT (env) or config.helpAssistantDailyLimit; 0 = off.
  const dailyCapRaw = config.helpAssistantDailyLimit ?? env.HELP_ASSISTANT_DAILY_LIMIT;
  const dailyCap = dailyCapRaw === undefined || dailyCapRaw === "" ? 1000 : Math.max(0, Math.floor(Number(dailyCapRaw) || 0));
  const cacheable = (reply) => reply.header("cache-control", "public, max-age=60");

  app.get("/v1/public/help/home", async (req, reply) => {
    if (await limited(req, reply, "read", 120)) return reply;
    return cacheable(reply).send(await parts().kb.home(visitor));
  });

  app.get("/v1/public/help/categories/:slug", async (req, reply) => {
    if (await limited(req, reply, "read", 120)) return reply;
    const out = await parts().kb.category(visitor, String(req.params.slug || "").slice(0, 100));
    if (!out) return fail(reply, 404, "This category is not available.");
    return cacheable(reply).send(out);
  });

  app.get("/v1/public/help/search", async (req, reply) => {
    if (await limited(req, reply, "search", 60)) return reply;
    const q = String(req.query?.q || "");
    return reply.send({ query: K.normalizeQuery(q), results: await parts().kb.search(visitor, q, { limit: 20, source: "help_center" }) });
  });

  app.get("/v1/public/help/articles/:slug", async (req, reply) => {
    if (await limited(req, reply, "read", 120)) return reply;
    const a = await parts().kb.article(visitor, String(req.params.slug || "").slice(0, 128));
    if (!a) return fail(reply, 404, "This article is not available.");
    return reply.header("cache-control", "no-cache").send({ article: a });
  });

  app.post("/v1/public/help/articles/:slug/vote", { bodyLimit: 8 * 1024 }, async (req, reply) => {
    if (await limited(req, reply, "vote", 20)) return reply;
    const b = req.body && typeof req.body === "object" ? req.body : {};
    try {
      const voter = `v:${ipOf(req)}:${new Date().toISOString().slice(0, 10)}`;
      return reply.send({ helpful: await parts().kb.vote(visitor, String(req.params.slug || "").slice(0, 128), voter, b.helpful === true, SM.plainText(b.comment || "").slice(0, 1000)) });
    } catch (err) {
      if (err instanceof K.KbError) return fail(reply, err.code === "not-found" ? 404 : 400, err.message, err.code);
      throw err;
    }
  });

  app.post("/v1/public/help/assistant", { bodyLimit: 16 * 1024 }, async (req, reply) => {
    if (await limited(req, reply, "assistant", 10)) return reply;
    const b = req.body && typeof req.body === "object" ? req.body : {};
    if (String(b.question ?? "").trim().length < 2) return fail(reply, 400, "Type a question.");
    const ip = ipOf(req);
    if (!(await perDay(ip, 60))) return fail(reply, 429, "You have asked a lot today. Try again tomorrow, or browse the articles.");
    if (dailyCap > 0 && !(await perDay("*all*", dailyCap))) return fail(reply, 429, "The assistant is busy today. Browse the articles or try again tomorrow.");
    const { kb, bot } = parts();
    let s = null;
    if (b.sessionId) {
      s = await kb.botSession(String(b.sessionId));
      if (!s || s.uid || s.channel !== "help_center") return fail(reply, 404, "This conversation no longer exists. Start a new one.");
    } else {
      s = await kb.openBotSession({ channel: "help_center", ipHash: ip });
    }
    try {
      const { reply: answer } = await bot.ask({ viewer: visitor, session: s, question: b.question });
      return reply.send({ session_id: s.id, reply: answer, can_handoff: false });
    } catch (err) {
      if (err instanceof K.KbError) return fail(reply, err.code === "resource-exhausted" ? 429 : 400, err.message, err.code);
      throw err;
    }
  });

  app.post("/v1/public/help/assistant/feedback", { bodyLimit: 4 * 1024 }, async (req, reply) => {
    if (await limited(req, reply, "vote", 20)) return reply;
    const b = req.body && typeof req.body === "object" ? req.body : {};
    const { kb } = parts();
    const s = b.sessionId ? await kb.botSession(String(b.sessionId)) : null;
    if (!s || s.uid || s.channel !== "help_center") return fail(reply, 404, "This conversation no longer exists.");
    const out = await kb.botFeedback(s.id, b.helpful === true);
    return reply.send({ status: out.status });
  });

  app.get("/v1/public/help/sitemap.xml", async (req, reply) => {
    if (await limited(req, reply, "read", 30)) return reply;
    const origin = String(appOrigin(env) || "").replace(/\/+$/, "");
    const v = K.visibilitySql(visitor);
    const [arts, cats] = await Promise.all([
      pool.query(`SELECT a.slug, a.published_at FROM kb_articles a WHERE ${v.sql} ORDER BY a.published_at DESC LIMIT 5000`, v.params),
      parts().kb.taxonomy(visitor),
    ]);
    const url = (loc, lastmod) => `  <url><loc>${xmlEscape(origin + loc)}</loc>${lastmod ? `<lastmod>${new Date(lastmod).toISOString().slice(0, 10)}</lastmod>` : ""}</url>`;
    const body = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      url("/help-desk"),
      ...cats.map((c) => url(`/help-desk/categories/${c.slug}`)),
      ...arts.rows.map((r) => url(`/help-desk/articles/${r.slug}`, r.published_at)),
      "</urlset>",
    ].join("\n");
    return reply.header("content-type", "application/xml; charset=utf-8").header("cache-control", "public, max-age=3600").send(`${body}\n`);
  });
}
