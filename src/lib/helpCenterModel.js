/**
 * Help center (knowledge base) and the support assistant in the browser (docs/vps/HELP_CENTER.md): the lists and labels
 * of server/src/support/kb/model.js, the addresses of the public help center, the assistant's citation markers and the
 * page's search-engine tags. Dependency-free: the public help center boots without the app.
 * tests/help-center-model.test.js keeps the lists equal to the server's.
 */
export const STATUSES = Object.freeze(["draft", "in_review", "published", "retired"]);
export const STATUS_LABELS = Object.freeze({ draft: "Draft", in_review: "In Review", published: "Published", retired: "Retired" });
const STATUS_TONE = { draft: "neutral", in_review: "amber", published: "green", retired: "neutral" };
export const statusTone = (s) => STATUS_TONE[s] || "neutral";
export const PLAN_LABELS = Object.freeze({ free: "Free", gold: "Gold", platinum: "Platinum" });
export const LIMITS = Object.freeze({ titleMin: 3, titleMax: 200, summaryMax: 300, tags: 12, tagMax: 40, related: 8, questionMax: 1000 });

export const HELP_CENTER_PATH = "/help-desk";
export const articlePath = (slug) => `${HELP_CENTER_PATH}/articles/${encodeURIComponent(slug)}`;
export const categoryPath = (slug) => `${HELP_CENTER_PATH}/categories/${encodeURIComponent(slug)}`;
export const searchPath = (q) => `${HELP_CENTER_PATH}/search?q=${encodeURIComponent(String(q || "").trim())}`;

/** Who may read it, in words ("Everyone", "Gold and Platinum", "Support team only"). */
export function audienceLabel(a) {
  if (a?.internal) return "Support team only";
  const plans = Array.isArray(a?.plans) ? a.plans.filter((p) => PLAN_LABELS[p]) : [];
  if (!plans.length) return "Everyone";
  const names = plans.map((p) => PLAN_LABELS[p]);
  return names.length === 1 ? `${names[0]} plan` : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** "Import contacts!" -> "import-contacts" (the server makes the final address). */
export function slugify(text) {
  return String(text ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/, "");
}

/** "a, b ,B" -> ["a", "b"] */
export function parseTags(text) {
  return [...new Set(String(text || "").split(",").map((t) => t.trim().toLowerCase().replace(/[#]/g, "").slice(0, LIMITS.tagMax)).filter(Boolean))].slice(0, LIMITS.tags);
}

/** A random id for one visit of the support form / one assistant conversation (deflection is counted per visit). */
export function newSessionId() {
  const bytes = new Uint8Array(12);
  (globalThis.crypto?.getRandomValues ? globalThis.crypto.getRandomValues(bytes) : bytes.forEach((_, i) => { bytes[i] = Math.floor(Math.random() * 256); }));
  return `s${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Start suggesting once the subject says something (at least 2 words or 6 letters). */
export const worthSuggesting = (subject) => {
  const s = String(subject || "").trim();
  return s.length >= 6 || s.split(/\s+/).filter(Boolean).length >= 2;
};

/**
 * The assistant's answer with its [n] markers -> parts: { text } and { cite: n, article } (n = 1-based position in
 * the cited articles, in the order the answer cites them).
 */
export function citationParts(text, articles = []) {
  const parts = [];
  const re = /\[(\d{1,2})\]/g;
  let last = 0;
  let m;
  const s = String(text || "");
  while ((m = re.exec(s))) {
    if (m.index > last) parts.push({ text: s.slice(last, m.index) });
    const n = Number(m[1]);
    parts.push(articles[n - 1] ? { cite: n, article: articles[n - 1] } : { text: m[0] });
    last = re.lastIndex;
  }
  if (last < s.length) parts.push({ text: s.slice(last) });
  return parts;
}

/** "75%" or "–" */
export const pct = (v) => (v === null || v === undefined ? "–" : `${v}%`);

/**
 * The page's search-engine tags: title, description, canonical, robots (articles and categories are indexable; search
 * results and "not found" are not), and an optional JSON-LD block. Returns a function that restores nothing: the
 * next page sets its own tags.
 */
export function setPageSeo({ title, description = "", canonical = "", robots = "index, follow", jsonLd = null }, doc = globalThis.document) {
  if (!doc) return;
  if (title) doc.title = title;
  const meta = (name, content) => {
    let el = doc.head.querySelector(`meta[name="${name}"]`);
    if (!el) { el = doc.createElement("meta"); el.setAttribute("name", name); doc.head.appendChild(el); }
    el.setAttribute("content", content);
  };
  meta("description", String(description).slice(0, 300));
  meta("robots", robots);
  let link = doc.head.querySelector('link[rel="canonical"]');
  if (canonical) {
    if (!link) { link = doc.createElement("link"); link.setAttribute("rel", "canonical"); doc.head.appendChild(link); }
    link.setAttribute("href", canonical);
  } else if (link) link.remove();
  let ld = doc.getElementById("help-center-jsonld");
  if (jsonLd) {
    if (!ld) { ld = doc.createElement("script"); ld.type = "application/ld+json"; ld.id = "help-center-jsonld"; doc.head.appendChild(ld); }
    ld.textContent = JSON.stringify(jsonLd).replace(/</g, "\\u003c");
  } else if (ld) ld.remove();
}
