/**
 * Reads the interface dictionaries (src/i18n/resources) the way the runtime (src/i18n/index.js) assembles them, for
 * the CI gates and the audit report. Node only.
 *
 * Layout: src/i18n/resources/<language>/<namespace>.json, or for a large module a folder of section files,
 * src/i18n/resources/<language>/<namespace>/<section>.json, which becomes the `<section>` branch of that namespace
 * (contacts/list.json -> t("contacts:list.actions.add")). One namespace is one or the other, never both.
 */
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";

export const resourcesDir = (root) => path.join(root, "src/i18n/resources");

/** The JSON files of a language: [{ ns, section|null, file }]. */
export function resourceFiles(root, lng) {
  const dir = path.join(resourcesDir(root), lng);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      for (const sec of readdirSync(full).sort()) if (sec.endsWith(".json")) out.push({ ns: name, section: sec.replace(/\.json$/, ""), file: path.join(full, sec) });
    } else if (name.endsWith(".json")) {
      out.push({ ns: name.replace(/\.json$/, ""), section: null, file: full });
    }
  }
  return out;
}

export const languagesOnDisk = (root) => readdirSync(resourcesDir(root)).filter((d) => statSync(path.join(resourcesDir(root), d)).isDirectory()).sort();

/** { [namespace]: nested object } for one language; throws on JSON that does not parse (with the file name). */
export function loadLanguage(root, lng) {
  const out = {};
  for (const { ns, section, file } of resourceFiles(root, lng)) {
    let data;
    try { data = JSON.parse(readFileSync(file, "utf8")); } catch (err) { throw new Error(`${path.relative(root, file)}: ${err.message}`); }
    if (section) out[ns] = { ...(out[ns] || {}), [section]: data };
    else out[ns] = data;
  }
  return out;
}

/** { "a.b": "text" } for every leaf of a nested dictionary. */
export function leaves(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) leaves(v, key, out);
    else out[key] = v;
  }
  return out;
}

/** The {{placeholders}} of a message (names only, sorted), and $t(nested) references. */
export const placeholders = (s) => [...String(s).matchAll(/\{\{\s*-?\s*([\w.]+)\s*(?:,[^}]*)?\}\}/g)].map((m) => m[1]).sort();
export const nestings = (s) => [...String(s).matchAll(/\$t\(([^),]+)/g)].map((m) => m[1].trim()).sort();

export const PLURAL_SUFFIXES = ["zero", "one", "two", "few", "many", "other"];
const PLURAL_RE = new RegExp(`_(${PLURAL_SUFFIXES.join("|")})$`);
/** "list.selected_one" -> { base: "list.selected", form: "one" }; ordinals (_ordinal_one) are not used here. */
export function pluralParts(key) {
  const m = key.match(PLURAL_RE);
  return m ? { base: key.slice(0, -m[0].length), form: m[1] } : { base: key, form: null };
}
/** The plural forms i18next asks for in a language (Intl.PluralRules), e.g. es -> one, many, other. */
export const pluralForms = (lng) => new Intl.PluralRules(lng).resolvedOptions().pluralCategories;

/**
 * Compare a language with English, namespace by namespace, plural-aware:
 *   missing      keys English has that this language lacks (plural keys compare by their base),
 *   extra        keys this language has that English does not,
 *   pluralGaps   plural keys missing a form the language needs (Spanish needs _one, _many, _other),
 *   placeholder  messages whose {{placeholders}} or $t() differ from English,
 *   empty        messages that are empty or not strings,
 *   same         messages identical to English (reported, allowed: "Email", "WhatsApp", "OK").
 */
export function compareWithEnglish(en, other, lng) {
  const report = { missing: [], extra: [], pluralGaps: [], placeholder: [], empty: [], same: [], total: 0, present: 0 };
  const forms = pluralForms(lng);
  for (const ns of new Set([...Object.keys(en), ...Object.keys(other)])) {
    const E = leaves(en[ns]);
    const O = leaves(other[ns]);
    const baseE = new Map();
    for (const k of Object.keys(E)) { const { base, form } = pluralParts(k); if (!baseE.has(base)) baseE.set(base, []); baseE.get(base).push({ k, form }); }
    const baseO = new Map();
    for (const k of Object.keys(O)) { const { base, form } = pluralParts(k); if (!baseO.has(base)) baseO.set(base, []); baseO.get(base).push({ k, form }); }
    for (const [base, ks] of baseE) {
      report.total++;
      const plural = ks.some((x) => x.form);
      if (!baseO.has(base)) { report.missing.push(`${ns}:${base}`); continue; }
      report.present++;
      const englishOther = E[`${base}_other`] ?? E[base];
      for (const { k } of baseO.get(base)) {
        const v = O[k];
        if (typeof v !== "string" || !v.trim()) { report.empty.push(`${ns}:${k}`); continue; }
        const ref = plural ? englishOther : E[k];
        if (ref === undefined) continue;
        // a plural form may drop {{count}} ("un contacto"), but never invent or lose any other value
        const want = placeholders(ref).filter((p) => !(plural && p === "count"));
        const got = placeholders(v).filter((p) => !(plural && p === "count"));
        if (JSON.stringify([...new Set(want)]) !== JSON.stringify([...new Set(got)]) || JSON.stringify(nestings(ref)) !== JSON.stringify(nestings(v))) report.placeholder.push(`${ns}:${k}`);
        if (!plural && v === E[k] && /\p{L}{3,}/u.test(v)) report.same.push(`${ns}:${k}`);
      }
      if (plural) {
        const have = new Set(baseO.get(base).map((x) => x.form));
        const need = forms.filter((f) => f !== "zero" || have.has("zero"));
        for (const f of need) if (!have.has(f)) report.pluralGaps.push(`${ns}:${base}_${f}`);
      }
    }
    for (const base of baseO.keys()) if (!baseE.has(base)) report.extra.push(`${ns}:${base}`);
  }
  return report;
}
