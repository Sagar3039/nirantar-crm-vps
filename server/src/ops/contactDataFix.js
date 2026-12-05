/**
 * One-off contact data fixes (owner, 2026-12), dry run by default, `--apply` to write. docs/vps/CONTACT_LOCATION.md.
 *
 *   location     every contact with an empty country and/or time zone gets the effective values
 *                (lib/contactLocation.js: its state / phone, else the sub-account's country and time zone). Explicit
 *                values are never changed (the UPDATE only fills keys that are still blank). Also lists suspicious
 *                explicit values for the owner (a country that disagrees with the contact's time zone or state, e.g.
 *                "Bahrain" with US/Eastern) without changing them.
 *   additional   the values of the TEXT custom fields named "Additional Emails" / "Additional Phones" (also "Additional
 *                Email(s)", "Other Emails", ...) move into the built-in lists (contacts.additional_emails /
 *                additional_phones): split, normalised, merged with what the contact has, once each, never the
 *                primary. The custom field values are then emptied (anything that is not an email / phone number stays
 *                in the custom field, so nothing is lost). The custom field DEFINITIONS are not touched.
 *   phones       phone and additional_phones written WITHOUT a "+" become E.164 with the SUB-ACCOUNT's calling code
 *                (lib/phoneDefault.js: "13174134633" in a US sub-account -> "+13174134633", "(317) 413-4633" ->
 *                "+13174134633", "09876543210" in an Indian one -> "+919876543210", "0044..." -> "+44..."). Values
 *                with a "+" are never changed; values that can't be read are left as they are and listed. phone_tail
 *                (a generated column: the last 10 digits) stays the same for every rewritten value.
 *   delete-additional-fields
 *                deletes those custom field definitions, only after the owner confirms, and only a definition that no
 *                contact has a value in any more (run `additional --apply` first).
 *
 * Safe at 170k+ contacts per sub-account: one sub-account at a time, contacts in id order, 5,000 per transaction.
 * Idempotent: a second run finds nothing to do. Writes no outbox events (no audit rows, no workflow "contact
 * updated" triggers, no live-update flood) and does not touch updated_at.
 *
 *   node src/ops/contactDataFix.js location                         dry run, every sub-account
 *   node src/ops/contactDataFix.js location --apply                 write
 *   node src/ops/contactDataFix.js additional [--apply]
 *   node src/ops/contactDataFix.js phones [--apply]
 *   node src/ops/contactDataFix.js delete-additional-fields [--apply]
 *   options: --account <id> (repeat for more), --chunk <n> (default 5000), --json (machine-readable report)
 */
import pg from "pg";
import { poolOptions } from "../db/poolOptions.js";
import { pathToFileURL } from "node:url";
import { locationFill, subAccountLocation, countryCode, normalizeTimeZone, stateLocation, countryName } from "../lib/contactLocation.js";
import { regionForTimezone } from "../lib/timezoneRegion.js";
import { cleanAdditional } from "../lib/contactAdditional.js";
import { normalizePhoneWithDefault, hasOwnCountryCode } from "../lib/phoneDefault.js";

export const CHUNK = 5000;
const LOCK_KEY = 727_312;

/* ---- shared ----------------------------------------------------------------------------------------------------- */

/** Every sub-account that has contacts (a loose index scan of contacts_account_id). */
async function accountsWithContacts(db) {
  const { rows } = await db.query(
    `WITH RECURSIVE s AS (
       (SELECT sub_account_id FROM contacts ORDER BY sub_account_id LIMIT 1)
       UNION ALL
       SELECT (SELECT c.sub_account_id FROM contacts c WHERE c.sub_account_id > s.sub_account_id ORDER BY c.sub_account_id LIMIT 1)
         FROM s WHERE s.sub_account_id IS NOT NULL
     ) SELECT sub_account_id FROM s WHERE sub_account_id IS NOT NULL`,
  );
  return rows.map((r) => r.sub_account_id);
}

async function subAccountRow(db, id) {
  const { rows } = await db.query("SELECT id, name, timezone, country, data, settings FROM sub_accounts WHERE id = $1", [id]);
  return rows[0] || { id, name: null };
}

/** Runs `fn(client)` in one transaction that writes no outbox events; a dry run always rolls back. */
async function inTx(pool, apply, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('crm.suppress_outbox', 'on', true)");
    const out = await fn(client);
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

const blank = (v) => !String(v ?? "").trim();
const bump = (obj, k, n = 1) => { obj[k] = (obj[k] || 0) + n; };

/* ---- location backfill ------------------------------------------------------------------------------------------ */

/** One chunk of one sub-account after `cursor` -> { lastId, scanned, filled, ... counts }. */
export async function locationChunk(db, accountId, location, { cursor = "", limit = CHUNK, apply = false } = {}) {
  const { rows } = await db.query(
    `SELECT id, phone, address FROM contacts
      WHERE sub_account_id = $1 AND id > $2
        AND (btrim(coalesce(address ->> 'country', '')) = '' OR btrim(coalesce(address ->> 'timezone', '')) = '')
      ORDER BY id LIMIT $3`,
    [accountId, cursor, limit],
  );
  const out = { lastId: rows.length ? rows[rows.length - 1].id : null, scanned: rows.length, changed: 0, country: {}, timezone: {} };
  const ids = [];
  const countries = [];
  const zones = [];
  for (const r of rows) {
    const fill = locationFill({ ...(r.address || {}), phone: r.phone }, location);
    if (!fill.country && !fill.timezone) continue;
    if (fill.country) bump(out.country, fill.countrySource);
    if (fill.timezone) bump(out.timezone, fill.timezoneSource);
    ids.push(r.id);
    countries.push(fill.country || null);
    zones.push(fill.timezone || null);
  }
  if (apply && ids.length) {
    // Only keys that are still blank are written (a save made meanwhile wins).
    const r = await db.query(
      `UPDATE contacts c SET address = c.address || jsonb_strip_nulls(jsonb_build_object(
              'country', CASE WHEN btrim(coalesce(c.address ->> 'country', '')) = '' THEN v.country END,
              'timezone', CASE WHEN btrim(coalesce(c.address ->> 'timezone', '')) = '' THEN v.tz END)),
              version = c.version + 1
         FROM unnest($2::text[], $3::text[], $4::text[]) AS v(id, country, tz)
        WHERE c.sub_account_id = $1 AND c.id = v.id
          AND ((v.country IS NOT NULL AND btrim(coalesce(c.address ->> 'country', '')) = '')
            OR (v.tz IS NOT NULL AND btrim(coalesce(c.address ->> 'timezone', '')) = ''))`,
      [accountId, ids, countries, zones],
    );
    out.changed = r.rowCount;
  } else out.changed = ids.length;
  return out;
}

/**
 * Explicit values that look wrong (never changed): a country whose time zone or state belongs to another country, or
 * a country / time zone that can't be read. -> [{ country, timezone, state, count, reason }] (largest first).
 */
export async function suspiciousLocations(db, accountId, { limit = 25 } = {}) {
  const { rows } = await db.query(
    `SELECT btrim(address ->> 'country') AS country, btrim(coalesce(address ->> 'timezone', '')) AS timezone,
            lower(btrim(coalesce(address ->> 'state', ''))) AS state, count(*)::int AS n
       FROM contacts
      WHERE sub_account_id = $1 AND deleted_at IS NULL AND btrim(coalesce(address ->> 'country', '')) <> ''
      GROUP BY 1, 2, 3`,
    [accountId],
  );
  const groups = new Map();
  for (const r of rows) {
    const code = countryCode(r.country);
    const reasons = [];
    if (!code) reasons.push("country not recognised");
    const zone = r.timezone ? normalizeTimeZone(r.timezone) : "";
    if (r.timezone && !zone) reasons.push("time zone not recognised");
    const zoneCountry = zone ? regionForTimezone(zone)?.country : null;
    if (code && zoneCountry && zoneCountry !== code) reasons.push(`time zone is in ${countryName(zoneCountry) || zoneCountry}`);
    const st = r.state && code ? stateLocation(r.state, {}) : null;
    if (code && st && st.country !== code && !stateLocation(r.state, { country: code })) reasons.push(`state is in ${countryName(st.country)}`);
    if (!reasons.length) continue;
    const k = `${r.country}\u0000${r.timezone}\u0000${reasons.join("; ")}`;
    const g = groups.get(k) || { country: r.country, timezone: r.timezone, count: 0, reason: reasons.join("; ") };
    g.count += r.n;
    groups.set(k, g);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}

export async function locationAccount(pool, accountId, { apply = false, chunk = CHUNK, log = () => {} } = {}) {
  const sub = await subAccountRow(pool, accountId);
  const location = subAccountLocation(sub);
  const total = { accountId, name: sub.name || null, subAccount: location, scanned: 0, changed: 0, country: {}, timezone: {} };
  let cursor = "";
  for (;;) {
    const step = await inTx(pool, apply, (db) => locationChunk(db, accountId, location, { cursor, limit: chunk, apply }));
    total.scanned += step.scanned;
    total.changed += step.changed;
    for (const [k, v] of Object.entries(step.country)) bump(total.country, k, v);
    for (const [k, v] of Object.entries(step.timezone)) bump(total.timezone, k, v);
    if (step.scanned) log(`[location] ${accountId}: ${total.scanned} with a blank checked, ${total.changed} ${apply ? "filled" : "to fill"}`);
    if (step.scanned < chunk || !step.lastId) break;
    cursor = step.lastId;
  }
  total.suspicious = await suspiciousLocations(pool, accountId);
  return total;
}

/* ---- additional emails / phones --------------------------------------------------------------------------------- */

const ADDITIONAL_NAMES = {
  email: ["additional emails", "additional email", "additional email addresses", "other emails", "other email", "secondary emails", "secondary email"],
  phone: ["additional phones", "additional phone", "additional phone numbers", "other phones", "other phone", "secondary phones", "secondary phone"],
};
const fieldNameKey = (v) => String(v ?? "").trim().toLowerCase().replace(/[\s_-]+/g, " ");

/** The sub-account's custom fields that are really the additional lists. -> [{ id, name, kind }] */
export async function additionalFieldDefs(db, accountId) {
  const { rows } = await db.query(
    `SELECT id, name, data FROM custom_field_defs
      WHERE sub_account_id = $1 AND coalesce(lower(object_type), 'contact') = 'contact'`,
    [accountId],
  );
  const out = [];
  for (const r of rows) {
    const name = fieldNameKey(r.name || r.data?.field_name || r.data?.name);
    const kind = ADDITIONAL_NAMES.email.includes(name) ? "email" : ADDITIONAL_NAMES.phone.includes(name) ? "phone" : null;
    if (kind) out.push({ id: r.id, name: r.name || r.data?.field_name, kind });
  }
  return out;
}

/** One chunk -> { lastId, scanned, changed, emailsAdded, phonesAdded, promoted: 0, kept: n (values left in the field) } */
export async function additionalChunk(db, accountId, defs, location, { cursor = "", limit = CHUNK, apply = false } = {}) {
  const ids = defs.map((d) => d.id);
  const { rows } = await db.query(
    `SELECT id, email, phone, address, additional_emails, additional_phones, custom_fields FROM contacts
      WHERE sub_account_id = $1 AND id > $2 AND custom_fields ?| $3::text[]
      ORDER BY id LIMIT $4`,
    [accountId, cursor, ids, limit],
  );
  const out = { lastId: rows.length ? rows[rows.length - 1].id : null, scanned: rows.length, changed: 0, emailsAdded: 0, phonesAdded: 0, kept: 0, over10: 0 };
  const upd = { ids: [], emails: [], phones: [], custom: [] };
  for (const r of rows) {
    const cf = r.custom_fields || {};
    let emails = r.additional_emails || [];
    let phones = r.additional_phones || [];
    const nextCf = {};
    let touched = false;
    for (const d of defs) {
      if (!(d.id in cf)) continue;
      touched = true;
      const raw = cf[d.id];
      if (blank(Array.isArray(raw) ? raw.join("") : raw)) { nextCf[d.id] = null; continue; }
      // Phones without "+" take the SUB-ACCOUNT's calling code (lib/phoneDefault.js), never the contact's own country.
      const dialCode = d.kind === "phone" ? location.dialCode || "1" : null;
      const have = d.kind === "email" ? emails : phones;
      const res = cleanAdditional({ primary: d.kind === "email" ? r.email : r.phone, values: raw, kind: d.kind, dialCode, existing: have, promote: false });
      if (d.kind === "email") { out.emailsAdded += res.list.length - have.length; emails = res.list; } else { out.phonesAdded += res.list.length - have.length; phones = res.list; }
      if (res.list.length > 10) out.over10++;
      // Anything that is not an email / a number (or past the 50 a contact keeps) stays in the custom field.
      const left = [...res.rejected, ...res.extra];
      if (left.length) out.kept += left.length;
      nextCf[d.id] = left.length ? left.join(", ") : null;
    }
    if (!touched) continue;
    upd.ids.push(r.id);
    upd.emails.push(JSON.stringify(emails));
    upd.phones.push(JSON.stringify(phones));
    upd.custom.push(JSON.stringify(nextCf));
  }
  if (apply && upd.ids.length) {
    const r = await db.query(
      `UPDATE contacts c SET
              additional_emails = ARRAY(SELECT jsonb_array_elements_text(v.emails::jsonb)),
              additional_phones = ARRAY(SELECT jsonb_array_elements_text(v.phones::jsonb)),
              custom_fields = (c.custom_fields - ARRAY(SELECT jsonb_object_keys(v.cf::jsonb))) || jsonb_strip_nulls(v.cf::jsonb),
              version = c.version + 1
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS v(id, emails, phones, cf)
        WHERE c.sub_account_id = $1 AND c.id = v.id`,
      [accountId, upd.ids, upd.emails, upd.phones, upd.custom],
    );
    out.changed = r.rowCount;
  } else out.changed = upd.ids.length;
  return out;
}

export async function additionalAccount(pool, accountId, { apply = false, chunk = CHUNK, log = () => {} } = {}) {
  const sub = await subAccountRow(pool, accountId);
  const defs = await additionalFieldDefs(pool, accountId);
  const total = { accountId, name: sub.name || null, fields: defs, scanned: 0, changed: 0, emailsAdded: 0, phonesAdded: 0, kept: 0, over10: 0 };
  if (!defs.length) return total;
  const location = subAccountLocation(sub);
  let cursor = "";
  for (;;) {
    const step = await inTx(pool, apply, (db) => additionalChunk(db, accountId, defs, location, { cursor, limit: chunk, apply }));
    for (const k of ["scanned", "changed", "emailsAdded", "phonesAdded", "kept", "over10"]) total[k] += step[k];
    if (step.scanned) log(`[additional] ${accountId}: ${total.scanned} checked, ${total.changed} ${apply ? "moved" : "to move"}`);
    if (step.scanned < chunk || !step.lastId) break;
    cursor = step.lastId;
  }
  return total;
}

/** Deletes the additional custom field definitions no contact has a value in. -> { deleted: [...], kept: [{ id, values }] } */
export async function deleteAdditionalFields(pool, accountId, { apply = false } = {}) {
  const defs = await additionalFieldDefs(pool, accountId);
  const out = { accountId, deleted: [], kept: [] };
  for (const d of defs) {
    const { rows: [r] } = await pool.query(
      `SELECT count(*)::int AS n FROM contacts WHERE sub_account_id = $1 AND custom_fields ? $2 AND btrim(coalesce(custom_fields ->> $2, '')) <> ''`,
      [accountId, d.id],
    );
    if (r.n > 0) { out.kept.push({ ...d, values: r.n }); continue; }
    if (apply) await pool.query("DELETE FROM custom_field_defs WHERE id = $1 AND sub_account_id = $2", [d.id, accountId]);
    out.deleted.push(d);
  }
  return out;
}

/* ---- phones without "+" ---------------------------------------------------------------------------------------- */

const MAX_EXAMPLES = 25;
const needsCode = (v) => typeof v === "string" && v.trim() !== "" && !v.trim().startsWith("+");

/** Which rule rewrote `raw` (report only): had_code | national | trunk_0 | international_00 | international. */
export function phoneRule(raw, out, dial) {
  const s = String(raw ?? "").trim();
  const digits = s.replace(/\D/g, "");
  if (hasOwnCountryCode(s)) return "international_00";
  if (out === `+${digits}`) return digits.startsWith(dial) ? "had_code" : "international";
  if (digits.startsWith("0")) return out === `+${digits.slice(1)}` ? "had_code" : "trunk_0";
  return "national";
}

/**
 * One chunk of one sub-account after `cursor`: contacts whose phone or an additional phone has no "+". -> { lastId,
 * scanned, changed, phones, additional, rules: { rule: n }, unparseable: n, examples: Map(value -> n) }
 */
export async function phonesChunk(db, accountId, dial, { cursor = "", limit = CHUNK, apply = false } = {}) {
  const { rows } = await db.query(
    `SELECT id, phone, additional_phones FROM contacts
      WHERE sub_account_id = $1 AND id > $2
        AND ((btrim(coalesce(phone, '')) <> '' AND left(btrim(phone), 1) <> '+')
          OR (cardinality(additional_phones) > 0 AND EXISTS (SELECT 1 FROM unnest(additional_phones) a WHERE btrim(a) <> '' AND left(btrim(a), 1) <> '+')))
      ORDER BY id LIMIT $3`,
    [accountId, cursor, limit],
  );
  const out = { lastId: rows.length ? rows[rows.length - 1].id : null, scanned: rows.length, changed: 0, phones: 0, additional: 0, rules: {}, unparseable: 0, examples: new Map() };
  const upd = { ids: [], oldPhones: [], phones: [], oldAdditional: [], additional: [] };
  const fix = (v) => {
    if (!needsCode(v)) return v;
    const e = normalizePhoneWithDefault(v, dial);
    if (!e) {
      out.unparseable++;
      if (out.examples.has(v) || out.examples.size < MAX_EXAMPLES) out.examples.set(v, (out.examples.get(v) || 0) + 1);
      return v;
    }
    bump(out.rules, phoneRule(v, e, dial));
    return e;
  };
  for (const r of rows) {
    const phone = fix(r.phone);
    const list = Array.isArray(r.additional_phones) ? r.additional_phones : [];
    const nextList = list.map(fix);
    const phoneChanged = phone !== r.phone;
    const listChanged = nextList.some((v, i) => v !== list[i]);
    if (!phoneChanged && !listChanged) continue;
    if (phoneChanged) out.phones++;
    out.additional += nextList.filter((v, i) => v !== list[i]).length;
    upd.ids.push(r.id);
    upd.oldPhones.push(r.phone ?? null);
    upd.phones.push(phone ?? null);
    upd.oldAdditional.push(JSON.stringify(list));
    upd.additional.push(JSON.stringify(nextList));
  }
  if (apply && upd.ids.length) {
    // Only rows still as they were read are written (a save made meanwhile wins); updated_at is left alone.
    const r = await db.query(
      `UPDATE contacts c SET phone = v.phone,
              additional_phones = ARRAY(SELECT jsonb_array_elements_text(v.additional::jsonb)),
              version = c.version + 1
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[]) AS v(id, old_phone, phone, old_additional, additional)
        WHERE c.sub_account_id = $1 AND c.id = v.id
          AND c.phone IS NOT DISTINCT FROM v.old_phone
          AND coalesce(c.additional_phones, '{}') = ARRAY(SELECT jsonb_array_elements_text(v.old_additional::jsonb))`,
      [accountId, upd.ids, upd.oldPhones, upd.phones, upd.oldAdditional, upd.additional],
    );
    out.changed = r.rowCount;
  } else out.changed = upd.ids.length;
  return out;
}

export async function phonesAccount(pool, accountId, { apply = false, chunk = CHUNK, log = () => {} } = {}) {
  const sub = await subAccountRow(pool, accountId);
  const location = subAccountLocation(sub);
  const dial = location.dialCode || "1";
  const total = { accountId, name: sub.name || null, dialCode: dial, country: location.countryCode, scanned: 0, changed: 0, phones: 0, additional: 0, rules: {}, unparseable: 0, examples: [] };
  const examples = new Map();
  let cursor = "";
  for (;;) {
    const step = await inTx(pool, apply, (db) => phonesChunk(db, accountId, dial, { cursor, limit: chunk, apply }));
    for (const k of ["scanned", "changed", "phones", "additional", "unparseable"]) total[k] += step[k];
    for (const [k, v] of Object.entries(step.rules)) bump(total.rules, k, v);
    for (const [v, n] of step.examples) if (examples.has(v) || examples.size < MAX_EXAMPLES) examples.set(v, (examples.get(v) || 0) + n);
    if (step.scanned) log(`[phones] ${accountId}: ${total.scanned} checked, ${total.changed} ${apply ? "rewritten" : "to rewrite"}`);
    if (step.scanned < chunk || !step.lastId) break;
    cursor = step.lastId;
  }
  total.examples = [...examples].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
  return total;
}

/* ---- runner ----------------------------------------------------------------------------------------------------- */

export const COMMANDS = ["location", "additional", "phones", "delete-additional-fields"];

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!COMMANDS.includes(command)) throw new Error(`Usage: contactDataFix.js <${COMMANDS.join(" | ")}> [--apply] [--account <id>] [--chunk <n>] [--json]`);
  const opts = { command, accounts: null, apply: false, chunk: CHUNK, json: false };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--apply") opts.apply = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--account") (opts.accounts ||= []).push(String(rest[++i] || ""));
    else if (a === "--chunk") opts.chunk = Math.max(1, Math.min(50000, Number(rest[++i]) || CHUNK));
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (opts.accounts && opts.accounts.some((x) => !x)) throw new Error("--account needs a sub-account id.");
  return opts;
}

/** Runs one command over `accounts` (default: every sub-account with contacts) under an advisory lock. */
export async function runContactDataFix(pool, { command, accounts = null, apply = false, chunk = CHUNK, log = () => {} }) {
  const lock = await pool.connect();
  try {
    const { rows: [l] } = await lock.query("SELECT pg_try_advisory_lock($1) AS ok", [LOCK_KEY]);
    if (!l.ok) return { skipped: true, accounts: [] };
    try {
      const list = accounts || await accountsWithContacts(pool);
      const out = [];
      for (const id of list) {
        if (command === "location") out.push(await locationAccount(pool, id, { apply, chunk, log }));
        else if (command === "additional") out.push(await additionalAccount(pool, id, { apply, chunk, log }));
        else if (command === "phones") out.push(await phonesAccount(pool, id, { apply, chunk, log }));
        else out.push(await deleteAdditionalFields(pool, id, { apply }));
      }
      return { skipped: false, command, apply, accounts: out };
    } finally {
      await lock.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {});
    }
  } finally {
    lock.release();
  }
}

/** The report as plain text lines. */
export function reportLines(r) {
  const lines = [`${r.command}${r.apply ? " (APPLIED)" : " (dry run: nothing written; add --apply to write)"}`];
  for (const a of r.accounts) {
    const head = `${a.accountId}${a.name ? ` (${a.name})` : ""}`;
    if (r.command === "location") {
      lines.push(`${head}: sub-account ${a.subAccount.country || "?"} / ${a.subAccount.timezone || "?"}; ${a.scanned} contact(s) with a blank, ${a.changed} ${r.apply ? "filled" : "would be filled"}`);
      lines.push(`  country from: ${JSON.stringify(a.country)}   time zone from: ${JSON.stringify(a.timezone)}`);
      for (const s of a.suspicious) lines.push(`  check: ${s.count} x country "${s.country}" time zone "${s.timezone}": ${s.reason}`);
    } else if (r.command === "additional") {
      if (!a.fields.length) { lines.push(`${head}: no Additional Emails / Phones custom fields`); continue; }
      lines.push(`${head}: fields ${a.fields.map((f) => `${f.name} (${f.id})`).join(", ")}`);
      lines.push(`  ${a.scanned} contact(s) with a value, ${a.changed} ${r.apply ? "moved" : "would move"}; +${a.emailsAdded} email(s), +${a.phonesAdded} phone(s) in the lists; ${a.kept} value(s) not an email / number stay in the field; ${a.over10} contact(s) end with more than 10`);
    } else if (r.command === "phones") {
      lines.push(`${head}: default +${a.dialCode} (${a.country || "?"}); ${a.scanned} contact(s) with a number without "+", ${a.changed} ${r.apply ? "rewritten" : "would be rewritten"} (${a.phones} phone(s), ${a.additional} additional phone(s))`);
      lines.push(`  rules: ${JSON.stringify(a.rules)}   can't be read (left as they are): ${a.unparseable}`);
      for (const e of a.examples) lines.push(`  unreadable: ${JSON.stringify(e.value)} x ${e.count}`);
    } else {
      lines.push(`${head}: ${r.apply ? "deleted" : "would delete"} ${a.deleted.map((f) => `${f.name} (${f.id})`).join(", ") || "none"}${a.kept.length ? `; kept (still has values - run "additional --apply" first): ${a.kept.map((f) => `${f.name} (${f.values})`).join(", ")}` : ""}`);
    }
  }
  return lines;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const pool = new pg.Pool(poolOptions("script", { connectionString: process.env.DATABASE_URL, max: 3 }));
  Promise.resolve()
    .then(() => {
      const opts = parseArgs(process.argv.slice(2));
      return runContactDataFix(pool, { ...opts, log: opts.json ? () => {} : console.log }).then((r) => ({ r, opts }));
    })
    .then(({ r, opts }) => {
      if (r.skipped) { console.log("Another contact data fix is running (advisory lock held); try again when it finishes."); process.exitCode = 2; return; }
      if (opts.json) console.log(JSON.stringify(r, null, 2));
      else for (const line of reportLines(r)) console.log(line);
    })
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => pool.end());
}
