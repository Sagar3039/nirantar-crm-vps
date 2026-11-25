/** Pure helpers for the top-bar search (no React / Firebase, so tests can import them). */

/** The search reads at most this many deals / appointments (contacts are searched in Firestore, never listed). */
export const SOURCE_MAX = 2000;

/** "+1 (555) 000-1111" -> "15550001111". */
export const digitsOf = (value) => String(value || "").replace(/\D/g, "");

/** A term that is clearly (part of) a phone number: only digits and phone punctuation, at least 3 digits. */
export const isPhoneLike = (term) => /^[+\d\s().-]+$/.test(String(term || "")) && digitsOf(term).length >= 3;

export const isEmailLike = (text) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(text || "").trim());

/**
 * Score one result for the query (higher is better), or null when it does not match.
 * Every word must match the title, subtitle or keywords; phone-like words also match on digits only,
 * so "5550001111" finds "+1 (555) 000-1111".
 */
export function scoreItem(item, rawQuery) {
  const q = String(rawQuery || "").trim().toLowerCase();
  if (!q) return null;
  const terms = q.split(/\s+/).filter(Boolean);
  const title = (item.title || "").toLowerCase();
  const subtitle = (item.subtitle || "").toLowerCase();
  const keywords = (item.keywords || []).join(" ").toLowerCase();
  const digits = item.digits ?? digitsOf(`${item.subtitle || ""} ${(item.keywords || []).join(" ")}`);

  const matches = terms.every((term) =>
    title.includes(term) || subtitle.includes(term) || keywords.includes(term)
    || (isPhoneLike(term) && digits.includes(digitsOf(term))));
  if (!matches) return null;

  let score = 0;
  if (title === q) score += 100;
  else if (title.startsWith(q)) score += 60;
  else if (title.includes(q)) score += 30;
  if (subtitle.includes(q)) score += 15;
  if (keywords.includes(q)) score += 10;
  if (item.type === "subaccount") score += 10;
  if (item.type === "contact") score += 8;
  if (item.type === "opportunity") score += 7;
  if (item.type === "team") score += 6;
  return score;
}

/** Matching items, best first (stable for equal scores), at most `max`. */
export function rankItems(items, rawQuery, max = 25) {
  const scored = [];
  (items || []).forEach((item, i) => {
    const score = scoreItem(item, rawQuery);
    if (score !== null) scored.push({ item, score, i });
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return scored.slice(0, max).map((s) => s.item);
}

/** Merge lists by item id, earlier lists win (cached data first, then live lookups). */
export function mergeById(...lists) {
  const seen = new Map();
  for (const list of lists) for (const item of list || []) if (item && !seen.has(item.id)) seen.set(item.id, item);
  return [...seen.values()];
}

/**
 * Value / stage / pipeline of an opportunity for a search result. Deals (the pipeline board's records) store
 * `value`, `stage` and `pipeline_id`; only legacy Opportunity docs have `monetary_value`, `stage_name` and
 * `pipeline_name`. Search read the legacy names only, so deal results never showed a value or pipeline and showed the
 * status ("open") as the stage. `pipelineNames` maps pipeline id -> name.
 */
export function dealSearchParts(data, pipelineNames = {}) {
  const d = data || {};
  const n = Number(d.value ?? d.monetary_value);
  return {
    value: Number.isFinite(n) && n > 0 ? n : null,
    stage: String(d.stage || d.stage_name || d.status || ""),
    pipeline: String(d.pipeline_name || (d.pipeline_id && pipelineNames[d.pipeline_id]) || ""),
  };
}
