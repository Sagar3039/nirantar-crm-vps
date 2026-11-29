// READ-ONLY Firestore REST helper for the nirantarcrm project.
// Auth: the owner's firebase-tools login (same as C:/tmp/infra/lib.js). Only read endpoints are exposed here:
// listCollectionIds, runQuery, runAggregationQuery. There is deliberately no write/delete helper.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const require = createRequire(import.meta.url);
export const PROJECT = 'nirantarcrm';
export const DB_ROOT = `projects/${PROJECT}/databases/(default)/documents`;
const BASE = `https://firestore.googleapis.com/v1/${DB_ROOT}`;

function findFirebaseToolsAuth() {
  const candidates = [];
  if (process.env.FIREBASE_TOOLS_AUTH) candidates.push(process.env.FIREBASE_TOOLS_AUTH);
  candidates.push('C:/Users/Sagar Karmakar/AppData/Local/npm-cache/_npx/20702ea04fec1372/node_modules/firebase-tools/lib/auth.js');
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming');
  candidates.push(path.join(appData, 'npm/node_modules/firebase-tools/lib/auth.js'));
  for (const c of candidates) if (fs.existsSync(c)) return require(c);
  throw new Error('firebase-tools auth.js not found; set FIREBASE_TOOLS_AUTH to its path');
}
const auth = findFirebaseToolsAuth();

let tok = null, tokAt = 0;
async function token() {
  if (!tok || Date.now() - tokAt > 40 * 60 * 1000) {
    const acct = auth.getGlobalDefaultAccount();
    tok = (await auth.getAccessToken(acct.tokens.refresh_token, ['https://www.googleapis.com/auth/cloud-platform'])).access_token;
    tokAt = Date.now();
  }
  return tok;
}

// Simple doc-rate limiter: callers report docs read; we sleep to stay under maxDocsPerSec (global).
export const limiter = {
  maxDocsPerSec: Number(process.env.MAX_DOCS_PER_SEC || 400),
  start: Date.now(), docs: 0,
  async take(n) {
    this.docs += n;
    const minElapsed = (this.docs / this.maxDocsPerSec) * 1000;
    const elapsed = Date.now() - this.start;
    if (minElapsed > elapsed) await sleep(minElapsed - elapsed);
    // keep window bounded so a long idle period doesn't allow a burst
    if (elapsed > 60000) { this.start = Date.now(); this.docs = 0; }
  },
};
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const stats = { requests: 0, retries: 0 };

async function postRead(endpoint, body, { parent = '' } = {}) {
  // endpoint: one of listCollectionIds | runQuery | runAggregationQuery (read-only RPCs)
  if (!['listCollectionIds', 'runQuery', 'runAggregationQuery'].includes(endpoint)) throw new Error('read-only helper: endpoint not allowed');
  const url = `${BASE}${parent ? '/' + parent : ''}:${endpoint}`;
  for (let attempt = 0; ; attempt++) {
    stats.requests++;
    let r, text;
    try {
      r = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await token()}`, 'x-goog-user-project': PROJECT, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120000),
      });
      text = await r.text();
    } catch (e) {
      if (attempt < 8) { stats.retries++; await sleep(Math.min(60000, 1000 * 2 ** attempt)); continue; }
      throw e;
    }
    if (r.ok) return text ? JSON.parse(text) : {};
    if (r.status === 401 && attempt < 2) { tok = null; continue; }
    if ([429, 500, 502, 503, 504].includes(r.status) && attempt < 8) {
      stats.retries++;
      await sleep(Math.min(60000, 1000 * 2 ** attempt) + Math.random() * 500);
      continue;
    }
    let j; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 300) }; }
    const e = new Error(`${endpoint} ${parent || '(root)'} -> ${r.status} ${j.error?.status || j[0]?.error?.status || ''} ${j.error?.message || j[0]?.error?.message || j.raw || ''}`);
    e.status = r.status; throw e;
  }
}

/** All collection ids directly under a document path (relative to DB_ROOT, '' for root). */
export async function listCollectionIds(docPath = '') {
  const ids = []; let pageToken;
  do {
    const r = await postRead('listCollectionIds', { pageSize: 500, ...(pageToken ? { pageToken } : {}) }, { parent: docPath });
    ids.push(...(r.collectionIds || []));
    pageToken = r.nextPageToken;
  } while (pageToken);
  return ids;
}

/** COUNT(*) of a collection (or collection group when allDescendants). parentPath relative to DB_ROOT. */
export async function count(collectionId, { parentPath = '', allDescendants = false } = {}) {
  const r = await postRead('runAggregationQuery', {
    structuredAggregationQuery: {
      structuredQuery: { from: [{ collectionId, allDescendants }] },
      aggregations: [{ alias: 'n', count: {} }],
    },
  }, { parent: parentPath });
  const row = (Array.isArray(r) ? r : [r]).find((x) => x.result);
  return Number(row?.result?.aggregateFields?.n?.integerValue ?? 0);
}

/**
 * One page of documents ordered by __name__, strictly after `afterName` (full resource name).
 * Returns raw REST documents ({name, fields, createTime, updateTime}).
 */
export async function queryPage(collectionId, { parentPath = '', allDescendants = false, afterName = null, limit = 300, whereEquals = null } = {}) {
  const structuredQuery = {
    from: [{ collectionId, allDescendants }],
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit,
  };
  // one equality filter (e.g. sub_account_id == X): served by Firestore's automatic single-field index, no new index
  if (whereEquals) structuredQuery.where = { fieldFilter: { field: { fieldPath: whereEquals.field }, op: 'EQUAL', value: { stringValue: String(whereEquals.value) } } };
  if (afterName) structuredQuery.startAt = { values: [{ referenceValue: afterName }], before: false };
  const r = await postRead('runQuery', { structuredQuery }, { parent: parentPath });
  return (Array.isArray(r) ? r : [r]).filter((x) => x.document).map((x) => x.document);
}

/** Path relative to DB_ROOT, e.g. "ChatSession/abc/messages/xyz". */
export const relPath = (name) => name.slice(DB_ROOT.length + 1);

/** Convert a Firestore REST Value to plain JSON. */
export function decodeValue(v) {
  if (v == null) return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) { const n = Number(v.integerValue); return Number.isSafeInteger(n) ? n : v.integerValue; }
  if ('doubleValue' in v) { const d = v.doubleValue; return typeof d === 'number' ? d : (d === 'NaN' || d === 'Infinity' || d === '-Infinity' ? d : Number(d)); }
  if ('timestampValue' in v) return normTs(v.timestampValue);
  if ('stringValue' in v) return v.stringValue;
  if ('bytesValue' in v) return v.bytesValue; // REST already base64
  if ('referenceValue' in v) return relPath(v.referenceValue);
  if ('geoPointValue' in v) return { latitude: v.geoPointValue.latitude ?? 0, longitude: v.geoPointValue.longitude ?? 0 };
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeValue);
  if ('mapValue' in v) return decodeFields(v.mapValue.fields || {});
  return null;
}
export function decodeFields(fields) {
  const o = {};
  for (const k of Object.keys(fields)) o[k] = decodeValue(fields[k]);
  return o;
}
function normTs(s) { const d = new Date(s); return isNaN(d) ? s : (s.length > 24 ? s : d.toISOString()); }

/** Firestore type name of a REST Value (for schema stats). */
export function typeOf(v) {
  if (!v) return 'null';
  const k = Object.keys(v).find((x) => x.endsWith('Value'));
  return ({ nullValue: 'null', booleanValue: 'boolean', integerValue: 'integer', doubleValue: 'double', timestampValue: 'timestamp',
    stringValue: 'string', bytesValue: 'bytes', referenceValue: 'reference', geoPointValue: 'geopoint', arrayValue: 'array', mapValue: 'map' })[k] || 'unknown';
}
