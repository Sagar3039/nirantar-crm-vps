#!/usr/bin/env node
/**
 * Keeps every error message the API server can send in the person's language (docs/vps/I18N.md, "Server errors").
 *   node scripts/server-error-keys.mjs           check: lists messages without a key and Spanish texts to write
 *   node scripts/server-error-keys.mjs --write   gives new messages a key (server/src/lib/errorCatalog.json), writes the
 *                                                English dictionary (src/i18n/resources/en/errors/server.json) and drops
 *                                                keys whose message is gone from every language
 * A key never changes once given. Translate the new keys in src/i18n/resources/<lang>/errors/server.json.
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanServerErrors } from "./lib/server-errors-scan.mjs";
import { HAND_EXACT, HAND_PATTERNS, HAND_ENGLISH } from "../server/src/lib/errorKeys.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG = path.join(root, "server/src/lib/errorCatalog.json");
const RES = path.join(root, "src/i18n/resources");
const dictPath = (lng) => path.join(RES, lng, "errors", "server.json");
const readJson = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : fallback);
const writeJson = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2) + "\n");

const STOP = new Set(["a", "an", "the", "to", "is", "are", "be", "been", "of", "your", "you", "please", "it", "its"]);

const PLURAL_WORDS = new Set(["zero", "one", "two", "few", "many", "other"]);

export function slug(english) {
  const words = english.replace(/\{\{(\w+)\}\}/g, (_, n) => ` ${/^v\d+$/.test(n) ? "" : n.replace(/([a-z])([A-Z])/g, "$1_$2")} `).replace(/n't\b/g, " not").toLowerCase().match(/[a-z0-9]+/g) || [];
  const kept = words.filter((w) => !STOP.has(w));
  const parts = (kept.length ? kept : words).slice(0, 6);
  // i18next reads a key ending in _one / _other (zero, two, few, many) as a plural form.
  while (parts.length > 1 && PLURAL_WORDS.has(parts[parts.length - 1])) parts.pop();
  return parts.join("_") || "error";
}

/** What the server sends for a pattern, with each value filled in (to test which key it gets). */
export const sample = (english) => english.replace(/\{\{(\w+)\}\}/g, (_, n) => `x${n.length}`);

function handKeyOf(message) {
  if (HAND_EXACT[message]) return HAND_EXACT[message];
  for (const [re, key] of HAND_PATTERNS) if (re.test(message)) return key;
  return null;
}

export function build() {
  const { exact, templates } = scanServerErrors(path.join(root, "server/src"));
  const old = readJson(CATALOG, { exact: {}, patterns: [] });
  const oldPatterns = new Map(old.patterns.map((p) => [p.english, p]));
  const used = new Set([...Object.values(HAND_EXACT), ...HAND_PATTERNS.map((p) => p[1])]);
  for (const k of Object.values(old.exact)) used.add(k);
  for (const p of old.patterns) used.add(p.key);
  const fresh = (english) => {
    const base = slug(english);
    let k = base;
    for (let i = 2; used.has(k); i++) k = `${base}_${i}`;
    used.add(k);
    return k;
  };
  const added = [];
  const next = { exact: {}, patterns: [] };
  for (const msg of [...exact.keys()].sort()) {
    if (handKeyOf(msg)) continue;
    const key = old.exact[msg] || fresh(msg);
    if (!old.exact[msg]) added.push(key);
    next.exact[msg] = key;
  }
  const regexes = new Set();
  for (const english of [...templates.keys()].sort()) {
    const t = templates.get(english);
    // Same text with differently named values (`${n}` here, `${count}` there): one key.
    if (handKeyOf(sample(english)) || regexes.has(t.regex)) continue;
    regexes.add(t.regex);
    const prev = oldPatterns.get(english);
    const key = prev?.key || fresh(english);
    if (!prev) added.push(key);
    next.patterns.push({ key, english, regex: t.regex, params: t.params });
  }
  // Longest fixed text first, so a narrower pattern wins over a looser one.
  const fixedLen = (e) => e.replace(/\{\{\w+\}\}/g, "").length;
  next.patterns.sort((a, b) => fixedLen(b.english) - fixedLen(a.english) || a.english.localeCompare(b.english));

  const en = { ...HAND_ENGLISH };
  for (const [msg, key] of Object.entries(next.exact)) en[key] = msg;
  for (const p of next.patterns) en[p.key] = p.english;
  return { next, en, added, old };
}

function main() {
  const write = process.argv.includes("--write");
  const { next, en, added, old } = build();
  const removed = [...Object.values(old.exact), ...old.patterns.map((p) => p.key)].filter((k) => !(k in en));
  const langs = readdirSync(RES).filter((l) => l !== "en" && existsSync(path.join(RES, l, "errors")));
  if (write) {
    writeJson(CATALOG, next);
    mkdirSync(path.dirname(dictPath("en")), { recursive: true });
    writeJson(dictPath("en"), en);
    for (const l of langs) {
      const d = readJson(dictPath(l), {});
      writeJson(dictPath(l), Object.fromEntries(Object.entries(d).filter(([k]) => k in en)));
    }
  }
  console.log(`${Object.keys(en).length} keys (${Object.keys(next.exact).length} messages, ${next.patterns.length} patterns); ${added.length} new, ${removed.length} gone.`);
  if (!write && (added.length || removed.length)) {
    console.log("Run: node scripts/server-error-keys.mjs --write");
    process.exitCode = 1;
  }
  for (const l of langs) {
    const d = readJson(dictPath(l), {});
    const missing = Object.keys(en).filter((k) => !d[k]);
    if (missing.length) console.log(`${l}: ${missing.length} to translate in src/i18n/resources/${l}/errors/server.json`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
