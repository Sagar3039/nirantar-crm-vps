/**
 * The composer spell checker's pure parts (src/lib/spellcheckModel.js): lines become paragraphs with their offsets
 * (long lines cut at sentence ends), only unchecked paragraphs are sent and within the server's limits, issues are
 * placed in the whole text, a suggestion is only applied where the text is unchanged, Fix all, and the on/off rules.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  splitChunks, nextBatch, placeIssues, applySuggestion, applyAll, issueAt, segments, ignoreKey, disablesSpellcheck, spellcheckWanted,
  MAX_REQUEST_CHARS, MAX_REQUEST_CHUNKS,
} from "../src/lib/spellcheckModel.js";

test("splitChunks: one paragraph per non-empty line, with its offset; long lines cut at sentence ends", () => {
  const text = "Hi there\n\n  \nSecond line";
  assert.deepEqual(splitChunks(text), [{ start: 0, text: "Hi there" }, { start: 13, text: "Second line" }]);
  const long = `${"One sentence here. ".repeat(40)}end`;
  const parts = splitChunks(long, 100);
  assert.ok(parts.length > 1);
  assert.equal(parts.map((p) => p.text).join(""), long, "the pieces rebuild the line");
  for (const p of parts) {
    assert.ok(p.text.length <= 100);
    assert.equal(long.slice(p.start, p.start + p.text.length), p.text);
  }
  assert.ok(parts.slice(0, -1).every((p) => /\.\s$/.test(p.text)), "cut after a sentence");
  const noStops = "x".repeat(250);
  assert.deepEqual(splitChunks(noStops, 100).map((p) => p.text.length), [100, 100, 50]);
});

test("nextBatch: new paragraphs only, none twice, within the request limits", () => {
  const chunks = splitChunks("a1 line\nb2 line\na1 line\nc3 line");
  const known = new Map([["b2 line", []]]);
  assert.deepEqual(nextBatch(chunks, known), ["a1 line", "c3 line"]);
  assert.deepEqual(nextBatch(chunks, known, new Set(["a1 line"])), ["c3 line"]);
  const many = splitChunks(Array.from({ length: 30 }, (_, i) => `line number ${i}`).join("\n"));
  assert.equal(nextBatch(many, new Map()).length, MAX_REQUEST_CHUNKS);
  const big = splitChunks(Array.from({ length: 5 }, (_, i) => `${i}${"y".repeat(599)}`).join("\n"));
  const batch = nextBatch(big, new Map());
  assert.ok(batch.join("").length <= MAX_REQUEST_CHARS);
  assert.equal(batch.length, 3);
});

test("placeIssues: offsets in the whole text; ignored issues and dictionary words left out", () => {
  const text = "Hello teh world\nTe llamo mañanna";
  const chunks = splitChunks(text);
  const known = new Map([
    ["Hello teh world", [{ offset: 6, length: 3, text: "teh", kind: "spelling", suggestions: ["the"] }]],
    ["Te llamo mañanna", [{ offset: 9, length: 7, text: "mañanna", kind: "spelling", suggestions: ["mañana"] }]],
  ]);
  const all = placeIssues(chunks, known);
  assert.deepEqual(all.map((i) => [i.offset, i.text]), [[6, "teh"], [25, "mañanna"]]);
  assert.equal(text.slice(25, 32), "mañanna");
  assert.deepEqual(placeIssues(chunks, known, { skip: new Set([ignoreKey(all[0])]) }).map((i) => i.text), ["mañanna"]);
  assert.deepEqual(placeIssues(chunks, known, { words: new Set(["mañanna"]) }).map((i) => i.text), ["teh"]);
});

test("applySuggestion / applyAll: only where the text is unchanged; from the end so offsets hold", () => {
  const text = "teh cat and teh dog";
  const issues = [
    { offset: 0, length: 3, text: "teh", suggestions: ["the"] },
    { offset: 12, length: 3, text: "teh", suggestions: ["the"] },
    { offset: 16, length: 3, text: "dog", suggestions: [] },
  ];
  assert.deepEqual(applySuggestion(text, issues[1], "the"), { text: "teh cat and the dog", caret: 15 });
  assert.equal(applySuggestion("The cat", issues[0], "the"), null, "the word changed since the check");
  assert.deepEqual(applyAll(text, issues), { text: "the cat and the dog", count: 2 });
  assert.equal(issueAt(issues, 13), issues[1]);
  assert.equal(issueAt(issues, 10), null);
});

test("segments: the text around the issues, skipping stale or overlapping ones", () => {
  const parts = segments("ab teh cd", [{ offset: 3, length: 3, text: "teh" }, { offset: 4, length: 2, text: "eh" }, { offset: 7, length: 2, text: "zz" }]);
  assert.deepEqual(parts.map((p) => [p.text, Boolean(p.issue)]), [["ab ", false], ["teh", true], [" cd", false]]);
});

test("on/off: the person's setting is on unless switched off; refusals fall back to the browser", () => {
  assert.equal(spellcheckWanted(null), true);
  assert.equal(spellcheckWanted({ ai_spellcheck: true }), true);
  assert.equal(spellcheckWanted({ ai_spellcheck: false }), false);
  for (const s of [401, 402, 403, 409, 503]) assert.equal(disablesSpellcheck(s), true, String(s));
  for (const s of [429, 500, 502, undefined]) assert.equal(disablesSpellcheck(s), false, String(s));
});
