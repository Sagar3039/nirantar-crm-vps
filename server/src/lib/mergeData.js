/**
 * The sub-account data merge tags read (functions/src/lib/templateRender.js loadAccountMergeData) from PostgreSQL:
 *   customValues     {{custom_values.<key>}}  custom_values (801_admin.sql): unique_key tag, then key, then name slug
 *   customFieldKeys  {{contact.<field key>}}  custom_field_defs (302): unique_key tag / field_key / name slug -> field id
 *   triggerLinks     {{trigger_link.<key>}}   trigger_links (984): the sub-account's link keys (unknown key -> "")
 * Each source is read only when the texts reference it (templateRender.mergeNeeds). Rendering itself is the vendored
 * src/workflows/vendor/templateRender.cjs (renderTemplate), unchanged.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
export const render = require("../workflows/vendor/templateRender.cjs");

const slugKey = (v) => render.slugKey(v);
/** templateRender.keyFromTag: "{{contact.fav_color}}" -> "fav_color". */
export function keyFromTag(v, prefix) {
  const inner = String(v || "").trim().replace(/^\{\{\s*/, "").replace(/\s*\}\}$/, "").toLowerCase();
  return inner.startsWith(`${prefix}.`) ? slugKey(inner.slice(prefix.length + 1)) : slugKey(inner);
}

export async function loadCustomValues(db, accountId) {
  const { rows } = await db.query("SELECT name, key, value, data FROM custom_values WHERE sub_account_id = $1 ORDER BY created_at, id", [accountId]);
  const map = {};
  const put = (k, v) => { if (k && map[k] === undefined) map[k] = v; };
  for (const r of rows) {
    const value = r.value ?? "";
    if (r.data?.unique_key) put(keyFromTag(r.data.unique_key, "custom_values"), value);
    put(slugKey(r.key), value);
    put(slugKey(r.name), value);
  }
  return map;
}

export async function loadCustomFieldKeys(db, accountId) {
  const { rows } = await db.query("SELECT id, name, object_type, data FROM custom_field_defs WHERE sub_account_id = $1 OR sub_account_id IS NULL ORDER BY sub_account_id NULLS LAST, id", [accountId]);
  const map = {};
  const put = (k, id) => { if (k && map[k] === undefined) map[k] = id; };
  for (const f of rows) {
    const type = f.object_type || f.data?.object_type || null;
    if (type && type !== "contact") continue;
    const d = f.data || {};
    if (d.unique_key) put(keyFromTag(d.unique_key, "contact"), f.id);
    put(slugKey(d.field_key), f.id);
    put(slugKey(f.name || d.field_name || d.name), f.id);
  }
  return map;
}

export async function loadTriggerLinkKeys(db, accountId) {
  const { rows } = await db.query("SELECT lower(key) AS key FROM trigger_links WHERE sub_account_id = $1", [accountId]);
  return new Set(rows.map((r) => r.key));
}

/**
 * -> { customValues, customFieldKeys, triggerLinks } for the context of renderTemplate. `cache` (optional, per send
 * or per bulk job) keeps one read per sub-account. Sources the texts do not need stay empty / null (as Firebase).
 */
export async function loadAccountMergeData(db, accountId, texts, cache = null) {
  const need = render.mergeNeeds(texts);
  const out = { customValues: {}, customFieldKeys: null, triggerLinks: null };
  if (!accountId) return out;
  const memo = async (k, fn) => {
    if (!cache) return fn();
    const key = `${accountId}:${k}`;
    if (!cache.has(key)) cache.set(key, fn());
    return cache.get(key);
  };
  if (need.customValues) out.customValues = await memo("cv", () => loadCustomValues(db, accountId));
  if (need.customFields) out.customFieldKeys = await memo("cf", () => loadCustomFieldKeys(db, accountId));
  if (need.triggerLinks) out.triggerLinks = await memo("tl", () => loadTriggerLinkKeys(db, accountId));
  return out;
}
