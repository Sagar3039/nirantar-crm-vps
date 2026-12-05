/**
 * The knowledge base on PostgreSQL (999zzb_help_center.sql, docs/vps/HELP_CENTER.md): reading (taxonomy, search,
 * articles, votes, views), deflection in the support form, assistant sessions, the editors' side (drafts, versions,
 * publish, retire, categories, sections) and the Help Center numbers of the desk's Reports tab.
 *
 * Every reader call takes a viewer (model.viewerOf): what it may see is decided in SQL (visibilitySql) and again on
 * the row (canSee), so a draft, an internal article or another plan's article never leaves the server.
 */
import { newId } from "../../lib/ids.js";
import * as K from "./model.js";

const DAY = 86400000;
const iso = (t) => new Date(t).toISOString();
const PAGE = 50;

/** Columns a reader gets of an article (the published copy). */
const READ_COLS = `a.id, a.slug, a.category_id, a.section_id, a.published_title AS title, a.published_summary AS summary, a.tags,
  a.plans, a.internal, a.status, a.published_title, a.views, a.helpful_yes, a.helpful_no, a.published_at, a.first_published_at,
  a.published_version, a.module, a.position`;

export function createKb({ pool, now = () => Date.now(), log = () => {} }) {
  async function tx(fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const card = (r) => ({
    id: r.id, slug: r.slug, title: r.title, summary: r.summary || "", category_id: r.category_id || null, section_id: r.section_id || null,
    tags: r.tags || [], plans: r.plans || [], internal: Boolean(r.internal), updated_at: r.published_at ? iso(r.published_at) : null,
    ...(r.score !== undefined ? { score: r.score } : {}),
  });

  /* ---------------------------------------------------------------- taxonomy ---- */

  async function categories() {
    const [c, s] = await Promise.all([
      pool.query("SELECT * FROM kb_categories ORDER BY position, name"),
      pool.query("SELECT * FROM kb_sections ORDER BY position, name"),
    ]);
    return c.rows.map((cat) => ({
      id: cat.id, slug: cat.slug, name: cat.name, description: cat.description, icon: cat.icon, position: cat.position,
      sections: s.rows.filter((x) => x.category_id === cat.id).map((x) => ({ id: x.id, slug: x.slug, name: x.name, description: x.description, position: x.position, category_id: x.category_id })),
    }));
  }

  /** Categories with the number of articles this viewer can read (empty categories are left out for readers). */
  async function taxonomy(viewer) {
    const v = K.visibilitySql(viewer);
    const [cats, counts] = await Promise.all([
      categories(),
      pool.query(`SELECT a.category_id, a.section_id, count(*)::int AS n FROM kb_articles a WHERE ${v.sql} GROUP BY 1, 2`, v.params),
    ]);
    const n = (cat, sec) => counts.rows.filter((r) => r.category_id === cat && (sec === undefined || r.section_id === sec)).reduce((s, r) => s + r.n, 0);
    return cats.map((c) => ({ ...c, count: n(c.id), sections: c.sections.map((s) => ({ ...s, count: n(c.id, s.id) })) })).filter((c) => c.count > 0);
  }

  async function home(viewer) {
    const v = K.visibilitySql(viewer);
    const [cats, popular] = await Promise.all([
      taxonomy(viewer),
      pool.query(`SELECT ${READ_COLS} FROM kb_articles a WHERE ${v.sql} ORDER BY a.views DESC, a.published_at DESC LIMIT 8`, v.params),
    ]);
    return { categories: cats, popular: popular.rows.map(card) };
  }

  async function category(viewer, slug) {
    const cats = await taxonomy(viewer);
    const cat = cats.find((c) => c.slug === slug || c.id === slug);
    if (!cat) return null;
    const v = K.visibilitySql(viewer, 2);
    const { rows } = await pool.query(`SELECT ${READ_COLS} FROM kb_articles a WHERE a.category_id = $1 AND ${v.sql} ORDER BY a.position, a.published_title LIMIT 500`, [cat.id, ...v.params]);
    const arts = rows.map(card);
    return {
      category: { id: cat.id, slug: cat.slug, name: cat.name, description: cat.description, icon: cat.icon, count: cat.count },
      sections: cat.sections.filter((s) => s.count > 0).map((s) => ({ ...s, articles: arts.filter((a) => a.section_id === s.id) })),
      articles: arts.filter((a) => !a.section_id || !cat.sections.some((s) => s.id === a.section_id)),
    };
  }

  /* ---------------------------------------------------------------- search ---- */

  /** Candidates by full text (all words, or any word) and title trigram similarity, then rankArticles. */
  async function search(viewer, query, { limit = 10, source = null, uid = null } = {}) {
    const q = K.normalizeQuery(query);
    if (q.length < 2) return [];
    const words = K.queryWords(q);
    const v = K.visibilitySql(viewer, 4);
    const any = words.length ? words.map((w) => `${w}:*`).join(" | ") : null;
    const { rows } = await pool.query(
      `WITH q AS (SELECT websearch_to_tsquery('english', $1) AS strict, CASE WHEN $2::text IS NULL THEN NULL ELSE to_tsquery('english', $2) END AS loose)
       SELECT ${READ_COLS},
              ts_rank_cd(a.search_vector, COALESCE(q.loose, q.strict), 32) * CASE WHEN a.search_vector @@ q.strict THEN 1 ELSE 0.6 END AS rank,
              similarity(a.published_title, $1) AS title_sim
         FROM kb_articles a, q
        WHERE ${v.sql}
          AND (a.search_vector @@ q.strict OR (q.loose IS NOT NULL AND a.search_vector @@ q.loose) OR a.published_title % $1 OR a.tags && $3::text[])
        ORDER BY rank DESC, title_sim DESC
        LIMIT 60`,
      [q, any, words, ...v.params],
    );
    const ranked = K.rankArticles(rows.filter((r) => K.canSee(r, viewer)), q, { limit });
    if (source) await logSearch(q, ranked.length, source, uid);
    return ranked.map(card);
  }

  async function logSearch(query, results, source, uid = null) {
    const q = K.normalizeQuery(query);
    if (q.length < 2 || !K.SEARCH_SOURCES.includes(source)) return;
    await pool.query("INSERT INTO kb_searches (query, results, source, uid) VALUES ($1, $2, $3, $4)", [q, results, source, uid]).catch((err) => log(`[kb] search not logged: ${err.message}`));
  }

  /* ---------------------------------------------------------------- articles ---- */

  async function findRow(idOrSlug) {
    if (!K.idOk(idOrSlug)) return null;
    const { rows } = await pool.query("SELECT * FROM kb_articles WHERE id = $1 OR slug = $1 ORDER BY (id = $1) DESC LIMIT 1", [idOrSlug]);
    return rows[0] || null;
  }

  /** The published article for a reader, with its category, section and the related articles they may read. null: no. */
  async function article(viewer, idOrSlug, { count = true } = {}) {
    const a = await findRow(idOrSlug);
    if (!a || !K.canSee(a, viewer)) return null;
    const v = K.visibilitySql(viewer, 2);
    const [cat, sec, related] = await Promise.all([
      a.category_id ? pool.query("SELECT id, slug, name FROM kb_categories WHERE id = $1", [a.category_id]) : { rows: [] },
      a.section_id ? pool.query("SELECT id, slug, name FROM kb_sections WHERE id = $1", [a.section_id]) : { rows: [] },
      pool.query(
        `SELECT ${READ_COLS} FROM kb_articles a WHERE a.id <> $1 AND ${v.sql}
            AND (a.id = ANY ($${2 + v.params.length}::text[]) OR (cardinality($${2 + v.params.length}::text[]) < 3 AND a.category_id IS NOT DISTINCT FROM $${3 + v.params.length} AND a.tags && $${4 + v.params.length}::text[]))
          ORDER BY array_position($${2 + v.params.length}::text[], a.id) NULLS LAST, a.views DESC LIMIT 5`,
        [a.id, ...v.params, a.related_ids || [], a.category_id, a.tags || []],
      ),
    ]);
    if (count) await recordView(a.id);
    return {
      ...card({ ...a, title: a.published_title, summary: a.published_summary }),
      html: K.sanitizeHtml(a.published_html || ""),
      category: cat.rows[0] || null, section: sec.rows[0] || null,
      related: related.rows.filter((r) => K.canSee(r, viewer)).map(card),
      helpful: { yes: a.helpful_yes, no: a.helpful_no },
      published_at: a.published_at ? iso(a.published_at) : null,
      ...(viewer?.kind === "agent" ? { status: a.status, stale: K.isStale(a, now()) } : {}),
    };
  }

  async function recordView(articleId) {
    await pool.query("UPDATE kb_articles SET views = views + 1 WHERE id = $1", [articleId]);
    await pool.query(
      `INSERT INTO kb_article_views AS v (article_id, day, views) VALUES ($1, $2::date, 1)
       ON CONFLICT (article_id, day) DO UPDATE SET views = v.views + 1`, [articleId, iso(now()).slice(0, 10)]);
  }

  /** "Was this helpful?" One vote per voter (changing it moves the count). -> { yes, no } */
  async function vote(viewer, idOrSlug, voter, helpful, comment = "") {
    const a = await findRow(idOrSlug);
    if (!a || !K.canSee(a, viewer)) throw new K.KbError("not-found", "This article is not available.");
    const yes = helpful === true;
    return tx(async (db) => {
      const prev = (await db.query("SELECT helpful FROM kb_article_votes WHERE article_id = $1 AND voter = $2 FOR UPDATE", [a.id, voter])).rows[0];
      await db.query(
        `INSERT INTO kb_article_votes (article_id, voter, helpful, comment, at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (article_id, voter) DO UPDATE SET helpful = EXCLUDED.helpful, comment = EXCLUDED.comment, at = EXCLUDED.at`,
        [a.id, voter, yes, String(comment || "").slice(0, 1000), iso(now())],
      );
      const dYes = (yes ? 1 : 0) - (prev?.helpful === true ? 1 : 0);
      const dNo = (yes ? 0 : 1) - (prev && prev.helpful === false ? 1 : 0);
      const { rows } = await db.query("UPDATE kb_articles SET helpful_yes = helpful_yes + $2, helpful_no = helpful_no + $3 WHERE id = $1 RETURNING helpful_yes, helpful_no", [a.id, dYes, dNo]);
      return { yes: rows[0].helpful_yes, no: rows[0].helpful_no };
    });
  }

  /* ---------------------------------------------------------------- deflection ---- */

  /** Suggestions while somebody types the subject of a request. Records the visit (session) when something is shown. */
  async function suggest(viewer, query, { session = null, uid = null } = {}) {
    const items = await search(viewer, query, { limit: 5 });
    if (items.length && session && K.idOk(session) && uid) {
      await pool.query(
        `INSERT INTO kb_deflections AS d (id, uid, tier, query, shown, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)
         ON CONFLICT (id) DO UPDATE SET query = EXCLUDED.query, shown = GREATEST(d.shown, EXCLUDED.shown), updated_at = EXCLUDED.updated_at
         WHERE d.uid = EXCLUDED.uid`,
        [session, uid, viewer.tier || "free", K.normalizeQuery(query), items.length, iso(now())],
      );
    }
    return items;
  }
  /** An article opened from the suggestions, or "Yes, this answers my question". Only the visit's own person. */
  async function deflect(session, uid, { articleId = null, solved = false } = {}) {
    if (!K.idOk(session) || !uid) return { ok: false };
    const { rowCount } = await pool.query(
      `UPDATE kb_deflections SET opened = CASE WHEN $3::text IS NULL OR $3 = ANY (opened) THEN opened ELSE array_append(opened, $3) END,
              solved = solved OR $4, updated_at = $5 WHERE id = $1 AND uid = $2`,
      [session, uid, K.idOk(articleId) ? articleId : null, solved === true, iso(now())],
    );
    return { ok: rowCount > 0 };
  }
  /** The form was sent anyway: the visit counts as a case. */
  async function markCase(session, uid, caseId) {
    if (!K.idOk(session) || !uid || !caseId) return;
    await pool.query("UPDATE kb_deflections SET case_id = $3, updated_at = $4 WHERE id = $1 AND uid = $2", [session, uid, caseId, iso(now())]);
  }

  /* ---------------------------------------------------------------- assistant sessions ---- */

  async function botSession(id) {
    if (!K.idOk(id)) return null;
    return (await pool.query("SELECT * FROM kb_bot_sessions WHERE id = $1", [id])).rows[0] || null;
  }
  async function openBotSession({ uid = null, channel, tier = null, ipHash = null }) {
    const id = newId(24);
    const { rows } = await pool.query(
      "INSERT INTO kb_bot_sessions (id, uid, channel, tier, ip_hash, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING *",
      [id, uid, channel, tier, ipHash, iso(now())],
    );
    return rows[0];
  }
  async function appendTurns(id, turns, { ai = false } = {}) {
    const { rows } = await pool.query(
      `UPDATE kb_bot_sessions SET transcript = transcript || $2::jsonb, turns = turns + 1, ai_turns = ai_turns + $3, updated_at = $4
        WHERE id = $1 RETURNING *`,
      [id, JSON.stringify(turns), ai ? 1 : 0, iso(now())],
    );
    return rows[0];
  }
  async function botFeedback(id, helpful) {
    const { rows } = await pool.query(
      `UPDATE kb_bot_sessions SET feedback = $2, status = CASE WHEN status = 'handed_off' THEN status WHEN $2 = 'helpful' THEN 'resolved' ELSE 'open' END, updated_at = $3
        WHERE id = $1 RETURNING *`, [id, helpful ? "helpful" : "not_helpful", iso(now())]);
    return rows[0] || null;
  }
  async function botHandedOff(id, caseId) {
    await pool.query("UPDATE kb_bot_sessions SET status = 'handed_off', handoff_case_id = $2, updated_at = $3 WHERE id = $1", [id, caseId, iso(now())]);
  }

  /* ---------------------------------------------------------------- editors ---- */

  const view = (r, { versions = null } = {}) => ({
    id: r.id, slug: r.slug, status: r.status, status_label: K.STATUS_LABELS[r.status], category_id: r.category_id, section_id: r.section_id,
    internal: r.internal, plans: r.plans, tags: r.tags, related_ids: r.related_ids, module: r.module, position: r.position,
    title: r.title, summary: r.summary, body_html: r.body_html, version: r.version, has_changes: r.has_changes,
    published_title: r.published_title, published_version: r.published_version, published_at: r.published_at ? iso(r.published_at) : null,
    stale: K.isStale(r, now()), stale_after: r.stale_after ? iso(r.stale_after) : null, successor_id: r.successor_id, source_case_id: r.source_case_id,
    owner_name: r.owner_name, views: r.views, helpful_yes: r.helpful_yes, helpful_no: r.helpful_no,
    created_at: iso(r.created_at), updated_at: iso(r.updated_at),
    ...(versions ? { versions } : {}),
  });

  async function list({ status = "", category_id = "", search: q = "", stale = false, cursor = 0 } = {}) {
    const where = [];
    const params = [];
    if (K.STATUSES.includes(status)) { params.push(status); where.push(`status = $${params.length}`); }
    if (K.idOk(category_id)) { params.push(category_id); where.push(`category_id = $${params.length}`); }
    if (stale) { params.push(iso(now())); where.push(`status = 'published' AND stale_after <= $${params.length}`); }
    const term = String(q || "").trim().slice(0, 100);
    if (term) { params.push(`%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`); where.push(`(title ILIKE $${params.length} OR slug ILIKE $${params.length} OR array_to_string(tags, ' ') ILIKE $${params.length})`); }
    const off = Math.max(0, Number(cursor) || 0);
    params.push(PAGE + 1, off);
    const { rows } = await pool.query(
      `SELECT * FROM kb_articles ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC, id LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    const counts = (await pool.query(`SELECT status, count(*)::int AS n FROM kb_articles GROUP BY status`)).rows;
    const staleCount = (await pool.query("SELECT count(*)::int AS n FROM kb_articles WHERE status = 'published' AND stale_after <= $1", [iso(now())])).rows[0].n;
    return {
      items: rows.slice(0, PAGE).map((r) => { const { body_html: _b, ...rest } = view(r); return rest; }), // eslint-disable-line no-unused-vars
      nextCursor: rows.length > PAGE ? off + PAGE : null,
      counts: { ...Object.fromEntries(K.STATUSES.map((s) => [s, counts.find((c) => c.status === s)?.n || 0])), stale: staleCount },
    };
  }

  async function rowOf(id, db = pool) {
    const r = K.idOk(id) ? (await db.query("SELECT * FROM kb_articles WHERE id = $1", [id])).rows[0] : null;
    if (!r) throw new K.KbError("not-found", "This article no longer exists.");
    return r;
  }
  async function get(id) {
    const r = await rowOf(id);
    const { rows } = await pool.query("SELECT version, title, published, saved_name, note, saved_at FROM kb_article_versions WHERE article_id = $1 ORDER BY version DESC LIMIT 100", [id]);
    return view(r, { versions: rows.map((v) => ({ ...v, saved_at: iso(v.saved_at) })) });
  }

  async function uniqueSlug(db, slug, selfId = null) {
    let s = slug;
    for (let i = 2; i < 100; i++) {
      const { rows } = await db.query("SELECT id FROM kb_articles WHERE slug = $1", [s]);
      if (!rows[0] || rows[0].id === selfId) return s;
      s = `${slug.slice(0, 74)}-${i}`;
    }
    throw K.bad("Choose another address (slug) for this article.");
  }
  async function checkPlace(db, f) {
    if (f.category_id && !(await db.query("SELECT 1 FROM kb_categories WHERE id = $1", [f.category_id])).rows[0]) throw K.bad("That category no longer exists.");
    if (f.section_id) {
      const s = (await db.query("SELECT category_id FROM kb_sections WHERE id = $1", [f.section_id])).rows[0];
      if (!s) throw K.bad("That section no longer exists.");
      if (f.category_id && s.category_id !== f.category_id) throw K.bad("The section belongs to another category.");
      f.category_id = s.category_id;
    }
  }

  /** Create (no id) or update the DRAFT. A change of title / summary / body is a new version. Readers see nothing yet. */
  async function save(raw = {}, actor = {}) {
    const f = K.cleanArticle(raw);
    const at = iso(now());
    return tx(async (db) => {
      await checkPlace(db, f);
      if (!raw.id) {
        const id = newId();
        const slug = await uniqueSlug(db, f.slug);
        await db.query(
          `INSERT INTO kb_articles (id, slug, category_id, section_id, status, internal, plans, tags, related_ids, module, position, title, summary, body_html, body_text,
                                    version, has_changes, source_case_id, owner_uid, owner_name, updated_by, created_at, updated_at)
           VALUES ($1, $2, $3, $4, 'draft', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 1, true, $15, $16, $17, $16, $18, $18)`,
          [id, slug, f.category_id, f.section_id, f.internal, f.plans, f.tags, f.related_ids.filter((x) => x !== id), f.module, f.position, f.title, f.summary, f.body_html, f.body_text,
            K.idOk(raw.source_case_id) ? raw.source_case_id : null, actor.uid || null, actor.name || null, at],
        );
        await db.query("INSERT INTO kb_article_versions (article_id, version, title, summary, body_html, saved_by, saved_name, note, saved_at) VALUES ($1, 1, $2, $3, $4, $5, $6, 'Created', $7)",
          [id, f.title, f.summary, f.body_html, actor.uid || null, actor.name || null, at]);
        return view(await rowOf(id, db));
      }
      const cur = await rowOf(raw.id, db);
      if (raw.version !== undefined && Number(raw.version) !== cur.version) throw new K.KbError("aborted", "Someone else saved this article meanwhile. Reload it, then make your change again.");
      const slug = await uniqueSlug(db, f.slug, cur.id);
      const content = f.title !== cur.title || f.summary !== cur.summary || f.body_html !== cur.body_html;
      const version = content ? cur.version + 1 : cur.version;
      const { rows } = await db.query(
        `UPDATE kb_articles SET slug = $2, category_id = $3, section_id = $4, internal = $5, plans = $6, tags = $7, related_ids = $8, module = $9, position = $10,
                title = $11, summary = $12, body_html = $13, body_text = $14, version = $15, has_changes = has_changes OR $16, updated_by = $17, updated_at = $18,
                status = CASE WHEN status = 'retired' THEN 'draft' ELSE status END
          WHERE id = $1 RETURNING *`,
        [cur.id, slug, f.category_id, f.section_id, f.internal, f.plans, f.tags, f.related_ids.filter((x) => x !== cur.id), f.module, f.position,
          f.title, f.summary, f.body_html, f.body_text, version, content, actor.uid || null, at],
      );
      if (content) {
        await db.query("INSERT INTO kb_article_versions (article_id, version, title, summary, body_html, saved_by, saved_name, note, saved_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
          [cur.id, version, f.title, f.summary, f.body_html, actor.uid || null, actor.name || null, String(raw.note || "").slice(0, 200), at]);
      }
      return view(rows[0]);
    });
  }

  /** The draft becomes what readers see (search index, the assistant). Stale again 180 days later. */
  async function publish(id, actor = {}) {
    const at = now();
    return tx(async (db) => {
      const cur = await rowOf(id, db);
      if (cur.title.length < K.LIMITS.titleMin || !cur.body_text) throw K.bad("Write the article before publishing it.");
      const { rows } = await db.query(
        `UPDATE kb_articles SET status = 'published', published_title = title, published_summary = summary, published_html = body_html, published_text = body_text,
                published_version = version, published_at = $2, first_published_at = COALESCE(first_published_at, $2), stale_after = $3,
                retired_at = NULL, successor_id = NULL, has_changes = false, updated_by = $4, updated_at = $2
          WHERE id = $1 RETURNING *`,
        [cur.id, iso(at), iso(at + K.STALE_DAYS * DAY), actor.uid || null],
      );
      await db.query("UPDATE kb_article_versions SET published = true WHERE article_id = $1 AND version = $2", [cur.id, cur.version]);
      return view(rows[0]);
    });
  }

  /**
   * draft (unpublish: readers lose it), in_review (submitted; a published copy stays live), retired (soft delete,
   * optionally pointing readers to a successor).
   */
  async function setStatus(id, to, { successor_id = null } = {}, actor = {}) {
    if (!["draft", "in_review", "retired"].includes(to)) throw K.bad("Unknown article status.");
    const cur = await rowOf(id);
    if (to === "in_review" && cur.status === "retired") throw K.bad("Restore the article as a draft first.");
    let successor = null;
    if (to === "retired" && successor_id) {
      const s = await findRow(successor_id);
      if (!s || s.id === cur.id || s.status !== "published") throw K.bad("The replacement must be another published article.");
      successor = s.id;
    }
    const keepLive = to === "in_review" && cur.status === "published";
    const { rows } = await pool.query(
      `UPDATE kb_articles SET status = $2, retired_at = CASE WHEN $2 = 'retired' THEN $3::timestamptz ELSE NULL END, successor_id = $4, updated_by = $5, updated_at = $3
        WHERE id = $1 RETURNING *`,
      [cur.id, keepLive ? "published" : to, iso(now()), successor, actor.uid || null],
    );
    return view(rows[0]);
  }

  /** Mark reviewed: a published article that is still right gets another 180 days. */
  async function markReviewed(id, actor = {}) {
    const cur = await rowOf(id);
    if (cur.status !== "published") throw K.bad("Only published articles can be marked as reviewed.");
    const { rows } = await pool.query("UPDATE kb_articles SET stale_after = $2, updated_by = $3, updated_at = $4 WHERE id = $1 RETURNING *",
      [cur.id, iso(now() + K.STALE_DAYS * DAY), actor.uid || null, iso(now())]);
    return view(rows[0]);
  }

  /** An older version back into the draft (a new version; publish to make it live). */
  async function restore(id, version, actor = {}) {
    const v = (await pool.query("SELECT * FROM kb_article_versions WHERE article_id = $1 AND version = $2", [id, Number(version)])).rows[0];
    if (!v) throw new K.KbError("not-found", "That version no longer exists.");
    const cur = await rowOf(id);
    return save({ ...view(cur), id, version: cur.version, title: v.title, summary: v.summary, body_html: v.body_html, note: `Restored version ${v.version}` }, actor);
  }

  /** Delete: only an article that was never published (a published one is retired instead, for the audit trail). */
  async function remove(id) {
    const cur = await rowOf(id);
    if (cur.first_published_at) throw new K.KbError("failed-precondition", "This article was published once. Retire it instead; retired articles are kept for the record.");
    await pool.query("DELETE FROM kb_articles WHERE id = $1", [cur.id]);
    await pool.query("UPDATE kb_articles SET related_ids = array_remove(related_ids, $1) WHERE $1 = ANY (related_ids)", [cur.id]);
    return { ok: true };
  }

  async function saveCategory(raw = {}) {
    const f = K.cleanCategory(raw);
    const id = K.idOk(raw.id) ? raw.id : null;
    const clash = (await pool.query("SELECT id FROM kb_categories WHERE slug = $1", [f.slug])).rows[0];
    if (clash && clash.id !== id) throw K.bad("Another category already uses this address.");
    if (id) {
      const { rows } = await pool.query("UPDATE kb_categories SET slug = $2, name = $3, description = $4, icon = $5, position = $6, updated_at = now() WHERE id = $1 RETURNING *", [id, f.slug, f.name, f.description, f.icon, f.position]);
      if (!rows[0]) throw new K.KbError("not-found", "This category no longer exists.");
      return rows[0];
    }
    const { rows } = await pool.query("INSERT INTO kb_categories (id, slug, name, description, icon, position) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *", [newId(), f.slug, f.name, f.description, f.icon, f.position]);
    return rows[0];
  }
  async function deleteCategory(id) {
    const n = (await pool.query("SELECT count(*)::int AS n FROM kb_articles WHERE category_id = $1 AND status <> 'retired'", [id])).rows[0].n;
    if (n) throw new K.KbError("failed-precondition", `Move or retire the ${n} ${n === 1 ? "article" : "articles"} of this category first.`);
    await pool.query("DELETE FROM kb_categories WHERE id = $1", [id]);
    return { ok: true };
  }
  async function saveSection(raw = {}) {
    const f = K.cleanSection(raw);
    if (!(await pool.query("SELECT 1 FROM kb_categories WHERE id = $1", [f.category_id])).rows[0]) throw K.bad("That category no longer exists.");
    const id = K.idOk(raw.id) ? raw.id : null;
    const clash = (await pool.query("SELECT id FROM kb_sections WHERE category_id = $1 AND slug = $2", [f.category_id, f.slug])).rows[0];
    if (clash && clash.id !== id) throw K.bad("Another section of this category already uses this address.");
    if (id) {
      const { rows } = await pool.query("UPDATE kb_sections SET category_id = $2, slug = $3, name = $4, description = $5, position = $6, updated_at = now() WHERE id = $1 RETURNING *", [id, f.category_id, f.slug, f.name, f.description, f.position]);
      if (!rows[0]) throw new K.KbError("not-found", "This section no longer exists.");
      await pool.query("UPDATE kb_articles SET category_id = $2 WHERE section_id = $1", [id, f.category_id]);
      return rows[0];
    }
    const { rows } = await pool.query("INSERT INTO kb_sections (id, category_id, slug, name, description, position) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *", [newId(), f.category_id, f.slug, f.name, f.description, f.position]);
    return rows[0];
  }
  async function deleteSection(id) {
    await pool.query("DELETE FROM kb_sections WHERE id = $1", [id]); // its articles stay in the category (ON DELETE SET NULL)
    return { ok: true };
  }

  /* ---------------------------------------------------------------- reports ---- */

  /**
   * The Help Center part of the desk's Reports tab, for [from, to): article views, helpful %, searches with no results,
   * deflection in the support form, and assistant sessions resolved vs handed off.
   */
  async function reports({ from, to } = {}) {
    const end = Number.isFinite(Date.parse(to)) ? Date.parse(to) : now();
    const start = Number.isFinite(Date.parse(from)) ? Date.parse(from) : end - 30 * DAY;
    if (end - start > 400 * DAY || end <= start) throw K.bad("Choose a period of at most 400 days.");
    const a = [iso(start), iso(end)];
    const [views, votes, top, noResults, searches, defl, bot] = await Promise.all([
      pool.query("SELECT COALESCE(sum(views), 0)::int AS n FROM kb_article_views WHERE day >= $1::date AND day < $2::date + 1", a),
      pool.query("SELECT count(*) FILTER (WHERE helpful)::int AS yes, count(*) FILTER (WHERE NOT helpful)::int AS no FROM kb_article_votes WHERE at >= $1 AND at < $2", a),
      pool.query(
        `SELECT k.id, k.slug, COALESCE(k.published_title, k.title) AS title, sum(v.views)::int AS views,
                (SELECT count(*) FILTER (WHERE helpful)::int FROM kb_article_votes x WHERE x.article_id = k.id AND x.at >= $1 AND x.at < $2) AS yes,
                (SELECT count(*) FILTER (WHERE NOT helpful)::int FROM kb_article_votes x WHERE x.article_id = k.id AND x.at >= $1 AND x.at < $2) AS no
           FROM kb_article_views v JOIN kb_articles k ON k.id = v.article_id
          WHERE v.day >= $1::date AND v.day < $2::date + 1 GROUP BY k.id ORDER BY views DESC, title LIMIT 10`, a),
      pool.query(
        `SELECT query, count(*)::int AS times, max(at) AS last_at FROM kb_searches WHERE at >= $1 AND at < $2 AND results = 0
          GROUP BY query ORDER BY times DESC, last_at DESC LIMIT 20`, a),
      pool.query("SELECT count(*)::int AS total, count(*) FILTER (WHERE results = 0)::int AS empty FROM kb_searches WHERE at >= $1 AND at < $2", a),
      pool.query("SELECT shown, opened, solved, case_id FROM kb_deflections WHERE created_at >= $1 AND created_at < $2", a),
      pool.query(
        `SELECT count(*)::int AS sessions,
                count(*) FILTER (WHERE status = 'resolved')::int AS resolved,
                count(*) FILTER (WHERE status = 'handed_off')::int AS handed_off,
                count(*) FILTER (WHERE feedback = 'not_helpful' AND status <> 'handed_off')::int AS not_helpful,
                count(*) FILTER (WHERE ai_turns > 0)::int AS with_ai
           FROM kb_bot_sessions WHERE created_at >= $1 AND created_at < $2 AND turns > 0`, a),
    ]);
    const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);
    const v = votes.rows[0];
    const b = bot.rows[0];
    const s = searches.rows[0];
    return {
      from: iso(start), to: iso(end),
      views: views.rows[0].n,
      helpful: { yes: v.yes, no: v.no, pct: pct(v.yes, v.yes + v.no) },
      top_articles: top.rows.map((r) => ({ ...r, helpful_pct: pct(r.yes, r.yes + r.no) })),
      searches: { total: s.total, no_results: s.empty, no_results_pct: pct(s.empty, s.total) },
      no_result_queries: noResults.rows.map((r) => ({ query: r.query, times: r.times, last_at: iso(r.last_at) })),
      deflection: K.deflectionStats(defl.rows),
      assistant: {
        sessions: b.sessions, resolved: b.resolved, handed_off: b.handed_off, not_helpful: b.not_helpful, with_ai: b.with_ai,
        unresolved: Math.max(0, b.sessions - b.resolved - b.handed_off),
        resolved_pct: pct(b.resolved, b.sessions), handed_off_pct: pct(b.handed_off, b.sessions),
      },
    };
  }

  /** Data rights: a deleted login's votes, form visits and assistant sessions. */
  async function eraseLogin(uid) {
    if (!uid) return { votes: 0, deflections: 0, sessions: 0, searches: 0 };
    const votes = await pool.query("DELETE FROM kb_article_votes WHERE voter = $1 RETURNING article_id, helpful", [`u:${uid}`]);
    for (const r of votes.rows) await pool.query(`UPDATE kb_articles SET ${r.helpful ? "helpful_yes = GREATEST(helpful_yes - 1, 0)" : "helpful_no = GREATEST(helpful_no - 1, 0)"} WHERE id = $1`, [r.article_id]);
    const d = await pool.query("DELETE FROM kb_deflections WHERE uid = $1", [uid]);
    const s = await pool.query("DELETE FROM kb_bot_sessions WHERE uid = $1", [uid]);
    const q = await pool.query("UPDATE kb_searches SET uid = NULL WHERE uid = $1", [uid]);
    return { votes: votes.rowCount, deflections: d.rowCount, sessions: s.rowCount, searches: q.rowCount };
  }

  return {
    categories, taxonomy, home, category, search, logSearch, article, recordView, vote, suggest, deflect, markCase,
    botSession, openBotSession, appendTurns, botFeedback, botHandedOff,
    list, get, save, publish, setStatus, markReviewed, restore, remove, saveCategory, deleteCategory, saveSection, deleteSection,
    reports, eraseLogin, findRow,
  };
}
