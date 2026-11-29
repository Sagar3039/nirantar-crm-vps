/**
 * Streaming reader for the Firestore export (migration/firestore/export.mjs): <dir>/<Collection>.ndjson, one record per
 * line, and <Collection>.checkpoint.json with { docs, bytes, done }. Only the checkpointed prefix of a file is read,
 * so a collection the exporter is still appending to is never read past its last complete page.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

/** { exists, done, docs, bytes, file } for one collection of the export. */
export function collectionState(dir, key) {
  const file = path.join(dir, `${key}.ndjson`);
  const ckFile = path.join(dir, `${key}.checkpoint.json`);
  if (!fs.existsSync(file)) return { key, exists: false, done: false, docs: 0, bytes: 0, file };
  let ck = null;
  try { ck = JSON.parse(fs.readFileSync(ckFile, "utf8")); } catch { ck = null; }
  const size = fs.statSync(file).size;
  if (!ck) return { key, exists: true, done: false, docs: null, bytes: 0, size, file, note: "no checkpoint" };
  return { key, exists: true, done: !!ck.done && size === ck.bytes, docs: ck.docs, bytes: Math.min(ck.bytes, size), size, file };
}

/**
 * Async iterator over the records of one collection. `allowPartial`: read the checkpointed prefix of an unfinished
 * collection; otherwise an unfinished collection throws. Bad lines are yielded as { _bad: reason, _line }.
 */
export async function* readCollection(dir, key, { allowPartial = false } = {}) {
  const st = collectionState(dir, key);
  if (!st.exists) return;
  if (!st.done && !allowPartial) throw new Error(`${key} is not finished in the export (still running?); pass --allow-partial to read its checkpointed part.`);
  if (!st.bytes) return;
  const stream = fs.createReadStream(st.file, { start: 0, end: st.bytes - 1, encoding: "utf8", highWaterMark: 1 << 20 });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let n = 0;
  for await (const line of rl) {
    n++;
    if (!line.trim()) continue;
    try { yield JSON.parse(line); } catch (e) { yield { _bad: "line is not valid JSON", _line: n }; }
  }
}
