// Field-schema statistics collected from raw Firestore REST documents. Records field NAMES and TYPES only, never values.
// Map keys that look like data (emails, phone numbers, ids, dates) are collapsed to placeholders so no customer value
// leaks into the schema.
import { typeOf } from './rest.mjs';

const MAX_DEPTH = 4;          // nesting depth tracked
const MAX_PATHS = 3000;       // per collection
const DYNAMIC_MAP_KEYS = 40;  // a map with more distinct child keys than this is treated as keyed-by-data

export function redactKey(k) {
  if (/@/.test(k) && /\./.test(k)) return '<email>';
  if (/^\+?[\d\s().-]{6,}$/.test(k)) return '<number>';
  if (/^\d{4}-\d{2}(-\d{2})?/.test(k)) return '<date>';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(k)) return '<uuid>';
  if (/^[A-Za-z0-9_-]{16,}$/.test(k) && /\d/.test(k) && /[A-Z]/.test(k) && /[a-z]/.test(k)) return '<id>';
  if (/^[A-Za-z0-9]{20,}$/.test(k) && /\d/.test(k)) return '<id>';
  if (/^(sub|agency|acct|user|contact)_[A-Za-z0-9]{12,}$/.test(k)) return '<id>';
  if (/\s/.test(k) && k.length > 3) return '<label>';
  // values embedded in otherwise structural keys, e.g. "whatsapp:+15551234567" or "sms:a@b.com"
  return k.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
    .replace(/\+?\d[\d().-]{5,}\d/g, '<number>')
    .replace(/[A-Za-z0-9]{20,}/g, (m) => (/\d/.test(m) ? '<id>' : m));
}

export class SchemaStats {
  constructor() { this.docs = 0; this.paths = new Map(); this.children = new Map(); this.overflow = false; }

  add(fields) {
    this.docs++;
    const seen = new Set();
    this.#walk(fields || {}, '', 0, seen);
  }

  #rec(p, t, seen) {
    let e = this.paths.get(p);
    if (!e) {
      if (this.paths.size >= MAX_PATHS) { this.overflow = true; return false; }
      e = { present: 0, types: {} }; this.paths.set(p, e);
    }
    e.types[t] = (e.types[t] || 0) + 1;
    if (!seen.has(p)) { seen.add(p); e.present++; }
    return true;
  }

  #walk(fields, prefix, depth, seen) {
    for (const rawKey of Object.keys(fields)) {
      let key = redactKey(rawKey);
      if (prefix) {
        let ch = this.children.get(prefix);
        if (!ch) { ch = new Set(); this.children.set(prefix, ch); }
        if (ch.size > DYNAMIC_MAP_KEYS && !ch.has(key)) key = '<key>';
        else ch.add(key);
      }
      const p = prefix ? `${prefix}.${key}` : key;
      const v = fields[rawKey];
      const t = typeOf(v);
      if (!this.#rec(p, t, seen)) continue;
      if (depth >= MAX_DEPTH) continue;
      if (t === 'map') this.#walk(v.mapValue.fields || {}, p, depth + 1, seen);
      else if (t === 'array') {
        for (const el of v.arrayValue.values || []) {
          const et = typeOf(el);
          const ap = `${p}[]`;
          if (!this.#rec(ap, et, seen)) continue;
          if (et === 'map' && depth + 1 < MAX_DEPTH) this.#walk(el.mapValue.fields || {}, ap, depth + 1, seen);
        }
      }
    }
  }

  /** Plain JSON summary: [{path, presentPct, types:{t:count}}], plus dynamic-key maps collapsed. */
  toJSON() {
    // collapse children of keyed-by-data maps into "<key>"
    const dyn = [...this.children].filter(([, s]) => s.size > DYNAMIC_MAP_KEYS).map(([p]) => p);
    const merged = new Map();
    for (const [p, e] of this.paths) {
      let q = p;
      for (const d of dyn) if (q.startsWith(d + '.') ) { const rest = q.slice(d.length + 1); const i = rest.search(/[.[]/); q = `${d}.<key>${i < 0 ? '' : rest.slice(i)}`; }
      const m = merged.get(q) || { present: 0, types: {} };
      m.present = Math.max(m.present, e.present);
      for (const [t, n] of Object.entries(e.types)) m.types[t] = (m.types[t] || 0) + n;
      merged.set(q, m);
    }
    const fields = [...merged].sort((a, b) => a[0].localeCompare(b[0])).map(([p, e]) => ({
      path: p, presentPct: this.docs ? Math.round((1000 * e.present) / this.docs) / 10 : 0, types: e.types,
    }));
    return { docsScanned: this.docs, overflow: this.overflow, dynamicKeyMaps: dyn, fields };
  }
}

/** Redacted example shape built from schema stats (dominant type per path), e.g. {name:"<string>", tags:["<string>"]}. */
export function shapeFromSchema(schemaJson, maxTopFields = 60) {
  const root = {};
  const dom = (types) => Object.entries(types).sort((a, b) => b[1] - a[1])[0]?.[0] || 'null';
  const fields = schemaJson.fields.filter((f) => f.presentPct >= 1 || schemaJson.docsScanned < 100);
  for (const f of fields) {
    const parts = f.path.split('.');
    if (parts.length === 1 && Object.keys(root).length >= maxTopFields && !(parts[0] in root)) continue;
    let node = root, ok = true;
    for (let i = 0; i < parts.length; i++) {
      let k = parts[i]; const isArr = k.endsWith('[]'); if (isArr) k = k.slice(0, -2);
      const last = i === parts.length - 1;
      if (last) {
        const t = dom(f.types);
        if (isArr) { if (!Array.isArray(node[k])) node[k] = []; if (!node[k].length) node[k].push(t === 'map' ? {} : `<${t}>`); }
        else if (node[k] === undefined || typeof node[k] === 'string') node[k] = t === 'map' ? (typeof node[k] === 'object' ? node[k] : {}) : t === 'array' ? [] : `<${t}>`;
      } else {
        if (isArr) { if (!Array.isArray(node[k])) node[k] = [{}]; if (typeof node[k][0] !== 'object') node[k][0] = {}; node = node[k][0]; }
        else { if (typeof node[k] !== 'object' || node[k] === null || Array.isArray(node[k])) node[k] = {}; node = node[k]; }
      }
      if (!ok) break;
    }
  }
  return root;
}
