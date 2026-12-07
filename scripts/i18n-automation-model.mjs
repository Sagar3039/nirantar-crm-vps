/**
 * Builds the English dictionary of the workflow catalogs: src/i18n/resources/en/automation/model.json "s".
 *
 * The catalogs (workflowModel.js, catalog/extraTriggers.js, runLabels.js, workflowTemplates.js) keep their English
 * text; localizeTexts() / modelText() (src/components/automation/modelText.js) look each text up under
 * automation:model.s.<textKey(text)>. Run this after changing a catalog label, then translate the new keys in the
 * other languages' model.json:
 *   node scripts/i18n-automation-model.mjs           write en, list keys another language is missing
 *   node scripts/i18n-automation-model.mjs --check   exit 1 when en is out of date or a language misses keys
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const auto = path.join(root, "src/components/automation");
const load = (rel) => import(pathToFileURL(path.join(auto, rel)).href);

const { collectTexts, textKey } = await load("modelText.js");
const modules = await Promise.all(["workflowModel.js", "catalog/extraTriggers.js", "runLabels.js", "workflowTemplates.js"].map(load));

const texts = new Set();
for (const m of modules) for (const v of Object.values(m)) if (v && typeof v === "object") collectTexts(v, {}, texts);
const wf = modules[0];
const tpl = modules[3];
// group headings (catalogLabels.groupLabel) and recipe names / categories (catalogLabels.recipeName / recipeCategory)
for (const g of [...wf.TRIGGER_CATALOG, ...wf.ACTION_CATALOG]) if (g.group) texts.add(g.group);
for (const f of [...wf.CONDITION_FIELDS, ...wf.FORMATTER_OPERATIONS]) if (f.group) texts.add(f.group);
for (const r of tpl.WORKFLOW_TEMPLATES) texts.add(r.name);
for (const c of tpl.RECIPE_CATEGORIES) texts.add(c);
// modelText("literal") calls anywhere in the automation components
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : /\.(jsx?|mjs)$/.test(d.name) ? [path.join(dir, d.name)] : []));
for (const file of walk(auto)) {
  for (const m of readFileSync(file, "utf8").matchAll(/modelText\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g)) texts.add(JSON.parse(`"${m[1]}"`));
}

const s = {};
const clash = [];
for (const text of [...texts].sort()) {
  if (!/\p{L}{2,}/u.test(text)) continue;
  const k = textKey(text);
  if (s[k] !== undefined && s[k] !== text) clash.push(`${k}: "${s[k]}" / "${text}"`);
  s[k] = text;
}
if (clash.length) { console.error(`textKey clashes:\n${clash.join("\n")}`); process.exit(1); }

const fileOf = (lng) => path.join(root, `src/i18n/resources/${lng}/automation/model.json`);
const read = (lng) => (existsSync(fileOf(lng)) ? JSON.parse(readFileSync(fileOf(lng), "utf8")) : {});
const check = process.argv.includes("--check");
const en = read("en");
const next = { ...en, s };
let bad = false;
if (JSON.stringify(en.s || {}) !== JSON.stringify(s)) {
  if (check) { console.error("en/automation/model.json is out of date: run node scripts/i18n-automation-model.mjs"); bad = true; }
  else writeFileSync(fileOf("en"), `${JSON.stringify(next, null, 2)}\n`);
}
for (const lng of readdirSync(path.join(root, "src/i18n/resources"))) {
  if (lng === "en" || !existsSync(fileOf(lng))) continue;
  const have = read(lng).s || {};
  const missing = Object.keys(s).filter((k) => !(k in have));
  const extra = Object.keys(have).filter((k) => !(k in s));
  if (missing.length || extra.length) {
    bad = true;
    console.log(`${lng}: ${missing.length} missing, ${extra.length} no longer used`);
    for (const k of missing) console.log(`  missing ${k}: ${s[k]}`);
    for (const k of extra) console.log(`  unused  ${k}`);
  }
}
console.log(`${Object.keys(s).length} catalog texts`);
if (check && bad) process.exit(1);
