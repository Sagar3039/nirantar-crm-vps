/**
 * Firestore `updateDoc` semantics for the tenancy settings routes (PATCH /v1/accounts/:a/settings): the browser sends
 * the same update it gives Firestore, so
 *
 *   { "name": "x" }                         replaces the top-level field
 *   { "settings.voicemail_message": "hi" }  sets one key inside a map (the rest of `settings` stays)
 *   { "__remove": ["website", "settings.x"] }  deleteField() of a top-level field / a key inside a map
 *
 * expandPatch(current, body) -> { top, removed }: `top` = every touched top-level field with its NEW whole value
 * (maps merged with what is stored), `removed` = top-level fields deleted. applyExpanded(doc, expanded) -> the new doc.
 * The permission checks then look at top-level fields only, exactly like firestore.rules' diff().affectedKeys().
 */
export const REMOVE_KEY = "__remove";
const SEG_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,127}$/;
const TOP_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MAX_DEPTH = 8;

const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : structuredClone(v));

export class PatchError extends Error {}

/** "a.b.c" -> ["a", "b", "c"]; throws PatchError for a bad path. */
export function splitPath(path) {
  const segs = String(path).split(".");
  if (!segs.length || segs.length > MAX_DEPTH) throw new PatchError(`${path} is not a valid field path.`);
  if (!TOP_RE.test(segs[0])) throw new PatchError(`${path} is not a valid field name.`);
  for (const s of segs.slice(1)) if (!SEG_RE.test(s)) throw new PatchError(`${path} is not a valid field path.`);
  if (segs[0] === REMOVE_KEY) throw new PatchError(`${path} is not a valid field name.`);
  return segs;
}

export function expandPatch(current = {}, body = {}) {
  if (!isMap(body)) throw new PatchError("The settings must be an object.");
  const top = {};
  const removed = new Set();
  // the whole new value of a top-level map that a dotted path writes into
  const mapOf = (k) => {
    if (!(k in top)) top[k] = isMap(current?.[k]) ? clone(current[k]) : {};
    else if (!isMap(top[k])) top[k] = {};
    removed.delete(k);
    return top[k];
  };
  for (const [path, value] of Object.entries(body)) {
    if (path === REMOVE_KEY) continue;
    if (value === undefined) continue;
    const segs = splitPath(path);
    if (segs.length === 1) {
      top[segs[0]] = value;
      removed.delete(segs[0]);
      continue;
    }
    let node = mapOf(segs[0]);
    for (const s of segs.slice(1, -1)) {
      if (!isMap(node[s])) node[s] = {};
      node = node[s];
    }
    node[segs[segs.length - 1]] = value;
  }
  const rm = body[REMOVE_KEY];
  if (rm !== undefined) {
    if (!Array.isArray(rm) || rm.some((p) => typeof p !== "string")) throw new PatchError(`${REMOVE_KEY} must be a list of field paths.`);
    for (const path of rm) {
      const segs = splitPath(path);
      if (segs.length === 1) {
        delete top[segs[0]];
        removed.add(segs[0]);
        continue;
      }
      if (!(segs[0] in top) && !isMap(current?.[segs[0]])) continue; // nothing there to delete
      let node = mapOf(segs[0]);
      for (const s of segs.slice(1, -1)) {
        if (!isMap(node[s])) { node = null; break; }
        node = node[s];
      }
      if (node) delete node[segs[segs.length - 1]];
    }
  }
  return { top, removed: [...removed] };
}

export function applyExpanded(doc, { top, removed }) {
  const next = { ...(doc || {}), ...structuredClone(top) };
  for (const k of removed) delete next[k];
  return next;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
const LOWER = new Set(["email", "owner_email"]);
/** Written with every save (the server sets updated_at itself): never "a change" on their own. */
const STAMPS = new Set(["updated_at", "updated_date"]);
/** Comparable form: ISO timestamps as one instant format (Firestore exports and the VPS columns write them differently). */
function norm(v) {
  if (typeof v === "string" && ISO_RE.test(v)) { const d = new Date(v); return Number.isNaN(d.getTime()) ? v : d.toISOString(); }
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v).sort()) o[k] = norm(v[k]); return o; }
  return v;
}

/**
 * Top-level fields whose value differs from `current` (what firestore.rules calls affectedKeys). A whole row sent back
 * unchanged (an agency form, a restore) must not count as touching server-owned fields, so timestamps compare by instant,
 * map keys in any order, and the stored-lower-case e-mail fields case-insensitively.
 */
export function changedKeys(current = {}, { top, removed }) {
  const same = (a, b, k) => {
    if (LOWER.has(k) && typeof a === "string" && typeof b === "string") return a.trim().toLowerCase() === b.trim().toLowerCase();
    return JSON.stringify(norm(a ?? null)) === JSON.stringify(norm(b ?? null));
  };
  const out = Object.keys(top).filter((k) => !same(top[k], current?.[k], k) || (top[k] === null && !(k in (current || {}))));
  for (const k of removed) if (current && Object.prototype.hasOwnProperty.call(current, k)) out.push(k);
  return [...new Set(out)].filter((k) => !STAMPS.has(k));
}
