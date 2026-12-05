/**
 * "Tag by field value" (Contacts > Bulk Actions): every contact of a selection gets a tag made from its OWN value of
 * one field - State "Florida" -> tag "Florida" (or "State: Florida" with a prefix). Values are trimmed, single-spaced
 * and compared ignoring case, so "florida" and "Florida " are one tag, spelled as the sub-account's tag list already
 * spells it, else as most of the selection spells it. Tags are only ever ADDED (never removed); a contact that has
 * the tag already is not touched (no updated_at / version change), so running it again changes nothing.
 *
 * The values are worked out in SQL (tagValuesSql): the preview groups them in the database and the job does a chunk
 * of contacts per transaction (src/jobs/runner.js), so 166,000 contacts are never read into memory.
 */
import { InputError } from "../lib/contactModel.js";
import { cleanTagName } from "../lib/tags.js";
import { rememberTags } from "../repo/contacts.js";

/** Fields offered (standard), label + the contact column or address key that holds the value. */
export const TAG_FIELDS = {
  state: { label: "State", sql: "c.address -> 'state'" },
  city: { label: "City", sql: "c.address -> 'city'" },
  country: { label: "Country", sql: "c.address -> 'country'" },
  postal_code: { label: "Postal Code", sql: "coalesce(c.address -> 'postal_code', c.address -> 'zip')" },
  timezone: { label: "Time Zone", sql: "c.address -> 'timezone'" },
  source: { label: "Contact Source", sql: "to_jsonb(c.source)" },
  status: { label: "Contact Type", sql: "to_jsonb(c.status)" },
  company: { label: "Business Name", sql: "to_jsonb(c.company_name)" },
  job_title: { label: "Job Title", sql: "to_jsonb(c.job_title)" },
};

/** More different values than this: not a tagging field (an email, a phone) - the job refuses. */
export const MAX_DISTINCT_TAGS = 5000;
const CUSTOM = /^cf:([A-Za-z0-9_-]{1,128})$/;

/**
 * params { field: "state" | "cf:<custom field id>", prefix, split } -> { field, prefix, split, customId }.
 * Throws InputError for anything else.
 */
export function cleanTagFieldParams(p = {}) {
  const field = String(p.field || "");
  const custom = CUSTOM.exec(field);
  if (!TAG_FIELDS[field] && !custom) throw new InputError(`field must be one of ${Object.keys(TAG_FIELDS).join(", ")} or cf:<custom field id>.`);
  const prefix = cleanTagName(p.prefix).slice(0, 60);
  return { field, prefix, split: p.split === true, customId: custom ? custom[1] : null };
}

/**
 * SQL for the tags of one contact `c`: a LATERAL subquery giving rows (name) - the field's value (a list when the field
 * holds one, cut on , ; | and line breaks when `split`), cleaned like src/lib/tagNames.js cleanTagValue, prefixed,
 * once per tag key. `add(v)` adds a query parameter and returns its placeholder.
 */
export function tagValuesSql(params, add) {
  const value = params.customId ? `(c.custom_fields -> ${add(params.customId)}::text)` : TAG_FIELDS[params.field].sql;
  const prefix = add(params.prefix || "");
  const split = add(params.split === true);
  return `LATERAL (
    SELECT DISTINCT ON (crm_tag_key(tg.name)) tg.name FROM (
      SELECT rtrim(left(CASE WHEN ${prefix}::text = '' THEN p.v ELSE ${prefix}::text || ' ' || p.v END, 100)) AS name
        FROM (
          SELECT btrim(regexp_replace(part, '\\s+', ' ', 'g'), ' "''“”‘’\`') AS v
            FROM jsonb_array_elements_text(CASE jsonb_typeof(${value})
                   WHEN 'array' THEN ${value} WHEN 'string' THEN jsonb_build_array(${value}) WHEN 'number' THEN jsonb_build_array(${value})
                   ELSE '[]'::jsonb END) AS e(val),
                 unnest(CASE WHEN ${split}::boolean THEN regexp_split_to_array(e.val, '[,;|\\r\\n]+') ELSE ARRAY[e.val] END) AS part
        ) p WHERE p.v <> ''
    ) tg WHERE tg.name <> '' ORDER BY crm_tag_key(tg.name), tg.name
  ) t`;
}

/**
 * The tags a selection would get: one row per tag, { name, count, existing } most first; `names` (tag key -> the
 * spelling used: the sub-account's tag list, else the most common one). `where` / `values`: the selection's SQL over
 * `contacts c` (repo/contacts.whereFor). Grouped in the database.
 */
export async function previewTagsFromField(db, accountId, { where, values }, params) {
  const v = [...values];
  const add = (x) => `$${v.push(x)}`;
  const lateral = tagValuesSql(params, add);
  const { rows } = await db.query(
    `WITH v AS (SELECT c.id, t.name FROM contacts c CROSS JOIN ${lateral} WHERE ${where})
     SELECT (SELECT count(DISTINCT id) FROM v)::int AS with_value, crm_tag_key(name) AS key, name, count(*)::int AS n
       FROM v GROUP BY 2, 3 ORDER BY 2, 4 DESC, 3 LIMIT ${MAX_DISTINCT_TAGS * 4 + 1}`,
    v,
  );
  const byKey = new Map();
  for (const r of rows) {
    const e = byKey.get(r.key) || { count: 0, best: r.name, bestN: -1 };
    e.count += r.n;
    if (r.n > e.bestN) Object.assign(e, { best: r.name, bestN: r.n });
    byKey.set(r.key, e);
  }
  const keys = [...byKey.keys()];
  const known = new Map();
  if (keys.length) {
    const { rows: at } = await db.query("SELECT tag_key, name FROM account_tags WHERE sub_account_id = $1 AND tag_key = ANY ($2::text[])", [accountId, keys]);
    for (const r of at) known.set(r.tag_key, r.name);
  }
  const names = {};
  const tags = [];
  for (const [key, e] of byKey) {
    names[key] = known.get(key) || e.best;
    tags.push({ name: names[key], count: e.count, existing: known.has(key) });
  }
  tags.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return {
    with_value: rows[0]?.with_value || 0,
    distinct: tags.length,
    too_many: tags.length > MAX_DISTINCT_TAGS || rows.length > MAX_DISTINCT_TAGS * 4,
    tags,
    names,
  };
}

/** One chunk of the job (handlers.js contactOp gives the live ids, locked): -> how many contacts got a new tag. */
export async function tagFromFieldChunk(tx, job, ids) {
  const params = cleanTagFieldParams(job.params);
  const v = [job.sub_account_id, ids];
  const add = (x) => `$${v.push(x)}`;
  const lateral = tagValuesSql(params, add);
  const names = add(JSON.stringify(job.params.names || {}));
  const actor = add(job.created_by_uid || "system");
  const { rows } = await tx.query(
    `WITH v AS (SELECT c.id, t.name FROM contacts c CROSS JOIN ${lateral}
                 WHERE c.sub_account_id = $1 AND c.id = ANY ($2::text[]) AND c.deleted_at IS NULL),
          n AS (SELECT DISTINCT ON (id, crm_tag_key(name)) id, coalesce(${names}::jsonb ->> crm_tag_key(name), name) AS name
                  FROM v ORDER BY id, crm_tag_key(name)),
          a AS (SELECT id, array_agg(name ORDER BY name) AS adds FROM n GROUP BY id),
          u AS (UPDATE contacts c
                   SET tags = c.tags || ARRAY(SELECT x FROM unnest(a.adds) AS x WHERE NOT (crm_tag_key(x) = ANY (c.tag_keys))),
                       updated_at = now(), version = version + 1, updated_by = ${actor}, updated_by_source = 'bulk'
                  FROM a WHERE c.sub_account_id = $1 AND c.id = a.id AND NOT (c.tag_keys @> crm_tag_keys(a.adds))
                RETURNING c.id)
     SELECT (SELECT count(*) FROM u)::int AS changed, (SELECT count(*) FROM a)::int AS with_value,
            (SELECT coalesce(array_agg(DISTINCT name), '{}') FROM n) AS names`,
    v,
  );
  const r = rows[0];
  if (r.names.length) await rememberTags(tx, job.sub_account_id, r.names);
  return r.changed;
}

/** The job's title: "Tag by State (Florida, Texas, …)". */
export function tagFieldTitle(label, prefix, tags = []) {
  const sample = tags.slice(0, 3).map((t) => t.name).join(", ");
  return `Tag by ${label}${prefix ? ` ("${prefix} …")` : ""}${sample ? `: ${sample}${tags.length > 3 ? ", …" : ""}` : ""}`;
}
